/**
 * Target tabungan (mis. dana darurat, liburan). LABEL progres, bukan dompet: uangnya tetap
 * di rekening asli, setoran/ambil cuma catatan dan tidak mengubah saldo maupun laporan.
 *
 * Privasi (lihat `savingsGoalVisibleWhere`): target pribadi cuma kelihatan pemiliknya,
 * target bersama kelihatan & bisa disetor semua anggota. Ubah/hapus target bersama:
 * pembuatnya atau pemilik household. Semua query dibatasi `householdId`.
 */
import type { Prisma } from "@prisma/client";
import { savingsProgress, sumEntries, matchGoal, type SavingsProgress } from "@/lib/savings";
import { formatRupiah } from "@/lib/money";
import { prisma } from "../db";
import { AppError, notFound } from "../errors";
import { canWrite, isAdmin, type ServiceContext } from "../context";
import { writeAudit } from "../audit";
import { savingsGoalVisibleWhere } from "../access";
import { savingsEntryInputSchema, savingsGoalInputSchema, type SavingsEntryInput, type SavingsGoalInput } from "../validation/savings";

/** Batas jumlah target aktif per keluarga (jaga ringan). */
export const MAX_ACTIVE_GOALS = 30;

export interface SavingsGoalStatus extends SavingsProgress {
  id: string;
  name: string;
  icon: string | null;
  shared: boolean;
  isMine: boolean;
  canManage: boolean;
  ownerName: string | null;
  targetDate: Date | null;
  achievedAt: Date | null;
  archivedAt: Date | null;
  createdAt: Date;
}

function assertWrite(ctx: ServiceContext) {
  if (!canWrite(ctx)) throw new AppError("Anda tidak punya akses mengubah data.", "forbidden");
}

type GoalRow = Prisma.SavingsGoalGetPayload<{ include: { owner: { select: { name: true } } } }>;

/** Boleh ubah/hapus/arsipkan: pemilik target; target bersama/tanpa pemilik juga pemilik household. */
function canManageGoal(ctx: ServiceContext, g: { ownerUserId: string | null; shared: boolean }) {
  if (ctx.userId === null) return true;
  if (g.ownerUserId === ctx.userId) return true;
  return isAdmin(ctx) && (g.shared || g.ownerUserId === null);
}

async function savedByGoal(goalIds: string[]) {
  if (!goalIds.length) return new Map<string, number>();
  const rows = await prisma.savingsEntry.groupBy({ by: ["goalId", "kind"], where: { goalId: { in: goalIds } }, _sum: { amount: true } });
  const map = new Map<string, number>();
  for (const r of rows) {
    const v = Number(r._sum.amount ?? 0);
    map.set(r.goalId, (map.get(r.goalId) ?? 0) + (r.kind === "deposit" ? v : -v));
  }
  return map;
}

function toStatus(ctx: ServiceContext, g: GoalRow, saved: number, now: Date): SavingsGoalStatus {
  return {
    id: g.id,
    name: g.name,
    icon: g.icon,
    shared: g.shared,
    isMine: g.ownerUserId === ctx.userId,
    canManage: canManageGoal(ctx, g),
    ownerName: g.owner?.name ?? null,
    targetDate: g.targetDate,
    achievedAt: g.achievedAt,
    archivedAt: g.archivedAt,
    createdAt: g.createdAt,
    ...savingsProgress({ saved, target: Number(g.targetAmount), targetDate: g.targetDate, now }),
  };
}

/** Target yang kelihatan untuk `ctx`, beserta progresnya. Bawaan: yang belum diarsipkan. */
export async function listSavingsGoals(ctx: ServiceContext, opts: { includeArchived?: boolean; now?: Date } = {}): Promise<SavingsGoalStatus[]> {
  const now = opts.now ?? new Date();
  const goals = await prisma.savingsGoal.findMany({
    where: { householdId: ctx.householdId, ...(opts.includeArchived ? {} : { archivedAt: null }), ...savingsGoalVisibleWhere(ctx) },
    include: { owner: { select: { name: true } } },
    orderBy: [{ archivedAt: { sort: "desc", nulls: "first" } }, { createdAt: "asc" }],
  });
  const saved = await savedByGoal(goals.map((g) => g.id));
  return goals.map((g) => toStatus(ctx, g, saved.get(g.id) ?? 0, now));
}

/** Ringkas untuk Dashboard: total terkumpul dari target aktif + beberapa target teratas. */
export async function savingsOverview(ctx: ServiceContext, limit = 4, now = new Date()) {
  const goals = await listSavingsGoals(ctx, { now });
  const saved = goals.reduce((s, g) => s + g.saved, 0);
  const target = goals.reduce((s, g) => s + g.target, 0);
  // Yang belum tercapai dulu, paling dekat tenggatnya.
  const sorted = [...goals].sort(
    (a, b) => Number(a.achieved) - Number(b.achieved) || (a.targetDate?.getTime() ?? Infinity) - (b.targetDate?.getTime() ?? Infinity),
  );
  return { count: goals.length, saved, target, ratio: target > 0 ? saved / target : 0, items: sorted.slice(0, limit) };
}

