/**
 * Anggota keluarga & dompet keluarga.
 *
 * - Pemilik (Rafa) membuat kode undangan; calon anggota (istri) mengirim kode itu
 *   ke bot Telegram yang sama → akun baru langsung masuk household sebagai `member`,
 *   lalu dapat tautan sekali pakai untuk mengatur email & kata sandi dashboard.
 * - Dompet = pos/amplop catatan (Account kind `wallet`), bukan rekening bank:
 *   "Dapur" (bersama, rinci kelihatan semua) dan "Pribadi <nama>" (cuma pemiliknya).
 * - Pasangan saling lihat TOTAL saja (saldo gabungan & pengeluaran bulan ini),
 *   lihat `familySummary`.
 */
import { createHash, randomBytes } from "node:crypto";
import type { HouseholdRole, Prisma } from "@prisma/client";
import { currentMonthRange } from "@/lib/dates";
import { pickWallet, type WalletPart } from "@/lib/parsing/wallet-text";
import { prisma, type Tx } from "../db";
import { AppError, notFound } from "../errors";
import type { ServiceContext } from "../context";
import { canSeeAccount, isOwner, requireOwner } from "../access";
import { writeAudit } from "../audit";
import { hashPassword, MIN_PASSWORD_LENGTH } from "../auth/password";
import { env } from "../env";
import { accountMovements, ensureAccountTypes, listAccounts } from "./accounts";
import { loadLines } from "./reports";
import { createTransaction } from "./transactions";

export const INVITE_TTL_HOURS = 48;
export const SETUP_TTL_HOURS = 24;
const INVITE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // tanpa 0/O/1/I biar nggak salah ketik
export const INVITE_CODE_RE = /^\s*(?:\/(?:start|gabung)\s+)?(KSK-?[A-Z0-9]{6})\s*$/i;
const PLACEHOLDER_EMAIL_DOMAIN = "anggota.kasku";

function sha(s: string) {
  return createHash("sha256").update(s).digest("hex");
}

export function normalizeInviteCode(code: string) {
  const c = code.trim().toUpperCase().replace(/^KSK-?/, "");
  return `KSK-${c}`;
}

function newInviteCode() {
  const bytes = randomBytes(6);
  return `KSK-${[...bytes].map((b) => INVITE_ALPHABET[b % INVITE_ALPHABET.length]).join("")}`;
}

/** Email sementara anggota yang belum mengatur login dashboard. */
export function isPlaceholderEmail(email: string) {
  return email.endsWith(`@${PLACEHOLDER_EMAIL_DOMAIN}`);
}

// ---------------------------------------------------------------------------
// Undangan & anggota (khusus pemilik)
// ---------------------------------------------------------------------------

export async function createInvite(ctx: ServiceContext, input: { label?: string | null } = {}) {
  requireOwner(ctx);
  const label = (input.label ?? "").trim().slice(0, 30) || "Istri";
  const code = newInviteCode();
  const expiresAt = new Date(Date.now() + INVITE_TTL_HOURS * 3600_000);
  const invite = await prisma.$transaction(async (tx) => {
    // Kode lama yang belum dipakai dibatalkan supaya cuma ada satu kode aktif.
    await tx.householdInvite.updateMany({ where: { householdId: ctx.householdId, usedAt: null, expiresAt: { gt: new Date() } }, data: { expiresAt: new Date() } });
    const inv = await tx.householdInvite.create({
      data: { householdId: ctx.householdId, codeHash: sha(code), label, role: "member", createdById: ctx.userId, expiresAt },
    });
    await writeAudit(tx, ctx, { entityType: "HouseholdInvite", entityId: inv.id, action: "create", after: { label, expiresAt } });
    return inv;
  });
  return { code, label, expiresAt: invite.expiresAt };
}

export async function listMembers(ctx: ServiceContext) {
  requireOwner(ctx);
  const members = await prisma.householdMember.findMany({
    where: { householdId: ctx.householdId },
    orderBy: { createdAt: "asc" },
    include: { user: { select: { id: true, name: true, email: true, telegramIdentities: { select: { username: true, firstName: true } } } } },
  });
  return members.map((m) => ({
    userId: m.userId,
    role: m.role,
    name: m.user.name,
    email: isPlaceholderEmail(m.user.email) ? null : m.user.email,
    telegram: m.user.telegramIdentities.map((t) => (t.username ? `@${t.username}` : t.firstName ?? "Telegram")).join(", ") || null,
    isSelf: m.userId === ctx.userId,
  }));
}

