/**
 * Sesi login dashboard: daftar sesi akun sendiri (Pengaturan > Keamanan) dan semua
 * akun (panel admin server). Yang ditampilkan cuma nama perangkat & waktu, tanpa token.
 */
import { describeUserAgent } from "@/lib/user-agent";
import { idleCutoff } from "@/lib/session-idle";
import { prisma } from "../db";
import { AppError, notFound } from "../errors";
import type { ServiceContext } from "../context";
import { writeAudit } from "../audit";
import { requirePlatformAdmin } from "./signup";

export interface SessionRow {
  id: string;
  device: string;
  createdAt: Date;
  lastSeenAt: Date;
  isCurrent: boolean;
}

function requireUserId(ctx: ServiceContext) {
  if (!ctx.userId) throw new AppError("Fitur ini butuh akun pengguna.", "forbidden");
  return ctx.userId;
}

/** Sesi aktif akun `ctx` sendiri; sesi yang sedang dipakai ditandai `isCurrent` dan ditaruh paling atas. */
export async function listMySessions(ctx: ServiceContext, currentSessionId: string | null): Promise<SessionRow[]> {
  const userId = requireUserId(ctx);
  const rows = await prisma.session.findMany({ where: { userId, expiresAt: { gt: new Date() }, lastSeenAt: { gt: idleCutoff() } }, orderBy: { lastSeenAt: "desc" }, take: 50 });
  return rows
    .map((s) => ({ id: s.id, device: describeUserAgent(s.userAgent), createdAt: s.createdAt, lastSeenAt: s.lastSeenAt, isCurrent: s.id === currentSessionId }))
    .sort((a, b) => Number(b.isCurrent) - Number(a.isCurrent));
}

/** Keluarkan satu sesi milik akun sendiri (bukan sesi yang sedang dipakai; untuk itu pakai Keluar). */
export async function revokeMySession(ctx: ServiceContext, sessionId: string, currentSessionId: string | null) {
  const userId = requireUserId(ctx);
  if (sessionId === currentSessionId) throw new AppError("Ini sesi yang sedang kamu pakai. Pakai tombol Keluar aja.");
  const { count } = await prisma.session.deleteMany({ where: { id: sessionId, userId } });
  if (!count) throw notFound("Sesi");
}

/** Keluarkan semua sesi akun sendiri KECUALI sesi yang sedang dipakai. */
export async function revokeMyOtherSessions(ctx: ServiceContext, currentSessionId: string | null) {
  const userId = requireUserId(ctx);
  const { count } = await prisma.session.deleteMany({ where: { userId, ...(currentSessionId ? { NOT: { id: currentSessionId } } : {}) } });
  return count;
}

export interface AdminSessionRow extends SessionRow {
  userName: string;
  householdName: string | null;
}

/** Semua sesi aktif di server (khusus admin server). Tanpa IP & token. */
export async function listAllSessionsForAdmin(ctx: ServiceContext, currentSessionId: string | null, limit = 200): Promise<AdminSessionRow[]> {
  await requirePlatformAdmin(ctx);
  const rows = await prisma.session.findMany({
    where: { expiresAt: { gt: new Date() }, lastSeenAt: { gt: idleCutoff() } },
    orderBy: { lastSeenAt: "desc" },
    take: limit,
    select: {
      id: true,
      userAgent: true,
      createdAt: true,
      lastSeenAt: true,
      user: { select: { name: true, memberships: { select: { household: { select: { name: true } } }, orderBy: { createdAt: "asc" }, take: 1 } } },
    },
  });
  return rows.map((s) => ({
    id: s.id,
    device: describeUserAgent(s.userAgent),
    createdAt: s.createdAt,
    lastSeenAt: s.lastSeenAt,
    isCurrent: s.id === currentSessionId,
    userName: s.user.name,
    householdName: s.user.memberships[0]?.household.name ?? null,
  }));
}

/** Admin server mengeluarkan sesi akun mana pun (dicatat di audit keluarga admin). */
export async function adminRevokeSession(ctx: ServiceContext, sessionId: string, currentSessionId: string | null) {
  await requirePlatformAdmin(ctx);
  if (sessionId === currentSessionId) throw new AppError("Ini sesi yang sedang kamu pakai. Pakai tombol Keluar aja.");
  const s = await prisma.session.findUnique({ where: { id: sessionId }, select: { id: true, userId: true, userAgent: true } });
  if (!s) throw notFound("Sesi");
  await prisma.$transaction(async (tx) => {
    await tx.session.delete({ where: { id: s.id } });
    await writeAudit(tx, ctx, { entityType: "Session", entityId: s.id, action: "delete", before: { userId: s.userId, device: describeUserAgent(s.userAgent) } });
  });
}
