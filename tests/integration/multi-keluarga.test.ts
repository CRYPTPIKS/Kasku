/**
 * Versi publik: banyak keluarga di satu server.
 *
 * - Kode daftar KSD- bikin keluarga BARU sendiri (tanpa whitelist), bukan masuk keluarga lain.
 * - Tes isolasi: keluarga B tidak bisa melihat, mengubah, atau memakai data keluarga A
 *   lewat service, API, bot, maupun notifikasi worker — dan sebaliknya.
 */
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "@/server/db";
import type { ServiceContext } from "@/server/context";
import { createAccount, deleteAccount, getAccount, listAccounts, updateAccount } from "@/server/services/accounts";
import { deleteBudget, listBudgetStatus, setBudget } from "@/server/services/budgets";
import { createBusiness, listBusinesses } from "@/server/services/businesses";
import { deleteCategory, listCategories, updateCategory } from "@/server/services/categories";
import { dapurSummary } from "@/server/services/dapur";
import { getDashboard } from "@/server/services/dashboard";
import { createDebt, deleteDebt, getDebt, listDebts } from "@/server/services/debts";
import { exportTransactionsCsv } from "@/server/services/export";
import { createInvite, familySummary, listMembers } from "@/server/services/family";
import { createAsset, getAssetDetail, getPortfolio, recordInvestmentTransaction } from "@/server/services/investments";
import { netWorth } from "@/server/services/networth";
import { createRecurringRule, deleteRecurringRule, listRecurringRules } from "@/server/services/recurring";
import { periodTotals } from "@/server/services/reports";
import { createSignupCode, listSignupCodes, redeemSignupCode, revokeSignupCode, signupWithCodeWeb, WEB_SIGNUP_MAX_PER_IP } from "@/server/services/signup";
import { createTelegramLinkCode } from "@/server/services/telegram-link";
import { clearFailures } from "@/server/auth/rate-limit";
import { login } from "@/server/auth/login";
import { createTransaction, deleteTransaction, getTransaction, listTransactions, restoreTransaction, updateTransaction, toInput } from "@/server/services/transactions";
import { getReceiptForViewer, ingestReceipt, listReceipts } from "@/server/receipts/service";
import { deliverPendingNotifications, generateReminders } from "@/server/notifications/reminders";
import { weeklySummaryText } from "@/server/notifications/summaries";
import { parseSignupArgs } from "@/server/telegram/signup";
import { familyVisibility, myVisibility, setMyVisibility } from "@/server/services/sharing";
import { listAllSessionsForAdmin, listMySessions, revokeMySession } from "@/server/services/sessions";
import { createSession } from "@/server/auth/session";
import { addSavingsEntry, createSavingsGoal, deleteSavingsEntry, deleteSavingsGoal, getSavingsGoal, listSavingsGoals, updateSavingsGoal } from "@/server/services/savings";
import { currentMonthRange } from "@/lib/dates";
import { resetDb, setupHousehold } from "./helpers";
import { createTestBot } from "./telegram-harness";

let apiCtx: ServiceContext | null = null;
vi.mock("@/server/auth/current", () => ({ getApiContext: async () => apiCtx }));
const txRoute = await import("@/app/api/transactions/route");
const exportTx = await import("@/app/api/export/transaksi/route");
const receiptRoute = await import("@/app/api/receipts/[id]/image/route");

const RAFA_TG = 111111;
const BUDI = { id: 555555, first_name: "Budi", username: "budi" };
const t = createTestBot(RAFA_TG);
let a: Awaited<ReturnType<typeof setupHousehold>>;

beforeEach(async () => {
  await resetDb();
  a = await setupHousehold();
  t.reset();
  apiCtx = null;
});

/** Budi (orang asing, tidak di whitelist) daftar lewat bot pakai kode KSD-. */
async function budiSignsUp() {
  const code = await createSignupCode(a.ctx, { label: "Uji coba" });
  await t.send(code.code, BUDI);
  const identity = await prisma.telegramIdentity.findUniqueOrThrow({ where: { telegramUserId: BigInt(BUDI.id) } });
  const member = await prisma.householdMember.findFirstOrThrow({ where: { userId: identity.userId } });
  const ctx: ServiceContext = { householdId: member.householdId, userId: identity.userId, role: member.role, source: "web" };
  return { ctx, userId: identity.userId };
}

