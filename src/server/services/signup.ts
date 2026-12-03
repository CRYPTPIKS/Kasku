/**
 * Pendaftaran keluarga baru (versi publik/uji coba).
 *
 * - Admin server (`User.isPlatformAdmin`, di instalasi lama = Rafa) membuat kode daftar
 *   `KSD-XXXXXX` lewat /kodedaftar di bot atau skrip `npm run signup:code`.
 * - Orang baru mengirim kode itu ke bot → dapat household BARU sendiri sebagai pemilik
 *   (kategori bawaan + rekening contoh), lalu tautan atur login dashboard.
 * - Atau isi kode di halaman Masuk dashboard (`signupWithCodeWeb`): akun web dulu, Telegram
 *   disambungkan belakangan lewat kode KST- (services/telegram-link.ts).
 * - Beda dengan kode undangan `KSK-` (services/family.ts) yang memasukkan anggota ke
 *   keluarga yang SUDAH ada. Peserta publik tidak pernah masuk household orang lain dan
 *   ID Telegram-nya tidak perlu masuk TELEGRAM_ALLOWED_USER_IDS.
 */
import { createHash, randomBytes } from "node:crypto";
import { prisma, type Tx } from "../db";
import { AppError } from "../errors";
import type { ServiceContext } from "../context";
import { writeAudit } from "../audit";
import { hashPassword, MIN_PASSWORD_LENGTH } from "../auth/password";
import { isRateLimited, recordFailure } from "../auth/rate-limit";
import { ensureSampleAccounts, seedHouseholdDefaults } from "./setup";
import { normalizeLoginEmail, placeholderEmail, type TelegramJoinInfo } from "./family";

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
  /** Tanpa batas waktu: aktif sampai dicabut. Batas jumlah pakai tetap wajib. */
  noExpiry?: boolean;
}

/**
 * Tanggal pengganti untuk kode tanpa batas waktu. Kolom `expiresAt` tetap diisi (bukan
 * null) supaya pengecekan SQL tetap sama dan image lama (rollback) tetap bisa membacanya.
 */
export const NO_EXPIRY_DATE = new Date("9999-12-31T00:00:00.000Z");

/** Buat kode daftar. Dipanggil dari bot (admin) atau skrip (`createdById` null). */
export async function createSignupCode(ctx: ServiceContext | null, input: SignupCodeInput = {}) {
  if (ctx) await requirePlatformAdmin(ctx);
  const label = (input.label ?? "").trim().slice(0, 40) || "Uji coba";
  const maxUses = Math.trunc(input.maxUses ?? 1);
  if (!Number.isFinite(maxUses) || maxUses < 1 || maxUses > SIGNUP_MAX_USES_LIMIT) {
    throw new AppError(`Jumlah keluarga per kode harus 1–${SIGNUP_MAX_USES_LIMIT}.`, "validation");
  }
  const noExpiry = Boolean(input.noExpiry);
  let expiresAt = NO_EXPIRY_DATE;
  if (!noExpiry) {
    const ttlDays = Math.trunc(input.ttlDays ?? SIGNUP_TTL_DAYS_DEFAULT);
    if (!Number.isFinite(ttlDays) || ttlDays < 1 || ttlDays > 90) throw new AppError("Masa berlaku kode harus 1–90 hari.", "validation");
    expiresAt = new Date(Date.now() + ttlDays * 86_400_000);
  }
  const code = newSignupCode();
  const row = await prisma.signupCode.create({
    data: { codeHash: sha(code), label, maxUses, expiresAt, neverExpires: noExpiry, createdById: ctx?.userId ?? null },
  });
  return { id: row.id, code, label, maxUses, expiresAt: noExpiry ? null : row.expiresAt };
}

/**
 * Cabut kode: barisnya DIHAPUS (hilang dari daftar, kodenya otomatis tidak berlaku).
 * Keluarga yang sudah daftar tetap utuh: relasinya jadi null (onDelete SetNull) dan
 * catatan kodenya tetap tersimpan di `Household.signupCodeLabel`.
 */
