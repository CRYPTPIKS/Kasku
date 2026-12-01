/**
 * Transaksi berulang (langganan, kos, cicilan).
 *
 * Tiap jatuh tempo dibuat **draf** (tidak masuk saldo/laporan) dan dikirim ke
 * Telegram dengan tombol Catat / Ubah nominal / Lewati. Draf yang belum
 * dikonfirmasi diingatkan sekali keesokan harinya, tidak pernah dicatat otomatis.
 * Aturan yang ditautkan ke hutang (cicilan) membuat draf `debt_payment`, jadi
 * saat dikonfirmasi sisa hutang ikut turun.
 */
import { Prisma, type RecurringRule } from "@prisma/client";
import { z } from "zod";
import { addDays, jakartaMidnight, startOfJakartaDay } from "@/lib/dates";
import { dueOnOrAfter, nextDue, type Schedule } from "@/lib/recurring";
import { prisma } from "../db";
import type { ServiceContext } from "../context";
import { canWrite } from "../context";
import { accountVisibleWhere, isOwner, requireOwner } from "../access";
import { AppError, notFound } from "../errors";
import { optionalId, positiveAmount } from "../validation/common";
import { createTransaction } from "./transactions";

/** Batas draf susulan per aturan dalam satu putaran (mis. worker mati berhari-hari). */
const MAX_CATCH_UP = 6;
/** Jam transaksi draf pada hari jatuh tempo (WIB). */
const DRAFT_HOUR = 7;

const optionalInt = z
  .union([z.number(), z.string()])
  .optional()
  .nullable()
  .transform((v) => (v === "" || v === null || v === undefined ? null : Number(v)))
  .refine((v) => v === null || (Number.isInteger(v) && v > 0 && v <= 600), "Harus bilangan bulat positif");

export const recurringInputSchema = z
  .object({
    name: z.string().trim().min(1, "Isi nama").max(80),
    type: z.enum(["expense", "income", "transfer", "debt_payment"]),
    amount: positiveAmount,
    categoryId: optionalId,
    fromAccountId: optionalId,
    toAccountId: optionalId,
    debtId: optionalId,
    frequency: z.enum(["weekly", "monthly", "yearly"]),
    day: z.coerce.number().int().min(1).max(31),
    month: optionalInt,
    /** Mulai dari tanggal ini (bawaan hari ini). */
    startDate: z.union([z.date(), z.string()]).optional().nullable(),
    count: optionalInt,
  })
  .superRefine((v, ctx) => {
    if (v.frequency === "weekly" && v.day > 7) ctx.addIssue({ code: "custom", path: ["day"], message: "Pilih hari Senin–Minggu" });
    if (v.frequency === "yearly" && (!v.month || v.month > 12)) ctx.addIssue({ code: "custom", path: ["month"], message: "Pilih bulan" });
  });
export type RecurringInput = z.input<typeof recurringInputSchema>;

function parseStart(v: Date | string | null | undefined): Date {
  if (!v) return new Date();
  if (v instanceof Date) return v;
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(v);
  if (!m) throw new AppError("Tanggal mulai tidak valid.", "validation", { startDate: "Tanggal tidak valid" });
  return jakartaMidnight(Number(m[1]), Number(m[2]), Number(m[3]));
}

export function scheduleOf(r: Pick<RecurringRule, "frequency" | "day" | "month">): Schedule {
  return { frequency: r.frequency, day: r.day, month: r.month };
}