/** Data rahasia keluarga A di semua fitur. */
async function seedFamilyA() {
  const now = new Date();
  const rahasia = await createAccount(a.ctx, { name: "Tabungan Rahasia A", kind: "bank", initialBalance: 77_000_000 });
  const tx = await createTransaction(a.ctx, { type: "expense", amount: 123_000, occurredAt: now, fromAccountId: a.bca.id, categoryId: a.food.id, description: "makan rahasia A" });
  await createTransaction(a.ctx, { type: "income", amount: 9_000_000, occurredAt: now, toAccountId: a.bca.id, categoryId: a.salary.id, description: "gaji rahasia A" });
  await createTransaction(a.ctx, { type: "expense", amount: 55_000, occurredAt: now, fromAccountId: a.cash.id, categoryId: a.groceries.id, description: "sayur dapur A" });
  await setBudget(a.ctx, { categoryId: a.food.id, amount: 500_000 });
  const budget = await prisma.budget.findFirstOrThrow({ where: { householdId: a.household.id } });
  const debt = await createDebt(a.ctx, { direction: "payable", counterparty: "Pak Rahasia", principalAmount: 2_000_000, startDate: now });
  const asset = await createAsset(a.ctx, { assetClass: "mutual_fund", name: "Reksa Rahasia", valuationMode: "value" });
  await recordInvestmentTransaction(a.ctx, asset.id, { kind: "buy", occurredAt: now, totalAmount: 1_000_000 });
  const rule = await createRecurringRule(a.ctx, {
    name: "Kos Rahasia", type: "expense", amount: 1_500_000, categoryId: a.food.id, fromAccountId: a.bca.id, frequency: "monthly", day: 5, startDate: "2026-12-01",
  });
  await createBusiness(a.ctx, { name: "Usaha Rahasia" });
  const { receipt } = await ingestReceipt(a.ctx, { data: Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from("struk-A")]), mimeType: "image/jpeg" });
  // Target tabungan bersama: kelihatan semua anggota keluarga A, tapi TIDAK ke keluarga lain.
  const goal = await createSavingsGoal(a.ctx, { name: "Liburan Rahasia", targetAmount: 30_000_000, shared: true });
  const { entry: goalEntry } = await addSavingsEntry(a.ctx, goal.id, { kind: "deposit", amount: 4_400_000 });
  return { rahasia, tx, budget, debt, asset, rule, receipt, goal, goalEntry };
}