export async function activeInvite(ctx: ServiceContext) {
  requireOwner(ctx);
  return prisma.householdInvite.findFirst({
    where: { householdId: ctx.householdId, usedAt: null, expiresAt: { gt: new Date() } },
    orderBy: { createdAt: "desc" },
    select: { label: true, expiresAt: true },
  });
}

/** Keluarkan anggota: akses dashboard & bot dicabut; dompet Dapur tetap ada. */
export async function removeMember(ctx: ServiceContext, userId: string) {
  requireOwner(ctx);
  if (userId === ctx.userId) throw new AppError("Tidak bisa mengeluarkan diri sendiri.");
  const m = await prisma.householdMember.findFirst({ where: { householdId: ctx.householdId, userId } });
  if (!m) throw notFound("Anggota");
  if (m.role === "owner") throw new AppError("Pemilik tidak bisa dikeluarkan.", "forbidden");
  await prisma.$transaction(async (tx) => {
    await tx.householdMember.delete({ where: { id: m.id } });
    await tx.session.deleteMany({ where: { userId } });
    await tx.telegramIdentity.deleteMany({ where: { userId } });
    await tx.user.update({ where: { id: userId }, data: { isActive: false } });
    await tx.account.updateMany({ where: { householdId: ctx.householdId, ownerUserId: userId, walletKind: "personal" }, data: { isArchived: true } });
    await writeAudit(tx, ctx, { entityType: "HouseholdMember", entityId: m.id, action: "delete", before: m });
  });
}

// ---------------------------------------------------------------------------
// Bergabung lewat kode (dipanggil bot untuk pengguna Telegram yang belum dikenal)
// ---------------------------------------------------------------------------

export interface TelegramJoinInfo {
  telegramUserId: bigint;
  chatId: bigint | null;
  username: string | null;
  firstName: string | null;
}

/** Pastikan dompet Dapur (bersama) dan dompet pribadi anggota ada. */
export async function ensureFamilyWallets(tx: Tx, householdId: string, userId: string, label: string) {
  await ensureAccountTypes(householdId, tx);
  const type = await tx.accountType.findUniqueOrThrow({ where: { householdId_kind: { householdId, kind: "wallet" } } });
  const aliasFree = async (alias: string) => !(await tx.account.findFirst({ where: { householdId, aliases: { has: alias } }, select: { id: true } }));
  const nameFree = async (name: string) => !(await tx.account.findFirst({ where: { householdId, name }, select: { id: true } }));

  let dapur = await tx.account.findFirst({ where: { householdId, walletKind: "dapur" } });
  if (!dapur) {
    let name = "Dapur";
    if (!(await nameFree(name))) name = "Dompet Dapur";
    dapur = await tx.account.create({
      data: { householdId, accountTypeId: type.id, name, walletKind: "dapur", shared: true, ownerUserId: null, aliases: (await aliasFree("dapur")) ? ["dapur"] : [], color: "#f59e0b" },
    });
  }
  let personal = await tx.account.findFirst({ where: { householdId, walletKind: "personal", ownerUserId: userId } });
  if (!personal) {
    let name = `Pribadi ${label}`;
    for (let i = 2; !(await nameFree(name)); i++) name = `Pribadi ${label} ${i}`;
    personal = await tx.account.create({
      data: { householdId, accountTypeId: type.id, name, walletKind: "personal", shared: false, ownerUserId: userId, aliases: (await aliasFree("pribadi")) ? ["pribadi"] : [], color: "#ec4899" },
    });
  } else if (personal.isArchived) {
    personal = await tx.account.update({ where: { id: personal.id }, data: { isArchived: false } });
  }
  return { dapur, personal };
}

/**
 * Tukar kode undangan dengan akun anggota. Mengembalikan konteks anggota baru,
 * atau melempar AppError bila kode salah/kedaluwarsa/sudah dipakai.
 */
