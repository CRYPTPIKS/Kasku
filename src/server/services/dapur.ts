/**
 * Dapur = pos/label belanja bersama, BUKAN dompet bersaldo.
 *
 * - Pengeluaran ditandai Dapur (`Transaction.dapur`) otomatis dari kategori bertanda
 *   Dapur, atau dipilih manual ("dapur"/"pribadi" di bot, pilihan di form).
 * - Uangnya tetap keluar dari rekening/dompet asli yang dipakai bayar, jadi tidak
 *   ada saldo Dapur dan tidak ada yang minus.
 * - Total + rincian Dapur bulan ini kelihatan semua anggota (nama rekening pribadi
 *   pasangan disamarkan), plus anggaran total Dapur per bulan (Household.dapurBudget).
 */
import type { Prisma } from "@prisma/client";
import { currentMonthRange, jakartaParts, monthRange } from "@/lib/dates";
import { dapurAlertThreshold, dapurBudgetStatus, type DapurBudgetStatus } from "@/lib/dapur";
import { prisma } from "../db";
import { AppError } from "../errors";
import { canWrite, type ServiceContext } from "../context";
import { writeAudit } from "../audit";
import { transactionVisibleWhere } from "../access";
import { dapurBudgetInputSchema, type DapurBudgetInput } from "../validation/tahap4";
import { maskTransaction } from "./transactions";
import { loadSharingView } from "./sharing";

function monthKey(year: number, month: number) {
  return `${year}-${String(month).padStart(2, "0")}`;
}

/** Filter pengeluaran Dapur tersimpan dalam satu rentang (rekening usaha tidak ikut). */
function dapurWhere(ctx: ServiceContext, start: Date, end: Date): Prisma.TransactionWhereInput {
  return {
    householdId: ctx.householdId,
    type: "expense",
    status: "confirmed",
    deletedAt: null,
    dapur: true,
    occurredAt: { gte: start, lt: end },
    fromAccount: { businessId: null },
    ...transactionVisibleWhere(ctx),
  };
}

const itemInclude = {
  category: { select: { id: true, name: true, icon: true } },
  fromAccount: { select: { id: true, name: true, shared: true, ownerUserId: true, walletKind: true, businessId: true } },
  toAccount: { select: { id: true, name: true, shared: true, ownerUserId: true, walletKind: true, businessId: true } },
  createdBy: { select: { id: true, name: true } },
  splits: { select: { amount: true, category: { select: { id: true, name: true, icon: true } } } },
} satisfies Prisma.TransactionInclude;

export interface DapurSummary extends DapurBudgetStatus {
  month: { year: number; month: number; key: string };
  isCurrent: boolean;
  count: number;
  /** Siapa yang belanja (pencatat), total per orang. */
  byPerson: { userId: string | null; name: string; total: number }[];
  byCategory: { categoryId: string | null; name: string; icon: string | null; total: number }[];
  /** Rincian terbaru (paling baru dulu), dibatasi `limit`. */
  items: {
    id: string;
    occurredAt: Date;
    amount: number;
    description: string | null;
    category: { id: string; name: string; icon: string | null } | null;
    accountName: string | null;
    createdBy: string | null;
    mine: boolean;
  }[];
}

