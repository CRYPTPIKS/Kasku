/**
 * Anggota keluarga & dompet keluarga.
 *
 * - Pemilik (Rafa) membuat kode undangan; calon anggota (istri) mengirim kode itu
 *   ke bot Telegram yang sama → akun baru langsung masuk household sebagai `member`,
 *   lalu dapat tautan sekali pakai untuk mengatur email & kata sandi dashboard.
 * - Dompet pribadi = pos/amplop catatan (Account kind `wallet`), bukan rekening bank:
 *   "Pribadi <nama>" (rinciannya cuma kelihatan pemiliknya).
 * - Dapur BUKAN dompet lagi, tapi label pengeluaran bersama tanpa saldo (lihat
 *   services/dapur.ts). Uang dapur dari Rafa cukup ditransfer ke dompet pribadi istri.
 * - Pasangan saling lihat TOTAL saja (saldo gabungan & pengeluaran bulan ini),
 *   lihat `familySummary`.
 */
import { createHash, randomBytes } from "node:crypto";
import type { HouseholdRole, MemberVisibility, Prisma } from "@prisma/client";
import { currentMonthRange } from "@/lib/dates";
import { dapurMention, type WalletPart } from "@/lib/parsing/wallet-text";
import { prisma, type Tx } from "../db";
import { AppError, notFound } from "../errors";
import type { ServiceContext } from "../context";
import { canSeeAccount, isOwner, requireOwner } from "../access";
import { writeAudit } from "../audit";
import { hashPassword, MIN_PASSWORD_LENGTH } from "../auth/password";
import { env } from "../env";
import { accountMovements, ensureAccountTypes, listAccounts, summarizeBalances } from "./accounts";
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

/** Email sementara pengguna dari bot yang belum mengatur login dashboard. */
export function placeholderEmail(telegramUserId: bigint) {
  return `tg-${telegramUserId}@${PLACEHOLDER_EMAIL_DOMAIN}`;
}

/** Email sementara anggota yang belum mengatur login dashboard. */
export function isPlaceholderEmail(email: string) {
  return email.endsWith(`@${PLACEHOLDER_EMAIL_DOMAIN}`);
}

/** Email login dashboard: huruf kecil, format wajar, bukan email sementara bot. */
export function normalizeLoginEmail(raw: string) {
  const email = raw.trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 200 || isPlaceholderEmail(email)) {
    throw new AppError("Email belum valid.", "validation", { email: "Email belum valid" });
  }
  return email;
}

// ---------------------------------------------------------------------------
// Undangan & anggota (khusus pemilik)
// ---------------------------------------------------------------------------

export async function createInvite(ctx: ServiceContext, input: { label?: string | null; visibility?: MemberVisibility } = {}) {
  requireOwner(ctx);
  const label = (input.label ?? "").trim().slice(0, 30) || "Istri";
  // Mode awal anggota baru; bawaan tertutup. Anggota bisa menggantinya sendiri kapan saja.
  const visibility: MemberVisibility = input.visibility === "transparent" ? "transparent" : "private";
  const code = newInviteCode();
  const expiresAt = new Date(Date.now() + INVITE_TTL_HOURS * 3600_000);
  const invite = await prisma.$transaction(async (tx) => {
    // Kode lama yang belum dipakai dibatalkan supaya cuma ada satu kode aktif.
    await tx.householdInvite.updateMany({ where: { householdId: ctx.householdId, usedAt: null, expiresAt: { gt: new Date() } }, data: { expiresAt: new Date() } });
    const inv = await tx.householdInvite.create({
      data: { householdId: ctx.householdId, codeHash: sha(code), label, role: "member", visibility, createdById: ctx.userId, expiresAt },
    });
    await writeAudit(tx, ctx, { entityType: "HouseholdInvite", entityId: inv.id, action: "create", after: { label, expiresAt, visibility } });
    return inv;
  });
  return { code, label, visibility, expiresAt: invite.expiresAt };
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
    visibility: m.visibility,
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
    select: { label: true, expiresAt: true, visibility: true },
  });
}