describe("daftar keluarga baru pakai kode KSD-", () => {
  it("orang asing kirim kode → keluarga BARU sebagai pemilik, tidak masuk keluarga Rafa", async () => {
    const b = await budiSignsUp();
    expect(b.ctx.householdId).not.toBe(a.household.id);
    expect(b.ctx.role).toBe("owner");
    expect(t.lastText()).toContain("Selamat datang di Kasku");
    expect(t.lastText()).toContain("Keuangan Budi");
    expect(t.lastText()).toContain("/atur-akun?token=");
    // Keluarga Rafa tetap cuma Rafa.
    expect((await listMembers(a.ctx)).map((m) => m.isSelf)).toEqual([true]);
    // Keluarga baru dapat kategori & rekening contoh sendiri.
    expect((await listCategories(b.ctx)).length).toBeGreaterThan(5);
    expect((await listAccounts(b.ctx)).length).toBeGreaterThan(0);
    const household = await prisma.household.findUniqueOrThrow({ where: { id: b.ctx.householdId } });
    expect(household.signupCodeId).not.toBeNull();
  });

  it("peserta langsung bisa mencatat lewat bot, masuk ke keluarganya sendiri", async () => {
    const b = await budiSignsUp();
    await t.send("makan siang 20rb", BUDI);
    const tx = await prisma.transaction.findFirstOrThrow({ where: { amount: 20_000 } });
    expect(tx.householdId).toBe(b.ctx.householdId);
    expect(await prisma.transaction.count({ where: { householdId: a.household.id } })).toBe(0);
  });

  it("kuota kode, kode salah, kode dicabut, kode kedaluwarsa", async () => {
    const code = await createSignupCode(a.ctx, { maxUses: 1 });
    await t.send("KSD-AAAAAA", BUDI);
    expect(t.lastText()).toContain("Kode daftar salah");
    await t.send(code.code, BUDI);
    await expect(redeemSignupCode(code.code, { telegramUserId: 777n, chatId: null, username: null, firstName: null })).rejects.toThrow(/habis|salah/);

    const revoked = await createSignupCode(a.ctx);
    await revokeSignupCode(a.ctx, revoked.id);
    await expect(redeemSignupCode(revoked.code, { telegramUserId: 778n, chatId: null, username: null, firstName: null })).rejects.toThrow(/salah/);

    const expired = await createSignupCode(a.ctx);
    await prisma.signupCode.update({ where: { id: expired.id }, data: { expiresAt: new Date(Date.now() - 1000) } });
    await expect(redeemSignupCode(expired.code, { telegramUserId: 779n, chatId: null, username: null, firstName: null })).rejects.toThrow(/kedaluwarsa/);

    // Satu kode untuk beberapa keluarga: masing-masing dapat household sendiri.
    const multi = await createSignupCode(a.ctx, { maxUses: 2 });
    const x = await redeemSignupCode(multi.code, { telegramUserId: 801n, chatId: null, username: null, firstName: "X" });
    const y = await redeemSignupCode(`/daftar ${multi.code.toLowerCase()}`.replace("/daftar ", ""), { telegramUserId: 802n, chatId: null, username: null, firstName: "Y" });
    expect(x.household.id).not.toBe(y.household.id);
    await expect(redeemSignupCode(multi.code, { telegramUserId: 803n, chatId: null, username: null, firstName: null })).rejects.toThrow(/habis/);
    expect((await listSignupCodes(a.ctx)).find((c) => c.id === multi.id)).toMatchObject({ usedCount: 2, active: false });
  });

  it("akun Telegram yang sudah tersambung tidak bisa daftar lagi", async () => {
    await t.send("/saldo"); // Rafa tertaut lewat whitelist
    const code = await createSignupCode(a.ctx);
    await expect(redeemSignupCode(code.code, { telegramUserId: BigInt(RAFA_TG), chatId: null, username: null, firstName: null })).rejects.toThrow(/sudah tersambung/);
  });

  it("cuma admin server yang bisa bikin kode; /kodedaftar lewat bot", async () => {
    const b = await budiSignsUp();
    await expect(createSignupCode(b.ctx)).rejects.toThrow("khusus admin server");
    await t.send("/kodedaftar", BUDI);
    expect(t.lastText()).toContain("khusus admin server");
    await t.send("/kodedaftar 3 Teman kantor");
    expect(t.lastText()).toMatch(/KSD-[A-Z0-9]{6}/);
    expect(t.lastText()).toContain("Teman kantor");
    expect(t.lastText()).toContain("Bisa dipakai 3 keluarga");
  });

  it("pemilik pertama otomatis admin server; peserta tidak", async () => {
    const b = await budiSignsUp();
    expect((await prisma.user.findUniqueOrThrow({ where: { id: a.user.id } })).isPlatformAdmin).toBe(true);
    expect((await prisma.user.findUniqueOrThrow({ where: { id: b.userId } })).isPlatformAdmin).toBe(false);
  });

  it("ID baru di whitelist tetap nyambung ke Rafa, bukan ke keluarga peserta yang lebih baru", async () => {
    await budiSignsUp();
    const bot2 = createTestBot(999001);
    await bot2.send("/saldo");
    const identity = await prisma.telegramIdentity.findUniqueOrThrow({ where: { telegramUserId: 999001n } });
    expect(identity.userId).toBe(a.user.id);
  });

  it("peserta bisa undang pasangannya sendiri (KSK-) → masuk keluarga peserta, bukan Rafa", async () => {
    const b = await budiSignsUp();
    const inv = await createInvite(b.ctx, { label: "Istri" });
    await t.send(inv.code, { id: 555556, first_name: "Ani" });
    const ani = await prisma.telegramIdentity.findUniqueOrThrow({ where: { telegramUserId: 555556n } });
    const m = await prisma.householdMember.findFirstOrThrow({ where: { userId: ani.userId } });
    expect(m.householdId).toBe(b.ctx.householdId);
    expect((await listMembers(a.ctx))).toHaveLength(1);
  });

  it("orang asing tanpa kode tetap diabaikan; /start memberi tahu soal kode", async () => {
    await t.send("halo", BUDI);
    expect(t.messages()).toHaveLength(0);
    await t.send("/start", BUDI);
    expect(t.lastText()).toContain("KSD-");
    expect(await prisma.telegramIdentity.count({ where: { telegramUserId: BigInt(BUDI.id) } })).toBe(0);
  });

  it("argumen /kodedaftar", () => {
    expect(parseSignupArgs("")).toEqual({ maxUses: 1, label: null, noExpiry: false });
    expect(parseSignupArgs("5 Teman kantor")).toEqual({ maxUses: 5, label: "Teman kantor", noExpiry: false });
    expect(parseSignupArgs("Uji coba")).toEqual({ maxUses: 1, label: "Uji coba", noExpiry: false });
    expect(parseSignupArgs("5 selamanya Teman kantor")).toEqual({ maxUses: 5, label: "Teman kantor", noExpiry: true });
    expect(parseSignupArgs("tanpabatas")).toEqual({ maxUses: 1, label: null, noExpiry: true });
  });
});