export async function revokeSignupCode(ctx: ServiceContext | null, id: string) {
  if (ctx) await requirePlatformAdmin(ctx);
  await prisma.$transaction(async (tx) => {
    const code = await tx.signupCode.findUnique({ where: { id }, select: { id: true, label: true } });
    if (!code) throw new AppError("Kode daftar tidak ditemukan atau sudah dicabut.", "not_found");
    // Jaga-jaga untuk keluarga lama yang belum punya salinan catatan kodenya.
    await tx.household.updateMany({ where: { signupCodeId: id, signupCodeLabel: null }, data: { signupCodeLabel: code.label } });
    await tx.signupCode.delete({ where: { id } });
    if (ctx) await writeAudit(tx, ctx, { entityType: "SignupCode", entityId: id, action: "delete", before: { label: code.label } });
  });
}

/** Kode daftar yang belum dicabut (kode lama yang dicabut sebelum versi ini juga disembunyikan). */
export async function listSignupCodes(ctx: ServiceContext) {
  await requirePlatformAdmin(ctx);
  const rows = await prisma.signupCode.findMany({ where: { revokedAt: null }, orderBy: { createdAt: "desc" }, take: 50 });
  const now = new Date();
  return rows.map((r) => ({
    id: r.id,
    label: r.label,
    usedCount: r.usedCount,
    maxUses: r.maxUses,
    expiresAt: r.neverExpires ? null : r.expiresAt,
    active: r.expiresAt > now && r.usedCount < r.maxUses,
  }));
}

// ---------------------------------------------------------------------------
// Daftar keluarga baru (dipanggil bot untuk pengguna Telegram yang belum dikenal)
// ---------------------------------------------------------------------------

/** Kode daftar yang masih bisa dipakai, atau AppError ramah bila tidak berlaku. */
async function findUsableSignupCode(code: string) {
  const found = await prisma.signupCode.findUnique({ where: { codeHash: sha(normalizeSignupCode(code)) } });
  if (!found || found.revokedAt || found.expiresAt < new Date() || found.usedCount >= found.maxUses) {
    throw new AppError("Kode daftar salah, sudah habis, atau kedaluwarsa. Minta kode baru ke admin ya.", "not_found");
  }
  return found;
}

/**
 * Bikin household BARU (kategori bawaan + rekening contoh) dengan satu pemilik.
 * Kuota kode diklaim atomik di transaksi yang sama, jadi tidak bisa terlampaui walau
 * dipakai bersamaan dari bot dan web.
 */
async function createSignupHousehold(
  tx: Tx,
  signupCodeId: string,
  input: { householdName: string; email: string; name: string; passwordHash: string; source: ServiceContext["source"]; via: "telegram" | "web" },
) {
  const claimed = await tx.$executeRaw`
    UPDATE "SignupCode" SET "usedCount" = "usedCount" + 1
    WHERE "id" = ${signupCodeId} AND "revokedAt" IS NULL AND "expiresAt" > now() AND "usedCount" < "maxUses"`;
  if (!claimed) throw new AppError("Kode daftar sudah habis dipakai.", "conflict");
  const code = await tx.signupCode.findUniqueOrThrow({ where: { id: signupCodeId }, select: { label: true } });
  const household = await tx.household.create({ data: { name: input.householdName, signupCodeId, signupCodeLabel: code.label } });
  await seedHouseholdDefaults(tx, household.id);
  await ensureSampleAccounts(tx, household.id);
  const user = await tx.user.create({ data: { email: input.email, name: input.name, passwordHash: input.passwordHash } });
  const member = await tx.householdMember.create({ data: { householdId: household.id, userId: user.id, role: "owner" } });
  const ctx: ServiceContext = { householdId: household.id, userId: user.id, role: "owner", source: input.source };
  await writeAudit(tx, ctx, { entityType: "Household", entityId: household.id, action: "create", after: { via: "signup", from: input.via, signupCodeId, memberId: member.id } });
  return { ctx, user, household };
}