async function validateRule(ctx: ServiceContext, v: z.output<typeof recurringInputSchema>) {
  const need = (ok: unknown, field: string, msg: string) => {
    if (!ok) throw new AppError(msg, "validation", { [field]: msg });
  };
  const owns = async (model: "account" | "category" | "debt", id: string | null | undefined) => {
    if (!id) return null;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const row = await (prisma[model] as any).findFirst({ where: { id, householdId: ctx.householdId } });
    if (!row) throw notFound(model === "account" ? "Rekening" : model === "category" ? "Kategori" : "Hutang");
    return row;
  };
  await owns("account", v.fromAccountId);
  await owns("account", v.toAccountId);
  const cat = await owns("category", v.categoryId);
  const debt = await owns("debt", v.debtId);
  switch (v.type) {
    case "expense":
      need(v.fromAccountId, "fromAccountId", "Pilih rekening pembayar");
      need(cat?.kind === "expense", "categoryId", "Pilih kategori pengeluaran");
      return { ...v, toAccountId: null, debtId: null };
    case "income":
      need(v.toAccountId, "toAccountId", "Pilih rekening tujuan");
      need(cat?.kind === "income", "categoryId", "Pilih kategori pemasukan");
      return { ...v, fromAccountId: null, debtId: null };
    case "transfer":
      need(v.fromAccountId && v.toAccountId && v.fromAccountId !== v.toAccountId, "toAccountId", "Pilih dua rekening berbeda");
      return { ...v, categoryId: null, debtId: null };
    case "debt_payment":
      need(debt, "debtId", "Pilih hutang/piutang");
      if (debt.direction === "payable") {
        need(v.fromAccountId, "fromAccountId", "Pilih rekening pembayar");
        return { ...v, toAccountId: null, categoryId: null };
      }
      need(v.toAccountId, "toAccountId", "Pilih rekening penerima");
      return { ...v, fromAccountId: null, categoryId: null };
  }
}

export async function createRecurringRule(ctx: ServiceContext, raw: RecurringInput) {
  if (!canWrite(ctx)) throw new AppError("Tidak punya izin mengubah data.", "forbidden");
  requireOwner(ctx);
  const v = await validateRule(ctx, recurringInputSchema.parse(raw));
  const schedule: Schedule = { frequency: v.frequency, day: v.day, month: v.frequency === "yearly" ? v.month : null };
  return prisma.recurringRule.create({
    data: {
      householdId: ctx.householdId,
      name: v.name,
      type: v.type,
      amount: v.amount,
      categoryId: v.categoryId ?? null,
      fromAccountId: v.fromAccountId ?? null,
      toAccountId: v.toAccountId ?? null,
      debtId: v.debtId ?? null,
      frequency: schedule.frequency,
      day: schedule.day,
      month: schedule.month ?? null,
      nextDueAt: dueOnOrAfter(schedule, parseStart(v.startDate)),
      remainingCount: v.count,
    },
  });
}

async function ownRule(ctx: ServiceContext, id: string) {
  const r = await prisma.recurringRule.findFirst({ where: { id, householdId: ctx.householdId } });
  if (!r) throw notFound("Transaksi berulang");
  return r;
}

export async function setRecurringActive(ctx: ServiceContext, id: string, active: boolean) {
  if (!canWrite(ctx)) throw new AppError("Tidak punya izin mengubah data.", "forbidden");
  requireOwner(ctx);
  const r = await ownRule(ctx, id);
  // Diaktifkan lagi: lanjut dari jatuh tempo berikutnya mulai hari ini (yang terlewat tidak disusul).
  const nextDueAt = active && r.nextDueAt < startOfJakartaDay(new Date()) ? dueOnOrAfter(scheduleOf(r), new Date()) : r.nextDueAt;
  return prisma.recurringRule.update({ where: { id }, data: { isActive: active, nextDueAt } });
}

export async function updateRecurringAmount(ctx: ServiceContext, id: string, amount: unknown) {
  if (!canWrite(ctx)) throw new AppError("Tidak punya izin mengubah data.", "forbidden");
  requireOwner(ctx);
  await ownRule(ctx, id);
  return prisma.recurringRule.update({ where: { id }, data: { amount: positiveAmount.parse(amount) } });
}

/** Hapus aturan. Draf/transaksi yang sudah dibuat tetap ada (tautannya dilepas). */
export async function deleteRecurringRule(ctx: ServiceContext, id: string) {
  if (!canWrite(ctx)) throw new AppError("Tidak punya izin mengubah data.", "forbidden");
  requireOwner(ctx);
  await ownRule(ctx, id);
  await prisma.recurringRule.delete({ where: { id } });
}

export async function listRecurringRules(ctx: ServiceContext) {
  // Anggota lain cuma lihat yang memakai rekening/dompet yang kelihatan olehnya (mis. kos dari dompet pribadinya).
  const acc = accountVisibleWhere(ctx);
  return prisma.recurringRule.findMany({
    where: { householdId: ctx.householdId, ...(isOwner(ctx) ? {} : { OR: [{ fromAccount: acc }, { toAccount: acc }] }) },
    include: {
      category: { select: { name: true, icon: true } },
      fromAccount: { select: { name: true } },
      toAccount: { select: { name: true } },
      debt: { select: { counterparty: true, direction: true, remainingAmount: true } },
    },
    orderBy: [{ isActive: "desc" }, { nextDueAt: "asc" }],
  });
}