/** Total & rincian belanja Dapur sebulan (default bulan ini, WIB) + status anggarannya. */
export async function dapurSummary(ctx: ServiceContext, opts: { month?: { year: number; month: number }; limit?: number; now?: Date } = {}): Promise<DapurSummary> {
  const now = opts.now ?? new Date();
  const m = opts.month ?? currentMonthRange(now);
  const { start, end } = monthRange(m.year, m.month);
  const [rows, household, view] = await Promise.all([
    prisma.transaction.findMany({ where: dapurWhere(ctx, start, end), include: itemInclude, orderBy: [{ occurredAt: "desc" }, { createdAt: "desc" }] }),
    prisma.household.findUniqueOrThrow({ where: { id: ctx.householdId }, select: { dapurBudget: true } }),
    loadSharingView(ctx),
  ]);
  const spent = rows.reduce((s, t) => s + Number(t.amount), 0);
  const p = jakartaParts(now);
  const isCurrent = p.year === m.year && p.month === m.month;
  const daysLeft = isCurrent ? Math.max(1, Math.round((end.getTime() - now.getTime()) / 86400000)) : 0;
  const status = dapurBudgetStatus({ spent, budget: household.dapurBudget === null ? null : Number(household.dapurBudget), daysLeft });

  const people = new Map<string, { userId: string | null; name: string; total: number }>();
  const cats = new Map<string, { categoryId: string | null; name: string; icon: string | null; total: number }>();
  const addCat = (c: { id: string; name: string; icon: string | null } | null, amount: number) => {
    const key = c?.id ?? "";
    const g = cats.get(key) ?? { categoryId: c?.id ?? null, name: c?.name ?? "Tanpa kategori", icon: c?.icon ?? null, total: 0 };
    g.total += amount;
    cats.set(key, g);
  };
  for (const t of rows) {
    const key = t.createdById ?? "";
    const g = people.get(key) ?? { userId: t.createdById, name: t.createdBy?.name ?? "Lainnya", total: 0 };
    g.total += Number(t.amount);
    people.set(key, g);
    if (t.splits.length) for (const s of t.splits) addCat(s.category, Number(s.amount));
    else addCat(t.category, Number(t.amount));
  }

  const items = rows.slice(0, opts.limit ?? 50).map((raw) => {
    const t = maskTransaction(ctx, raw, view);
    return {
      id: t.id,
      occurredAt: t.occurredAt,
      amount: Number(t.amount),
      description: t.description,
      category: t.category ?? (t.splits.length ? { id: "", name: "Dibagi", icon: "✂️" } : null),
      accountName: t.fromAccount?.name ?? null,
      createdBy: t.createdBy?.name ?? null,
      mine: t.createdById !== null && t.createdById === ctx.userId,
    };
  });

  return {
    ...status,
    month: { year: m.year, month: m.month, key: monthKey(m.year, m.month) },
    isCurrent,
    count: rows.length,
    byPerson: [...people.values()].sort((a, b) => b.total - a.total),
    byCategory: [...cats.values()].sort((a, b) => b.total - a.total),
    items,
  };
}

/** Atur anggaran total Dapur per bulan (berlaku tiap bulan). Kosong/0 = hapus. Bisa oleh semua anggota. */
export async function setDapurBudget(ctx: ServiceContext, raw: DapurBudgetInput) {
  if (!canWrite(ctx)) throw new AppError("Anda tidak punya akses mengubah data.", "forbidden");
  const { amount } = dapurBudgetInputSchema.parse(raw);
  return prisma.$transaction(async (tx) => {
    const before = await tx.household.findUniqueOrThrow({ where: { id: ctx.householdId }, select: { dapurBudget: true } });
    const after = await tx.household.update({ where: { id: ctx.householdId }, data: { dapurBudget: amount }, select: { dapurBudget: true } });
    // Anggaran berubah: peringatan bulan ini boleh dikirim lagi sesuai batas baru.
    const cur = currentMonthRange();
    await tx.dapurBudgetPeriod.deleteMany({ where: { householdId: ctx.householdId, month: monthKey(cur.year, cur.month) } });
    await writeAudit(tx, ctx, { entityType: "DapurBudget", entityId: ctx.householdId, action: before.dapurBudget === null ? "create" : "update", before, after });
    return { amount };
  });
}

export interface DapurAlert {
  threshold: 80 | 100;
  monthKey: string;
  summary: DapurSummary;
}

/**
 * Cek anggaran Dapur bulan berjalan; kalau baru lewat 80%/100%, tandai (atomik)
 * dan kembalikan peringatannya. Satu kali per household per bulan per ambang,
 * siapa pun yang memicu (bot atau worker).
 */
export async function claimDapurAlert(ctx: ServiceContext, now = new Date()): Promise<DapurAlert | null> {
  const summary = await dapurSummary(ctx, { now, limit: 0 });
  if (summary.level !== "warn" && summary.level !== "over") return null;
  const key = summary.month.key;
  const period = await prisma.dapurBudgetPeriod.upsert({
    where: { householdId_month: { householdId: ctx.householdId, month: key } },
    create: { householdId: ctx.householdId, month: key },
    update: {},
  });
  const threshold = dapurAlertThreshold(summary.level, { at80: Boolean(period.notified80At), at100: Boolean(period.notified100At) });
  if (!threshold) return null;
  const data = threshold === 100 ? { notified100At: now, notified80At: period.notified80At ?? now } : { notified80At: now };
  const { count } = await prisma.dapurBudgetPeriod.updateMany({
    where: { id: period.id, ...(threshold === 100 ? { notified100At: null } : { notified80At: null }) },
    data,
  });
  return count ? { threshold, monthKey: key, summary } : null;
}
