/**
 * Sambung akun dashboard ke Telegram belakangan.
 *
 * Akun yang daftar dari halaman Masuk (web) belum punya Telegram. Di Pengaturan, pengguna
 * bikin kode sekali pakai "KST-XXXXXX" (berlaku 30 menit), lalu kirim ke bot Kasku. Bot
 * menyambungkan akun Telegram itu ke akun web yang sama (household & peran tidak berubah).
 */
import { createHash, randomBytes } from "node:crypto";
import { prisma } from "../db";
import { AppError } from "../errors";
import type { ServiceContext } from "../context";
import { writeAudit } from "../audit";
import type { TelegramJoinInfo } from "./family";

export const LINK_TTL_MINUTES = 30;
const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // tanpa 0/O/1/I biar nggak salah ketik
export const LINK_CODE_RE = /^\s*(?:\/(?:start|sambung)\s+)?(KST-?[A-Z0-9]{6})\s*$/i;

function sha(s: string) {
  return createHash("sha256").update(s).digest("hex");
}

export function normalizeLinkCode(code: string) {
  return `KST-${code.trim().toUpperCase().replace(/^KST-?/, "")}`;
}

/** Bikin kode sambung baru untuk pengguna yang sedang login (kode lama yang belum dipakai dibatalkan). */
export async function createTelegramLinkCode(ctx: ServiceContext) {
  if (!ctx.userId) throw new AppError("Masuk dulu ya.", "unauthorized");
  const code = `KST-${[...randomBytes(6)].map((b) => ALPHABET[b % ALPHABET.length]).join("")}`;
  const expiresAt = new Date(Date.now() + LINK_TTL_MINUTES * 60_000);
  await prisma.$transaction([
    prisma.telegramLinkCode.deleteMany({ where: { userId: ctx.userId, usedAt: null } }),
    prisma.telegramLinkCode.create({ data: { userId: ctx.userId, codeHash: sha(code), expiresAt } }),
  ]);
  return { code, expiresAt };
}

/** Tukar kode sambung: akun Telegram ini jadi milik akun dashboard pembuat kode. */
export async function redeemTelegramLinkCode(code: string, tg: TelegramJoinInfo) {
  const row = await prisma.telegramLinkCode.findUnique({
    where: { codeHash: sha(normalizeLinkCode(code)) },
    include: { user: { select: { id: true, name: true, isActive: true } } },
  });
  if (!row || row.usedAt || row.expiresAt < new Date() || !row.user.isActive) {
    throw new AppError("Kode sambung salah, sudah dipakai, atau kedaluwarsa. Bikin kode baru di Pengaturan dashboard ya.", "not_found");
  }
  const member = await prisma.householdMember.findFirst({
    where: { userId: row.userId },
    orderBy: { createdAt: "asc" },
    include: { household: { select: { id: true, name: true, disabledAt: true } } },
  });
  if (!member) throw new AppError("Akun ini belum masuk keluarga mana pun.", "not_found");
  if (member.household.disabledAt) throw new AppError("Akun keluargamu sedang dinonaktifkan admin. Hubungi admin Kasku ya.", "forbidden");
  if (await prisma.telegramIdentity.findUnique({ where: { telegramUserId: tg.telegramUserId } })) {
    throw new AppError("Akun Telegram ini sudah tersambung ke Kasku.", "conflict");
  }
  return prisma.$transaction(async (tx) => {
    // Klaim atomik: kode cuma bisa dipakai sekali walau dikirim bersamaan.
    const { count } = await tx.telegramLinkCode.updateMany({ where: { id: row.id, usedAt: null }, data: { usedAt: new Date() } });
    if (!count) throw new AppError("Kode sambung sudah dipakai.", "conflict");
    const identity = await tx.telegramIdentity.create({
      data: { userId: row.userId, telegramUserId: tg.telegramUserId, chatId: tg.chatId, username: tg.username, firstName: tg.firstName },
    });
    const ctx: ServiceContext = { householdId: member.householdId, userId: row.userId, role: member.role, source: "telegram" };
    await writeAudit(tx, ctx, { entityType: "TelegramIdentity", entityId: identity.id, action: "create", after: { via: "link_code" } });
    return { ctx, userName: row.user.name, householdName: member.household.name };
  });
}