/** Keluarkan anggota: akses dashboard & bot dicabut; dompet pribadinya diarsipkan. */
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

/** Pastikan dompet pribadi anggota ada (Dapur bukan dompet lagi, jadi tidak dibuat). */
export async function ensureFamilyWallets(tx: Tx, householdId: string, userId: string, label: string) {
  await ensureAccountTypes(householdId, tx);
  const type = await tx.accountType.findUniqueOrThrow({ where: { householdId_kind: { householdId, kind: "wallet" } } });
  const aliasFree = async (alias: string) => !(await tx.account.findFirst({ where: { householdId, aliases: { has: alias } }, select: { id: true } }));
  const nameFree = async (name: string) => !(await tx.account.findFirst({ where: { householdId, name }, select: { id: true } }));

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
  return { personal };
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
        email: placeholderEmail(tg.telegramUserId),
        name: (tg.firstName ?? invite.label).slice(0, 60),
        // Kata sandi acak yang tidak diketahui siapa pun sampai diatur lewat tautan.
        passwordHash: await hashPassword(randomBytes(24).toString("base64url")),
      },
    });
    await tx.householdInvite.update({ where: { id: invite.id }, data: { usedById: user.id } });
    const member = await tx.householdMember.create({ data: { householdId: invite.householdId, userId: user.id, role: invite.role, visibility: invite.visibility } });
    await tx.telegramIdentity.create({
      data: { userId: user.id, telegramUserId: tg.telegramUserId, chatId: tg.chatId, username: tg.username, firstName: tg.firstName },
    });
    const wallets = await ensureFamilyWallets(tx, invite.householdId, user.id, invite.label);
    const ctx: ServiceContext = { householdId: invite.householdId, userId: user.id, role: member.role, source: "telegram" };
    await writeAudit(tx, ctx, { entityType: "HouseholdMember", entityId: member.id, action: "create", after: { label: invite.label, role: member.role } });
    // Mode awal ikut dicatat di riwayat mode privasi (Pengaturan).
    await writeAudit(tx, ctx, { entityType: "MemberVisibility", entityId: member.id, action: "create", after: { visibility: member.visibility } });
    return { ctx, user, label: invite.label, wallets, visibility: member.visibility };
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
  const email = normalizeLoginEmail(input.email);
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
// Dompet pribadi: saldo, total pasangan, transfer gajian/uang dapur
// ---------------------------------------------------------------------------