export async function redeemInvite(code: string, tg: TelegramJoinInfo) {
  const invite = await prisma.householdInvite.findUnique({ where: { codeHash: sha(normalizeInviteCode(code)) } });
  if (!invite || invite.usedAt || invite.expiresAt < new Date()) {
    throw new AppError("Kode undangan salah, sudah dipakai, atau kedaluwarsa. Minta kode baru ke pemilik ya.", "not_found");
  }
  if (await prisma.telegramIdentity.findUnique({ where: { telegramUserId: tg.telegramUserId } })) {
    throw new AppError("Akun Telegram ini sudah tersambung ke Kasku.", "conflict");
  }
  return prisma.$transaction(async (tx) => {
    // Klaim atomik: kode cuma bisa dipakai sekali walau dikirim bersamaan.
    const { count } = await tx.householdInvite.updateMany({ where: { id: invite.id, usedAt: null }, data: { usedAt: new Date() } });
    if (!count) throw new AppError("Kode undangan sudah dipakai.", "conflict");
    const user = await tx.user.create({
      data: {
        email: `tg-${tg.telegramUserId}@${PLACEHOLDER_EMAIL_DOMAIN}`,
        name: (tg.firstName ?? invite.label).slice(0, 60),
        // Kata sandi acak yang tidak diketahui siapa pun sampai diatur lewat tautan.
        passwordHash: await hashPassword(randomBytes(24).toString("base64url")),
      },
    });
    await tx.householdInvite.update({ where: { id: invite.id }, data: { usedById: user.id } });
    const member = await tx.householdMember.create({ data: { householdId: invite.householdId, userId: user.id, role: invite.role } });
    await tx.telegramIdentity.create({
      data: { userId: user.id, telegramUserId: tg.telegramUserId, chatId: tg.chatId, username: tg.username, firstName: tg.firstName },
    });
    const wallets = await ensureFamilyWallets(tx, invite.householdId, user.id, invite.label);
    const ctx: ServiceContext = { householdId: invite.householdId, userId: user.id, role: member.role, source: "telegram" };
    await writeAudit(tx, ctx, { entityType: "HouseholdMember", entityId: member.id, action: "create", after: { label: invite.label, role: member.role } });
    return { ctx, user, label: invite.label, wallets };
  });
}

// ---------------------------------------------------------------------------
// Atur login dashboard (tautan sekali pakai)
// ---------------------------------------------------------------------------

export async function createSetupLink(userId: string) {
  const token = randomBytes(32).toString("base64url");
  await prisma.loginSetupToken.create({ data: { userId, tokenHash: sha(token), expiresAt: new Date(Date.now() + SETUP_TTL_HOURS * 3600_000) } });
  return `${env().APP_URL.replace(/\/$/, "")}/atur-akun?token=${token}`;
}

async function findSetupToken(token: string) {
  const row = await prisma.loginSetupToken.findUnique({ where: { tokenHash: sha(token) }, include: { user: { select: { id: true, name: true, email: true } } } });
  if (!row || row.usedAt || row.expiresAt < new Date()) return null;
  return row;
}

export async function checkSetupToken(token: string) {
  const row = token ? await findSetupToken(token) : null;
  return row ? { name: row.user.name, email: isPlaceholderEmail(row.user.email) ? "" : row.user.email } : null;
}

export async function completeAccountSetup(input: { token: string; email: string; password: string }) {
  const row = input.token ? await findSetupToken(input.token) : null;
  if (!row) throw new AppError("Tautan sudah kedaluwarsa atau sudah dipakai. Kirim /akun ke bot untuk minta tautan baru.", "not_found");
  const email = input.email.trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.endsWith(`@${PLACEHOLDER_EMAIL_DOMAIN}`)) {
    throw new AppError("Email belum valid.", "validation", { email: "Email belum valid" });
  }
  if (input.password.length < MIN_PASSWORD_LENGTH) {
    throw new AppError(`Kata sandi minimal ${MIN_PASSWORD_LENGTH} karakter.`, "validation", { password: "Terlalu pendek" });
  }
  const clash = await prisma.user.findFirst({ where: { email, NOT: { id: row.userId } }, select: { id: true } });
  if (clash) throw new AppError("Email itu sudah dipakai akun lain.", "conflict", { email: "Sudah dipakai" });
  await prisma.$transaction(async (tx) => {
    const { count } = await tx.loginSetupToken.updateMany({ where: { id: row.id, usedAt: null }, data: { usedAt: new Date() } });
    if (!count) throw new AppError("Tautan sudah dipakai.", "conflict");
    await tx.user.update({ where: { id: row.userId }, data: { email, passwordHash: await hashPassword(input.password) } });
    await tx.session.deleteMany({ where: { userId: row.userId } });
    await tx.loginSetupToken.deleteMany({ where: { userId: row.userId, usedAt: null } });
  });
  return { email };
}

