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
import { createSignupCode, listSignupCodes, redeemSignupCode, revokeSignupCode } from "@/server/services/signup";
import { createTransaction, deleteTransaction, getTransaction, listTransactions, restoreTransaction, updateTransaction, toInput } from "@/server/services/transactions";
import { getReceiptForViewer, ingestReceipt, listReceipts } from "@/server/receipts/service";
import { deliverPendingNotifications, generateReminders } from "@/server/notifications/reminders";
import { weeklySummaryText } from "@/server/notifications/summaries";
import { parseSignupArgs } from "@/server/telegram/signup";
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
  return { rahasia, tx, budget, debt, asset, rule, receipt };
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
    expect(parseSignupArgs("")).toEqual({ maxUses: 1, label: null });
    expect(parseSignupArgs("5 Teman kantor")).toEqual({ maxUses: 5, label: "Teman kantor" });
    expect(parseSignupArgs("Uji coba")).toEqual({ maxUses: 1, label: "Uji coba" });
  });
});

describe("isolasi data antar keluarga", () => {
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

    const month = currentMonthRange();
    const totals = await periodTotals(b.ctx, month.start, month.end);
    expect(totals).toMatchObject({ income: 0, expense: 0 });
    const nw = await netWorth(b.ctx);
    expect(JSON.stringify(nw)).not.toContain("Rahasia");
    const dash = await getDashboard(b.ctx);
    expect(JSON.stringify(dash)).not.toMatch(/Rahasia|rahasia A|77000000|123000/);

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

    // Semua data A masih sama.
    const tx = await getTransaction(a.ctx, s.tx.id);
    expect(Number(tx.amount)).toBe(123_000);
    expect(tx.deletedAt).toBeNull();
    expect((await getAccount(a.ctx, s.rahasia.id)).name).toBe("Tabungan Rahasia A");
    expect((await listCategories(a.ctx)).find((c) => c.id === a.food.id)?.name).toBe("Makan & Minum");
    expect(await prisma.budget.count({ where: { id: s.budget.id } })).toBe(1);
    expect(await prisma.debt.count({ where: { id: s.debt.id } })).toBe(1);
    expect(await prisma.recurringRule.count({ where: { id: s.rule.id } })).toBe(1);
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
    for (const cmd of ["/saldo", "/transaksi", "/ringkasan", "/anggaran", "/dapur", "/dompet", "berapa pengeluaran bulan ini?"]) {
      t.reset();
      await t.send(cmd, BUDI);
      const text = t.messages().map((m) => String(m.payload.text)).join("\n");
      expect(text, cmd).not.toMatch(/Rahasia|rahasia|123\.000|77\.000\.000/);
    }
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