export interface FamilySummary {
  /** Dompet pribadi sendiri (Dapur bukan dompet, lihat `dapurSummary`). */
  wallets: { id: string; name: string; balance: number; mine: boolean }[];
  /**
   * Total pasangan/anggota lain: saldo gabungan rekening pribadinya & pengeluaran bulan ini.
   * `accounts` (rincian saldo per rekening) cuma diisi kalau anggota itu memilih mode bersama.
   */
  partners: { userId: string; name: string; visibility: MemberVisibility; balance: number; monthExpense: number; accounts: { name: string; balance: number }[] | null }[];
  /**
   * Total saldo satu keluarga = total bersih sendiri + total tiap anggota lain (tanpa rekening
   * usaha & arsip, tiap rekening dihitung sekali). Cuma gabungan angka yang memang sudah
   * kelihatan, jadi aman di mode tertutup. null kalau anggotanya cuma satu (saldo sendiri = total).
   */
  householdTotal: number | null;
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
    .filter((a) => a.walletKind === "personal")
    .map((a) => ({ id: a.id, name: a.name, balance: a.balance, mine: a.ownerUserId === ctx.userId }));
  const others = await prisma.householdMember.findMany({
    where: { householdId: ctx.householdId, NOT: { userId: ctx.userId ?? "" } },
    include: { user: { select: { name: true } } },
    orderBy: { createdAt: "asc" },
  });
  if (ctx.userId === null || others.length === 0) return { wallets, partners: [], householdTotal: null };
  const month = currentMonthRange(now);
  const partners: FamilySummary["partners"] = [];
  for (const m of others) {
    // Rekening lama tanpa pemilik dihitung milik pemilik household, kecuali yang memang kelihatan rinci olehku.
    const rows = (await prisma.account.findMany({ where: { householdId: ctx.householdId, ...privateAccountsOf(m) } })).filter(
      (a) => !canSeeAccount(ctx, a) || a.ownerUserId === m.userId,
    );
    const ids = rows.map((a) => a.id);
    const movements = ids.length ? await accountMovements(ctx.householdId, ids) : new Map<string, number>();
    const balanceOf = (a: (typeof rows)[number]) => Number(a.initialBalance) + (movements.get(a.id) ?? 0);
    const balance = rows.reduce((s, a) => s + balanceOf(a), 0);
    const lines = ids.length ? await loadLines(ctx, month.start, month.end, { accountIds: ids }) : [];
    const monthExpense = lines.filter((l) => l.type === "expense").reduce((s, l) => s + l.amount, 0);
    // Rincian per rekening hanya kalau pemiliknya sendiri memilih mode bersama (dibaca langsung dari DB, jadi menutup berlaku seketika).
    const accounts = m.visibility === "transparent" ? rows.map((a) => ({ name: a.name, balance: Math.round(balanceOf(a)) })) : null;
    partners.push({ userId: m.userId, name: m.user.name, visibility: m.visibility, balance: Math.round(balance), monthExpense: Math.round(monthExpense), accounts });
  }
  // Saldo sendiri: rekening yang kelihatan olehku (termasuk dompet bersama), tanpa usaha. Rekening
  // anggota lain di atas tidak pernah termasuk rekening yang kelihatan olehku, jadi tidak dobel.
  const own = summarizeBalances(accounts).net;
  const householdTotal = Math.round(own + partners.reduce((s, p) => s + p.balance, 0));
  return { wallets, partners, householdTotal };
}

/** Dompet milik anggota lain yang bisa jadi tujuan transfer (mis. Pribadi Istri). */
async function partnerWallets(ctx: ServiceContext) {
  return prisma.account.findMany({
    where: { householdId: ctx.householdId, walletKind: "personal", isArchived: false, NOT: { ownerUserId: ctx.userId } },
    orderBy: { createdAt: "asc" },
    select: { id: true, name: true, ownerUserId: true },
  });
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
 * Rencana transfer gajian/uang dapur ke pasangan: semua bagian masuk dompet
 * pribadi pasangan (Dapur tidak bersaldo), dicatat terpisah biar jelas mana uang
 * dapur dan mana uang jajan. `parts` dari `parseWalletText`.
 */
export async function planWalletTransfer(ctx: ServiceContext, parts: WalletPart[]): Promise<WalletLeg[]> {
  const list = await partnerWallets(ctx);
  if (list.length === 0) throw new AppError("Belum ada dompet pribadi pasangan. Undang dulu dari Pengaturan → Anggota keluarga.");
  const partner = list[0]!;
  return parts.map((p) => ({
    toAccountId: partner.id,
    toName: partner.name,
    amount: p.amount,
    description: p.target === "dapur" ? "Uang dapur" : `Uang jajan (${partner.name})`,
  }));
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
 * Bawaan untuk pengeluaran dari bot/struk:
 * - Rekening: kalau belum dipilih dan pengguna punya dompet pribadi (anggota),
 *   pakai dompet pribadinya. Pemilik tetap memilih rekening sendiri.
 * - Dapur: kata "dapur"/"pribadi" di teks = pilihan manual; selain itu null
 *   (ikut tanda Dapur di kategori, diputuskan service transaksi).
 */
export async function expenseDefaults(ctx: ServiceContext, text: string, fromAccountId: string | null) {
  const dapur = dapurMention(text);
  if (fromAccountId) return { fromAccountId, dapur };
  return { fromAccountId: (await myPersonalWallet(ctx))?.id ?? null, dapur };
}
