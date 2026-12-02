/**
 * Pendaftaran keluarga baru (versi publik/uji coba).
 *
 * - Admin server (`User.isPlatformAdmin`, di instalasi lama = Rafa) membuat kode daftar
 *   `KSD-XXXXXX` lewat /kodedaftar di bot atau skrip `npm run signup:code`.
 * - Orang baru mengirim kode itu ke bot → dapat household BARU sendiri sebagai pemilik
 *   (kategori bawaan + rekening contoh), lalu tautan atur login dashboard.
 * - Beda dengan kode undangan `KSK-` (services/family.ts) yang memasukkan anggota ke
 *   keluarga yang SUDAH ada. Peserta publik tidak pernah masuk household orang lain dan
 *   ID Telegram-nya tidak perlu masuk TELEGRAM_ALLOWED_USER_IDS.
 */
import { createHash, randomBytes } from "node:crypto";
import { prisma } from "../db";
import { AppError } from "../errors";
import type { ServiceContext } from "../context";
import { writeAudit } from "../audit";
import { hashPassword } from "../auth/password";
import { ensureSampleAccounts, seedHouseholdDefaults } from "./setup";
import { placeholderEmail, type TelegramJoinInfo } from "./family";

export const SIGNUP_TTL_DAYS_DEFAULT = 14;
export const SIGNUP_MAX_USES_LIMIT = 50;
const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // tanpa 0/O/1/I biar nggak salah ketik
export const SIGNUP_CODE_RE = /^\s*(?:\/(?:start|daftar)\s+)?(KSD-?[A-Z0-9]{6})\s*$/i;

function sha(s: string) {
  return createHash("sha256").update(s).digest("hex");
}

export function normalizeSignupCode(code: string) {
  return `KSD-${code.trim().toUpperCase().replace(/^KSD-?/, "")}`;
}

function newSignupCode() {
  return `KSD-${[...randomBytes(6)].map((b) => ALPHABET[b % ALPHABET.length]).join("")}`;
}

/** Nama keluarga bawaan dari nama depan Telegram. */
export function householdNameFor(firstName: string | null) {
  const n = (firstName ?? "").replace(/\s+/g, " ").trim().slice(0, 40);
  return n ? `Keuangan ${n}` : "Keuangan Keluarga";
}

export async function isPlatformAdmin(ctx: ServiceContext) {
  if (!ctx.userId) return false;
  const u = await prisma.user.findUnique({ where: { id: ctx.userId }, select: { isPlatformAdmin: true, isActive: true } });
  return Boolean(u?.isPlatformAdmin && u.isActive);
}

export async function requirePlatformAdmin(ctx: ServiceContext) {
  if (!(await isPlatformAdmin(ctx))) throw new AppError("Fitur ini khusus admin server.", "forbidden");
}

// ---------------------------------------------------------------------------
// Kode daftar (khusus admin server)
// ---------------------------------------------------------------------------

export interface SignupCodeInput {
  label?: string | null;
  maxUses?: number;
  ttlDays?: number;
}

/** Buat kode daftar. Dipanggil dari bot (admin) atau skrip (`createdById` null). */
export async function createSignupCode(ctx: ServiceContext | null, input: SignupCodeInput = {}) {
  if (ctx) await requirePlatformAdmin(ctx);
  const label = (input.label ?? "").trim().slice(0, 40) || "Uji coba";
  const maxUses = Math.trunc(input.maxUses ?? 1);
  if (!Number.isFinite(maxUses) || maxUses < 1 || maxUses > SIGNUP_MAX_USES_LIMIT) {
    throw new AppError(`Jumlah keluarga per kode harus 1–${SIGNUP_MAX_USES_LIMIT}.`, "validation");
  }
  const ttlDays = Math.trunc(input.ttlDays ?? SIGNUP_TTL_DAYS_DEFAULT);
  if (!Number.isFinite(ttlDays) || ttlDays < 1 || ttlDays > 90) throw new AppError("Masa berlaku kode harus 1–90 hari.", "validation");
  const code = newSignupCode();
  const row = await prisma.signupCode.create({
    data: { codeHash: sha(code), label, maxUses, expiresAt: new Date(Date.now() + ttlDays * 86_400_000), createdById: ctx?.userId ?? null },
  });
  return { id: row.id, code, label, maxUses, expiresAt: row.expiresAt };
}