async function findVisibleGoal(ctx: ServiceContext, id: string) {
  const g = await prisma.savingsGoal.findFirst({
    where: { id, householdId: ctx.householdId, ...savingsGoalVisibleWhere(ctx) },
    include: { owner: { select: { name: true } } },
  });
  if (!g) throw notFound("Target tabungan");
  return g;
}

/** Satu target + riwayat setoran terbaru. */
export async function getSavingsGoal(ctx: ServiceContext, id: string, opts: { entries?: number; now?: Date } = {}) {
  const g = await findVisibleGoal(ctx, id);
  const [saved, entries] = await Promise.all([
    savedByGoal([g.id]),
    prisma.savingsEntry.findMany({
      where: { goalId: g.id, householdId: ctx.householdId },
      orderBy: [{ occurredAt: "desc" }, { createdAt: "desc" }],
      take: opts.entries ?? 20,
      include: { createdBy: { select: { name: true } } },
    }),
  ]);
  return {
    goal: toStatus(ctx, g, saved.get(g.id) ?? 0, opts.now ?? new Date()),
    entries: entries.map((e) => ({
      id: e.id,
      kind: e.kind,
      amount: Number(e.amount),
      note: e.note,
      occurredAt: e.occurredAt,
      byName: e.createdBy?.name ?? null,
      canDelete: ctx.userId === null || e.createdById === ctx.userId || canManageGoal(ctx, g),
    })),
  };
}

export async function createSavingsGoal(ctx: ServiceContext, raw: SavingsGoalInput) {
  assertWrite(ctx);
  const input = savingsGoalInputSchema.parse(raw);
  const active = await prisma.savingsGoal.count({ where: { householdId: ctx.householdId, archivedAt: null } });
  if (active >= MAX_ACTIVE_GOALS) throw new AppError(`Maksimal ${MAX_ACTIVE_GOALS} target aktif. Arsipkan yang sudah selesai dulu ya.`);
  return prisma.$transaction(async (tx) => {
    const g = await tx.savingsGoal.create({
      data: {
        householdId: ctx.householdId,
        ownerUserId: ctx.userId,
        shared: input.shared,
        name: input.name,
        icon: input.icon,
        targetAmount: input.targetAmount,
        targetDate: input.targetDate,
      },
    });
    await writeAudit(tx, ctx, { entityType: "SavingsGoal", entityId: g.id, action: "create", after: g });
    return g;
  });
}

async function findManageableGoal(ctx: ServiceContext, id: string) {
  const g = await findVisibleGoal(ctx, id);
  if (!canManageGoal(ctx, g)) throw new AppError("Target ini cuma bisa diubah pembuatnya atau pemilik keluarga.", "forbidden");
  return g;
}

export async function updateSavingsGoal(ctx: ServiceContext, id: string, raw: SavingsGoalInput) {
  assertWrite(ctx);
  const input = savingsGoalInputSchema.parse(raw);
  const before = await findManageableGoal(ctx, id);
  // Target pribadi orang lain tidak bisa "dibagikan" oleh pemilik household; cuma pemiliknya.
  if (input.shared !== before.shared && ctx.userId !== null && before.ownerUserId !== ctx.userId && before.ownerUserId !== null) {
    throw new AppError("Cuma pembuat target yang bisa mengubah target pribadi/bersama.", "forbidden");
  }
  const saved = (await savedByGoal([id])).get(id) ?? 0;
  return prisma.$transaction(async (tx) => {
    const g = await tx.savingsGoal.update({
      where: { id },
      data: {
        name: input.name,
        icon: input.icon,
        targetAmount: input.targetAmount,
        targetDate: input.targetDate,
        shared: input.shared,
        achievedAt: saved >= input.targetAmount ? (before.achievedAt ?? new Date()) : null,
      },
    });
    await writeAudit(tx, ctx, { entityType: "SavingsGoal", entityId: id, action: "update", before, after: g });
    return g;
  });
}

export async function setSavingsGoalArchived(ctx: ServiceContext, id: string, archived: boolean) {
  assertWrite(ctx);
  const before = await findManageableGoal(ctx, id);
  return prisma.$transaction(async (tx) => {
    const g = await tx.savingsGoal.update({ where: { id }, data: { archivedAt: archived ? (before.archivedAt ?? new Date()) : null } });
    await writeAudit(tx, ctx, { entityType: "SavingsGoal", entityId: id, action: "update", before, after: g });
    return g;
  });
}