export interface RecurringDraft {
  transactionId: string;
  ruleId: string;
  name: string;
  amount: number;
  dueAt: Date;
}

/**
 * Buat draf untuk semua aturan yang sudah jatuh tempo (aman dijalankan berulang:
 * satu draf per aturan per tanggal dijamin oleh indeks unik).
 */
export async function generateRecurringDrafts(ctx: ServiceContext, now = new Date()): Promise<RecurringDraft[]> {
  const out: RecurringDraft[] = [];
  const rules = await prisma.recurringRule.findMany({
    where: { householdId: ctx.householdId, isActive: true, nextDueAt: { lte: now } },
  });
  for (const rule of rules) {
    let due = rule.nextDueAt;
    let remaining = rule.remainingCount;
    let active = true;
    for (let i = 0; i < MAX_CATCH_UP && due <= now && active; i++) {
      try {
        const t = await prisma.$transaction(async (tx) => {
          const created = await createTransaction(
            ctx,
            {
              type: rule.type,
              status: "draft",
              occurredAt: new Date(due.getTime() + DRAFT_HOUR * 3600_000),
              amount: Number(rule.amount),
              description: rule.name,
              categoryId: rule.categoryId,
              fromAccountId: rule.fromAccountId,
              toAccountId: rule.toAccountId,
              debtId: rule.debtId,
            },
            { source: "system", tx },
          );
          await tx.transaction.update({ where: { id: created.id }, data: { recurringRuleId: rule.id, recurringDueAt: due } });
          return created;
        });
        out.push({ transactionId: t.id, ruleId: rule.id, name: rule.name, amount: Number(rule.amount), dueAt: due });
      } catch (err) {
        // Sudah dibuat oleh putaran lain → lanjut ke jadwal berikutnya.
        if (!(err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002")) throw err;
      }
      if (remaining !== null) remaining -= 1;
      due = nextDue(scheduleOf(rule), due);
      if ((remaining !== null && remaining <= 0) || (rule.endDate && due > rule.endDate)) active = false;
    }
    // Hutang sudah lunas → aturan cicilan berhenti sendiri.
    if (rule.debtId) {
      const debt = await prisma.debt.findUnique({ where: { id: rule.debtId }, select: { status: true } });
      if (debt?.status === "paid") active = false;
    }
    await prisma.recurringRule.update({ where: { id: rule.id }, data: { nextDueAt: due, remainingCount: remaining, isActive: active } });
  }
  return out;
}

/** Draf berulang yang jatuh tempo sebelum hari ini dan belum dikonfirmasi. */
export async function staleRecurringDrafts(ctx: ServiceContext, now = new Date()) {
  return prisma.transaction.findMany({
    where: {
      householdId: ctx.householdId,
      status: "draft",
      deletedAt: null,
      recurringRuleId: { not: null },
      recurringDueAt: { lt: startOfJakartaDay(now), gte: addDays(startOfJakartaDay(now), -14) },
    },
    select: { id: true, amount: true, description: true, recurringDueAt: true },
    orderBy: { recurringDueAt: "asc" },
  });
}

/** Tombol untuk pesan draf berulang (Telegram InlineKeyboardMarkup). */
export function recurringKeyboard(transactionId: string) {
  return {
    inline_keyboard: [
      [
        { text: "✅ Catat", callback_data: `tx:save:${transactionId}` },
        { text: "✏️ Ubah nominal", callback_data: `tx:amt:${transactionId}` },
      ],
      [{ text: "⏭ Lewati", callback_data: `rec:skip:${transactionId}` }],
    ],
  };
}

/** Hutang yang punya aturan cicilan aktif (pengingat cicilan biasa tidak perlu dikirim lagi). */
export async function debtsWithActiveRecurring(householdId: string) {
  const rows = await prisma.recurringRule.findMany({ where: { householdId, isActive: true, debtId: { not: null } }, select: { debtId: true } });
  return new Set(rows.map((r) => r.debtId!));
}