// ---------------------------------------------------------------------------
// Dompet: saldo, total pasangan, transfer gajian dipecah
// ---------------------------------------------------------------------------

export interface FamilySummary {
  /** Dompet yang kelihatan (Dapur + dompet pribadi sendiri). */
  wallets: { id: string; name: string; walletKind: "dapur" | "personal"; balance: number; mine: boolean }[];
  /** Total pasangan/anggota lain: saldo gabungan rekening pribadinya & pengeluaran bulan ini. */
  partners: { userId: string; name: string; balance: number; monthExpense: number }[];
}

/** Rekening pribadi milik seorang anggota (tanpa dompet bersama & rekening usaha). */
function privateAccountsOf(m: { userId: string; role: HouseholdRole }): Prisma.AccountWhereInput {
  const owners: Prisma.AccountWhereInput[] = [{ ownerUserId: m.userId }];
  if (m.role === "owner" || m.role === "admin") owners.push({ ownerUserId: null });
  return { shared: false, businessId: null, isArchived: false, OR: owners };
}

export async function familySummary(ctx: ServiceContext, now = new Date()): Promise<FamilySummary> {
  const accounts = await listAccounts(ctx);
  const wallets = accounts
    .filter((a) => a.walletKind)
    .map((a) => ({ id: a.id, name: a.name, walletKind: a.walletKind!, balance: a.balance, mine: a.ownerUserId === ctx.userId }));
  const others = await prisma.householdMember.findMany({
    where: { householdId: ctx.householdId, NOT: { userId: ctx.userId ?? "" } },
    include: { user: { select: { name: true } } },
    orderBy: { createdAt: "asc" },
  });
  if (ctx.userId === null || others.length === 0) return { wallets, partners: [] };
  const month = currentMonthRange(now);
  const partners: FamilySummary["partners"] = [];
  for (const m of others) {
    // Rekening lama tanpa pemilik dihitung milik pemilik household, kecuali yang memang kelihatan rinci olehku.
    const rows = (await prisma.account.findMany({ where: { householdId: ctx.householdId, ...privateAccountsOf(m) } })).filter(
      (a) => !canSeeAccount(ctx, a) || a.ownerUserId === m.userId,
    );
    const ids = rows.map((a) => a.id);
    const movements = ids.length ? await accountMovements(ctx.householdId, ids) : new Map<string, number>();
    const balance = rows.reduce((s, a) => s + Number(a.initialBalance) + (movements.get(a.id) ?? 0), 0);
    const lines = ids.length ? await loadLines(ctx, month.start, month.end, { accountIds: ids }) : [];
    const monthExpense = lines.filter((l) => l.type === "expense").reduce((s, l) => s + l.amount, 0);
    partners.push({ userId: m.userId, name: m.user.name, balance: Math.round(balance), monthExpense: Math.round(monthExpense) });
  }
  return { wallets, partners };
}

/** Dompet milik anggota lain yang bisa jadi tujuan transfer (mis. Pribadi Istri). */
async function partnerWallets(ctx: ServiceContext) {
  return prisma.account.findMany({
    where: { householdId: ctx.householdId, walletKind: "personal", isArchived: false, NOT: { ownerUserId: ctx.userId } },
    orderBy: { createdAt: "asc" },
    select: { id: true, name: true, ownerUserId: true },
  });
}

async function dapurWallet(ctx: ServiceContext) {
  const d = await prisma.account.findFirst({ where: { householdId: ctx.householdId, walletKind: "dapur", isArchived: false }, select: { id: true, name: true } });
  if (!d) throw new AppError("Dompet Dapur belum ada. Undang anggota keluarga dulu dari Pengaturan, nanti Dapur dibuat otomatis.");
  return d;
}

