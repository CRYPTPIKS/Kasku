/**
 * Panel admin server (versi publik): daftar keluarga peserta & kode daftar.
 *
 * Sengaja TIDAK menampilkan angka keuangan, nama rekening, atau isi transaksi keluarga
 * lain. Admin cuma lihat hal operasional: nama keluarga, jumlah anggota, kapan terakhir
 * aktif, dan jumlah catatan (buat tahu peserta masih pakai atau tidak).
 */
import { prisma } from "../db";
import { AppError, notFound } from "../errors";
import type { ServiceContext } from "../context";
import { writeAudit } from "../audit";
import { isPlaceholderEmail } from "./family";
import { requirePlatformAdmin } from "./signup";

export interface AdminHouseholdRow {
  id: string;
  name: string;
  createdAt: Date;
  disabledAt: Date | null;
  isMine: boolean;
  signupLabel: string | null;
  members: { name: string; role: string; telegram: string | null; hasLogin: boolean }[];
  transactionCount: number;
  lastActivityAt: Date | null;
}

export async function listHouseholdsForAdmin(ctx: ServiceContext): Promise<AdminHouseholdRow[]> {
  await requirePlatformAdmin(ctx);
  const [households, counts, last] = await Promise.all([
    prisma.household.findMany({
      orderBy: { createdAt: "asc" },
      select: {
        id: true,
        name: true,
        createdAt: true,
        disabledAt: true,
        signupCodeLabel: true,
        signupCode: { select: { label: true } },
        members: {
          orderBy: { createdAt: "asc" },
          select: { role: true, user: { select: { name: true, email: true, lastLoginAt: true, telegramIdentities: { select: { username: true, firstName: true } } } } },
        },
      },
    }),
    prisma.transaction.groupBy({ by: ["householdId"], where: { deletedAt: null }, _count: { _all: true } }),
    prisma.transaction.groupBy({ by: ["householdId"], _max: { createdAt: true } }),
  ]);
  const countOf = new Map(counts.map((c) => [c.householdId, c._count._all]));
  const lastOf = new Map(last.map((c) => [c.householdId, c._max.createdAt]));
  return households.map((h) => {
    const logins = h.members.map((m) => m.user.lastLoginAt).filter((d): d is Date => Boolean(d));
    const candidates = [lastOf.get(h.id) ?? null, ...logins].filter((d): d is Date => Boolean(d));
    return {
      id: h.id,
      name: h.name,
      createdAt: h.createdAt,
      disabledAt: h.disabledAt,
      isMine: h.id === ctx.householdId,
      signupLabel: h.signupCodeLabel ?? h.signupCode?.label ?? null,
      members: h.members.map((m) => ({
        name: m.user.name,
        role: m.role,
        telegram: m.user.telegramIdentities.map((t) => (t.username ? `@${t.username}` : (t.firstName ?? "Telegram"))).join(", ") || null,
        hasLogin: !isPlaceholderEmail(m.user.email),
      })),
      transactionCount: countOf.get(h.id) ?? 0,
      lastActivityAt: candidates.length ? new Date(Math.max(...candidates.map((d) => d.getTime()))) : null,
    };
  });
}

/** Nonaktifkan/aktifkan lagi keluarga peserta. Data tidak dihapus. */
export async function setHouseholdDisabled(ctx: ServiceContext, householdId: string, disabled: boolean) {
  await requirePlatformAdmin(ctx);
  const h = await prisma.household.findUnique({
    where: { id: householdId },
    select: { id: true, disabledAt: true, members: { select: { user: { select: { isPlatformAdmin: true } } } } },
  });
  if (!h) throw notFound("Keluarga");
  if (disabled && (h.id === ctx.householdId || h.members.some((m) => m.user.isPlatformAdmin))) {
    throw new AppError("Keluarga admin server tidak bisa dinonaktifkan.", "forbidden");
  }
  await prisma.$transaction(async (tx) => {
    await tx.household.update({ where: { id: h.id }, data: { disabledAt: disabled ? new Date() : null } });
    // Audit dicatat di keluarga admin (bukan keluarga peserta) supaya jejaknya ada di admin.
    await writeAudit(tx, ctx, { entityType: "Household", entityId: h.id, action: "update", before: { disabledAt: h.disabledAt }, after: { disabled } });
  });
}