/** Cabut kode supaya tidak bisa dipakai lagi (keluarga yang sudah daftar tetap jalan). */
export async function revokeSignupCode(ctx: ServiceContext | null, id: string) {
  if (ctx) await requirePlatformAdmin(ctx);
  const { count } = await prisma.signupCode.updateMany({ where: { id, revokedAt: null }, data: { revokedAt: new Date() } });
  if (!count) throw new AppError("Kode daftar tidak ditemukan atau sudah dicabut.", "not_found");
}

export async function listSignupCodes(ctx: ServiceContext) {
  await requirePlatformAdmin(ctx);
  const rows = await prisma.signupCode.findMany({ orderBy: { createdAt: "desc" }, take: 50 });
  const now = new Date();
  return rows.map((r) => ({
    id: r.id,
    label: r.label,
    usedCount: r.usedCount,
    maxUses: r.maxUses,
    expiresAt: r.expiresAt,
    active: !r.revokedAt && r.expiresAt > now && r.usedCount < r.maxUses,
  }));
}

// ---------------------------------------------------------------------------
// Daftar keluarga baru (dipanggil bot untuk pengguna Telegram yang belum dikenal)
// ---------------------------------------------------------------------------

/**
 * Tukar kode daftar dengan keluarga baru. Pengguna Telegram jadi pemilik household
 * baru yang kosong (tanpa data keluarga lain). Melempar AppError bila kode tidak berlaku.
 */
export async function redeemSignupCode(code: string, tg: TelegramJoinInfo) {
  const found = await prisma.signupCode.findUnique({ where: { codeHash: sha(normalizeSignupCode(code)) } });
  if (!found || found.revokedAt || found.expiresAt < new Date() || found.usedCount >= found.maxUses) {
    throw new AppError("Kode daftar salah, sudah habis, atau kedaluwarsa. Minta kode baru ke admin ya.", "not_found");
  }
  if (await prisma.telegramIdentity.findUnique({ where: { telegramUserId: tg.telegramUserId } })) {
    throw new AppError("Akun Telegram ini sudah tersambung ke Kasku.", "conflict");
  }
  const passwordHash = await hashPassword(randomBytes(24).toString("base64url"));
  return prisma.$transaction(
    async (tx) => {
      // Klaim atomik: kuota kode tidak bisa terlampaui walau dipakai bersamaan.
      const claimed = await tx.$executeRaw`
        UPDATE "SignupCode" SET "usedCount" = "usedCount" + 1
        WHERE "id" = ${found.id} AND "revokedAt" IS NULL AND "expiresAt" > now() AND "usedCount" < "maxUses"`;
      if (!claimed) throw new AppError("Kode daftar sudah habis dipakai.", "conflict");
      const household = await tx.household.create({ data: { name: householdNameFor(tg.firstName), signupCodeId: found.id } });
      await seedHouseholdDefaults(tx, household.id);
      await ensureSampleAccounts(tx, household.id);
      const user = await tx.user.create({
        data: {
          email: placeholderEmail(tg.telegramUserId),
          name: (tg.firstName ?? "Pemilik").slice(0, 60),
          // Kata sandi acak yang tidak diketahui siapa pun sampai diatur lewat tautan.
          passwordHash,
        },
      });
      const member = await tx.householdMember.create({ data: { householdId: household.id, userId: user.id, role: "owner" } });
      await tx.telegramIdentity.create({
        data: { userId: user.id, telegramUserId: tg.telegramUserId, chatId: tg.chatId, username: tg.username, firstName: tg.firstName },
      });
      const ctx: ServiceContext = { householdId: household.id, userId: user.id, role: "owner", source: "telegram" };
      await writeAudit(tx, ctx, { entityType: "Household", entityId: household.id, action: "create", after: { via: "signup", signupCodeId: found.id, memberId: member.id } });
      return { ctx, user, household };
    },
    { timeout: 30_000 },
  );
}
