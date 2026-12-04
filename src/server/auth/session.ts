import { createHash, randomBytes } from "node:crypto";
import { prisma } from "../db";
import { env } from "../env";
import { isSessionIdle, shouldTouchSession } from "@/lib/session-idle";

export const SESSION_COOKIE = "kasku_session";

export function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export async function createSession(userId: string, meta: { userAgent?: string | null; ipAddress?: string | null }) {
  const token = randomBytes(32).toString("base64url");
  const expiresAt = new Date(Date.now() + env().SESSION_TTL_DAYS * 86400000);
  const user = await prisma.user.findUniqueOrThrow({ where: { id: userId }, select: { twoFactorEnabled: true } });
  await prisma.session.create({
    data: {
      userId,
      tokenHash: hashToken(token),
      expiresAt,
      // Jika 2FA aktif, sesi harus diverifikasi langkah kedua (belum diimplementasikan).
      verified: !user.twoFactorEnabled,
      userAgent: meta.userAgent?.slice(0, 300) ?? null,
      ipAddress: meta.ipAddress?.slice(0, 64) ?? null,
    },
  });
  return { token, expiresAt };
}

export async function validateSessionToken(token: string | undefined | null) {
  if (!token) return null;
  const session = await prisma.session.findUnique({
    where: { tokenHash: hashToken(token) },
    include: {
      user: {
        select: {
          id: true,
          email: true,
          name: true,
          isActive: true,
          twoFactorEnabled: true,
          themePreference: true,
          isPlatformAdmin: true,
          memberships: { select: { householdId: true, role: true, household: { select: { disabledAt: true } } }, orderBy: { createdAt: "asc" }, take: 1 },
        },
      },
    },
  });
  if (!session) return null;
  const now = new Date();
  // Habis kalau lewat masa berlaku, akun nonaktif, atau nganggur > 30 menit (idle timeout).
  if (session.expiresAt < now || !session.user.isActive || isSessionIdle(session.lastSeenAt, now)) {
    await prisma.session.delete({ where: { id: session.id } }).catch(() => undefined);
    return null;
  }
  if (!session.verified) return null;
  // Keluarga yang dinonaktifkan admin server: sesi dianggap tidak ada (data tetap utuh).
  if (session.user.memberships[0]?.household.disabledAt) return null;
  // Aktivitas memperpanjang sesi: lastSeenAt diperbarui paling sering tiap 1 menit.
  if (shouldTouchSession(session.lastSeenAt, now)) {
    await prisma.session.update({ where: { id: session.id }, data: { lastSeenAt: now } }).catch(() => undefined);
    session.lastSeenAt = now;
  }
  return session;
}

export async function revokeSession(token: string) {
  await prisma.session.deleteMany({ where: { tokenHash: hashToken(token) } });
}

export async function revokeAllSessions(userId: string, exceptTokenHash?: string) {
  await prisma.session.deleteMany({
    where: { userId, ...(exceptTokenHash ? { NOT: { tokenHash: exceptTokenHash } } : {}) },
  });
}