let ipSeq = 0;
/** IP unik per percobaan biar batas tebak per-IP tidak saling ganggu antar tes. */
const freshIp = () => `10.9.0.${++ipSeq}`;

/** Citra daftar dari halaman Masuk (web) pakai kode KSD-, tanpa Telegram. */
async function citraSignsUpWeb(ip = freshIp()) {
  const code = await createSignupCode(a.ctx, { label: "Web" });
  const made = await signupWithCodeWeb({ code: code.code, name: "Citra", email: "citra@contoh.id", password: "rahasia-citra-123", ip });
  return { ...made, code };
}

describe("daftar keluarga baru dari halaman Masuk (web)", () => {
  beforeEach(() => clearFailures("signup-web:*"));

  it("kode sah → keluarga BARU sendiri sebagai pemilik, langsung bisa login web", async () => {
    const c = await citraSignsUpWeb();
    expect(c.ctx.householdId).not.toBe(a.household.id);
    expect(c.ctx.role).toBe("owner");
    expect(c.household.name).toBe("Keuangan Citra");
    expect(c.household.signupCodeId).toBe(c.code.id);
    expect((await listCategories(c.ctx)).length).toBeGreaterThan(5);
    expect(await prisma.telegramIdentity.count({ where: { userId: c.user.id } })).toBe(0);
    expect((await listMembers(a.ctx))).toHaveLength(1);
    const session = await login({ email: "CITRA@contoh.id", password: "rahasia-citra-123", ip: freshIp() });
    expect(session.token).toBeTruthy();
    expect((await prisma.user.findUniqueOrThrow({ where: { id: c.user.id } })).isPlatformAdmin).toBe(false);
  });

  it("keluarga dari web tidak melihat data keluarga A", async () => {
    const s = await seedFamilyA();
    const c = await citraSignsUpWeb();
    expect((await listAccounts(c.ctx)).map((x) => x.name)).not.toContain(s.rahasia.name);
    expect((await listTransactions(c.ctx, {})).items).toHaveLength(0);
    await expect(getTransaction(c.ctx, s.tx.id)).rejects.toThrow();
  });

  it("kode salah/habis ditolak dan tidak bikin apa pun; email bentrok baru dicek setelah kode sah", async () => {
    const households = await prisma.household.count();
    await expect(signupWithCodeWeb({ code: "KSD-AAAAAA", name: "X", email: "x@contoh.id", password: "rahasia-xxx-123", ip: freshIp() })).rejects.toThrow("Kode daftar salah");
    const c = await citraSignsUpWeb();
    // Kode sekali pakai sudah habis.
    await expect(signupWithCodeWeb({ code: c.code.code, name: "Y", email: "y@contoh.id", password: "rahasia-yyy-123", ip: freshIp() })).rejects.toThrow(/salah|habis/);
    // Orang tanpa kode sah tidak bisa ngecek email terdaftar.
    await expect(signupWithCodeWeb({ code: "KSD-BBBBBB", name: "Z", email: "citra@contoh.id", password: "rahasia-zzz-123", ip: freshIp() })).rejects.toThrow("Kode daftar salah");
    const other = await createSignupCode(a.ctx);
    await expect(signupWithCodeWeb({ code: other.code, name: "Z", email: "citra@contoh.id", password: "rahasia-zzz-123", ip: freshIp() })).rejects.toThrow("sudah dipakai");
    expect((await listSignupCodes(a.ctx)).find((x) => x.id === other.id)).toMatchObject({ usedCount: 0, active: true });
    expect(await prisma.household.count()).toBe(households + 1);
  });

  it("validasi isian: nama, email, kata sandi", async () => {
    const code = await createSignupCode(a.ctx);
    const base = { code: code.code, name: "Dodi", email: "dodi@contoh.id", password: "rahasia-dodi-123", ip: freshIp() };
    await expect(signupWithCodeWeb({ ...base, name: "  " })).rejects.toThrow("Isi nama");
    await expect(signupWithCodeWeb({ ...base, email: "tg-1@anggota.kasku" })).rejects.toThrow("Email belum valid");
    await expect(signupWithCodeWeb({ ...base, password: "pendek" })).rejects.toThrow("minimal");
  });

  it("tebak kode dibatasi per IP, kode sah pun ditolak saat terkunci", async () => {
    const ip = freshIp();
    for (let i = 0; i < WEB_SIGNUP_MAX_PER_IP; i++) {
      await expect(signupWithCodeWeb({ code: `KSD-AAAAA${i + 2}`, name: "T", email: "t@contoh.id", password: "rahasia-ttt-123", ip })).rejects.toThrow("Kode daftar salah");
    }
    const code = await createSignupCode(a.ctx);
    await expect(signupWithCodeWeb({ code: code.code, name: "T", email: "t@contoh.id", password: "rahasia-ttt-123", ip })).rejects.toThrow("Terlalu banyak percobaan");
    // IP lain tidak ikut terkunci.
    await expect(signupWithCodeWeb({ code: code.code, name: "T", email: "t@contoh.id", password: "rahasia-ttt-123", ip: freshIp() })).resolves.toBeTruthy();
  });

  it("tebakan dari banyak IP kena batas global", async () => {
    for (let i = 0; i < 30; i++) {
      await signupWithCodeWeb({ code: "KSD-CCCCCC", name: "T", email: "t@contoh.id", password: "rahasia-ttt-123", ip: freshIp() }).catch(() => undefined);
    }
    await expect(signupWithCodeWeb({ code: "KSD-CCCCCC", name: "T", email: "t@contoh.id", password: "rahasia-ttt-123", ip: freshIp() })).rejects.toThrow("Terlalu banyak percobaan");
  });

  it("Telegram disambung belakangan pakai kode KST- → masuk keluarga yang sama, bukan Rafa", async () => {
    const c = await citraSignsUpWeb();
    const link = await createTelegramLinkCode(c.ctx);
    expect(link.code).toMatch(/^KST-[A-Z0-9]{6}$/);
    const CITRA_TG = { id: 666666, first_name: "Citra" };
    await t.send(`/start ${link.code}`, CITRA_TG);
    expect(t.lastText()).toContain("sudah tersambung ke akun <b>Citra</b>");
    const identity = await prisma.telegramIdentity.findUniqueOrThrow({ where: { telegramUserId: BigInt(CITRA_TG.id) } });
    expect(identity.userId).toBe(c.user.id);
    await t.send("makan siang 30rb", CITRA_TG);
    const tx = await prisma.transaction.findFirstOrThrow({ where: { amount: 30_000 } });
    expect(tx.householdId).toBe(c.ctx.householdId);
    expect(await prisma.transaction.count({ where: { householdId: a.household.id } })).toBe(0);
    // Kode sekali pakai: orang lain tidak bisa pakai lagi.
    await t.send(link.code, { id: 666667, first_name: "Asing" });
    expect(t.lastText()).toContain("Kode sambung salah");
    expect(await prisma.telegramIdentity.count({ where: { telegramUserId: 666667n } })).toBe(0);
  });

  it("kode sambung kedaluwarsa atau keluarga dinonaktifkan ditolak; kode baru membatalkan yang lama", async () => {
    const c = await citraSignsUpWeb();
    const old = await createTelegramLinkCode(c.ctx);
    const fresh = await createTelegramLinkCode(c.ctx);
    await t.send(old.code, { id: 666668, first_name: "Citra" });
    expect(t.lastText()).toContain("Kode sambung salah");
    await prisma.telegramLinkCode.updateMany({ where: { userId: c.user.id, usedAt: null }, data: { expiresAt: new Date(Date.now() - 1000) } });
    await t.send(fresh.code, { id: 666669, first_name: "Citra" });
    expect(t.lastText()).toContain("kedaluwarsa");
    const again = await createTelegramLinkCode(c.ctx);
    await prisma.household.update({ where: { id: c.ctx.householdId }, data: { disabledAt: new Date() } });
    await t.send(again.code, { id: 666670, first_name: "Citra" });
    expect(t.lastText()).toContain("dinonaktifkan");
    expect(await prisma.telegramIdentity.count({ where: { userId: c.user.id } })).toBe(0);
  });

  it("Telegram yang sudah tersambung tidak bisa diambil alih pakai kode sambung", async () => {
    await t.send("/saldo"); // Rafa tertaut lewat whitelist
    const c = await citraSignsUpWeb();
    const link = await createTelegramLinkCode(c.ctx);
    await t.send(link.code);
    expect(t.lastText()).toContain("sudah tersambung");
    const rafa = await prisma.telegramIdentity.findUniqueOrThrow({ where: { telegramUserId: BigInt(RAFA_TG) } });
    expect(rafa.userId).toBe(a.user.id);
    expect(await prisma.telegramLinkCode.count({ where: { userId: c.user.id, usedAt: { not: null } } })).toBe(0);
  });
});