/** Dompet pribadi milik `ctx` (null untuk pemilik yang tidak punya dompet). */
export async function myPersonalWallet(ctx: ServiceContext) {
  if (!ctx.userId) return null;
  return prisma.account.findFirst({
    where: { householdId: ctx.householdId, walletKind: "personal", ownerUserId: ctx.userId, isArchived: false },
    select: { id: true, name: true },
  });
}

export interface WalletLeg {
  toAccountId: string;
  toName: string;
  amount: number;
  description: string;
}

/**
 * Rencana transfer gajian/setoran: dari satu rekening ke Dapur dan/atau dompet
 * pribadi pasangan. `parts` dari `parseWalletText`.
 */
export async function planWalletTransfer(ctx: ServiceContext, parts: WalletPart[]): Promise<WalletLeg[]> {
  const dapur = parts.some((p) => p.target === "dapur") ? await dapurWallet(ctx) : null;
  let partner: { id: string; name: string } | null = null;
  if (parts.some((p) => p.target === "pribadi")) {
    const list = await partnerWallets(ctx);
    if (list.length === 0) throw new AppError("Belum ada dompet pribadi pasangan. Undang dulu dari Pengaturan → Anggota keluarga.");
    partner = list[0]!;
  }
  return parts.map((p) =>
    p.target === "dapur"
      ? { toAccountId: dapur!.id, toName: dapur!.name, amount: p.amount, description: "Uang dapur" }
      : { toAccountId: partner!.id, toName: partner!.name, amount: p.amount, description: `Uang jajan (${partner!.name})` },
  );
}

/** Catat semua bagian sebagai transfer terkonfirmasi (satu transaksi DB). */
export async function commitWalletTransfer(ctx: ServiceContext, fromAccountId: string, legs: WalletLeg[], source: "web" | "telegram_text" = "telegram_text") {
  if (legs.length === 0) throw new AppError("Tidak ada yang ditransfer.");
  const from = (await listAccounts(ctx)).find((a) => a.id === fromAccountId);
  if (!from) throw notFound("Rekening sumber");
  if (legs.some((l) => l.toAccountId === fromAccountId)) throw new AppError("Rekening sumber dan tujuan tidak boleh sama.");
  return prisma.$transaction(async (tx) => {
    const out = [];
    for (const leg of legs) {
      out.push(
        await createTransaction(
          ctx,
          { type: "transfer", status: "confirmed", amount: leg.amount, occurredAt: new Date(), description: leg.description, fromAccountId, toAccountId: leg.toAccountId },
          { source, tx },
        ),
      );
    }
    return out;
  });
}

/** Rekening sumber default: dompet pribadi sendiri (anggota), atau null (pemilik → pilih). */
export async function defaultTransferSource(ctx: ServiceContext) {
  if (isOwner(ctx)) return null;
  return (await myPersonalWallet(ctx))?.id ?? null;
}

/**
 * Dompet untuk pengeluaran anggota yang belum memilih rekening.
 * Mengembalikan null bila pengguna tidak punya dompet (mis. pemilik).
 */
export async function walletAccountFor(ctx: ServiceContext, target: "dapur" | "pribadi") {
  const mine = await myPersonalWallet(ctx);
  if (!mine) return null;
  if (target === "pribadi") return mine.id;
  return (await prisma.account.findFirst({ where: { householdId: ctx.householdId, walletKind: "dapur", isArchived: false }, select: { id: true } }))?.id ?? mine.id;
}

/**
 * Rekening dompet untuk pengeluaran yang belum memilih rekening: kategori Dapur →
 * Dapur, lainnya → dompet pribadi; kata "dapur"/"pribadi" di teks menang.
 * null = pengguna tidak punya dompet (biarkan alur biasa).
 */
export async function walletForExpense(ctx: ServiceContext, text: string, categoryId: string | null) {
  if (!(await myPersonalWallet(ctx))) return null;
  const cat = categoryId
    ? await prisma.category.findFirst({ where: { id: categoryId, householdId: ctx.householdId }, select: { dapur: true, parent: { select: { dapur: true } } } })
    : null;
  const isDapur = cat ? cat.dapur || Boolean(cat.parent?.dapur) : null;
  return walletAccountFor(ctx, pickWallet(text, isDapur));
}