/** Hapus target beserta riwayat setorannya (saldo rekening tidak terpengaruh). */
export async function deleteSavingsGoal(ctx: ServiceContext, id: string) {
  assertWrite(ctx);
  const before = await findManageableGoal(ctx, id);
  await prisma.$transaction(async (tx) => {
    await tx.savingsGoal.delete({ where: { id } });
    await writeAudit(tx, ctx, { entityType: "SavingsGoal", entityId: id, action: "delete", before });
  });
}

/**
 * Catat setoran/ambil. Ambil tidak boleh melebihi yang sudah terkumpul.
 * `justAchieved` = setoran ini yang bikin target tercapai (buat ucapan selamat).
 */
export async function addSavingsEntry(ctx: ServiceContext, goalId: string, raw: SavingsEntryInput) {
  assertWrite(ctx);
  const input = savingsEntryInputSchema.parse(raw);
  const g = await findVisibleGoal(ctx, goalId);
  if (g.archivedAt) throw new AppError("Target ini sudah diarsipkan. Aktifkan lagi dulu kalau mau nabung ke sini.");
  return prisma.$transaction(async (tx) => {
    // Kunci baris target supaya dua setoran bersamaan tidak salah hitung status tercapai.
    await tx.$executeRaw`SELECT 1 FROM "SavingsGoal" WHERE id = ${g.id} FOR UPDATE`;
    const entries = await tx.savingsEntry.findMany({ where: { goalId: g.id }, select: { kind: true, amount: true } });
    const before = sumEntries(entries.map((e) => ({ kind: e.kind, amount: Number(e.amount) })));
    if (input.kind === "withdraw" && input.amount > before + 0.001) {
      throw new AppError(`Yang terkumpul di "${g.name}" baru ${formatRupiah(before)}, nggak bisa ambil lebih dari itu.`);
    }
    const entry = await tx.savingsEntry.create({
      data: {
        goalId: g.id,
        householdId: ctx.householdId,
        createdById: ctx.userId,
        kind: input.kind,
        amount: input.amount,
        note: input.note,
        ...(input.occurredAt ? { occurredAt: input.occurredAt } : {}),
      },
    });
    const after = Math.round((before + (input.kind === "deposit" ? input.amount : -input.amount)) * 100) / 100;
    const target = Number(g.targetAmount);
    const justAchieved = !g.achievedAt && after >= target;
    if (justAchieved) await tx.savingsGoal.update({ where: { id: g.id }, data: { achievedAt: new Date() } });
    else if (g.achievedAt && after < target) await tx.savingsGoal.update({ where: { id: g.id }, data: { achievedAt: null } });
    await writeAudit(tx, ctx, { entityType: "SavingsEntry", entityId: entry.id, action: "create", after: entry });
    return { entry, saved: after, justAchieved, goal: { ...g, achievedAt: justAchieved ? new Date() : after < target ? null : g.achievedAt } };
  });
}

/** Hapus satu catatan setoran/ambil (pembuatnya, atau yang boleh mengelola targetnya). */
export async function deleteSavingsEntry(ctx: ServiceContext, entryId: string) {
  assertWrite(ctx);
  const e = await prisma.savingsEntry.findFirst({ where: { id: entryId, householdId: ctx.householdId, goal: savingsGoalVisibleWhere(ctx) }, include: { goal: true } });
  if (!e) throw notFound("Catatan tabungan");
  if (!(ctx.userId === null || e.createdById === ctx.userId || canManageGoal(ctx, e.goal))) {
    throw new AppError("Catatan ini cuma bisa dihapus yang mencatat.", "forbidden");
  }
  await prisma.$transaction(async (tx) => {
    const remaining = await tx.savingsEntry.findMany({ where: { goalId: e.goalId, NOT: { id: e.id } }, select: { kind: true, amount: true } });
    const saved = sumEntries(remaining.map((r) => ({ kind: r.kind, amount: Number(r.amount) })));
    if (saved < 0) throw new AppError("Catatan setoran ini nggak bisa dihapus karena sudah ada yang diambil dari situ. Hapus catatan ambilnya dulu.");
    await tx.savingsEntry.delete({ where: { id: e.id } });
    const target = Number(e.goal.targetAmount);
    await tx.savingsGoal.update({
      where: { id: e.goalId },
      data: { achievedAt: saved >= target ? (e.goal.achievedAt ?? new Date()) : null },
    });
    await writeAudit(tx, ctx, { entityType: "SavingsEntry", entityId: e.id, action: "delete", before: e });
  });
}

/** Cari target aktif dari teks bebas (dipakai bot). */
export async function findGoalByName(ctx: ServiceContext, query: string) {
  const goals = await listSavingsGoals(ctx);
  return { ...matchGoal(goals, query), all: goals };
}