describe("isolasi data antar keluarga", () => {
  it("mode bersama cuma berlaku di dalam keluarganya sendiri, sesi & kode daftar tetap terpisah", async () => {
    const b = await budiSignsUp();
    const [accB] = await listAccounts(b.ctx);
    await createTransaction(b.ctx, { type: "expense", amount: 31_000, occurredAt: new Date(), fromAccountId: accB!.id, description: "belanja Budi" });
    await createTransaction(a.ctx, { type: "expense", amount: 41_000, occurredAt: new Date(), fromAccountId: a.bca.id, description: "belanja Rafa" });
    // Dua-duanya buka dompet: tetap tidak boleh nyebrang keluarga.
    await setMyVisibility(a.ctx, "transparent");
    await setMyVisibility(b.ctx, "transparent");
    const seenByB = (await listTransactions(b.ctx, { pageSize: 100 })).items.map((x) => x.description);
    const seenByA = (await listTransactions(a.ctx, { pageSize: 100 })).items.map((x) => x.description);
    expect(seenByB).not.toContain("belanja Rafa");
    expect(seenByA).not.toContain("belanja Budi");
    expect(await exportTransactionsCsv(b.ctx, {})).not.toContain("belanja Rafa");
    expect((await familySummary(b.ctx)).partners).toEqual([]);
    expect((await familySummary(b.ctx)).householdTotal).toBeNull();
    expect((await familyVisibility(b.ctx)).members.map((m) => m.name)).toEqual(["Budi"]);
    // Ganti mode keluarga B tidak menyentuh anggota keluarga A.
    await setMyVisibility(b.ctx, "private");
    expect((await myVisibility(a.ctx)).visibility).toBe("transparent");
    // Sesi: peserta tidak bisa melihat/mengeluarkan sesi keluarga lain.
    await createSession(a.user.id, {});
    const rafaSession = await prisma.session.findFirstOrThrow({ where: { userId: a.user.id } });
    await expect(revokeMySession(b.ctx, rafaSession.id, null)).rejects.toThrow(/tidak ditemukan/);
    await expect(listAllSessionsForAdmin(b.ctx, null)).rejects.toThrow("khusus admin server");
    expect((await listMySessions(b.ctx, null)).map((s) => s.id)).not.toContain(rafaSession.id);
    // Kode daftar cuma urusan admin server.
    await expect(revokeSignupCode(b.ctx, "apa-saja")).rejects.toThrow("khusus admin server");
  });

  it("daftar & ringkasan keluarga B tidak memuat apa pun dari keluarga A", async () => {
    const s = await seedFamilyA();
    const b = await budiSignsUp();
    const aAccountIds = new Set((await prisma.account.findMany({ where: { householdId: a.household.id }, select: { id: true } })).map((x) => x.id));

    const txs = await listTransactions(b.ctx);
    expect(txs.items).toHaveLength(0);
    expect((await listAccounts(b.ctx)).some((x) => aAccountIds.has(x.id) || x.name.includes("Rahasia"))).toBe(false);
    expect((await listCategories(b.ctx)).every((c) => c.householdId === b.ctx.householdId)).toBe(true);
    expect((await listBudgetStatus(b.ctx)).items).toHaveLength(0);
    expect(await listDebts(b.ctx)).toHaveLength(0);
    expect((await getPortfolio(b.ctx)).items).toHaveLength(0);
    expect(await listRecurringRules(b.ctx)).toHaveLength(0);
    expect(await listBusinesses(b.ctx)).toHaveLength(0);
    expect(await listReceipts(b.ctx)).toHaveLength(0);
    expect((await dapurSummary(b.ctx)).spent).toBe(0);
    expect((await familySummary(b.ctx)).partners).toHaveLength(0);
    expect((await listMembers(b.ctx)).map((m) => m.userId)).toEqual([b.userId]);
    expect(await listSavingsGoals(b.ctx, { includeArchived: true })).toHaveLength(0);

    const month = currentMonthRange();
    const totals = await periodTotals(b.ctx, month.start, month.end);
    expect(totals).toMatchObject({ income: 0, expense: 0 });
    const nw = await netWorth(b.ctx);
    expect(JSON.stringify(nw)).not.toContain("Rahasia");
    const dash = await getDashboard(b.ctx);
    expect(JSON.stringify(dash)).not.toMatch(/Rahasia|rahasia A|77000000|123000|4400000/);

    const csv = await exportTransactionsCsv(b.ctx, {});
    expect(csv).not.toContain("rahasia");
    const summary = await weeklySummaryText({ ...b.ctx, source: "system" });
    expect(summary ?? "").not.toMatch(/rahasia|123\.000/i);

    // Keluarga A tetap utuh.
    expect((await listTransactions(a.ctx)).items.map((x) => x.id)).toContain(s.tx.id);
  });

  it("keluarga B tidak bisa membuka, mengubah, atau menghapus data A lewat ID", async () => {
    const s = await seedFamilyA();
    const b = await budiSignsUp();
    const nope = /tidak ditemukan|khusus|tidak valid|tidak bisa/i;

    await expect(getTransaction(b.ctx, s.tx.id)).rejects.toThrow(nope);
    await expect(updateTransaction(b.ctx, s.tx.id, toInput(s.tx, { amount: 1 }))).rejects.toThrow(nope);
    await expect(deleteTransaction(b.ctx, s.tx.id)).rejects.toThrow(nope);
    await expect(restoreTransaction(b.ctx, s.tx.id)).rejects.toThrow(nope);
    await expect(getAccount(b.ctx, s.rahasia.id)).rejects.toThrow(nope);
    await expect(updateAccount(b.ctx, s.rahasia.id, { name: "Dibajak", kind: "bank" })).rejects.toThrow(nope);
    await expect(deleteAccount(b.ctx, s.rahasia.id)).rejects.toThrow(nope);
    await expect(updateCategory(b.ctx, a.food.id, { name: "Dibajak", kind: "expense" })).rejects.toThrow(nope);
    await expect(deleteCategory(b.ctx, a.food.id)).rejects.toThrow(nope);
    await expect(deleteBudget(b.ctx, s.budget.id)).rejects.toThrow(nope);
    await expect(getDebt(b.ctx, s.debt.id)).rejects.toThrow(nope);
    await expect(deleteDebt(b.ctx, s.debt.id)).rejects.toThrow(nope);
    await expect(getAssetDetail(b.ctx, s.asset.id)).rejects.toThrow(nope);
    await expect(recordInvestmentTransaction(b.ctx, s.asset.id, { kind: "buy", occurredAt: new Date(), totalAmount: 1 })).rejects.toThrow(nope);
    await expect(deleteRecurringRule(b.ctx, s.rule.id)).rejects.toThrow(nope);
    await expect(getReceiptForViewer(b.ctx, s.receipt.id)).rejects.toThrow(nope);
    await expect(getSavingsGoal(b.ctx, s.goal.id)).rejects.toThrow(nope);
    await expect(addSavingsEntry(b.ctx, s.goal.id, { kind: "withdraw", amount: 1 })).rejects.toThrow(nope);
    await expect(updateSavingsGoal(b.ctx, s.goal.id, { name: "Dibajak", targetAmount: 1 })).rejects.toThrow(nope);
    await expect(deleteSavingsEntry(b.ctx, s.goalEntry.id)).rejects.toThrow(nope);
    await expect(deleteSavingsGoal(b.ctx, s.goal.id)).rejects.toThrow(nope);

    // Semua data A masih sama.
    const tx = await getTransaction(a.ctx, s.tx.id);
    expect(Number(tx.amount)).toBe(123_000);
    expect(tx.deletedAt).toBeNull();
    expect((await getAccount(a.ctx, s.rahasia.id)).name).toBe("Tabungan Rahasia A");
    expect((await listCategories(a.ctx)).find((c) => c.id === a.food.id)?.name).toBe("Makan & Minum");
    expect(await prisma.budget.count({ where: { id: s.budget.id } })).toBe(1);
    expect(await prisma.debt.count({ where: { id: s.debt.id } })).toBe(1);
    expect(await prisma.recurringRule.count({ where: { id: s.rule.id } })).toBe(1);
    const goal = await getSavingsGoal(a.ctx, s.goal.id);
    expect(goal.goal).toMatchObject({ name: "Liburan Rahasia", saved: 4_400_000 });
  });

  it("keluarga B tidak bisa mencatat transaksi memakai rekening/kategori A", async () => {
    const s = await seedFamilyA();
    const b = await budiSignsUp();
    const before = (await getAccount(a.ctx, s.rahasia.id)).balance;
    const bCash = (await listAccounts(b.ctx))[0]!;
    await expect(createTransaction(b.ctx, { type: "expense", amount: 1_000, occurredAt: new Date(), fromAccountId: s.rahasia.id })).rejects.toThrow();
    await expect(createTransaction(b.ctx, { type: "transfer", amount: 1_000, occurredAt: new Date(), fromAccountId: bCash.id, toAccountId: s.rahasia.id })).rejects.toThrow();
    await expect(createTransaction(b.ctx, { type: "expense", amount: 1_000, occurredAt: new Date(), fromAccountId: bCash.id, categoryId: a.food.id })).rejects.toThrow();
    await expect(setBudget(b.ctx, { categoryId: a.food.id, amount: 1 })).rejects.toThrow();
    expect((await getAccount(a.ctx, s.rahasia.id)).balance).toBe(before);
    expect(await prisma.transaction.count({ where: { householdId: b.ctx.householdId } })).toBe(0);
  });

  it("API: sesi keluarga B tidak melihat transaksi, ekspor, atau foto struk A", async () => {
    const s = await seedFamilyA();
    const b = await budiSignsUp();
    apiCtx = b.ctx;
    const list = await (await txRoute.GET(new NextRequest("http://localhost/api/transactions"))).json();
    expect(JSON.stringify(list)).not.toContain("rahasia");
    const csv = await (await exportTx.GET(new NextRequest("http://localhost/api/export/transaksi"))).text();
    expect(csv).not.toContain("rahasia");
    const img = await receiptRoute.GET(new NextRequest(`http://localhost/api/receipts/${s.receipt.id}/image`), { params: Promise.resolve({ id: s.receipt.id }) });
    expect(img.status).toBe(404);
  });

  it("bot: perintah peserta cuma menampilkan data keluarganya sendiri", async () => {
    await seedFamilyA();
    await budiSignsUp();
    for (const cmd of ["/saldo", "/transaksi", "/ringkasan", "/anggaran", "/dapur", "/dompet", "/tabungan", "/nabung liburan 100rb", "/ambil liburan 1rb", "berapa pengeluaran bulan ini?"]) {
      t.reset();
      await t.send(cmd, BUDI);
      const text = t.messages().map((m) => String(m.payload.text)).join("\n");
      expect(text, cmd).not.toMatch(/Rahasia|rahasia|123\.000|77\.000\.000|4\.400\.000/);
    }
    expect(await prisma.savingsEntry.count({ where: { goal: { householdId: a.household.id } } })).toBe(1);
    // Perintah khusus pemilik jalan, tapi isinya kosong untuk keluarga B.
    for (const cmd of ["/hutang", "/investasi", "/berulang"]) {
      t.reset();
      await t.send(cmd, BUDI);
      expect(t.lastText(), cmd).not.toMatch(/Rahasia/);
    }
  });

  it("worker: pengingat & notifikasi tiap keluarga hanya dikirim ke anggotanya", async () => {
    await seedFamilyA();
    await t.send("/saldo"); // Rafa tertaut, punya chatId
    const b = await budiSignsUp();
    await prisma.telegramIdentity.updateMany({ where: { telegramUserId: BigInt(RAFA_TG) }, data: { chatId: 1n } });
    await prisma.telegramIdentity.updateMany({ where: { telegramUserId: BigInt(BUDI.id) }, data: { chatId: 2n } });
    await prisma.notification.createMany({
      data: [
        { householdId: a.household.id, channel: "telegram", kind: "x", title: "x", body: "pesan rahasia A", scheduledAt: new Date("2026-01-01T00:00:00Z") },
        { householdId: b.ctx.householdId, channel: "telegram", kind: "x", title: "x", body: "pesan untuk B", scheduledAt: new Date("2026-01-01T00:00:00Z") },
      ],
    });
    await generateReminders(new Date());
    const sent: { chatId: bigint; html: string }[] = [];
    await deliverPendingNotifications(async (chatId, html) => void sent.push({ chatId, html }), new Date("2026-12-01T05:00:00Z"));
    expect(sent.filter((x) => x.chatId === 2n).every((x) => !/rahasia/i.test(x.html))).toBe(true);
    expect(sent.find((x) => x.html === "pesan untuk B")?.chatId).toBe(2n);
    expect(sent.find((x) => x.html === "pesan rahasia A")?.chatId).toBe(1n);
  });
});