/**
 * Tukar kode daftar dengan keluarga baru lewat bot. Pengguna Telegram jadi pemilik household
 * baru yang kosong (tanpa data keluarga lain). Melempar AppError bila kode tidak berlaku.
 */
export async function redeemSignupCode(code: string, tg: TelegramJoinInfo) {
  const found = await findUsableSignupCode(code);
  if (await prisma.telegramIdentity.findUnique({ where: { telegramUserId: tg.telegramUserId } })) {
    throw new AppError("Akun Telegram ini sudah tersambung ke Kasku.", "conflict");
  }
  // Kata sandi acak yang tidak diketahui siapa pun sampai diatur lewat tautan.
  const passwordHash = await hashPassword(randomBytes(24).toString("base64url"));
  return prisma.$transaction(
    async (tx) => {
      const name = (tg.firstName ?? "Pemilik").slice(0, 60);
      const made = await createSignupHousehold(tx, found.id, {
        householdName: householdNameFor(tg.firstName),
        email: placeholderEmail(tg.telegramUserId),
        name,
        passwordHash,
        source: "telegram",
        via: "telegram",
      });
      await tx.telegramIdentity.create({
        data: { userId: made.user.id, telegramUserId: tg.telegramUserId, chatId: tg.chatId, username: tg.username, firstName: tg.firstName },
      });
      return made;
    },
    { timeout: 30_000 },
  );
}

// ---------------------------------------------------------------------------
// Daftar keluarga baru dari halaman Masuk (web), tanpa harus mulai dari bot
// ---------------------------------------------------------------------------

/** Batas tebak kode dari web: per IP, plus batas global biar tebakan dari banyak IP tetap ketahan. */
export const WEB_SIGNUP_MAX_PER_IP = 5;
export const WEB_SIGNUP_MAX_GLOBAL = 30;
const WEB_SIGNUP_GLOBAL_KEY = "signup-web:*";

export interface WebSignupInput {
  code: string;
  name: string;
  email: string;
  password: string;
  ip?: string | null;
}

/**
 * Daftar keluarga baru dari web pakai kode KSD-. Tetap wajib kode dari admin (tidak ada
 * pendaftaran bebas). Telegram bisa disambungkan belakangan lewat kode KST- di Pengaturan.
 */
export async function signupWithCodeWeb(input: WebSignupInput) {
  const name = input.name.replace(/\s+/g, " ").trim().slice(0, 60);
  if (!name) throw new AppError("Isi nama kamu dulu.", "validation", { name: "Wajib diisi" });
  const email = normalizeLoginEmail(input.email);
  if (input.password.length < MIN_PASSWORD_LENGTH) {
    throw new AppError(`Kata sandi minimal ${MIN_PASSWORD_LENGTH} karakter.`, "validation", { password: "Terlalu pendek" });
  }
  const ipKey = `signup-web:${input.ip || "-"}`;
  if (isRateLimited(ipKey, WEB_SIGNUP_MAX_PER_IP) || isRateLimited(WEB_SIGNUP_GLOBAL_KEY, WEB_SIGNUP_MAX_GLOBAL)) {
    throw new AppError("Terlalu banyak percobaan kode. Coba lagi dalam 15 menit.", "forbidden");
  }
  let found;
  try {
    found = await findUsableSignupCode(input.code);
  } catch (err) {
    recordFailure(ipKey);
    recordFailure(WEB_SIGNUP_GLOBAL_KEY);
    throw err;
  }
  // Cek email setelah kode sah, jadi orang tanpa kode tidak bisa ngecek email siapa yang terdaftar.
  if (await prisma.user.findUnique({ where: { email }, select: { id: true } })) {
    throw new AppError("Email itu sudah dipakai akun lain. Kalau itu kamu, langsung masuk aja.", "conflict", { email: "Sudah dipakai" });
  }
  const passwordHash = await hashPassword(input.password);
  return prisma.$transaction(
    (tx) => createSignupHousehold(tx, found.id, { householdName: householdNameFor(name), email, name, passwordHash, source: "web", via: "web" }),
    { timeout: 30_000 },
  );
}
