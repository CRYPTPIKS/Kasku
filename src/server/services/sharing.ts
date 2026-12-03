/**
 * Mode privasi anggota: tertutup (bawaan) atau bersama.
 *
 * - Yang boleh mengganti mode cuma PEMILIK dompet/rekening itu sendiri, kapan saja.
 *   Pemilik keluarga tidak bisa membuka paksa dompet anggota lain (tidak ada fungsi untuk itu).
 * - Menutup berlaku langsung: filter di `server/access.ts` membaca kolom ini di setiap query.
 * - Setiap perubahan dicatat (audit log `MemberVisibility`) dan ditampilkan di Pengaturan.
 */
import type { MemberVisibility } from "@prisma/client";
import { prisma } from "../db";
import { AppError } from "../errors";
import type { ServiceContext } from "../context";
import { buildSharingView, isUnrestricted, NO_SHARING, type SharingView } from "../access";
import { writeAudit } from "../audit";

export const VISIBILITY_LABELS: Record<MemberVisibility, string> = { private: "tertutup", transparent: "bersama" };

/** Urai pilihan mode dari form/bot. Kosong/tidak dikenal = tertutup (paling aman). */
export function parseVisibility(raw: string | null | undefined): MemberVisibility {
  const v = (raw ?? "").trim().toLowerCase();
  return ["transparent", "transparan", "bersama", "terbuka"].includes(v) ? "transparent" : "private";
}

/** Data mode privasi anggota household `ctx` (untuk `canReadAccount`/`maskTransaction`). */
export async function loadSharingView(ctx: ServiceContext): Promise<SharingView> {
  if (isUnrestricted(ctx)) return NO_SHARING;
  const members = await prisma.householdMember.findMany({
    where: { householdId: ctx.householdId },
    select: { userId: true, role: true, visibility: true },
  });
  return buildSharingView(ctx, members);
}

/** Mode privasi akun `ctx` sendiri. */
export async function myVisibility(ctx: ServiceContext) {
  if (!ctx.userId) throw new AppError("Fitur ini butuh akun pengguna.", "forbidden");
  const m = await prisma.householdMember.findFirst({
    where: { householdId: ctx.householdId, userId: ctx.userId },
    select: { visibility: true, visibilityChangedAt: true, createdAt: true },
  });
  if (!m) throw new AppError("Kamu bukan anggota keluarga ini.", "forbidden");
  return { visibility: m.visibility, since: m.visibilityChangedAt ?? m.createdAt };
}

/**
 * Ganti mode privasi rekening pribadi milik `ctx` SENDIRI. Sengaja tidak menerima
 * userId lain: tidak ada jalan untuk membuka dompet orang lain.
 */
export async function setMyVisibility(ctx: ServiceContext, visibility: MemberVisibility) {
  if (!ctx.userId) throw new AppError("Fitur ini butuh akun pengguna.", "forbidden");
  if (visibility !== "private" && visibility !== "transparent") throw new AppError("Mode privasi tidak dikenal.", "validation");
  const m = await prisma.householdMember.findFirst({ where: { householdId: ctx.householdId, userId: ctx.userId } });
  if (!m) throw new AppError("Kamu bukan anggota keluarga ini.", "forbidden");
  if (m.visibility === visibility) return { visibility, changed: false, since: m.visibilityChangedAt ?? m.createdAt };
  const now = new Date();
  await prisma.$transaction(async (tx) => {
    await tx.householdMember.update({ where: { id: m.id }, data: { visibility, visibilityChangedAt: now } });
    await writeAudit(tx, ctx, { entityType: "MemberVisibility", entityId: m.id, action: "update", before: { visibility: m.visibility }, after: { visibility } });
  });
  return { visibility, changed: true, since: now };
}

export interface VisibilityRow {
  userId: string;
  name: string;
  isSelf: boolean;
  visibility: MemberVisibility;
  since: Date;
}

/**
 * Mode privasi semua anggota keluarga (kelihatan semua anggota: ini cuma status mode,
 * bukan angka) + riwayat perubahan terbaru.
 */
export async function familyVisibility(ctx: ServiceContext, historyLimit = 10) {
  const members = await prisma.householdMember.findMany({
    where: { householdId: ctx.householdId },
    orderBy: { createdAt: "asc" },
    select: { id: true, userId: true, visibility: true, visibilityChangedAt: true, createdAt: true, user: { select: { name: true } } },
  });
  const rows: VisibilityRow[] = members.map((m) => ({
    userId: m.userId,
    name: m.user.name,
    isSelf: m.userId === ctx.userId,
    visibility: m.visibility,
    since: m.visibilityChangedAt ?? m.createdAt,
  }));
  const nameOf = new Map(members.map((m) => [m.id, m.user.name]));
  const logs = await prisma.auditLog.findMany({
    where: { householdId: ctx.householdId, entityType: "MemberVisibility" },
    orderBy: { createdAt: "desc" },
    take: historyLimit,
    select: { entityId: true, after: true, createdAt: true },
  });
  const history = logs.map((l) => {
    const after = (l.after ?? {}) as { visibility?: MemberVisibility };
    return { name: nameOf.get(l.entityId) ?? "Mantan anggota", visibility: after.visibility === "transparent" ? ("transparent" as const) : ("private" as const), at: l.createdAt };
  });
  return { members: rows, history };
}
