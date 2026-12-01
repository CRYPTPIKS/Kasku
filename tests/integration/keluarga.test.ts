/**
 * Akun istri & dompet keluarga: undangan, dompet Pribadi, Dapur sebagai label
 * belanja bersama (tanpa saldo) + anggaran Dapur, transfer gajian dipecah, dan
 * privasi timbal balik (ditegakkan di service, bot, dan API).
 */
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "@/server/db";
import type { ServiceContext } from "@/server/context";
import { HIDDEN_ACCOUNT_NAME } from "@/server/access";
import { login } from "@/server/auth/login";
import { getAccount, listAccounts } from "@/server/services/accounts";
import { listBudgetStatus, setBudget } from "@/server/services/budgets";
import { createCategory, listCategories, updateCategory } from "@/server/services/categories";
import { claimDapurAlert, dapurSummary, setDapurBudget } from "@/server/services/dapur";
import { listDebts } from "@/server/services/debts";
import { completeAccountSetup, createInvite, familySummary, listMembers, redeemInvite } from "@/server/services/family";
import { getPortfolio } from "@/server/services/investments";
import { listBusinesses } from "@/server/services/businesses";
import { periodTotals, totalsByCategory } from "@/server/services/reports";
import { createTransaction, deleteTransaction, getTransaction, listTransactions, updateTransaction, toInput } from "@/server/services/transactions";
import { deliverPendingNotifications, generateReminders } from "@/server/notifications/reminders";
import { weeklySummaryText } from "@/server/notifications/summaries";
import { currentMonthRange } from "@/lib/dates";
import { resetDb, setupHousehold } from "./helpers";
import { createTestBot } from "./telegram-harness";

let apiCtx: ServiceContext | null = null;
vi.mock("@/server/auth/current", () => ({ getApiContext: async () => apiCtx }));
const txRoute = await import("@/app/api/transactions/route");
const exportTx = await import("@/app/api/export/transaksi/route");
const exportDebts = await import("@/app/api/export/hutang/route");

const RAFA_TG = 111111;
const ISTRI = { id: 222222, first_name: "Sari", username: "sari" };
const t = createTestBot(RAFA_TG);
let h: Awaited<ReturnType<typeof setupHousehold>>;

beforeEach(async () => {
  await resetDb();
  h = await setupHousehold();
  t.reset();
  apiCtx = null;
});

/** Istri bergabung lewat bot dengan kode undangan dari Rafa. */
async function istriJoins() {
  const inv = await createInvite(h.ctx, { label: "Istri" });
  await t.send(inv.code, ISTRI);
  const identity = await prisma.telegramIdentity.findUniqueOrThrow({ where: { telegramUserId: BigInt(ISTRI.id) } });
  const member = await prisma.householdMember.findFirstOrThrow({ where: { userId: identity.userId } });
  const ctx: ServiceContext = { householdId: h.household.id, userId: identity.userId, role: member.role, source: "web" };
  const pribadi = await prisma.account.findFirstOrThrow({ where: { walletKind: "personal", ownerUserId: identity.userId } });
  return { ctx, pribadi, userId: identity.userId };
}

const pressButton = async (label: RegExp, as?: typeof ISTRI) => {
  const b = t.buttons().find((x) => label.test(x.text));
  if (!b) throw new Error(`Tombol ${label} tidak ada: ${t.buttons().map((x) => x.text).join(", ")}`);
  await t.press(b.callback_data, as);
};

describe("undangan anggota keluarga", () => {
  it("istri kirim kode ke bot → akun anggota + dompet Pribadi (tanpa dompet Dapur) + tautan atur login", async () => {
    const { ctx, pribadi } = await istriJoins();
    expect(ctx.role).toBe("member");
    expect(t.lastText()).toContain("Selamat datang");
    expect(t.lastText()).toContain("/atur-akun?token=");
    expect(t.lastText()).toContain("/dapur");
    expect(await prisma.account.count({ where: { walletKind: "dapur" } })).toBe(0);
    expect(pribadi).toMatchObject({ name: "Pribadi Istri", shared: false });
    expect((await listMembers(h.ctx)).map((m) => m.role)).toEqual(["owner", "member"]);
  });

  it("kode cuma sekali pakai, kode salah ditolak, pengguna asing tanpa kode diabaikan", async () => {
    const inv = await createInvite(h.ctx, { label: "Istri" });
    await t.send("KSK-AAAAAA", ISTRI);
    expect(t.lastText()).toContain("Kode undangan salah");
    await t.send(inv.code, ISTRI);
    await expect(redeemInvite(inv.code, { telegramUserId: 333n, chatId: null, username: null, firstName: null })).rejects.toThrow(/sudah dipakai|salah/);
    t.reset();
    await t.send("halo", { id: 444444, first_name: "Asing" });
    expect(t.messages()).toHaveLength(0);
    expect(await prisma.telegramIdentity.count({ where: { telegramUserId: 444444n } })).toBe(0);
  });

  it("hanya pemilik yang bisa bikin undangan; /undang lewat bot", async () => {
    const { ctx } = await istriJoins();
    await expect(createInvite(ctx)).rejects.toThrow("khusus pemilik");
    await t.send("/undang Istri");
    expect(t.lastText()).toMatch(/KSK-[A-Z0-9]{6}/);
  });

  it("tautan atur akun: email + kata sandi lalu bisa login, tautan sekali pakai", async () => {
    await istriJoins();
    const token = /token=([\w-]+)/.exec(t.messages().map((m) => String(m.payload.text)).join("\n"))![1]!;
    await completeAccountSetup({ token, email: "sari@contoh.test", password: "kata-sandi-istri-1" });
    const session = await login({ email: "sari@contoh.test", password: "kata-sandi-istri-1" });
    expect(session.token).toBeTruthy();
    await expect(completeAccountSetup({ token, email: "lain@contoh.test", password: "kata-sandi-istri-2" })).rejects.toThrow(/kedaluwarsa|dipakai/);
  });
});

describe("transfer ke istri & Dapur sebagai label", () => {
  it("Rafa: transfer istri 5jt, dapur 4jt jajan 1jt dari bca → semuanya ke Pribadi istri, dicatat uang dapur & jajan", async () => {
    const { ctx, pribadi } = await istriJoins();
    t.reset();
    await t.send("transfer istri 5jt, dapur 4jt jajan 1jt dari bca");
    expect(t.lastText()).toContain("Transfer ke Pribadi Istri");
    expect(t.lastText()).toContain("Uang dapur: <b>Rp4.000.000</b>");
    expect(t.lastText()).toContain("Uang jajan (Pribadi Istri): <b>Rp1.000.000</b>");
    expect(t.lastText()).toContain("Dari: <b>BCA</b>");
    await pressButton(/Simpan/);
    expect(t.lastText()).toContain("tersimpan");
    expect((await getAccount(h.ctx, h.bca.id)).balance).toBe(5_000_000);
    expect((await getAccount(ctx, pribadi.id)).balance).toBe(5_000_000);
    // Rafa tetap tidak bisa membuka dompet pribadi istri.
    await expect(getAccount(h.ctx, pribadi.id)).rejects.toThrow("tidak ditemukan");
  });

  it("tanpa rekening sumber → pilih tombol; 'setor dapur' dijelaskan, tidak dicatat", async () => {
    const { ctx, pribadi } = await istriJoins();
    t.reset();
    await t.send("transfer istri dapur 1jt");
    expect(t.lastText()).toContain("Dari rekening mana?");
    await pressButton(/^Tunai$/);
    await pressButton(/Simpan/);
    expect((await getAccount(ctx, pribadi.id)).balance).toBe(1_000_000);

    t.reset();
    await t.send("setor dapur 200rb", ISTRI);
    expect(t.lastText()).toContain("bukan dompet lagi");
    expect(await prisma.transaction.count({ where: { amount: 200_000 } })).toBe(0);
  });

  it("pengeluaran lewat bot: rekening asli, tanda Dapur ikut kategori atau kata dapur/pribadi", async () => {
    const { pribadi } = await istriJoins();
    await createCategory(h.ctx, { name: "Perawatan", kind: "expense", keywords: "skincare" });
    t.reset();
    await t.send("sayur 25rb", ISTRI);
    const sayur = await prisma.transaction.findFirstOrThrow({ where: { amount: 25_000 } });
    expect(sayur).toMatchObject({ fromAccountId: pribadi.id, dapur: true, dapurOverride: null });
    expect(t.lastText()).toContain("🍳 <b>Dapur</b>");
    await t.send("skincare 120rb", ISTRI);
    expect(await prisma.transaction.findFirstOrThrow({ where: { amount: 120_000 } })).toMatchObject({ fromAccountId: pribadi.id, dapur: false });
    await t.send("skincare 50rb dapur", ISTRI);
    expect(await prisma.transaction.findFirstOrThrow({ where: { amount: 50_000 } })).toMatchObject({ fromAccountId: pribadi.id, dapur: true, dapurOverride: true });
    await t.send("sayur 40rb pribadi", ISTRI);
    expect(await prisma.transaction.findFirstOrThrow({ where: { amount: 40_000 } })).toMatchObject({ dapur: false, dapurOverride: false });

    // Rafa: alur biasa (tanya rekening), tanda Dapur tetap ikut kategori.
    await t.send("sayur 30rb");
    const rafa = await prisma.transaction.findFirstOrThrow({ where: { amount: 30_000 } });
    expect(rafa).toMatchObject({ fromAccountId: null, dapur: true });
    await pressButton(/^BCA$/);
    // Tombol 🍳 mengganti tanda Dapur (pilihan manual), lalu simpan.
    await pressButton(/Dapur ✓/);
    expect(await prisma.transaction.findUniqueOrThrow({ where: { id: rafa.id } })).toMatchObject({ dapur: false, dapurOverride: false });
    await pressButton(/Tandai Dapur/);
    await pressButton(/Simpan/);
    expect(await prisma.transaction.findUniqueOrThrow({ where: { id: rafa.id } })).toMatchObject({ status: "confirmed", dapur: true, fromAccountId: h.bca.id });
    // Saldo tidak pernah minus gara-gara Dapur: uangnya keluar dari BCA.
    expect((await getAccount(h.ctx, h.bca.id)).balance).toBe(10_000_000 - 30_000);
  });

  it("ganti kategori draf ikut mengubah tanda Dapur (selama belum dipilih manual)", async () => {
    await istriJoins();
    const d = await createTransaction(h.ctx, { type: "expense", status: "draft", amount: 10_000, occurredAt: new Date(), fromAccountId: h.cash.id, categoryId: h.food.id });
    expect(d.dapur).toBe(false);
    const u = await updateTransaction(h.ctx, d.id, toInput(d, { categoryId: h.groceries.id }));
    expect(u.dapur).toBe(true);
    // Kategori diubah pemilik jadi bukan Dapur → transaksi otomatis ikut.
    await updateCategory(h.ctx, h.groceries.id, { name: h.groceries.name, kind: "expense", dapur: false });
    expect((await getTransaction(h.ctx, d.id)).dapur).toBe(false);
  });
});

describe("Dapur bersama: total, rincian, anggaran", () => {
  async function belanja() {
    const istri = await istriJoins();
    const now = new Date();
    await createTransaction(h.ctx, { type: "transfer", amount: 1_000_000, occurredAt: now, fromAccountId: h.bca.id, toAccountId: istri.pribadi.id, description: "Uang dapur" });
    const rafaBelanja = await createTransaction(h.ctx, { type: "expense", amount: 300_000, occurredAt: now, categoryId: h.groceries.id, fromAccountId: h.bca.id, description: "belanja bulanan" });
    const istriBelanja = await createTransaction(istri.ctx, { type: "expense", amount: 150_000, occurredAt: now, categoryId: h.groceries.id, fromAccountId: istri.pribadi.id, description: "sayur" });
    await createTransaction(h.ctx, { type: "expense", amount: 80_000, occurredAt: now, categoryId: h.food.id, fromAccountId: h.cash.id, description: "makan rahasia" });
    await createTransaction(istri.ctx, { type: "expense", status: "draft", amount: 99_000, occurredAt: now, categoryId: h.groceries.id, fromAccountId: istri.pribadi.id });
    return { ...istri, rafaBelanja, istriBelanja };
  }

  it("total & rincian Dapur sama untuk berdua; rekening pasangan disamarkan; draf tidak dihitung", async () => {
    const s = await belanja();
    for (const ctx of [h.ctx, s.ctx]) {
      const d = await dapurSummary(ctx);
      expect(d.spent).toBe(450_000);
      expect(d.count).toBe(2);
      expect(d.budget).toBeNull();
      expect(d.byPerson.map((p) => p.total)).toEqual([300_000, 150_000]);
      expect(d.items.map((i) => i.description)).not.toContain("makan rahasia");
    }
    const forIstri = await dapurSummary(s.ctx);
    expect(forIstri.items.find((i) => i.id === s.rafaBelanja.id)?.accountName).toBe(HIDDEN_ACCOUNT_NAME);
    const forRafa = await dapurSummary(h.ctx);
    expect(forRafa.items.find((i) => i.id === s.istriBelanja.id)?.accountName).toBe("Pribadi Istri");

    // Istri lihat belanja Dapur Rafa di daftar transaksi (filter Dapur), tapi tidak bisa mengubahnya.
    const list = (await listTransactions(s.ctx, { dapur: "1", status: "confirmed", pageSize: 50 })).items;
    expect(list.map((x) => x.id).sort()).toEqual([s.rafaBelanja.id, s.istriBelanja.id].sort());
    const rb = list.find((x) => x.id === s.rafaBelanja.id)!;
    expect(rb.fromAccount?.name).toBe(HIDDEN_ACCOUNT_NAME);
    await expect(updateTransaction(s.ctx, rb.id, toInput(rb, { amount: 1 }))).rejects.toThrow("rekening pribadi pasangan");
    await expect(deleteTransaction(s.ctx, rb.id)).rejects.toThrow("rekening pribadi pasangan");
  });

  it("anggaran Dapur per bulan: bisa diatur siapa saja, sisa kelihatan berdua, peringatan 80%/100% sekali", async () => {
    const s = await belanja();
    await setDapurBudget(s.ctx, { amount: "500rb" });
    const d = await dapurSummary(h.ctx);
    expect(d).toMatchObject({ budget: 500_000, spent: 450_000, remaining: 50_000, level: "warn" });

    const warn = await claimDapurAlert(h.ctx);
    expect(warn?.threshold).toBe(80);
    expect(await claimDapurAlert(s.ctx)).toBeNull();
    await createTransaction(s.ctx, { type: "expense", amount: 100_000, occurredAt: new Date(), categoryId: h.groceries.id, fromAccountId: s.pribadi.id });
    expect((await claimDapurAlert(s.ctx))?.threshold).toBe(100);
    expect(await claimDapurAlert(h.ctx)).toBeNull();

    // Anggaran per kategori yang lama tetap jalan terpisah.
    await setBudget(s.ctx, { categoryId: h.groceries.id, amount: 2_000_000, scope: "default" });
    expect((await listBudgetStatus(s.ctx)).items.map((b) => b.name)).toEqual(["Belanja Harian"]);

    // Hapus anggaran Dapur.
    await setDapurBudget(h.ctx, { amount: "" });
    expect((await dapurSummary(h.ctx)).budget).toBeNull();
  });

  it("worker mengabari kedua anggota saat anggaran Dapur lewat 100%", async () => {
    await belanja();
    await setDapurBudget(h.ctx, { amount: 400_000 });
    await generateReminders(new Date());
    const notes = await prisma.notification.findMany({ where: { title: "Anggaran Dapur" } });
    expect(notes).toHaveLength(2);
    expect(new Set(notes.map((n) => n.userId)).size).toBe(2);
    expect(notes[0]!.body).toContain("terlampaui");
  });

  it("bot /dapur: ringkasan berdua & atur anggaran", async () => {
    await belanja();
    t.reset();
    await t.send("/dapur 4jt", ISTRI);
    expect(t.lastText()).toContain("Anggaran Dapur diatur <b>Rp4.000.000</b>");
    expect(t.lastText()).toContain("Total: <b>Rp450.000</b>");
    expect(t.lastText()).toContain("Sisa: <b>Rp3.550.000</b>");
    expect(t.lastText()).not.toContain("makan rahasia");
    await t.send("/dapur");
    expect(t.lastText()).toContain("Total: <b>Rp450.000</b>");
    expect(t.lastText()).toContain("Yang belanja:");
    await t.send("/dompet");
    expect(t.lastText()).toContain("🍳 Dapur bulan ini: <b>Rp450.000</b> dari Rp4.000.000");
  });
});

describe("privasi timbal balik", () => {
  async function scenario() {
    const istri = await istriJoins();
    const now = new Date();
    const rafaMakan = await createTransaction(h.ctx, { type: "expense", amount: 80_000, occurredAt: now, categoryId: h.food.id, fromAccountId: h.cash.id, description: "makan rahasia" });
    const keDapur = await createTransaction(h.ctx, { type: "transfer", amount: 2_000_000, occurredAt: now, fromAccountId: h.bca.id, toAccountId: istri.pribadi.id, description: "Uang dapur" });
    const keJajan = await createTransaction(h.ctx, { type: "transfer", amount: 500_000, occurredAt: now, fromAccountId: h.bca.id, toAccountId: istri.pribadi.id });
    const belanja = await createTransaction(istri.ctx, { type: "expense", amount: 150_000, occurredAt: now, categoryId: h.groceries.id, fromAccountId: istri.pribadi.id, description: "sayur" });
    const skincare = await createTransaction(istri.ctx, { type: "expense", amount: 120_000, occurredAt: now, categoryId: h.food.id, fromAccountId: istri.pribadi.id, description: "skincare rahasia" });
    return { ...istri, rafaMakan, keDapur, keJajan, belanja, skincare };
  }

  it("rekening: istri cuma lihat dompetnya; Rafa tidak lihat dompet pribadi istri", async () => {
    const s = await scenario();
    expect((await listAccounts(s.ctx)).map((a) => a.name)).toEqual(["Pribadi Istri"]);
    expect((await listAccounts(h.ctx)).map((a) => a.name)).not.toContain("Pribadi Istri");
    await expect(getAccount(s.ctx, h.bca.id)).rejects.toThrow("tidak ditemukan");
  });

  it("transaksi: rincian pribadi tidak saling kelihatan; transfer uang dapur kelihatan dengan rekening Rafa disamarkan", async () => {
    const s = await scenario();
    const istriList = (await listTransactions(s.ctx, { pageSize: 50 })).items;
    expect(istriList.map((x) => x.id)).not.toContain(s.rafaMakan.id);
    const tf = istriList.find((x) => x.id === s.keDapur.id)!;
    expect(tf.fromAccount?.name).toBe(HIDDEN_ACCOUNT_NAME);
    expect(tf.toAccount?.name).toBe("Pribadi Istri");
    await expect(getTransaction(s.ctx, s.rafaMakan.id)).rejects.toThrow("tidak ditemukan");
    await expect(deleteTransaction(s.ctx, s.rafaMakan.id)).rejects.toThrow("tidak ditemukan");
    await expect(updateTransaction(s.ctx, s.rafaMakan.id, toInput(s.rafaMakan, { amount: 1 }))).rejects.toThrow("tidak ditemukan");
    // Transfer dari BCA Rafa ke dompet istri kelihatan, tapi tidak bisa diubah istri.
    await expect(updateTransaction(s.ctx, s.keDapur.id, toInput(tf, { amount: 1 }))).rejects.toThrow("rekening pribadi pasangan");
    // Istri tidak bisa memakai rekening Rafa.
    await expect(createTransaction(s.ctx, { type: "expense", amount: 1_000, occurredAt: new Date(), fromAccountId: h.bca.id, categoryId: h.food.id })).rejects.toThrow("Rekening tidak ditemukan");

    const rafaList = (await listTransactions(h.ctx, { pageSize: 50 })).items.map((x) => x.id);
    // Belanja Dapur istri (dari dompet pribadinya) kelihatan Rafa; skincare tidak.
    expect(rafaList).toContain(s.belanja.id);
    expect(rafaList).toContain(s.keJajan.id);
    await expect(updateTransaction(h.ctx, s.belanja.id, toInput(s.belanja, { amount: 1 }))).rejects.toThrow("rekening pribadi pasangan");
    expect(rafaList).not.toContain(s.skincare.id);
    await expect(getTransaction(h.ctx, s.skincare.id)).rejects.toThrow("tidak ditemukan");
    // Rafa boleh membatalkan transfer jajan yang dia catat sendiri.
    await deleteTransaction(h.ctx, s.keJajan.id);
  });

  it("laporan keluarga = pengeluaran Rafa + Dapur; total pasangan saja", async () => {
    const s = await scenario();
    const m = currentMonthRange();
    expect((await periodTotals(h.ctx, m.start, m.end)).expense).toBe(80_000 + 150_000);
    expect((await periodTotals(s.ctx, m.start, m.end)).expense).toBe(150_000 + 120_000);
    const rafaCats = await totalsByCategory(h.ctx, "expense", m.start, m.end);
    expect(rafaCats.find((c) => c.categoryId === h.food.id)?.total).toBe(80_000);

    const forIstri = await familySummary(s.ctx);
    expect(forIstri.wallets.map((w) => w.name)).toEqual(["Pribadi Istri"]);
    expect(forIstri.partners).toHaveLength(1);
    // Rafa: Tunai 1jt − 80rb, BCA 10jt − 2,5jt, GoPay 0.
    expect(forIstri.partners[0]).toMatchObject({ balance: 920_000 + 7_500_000, monthExpense: 80_000 });
    const forRafa = await familySummary(h.ctx);
    expect(forRafa.wallets).toEqual([]);
    // Istri: 2jt + 500rb − 150rb (sayur, Dapur) − 120rb.
    expect(forRafa.partners[0]).toMatchObject({ name: "Sari", balance: 2_500_000 - 150_000 - 120_000, monthExpense: 150_000 + 120_000 });
  });

  it("anggaran, kategori pribadi, dan fitur khusus pemilik", async () => {
    const s = await scenario();
    await setBudget(h.ctx, { categoryId: h.food.id, amount: 1_000_000, scope: "default" });
    expect((await listBudgetStatus(s.ctx)).items).toHaveLength(0);
    await setBudget(s.ctx, { categoryId: h.groceries.id, amount: 2_000_000, scope: "default" });
    expect((await listBudgetStatus(h.ctx)).items.map((b) => b.name)).toEqual(["Makan & Minum"]);
    expect((await listBudgetStatus(s.ctx)).items.map((b) => b.name)).toEqual(["Belanja Harian"]);

    const rahasia = await createCategory(h.ctx, { name: "Hobi Rafa", kind: "expense", ownerOnly: true });
    expect((await listCategories(s.ctx)).map((c) => c.id)).not.toContain(rahasia.id);
    await expect(createCategory(s.ctx, { name: "Baru", kind: "expense" })).rejects.toThrow("khusus pemilik");

    await expect(listDebts(s.ctx)).rejects.toThrow("khusus pemilik");
    await expect(getPortfolio(s.ctx)).rejects.toThrow("khusus pemilik");
    await expect(listBusinesses(s.ctx)).rejects.toThrow("khusus pemilik");
  });

  it("bot: istri tidak bisa lihat/hapus data Rafa", async () => {
    const s = await scenario();
    t.reset();
    await t.send("/saldo", ISTRI);
    expect(t.lastText()).not.toContain("BCA");
    expect(t.lastText()).toContain("Dapur bulan ini");
    expect(t.lastText()).toContain("Pasangan");
    await t.send("/transaksi", ISTRI);
    expect(t.lastText()).not.toContain("makan rahasia");
    expect(t.lastText()).toContain("sayur");
    await t.send("/hutang", ISTRI);
    expect(t.lastText()).toContain("khusus pemilik");
    await t.press(`tx:delok:${s.rafaMakan.id}`, ISTRI);
    expect(t.alerts().at(-1)).toContain("tidak ditemukan");
    expect((await prisma.transaction.findUniqueOrThrow({ where: { id: s.rafaMakan.id } })).deletedAt).toBeNull();
    // Dan sebaliknya: Rafa tidak melihat rincian dompet pribadi istri.
    await t.send("/transaksi");
    expect(t.lastText()).not.toContain("skincare rahasia");
  });

  it("API: istri cuma dapat transaksi yang boleh dilihat; ekspor hutang ditolak", async () => {
    const s = await scenario();
    apiCtx = s.ctx;
    const list = await (await txRoute.GET(new NextRequest("http://localhost/api/transactions?pageSize=100"))).json();
    const ids = list.items.map((x: { id: string }) => x.id);
    expect(ids).not.toContain(s.rafaMakan.id);
    expect(ids).toContain(s.belanja.id);
    const csv = await (await exportTx.GET(new NextRequest("http://localhost/api/export/transaksi"))).text();
    expect(csv).not.toContain("makan rahasia");
    expect(csv).toContain("sayur");
    expect((await exportDebts.GET()).status).toBe(403);
  });

  it("notifikasi tanpa penerima khusus hanya ke pemilik", async () => {
    await t.send("/saldo");
    await istriJoins();
    await prisma.telegramIdentity.updateMany({ data: { chatId: 1n } });
    await prisma.telegramIdentity.updateMany({ where: { telegramUserId: BigInt(ISTRI.id) }, data: { chatId: 2n } });
    await prisma.notification.create({ data: { householdId: h.household.id, channel: "telegram", kind: "x", title: "x", body: "rahasia usaha", scheduledAt: new Date("2026-01-01T00:00:00Z") } });
    const sent: bigint[] = [];
    await deliverPendingNotifications(async (chatId) => void sent.push(chatId), new Date("2026-12-01T05:00:00Z"));
    expect(sent).toEqual([1n]);
  });
});

describe("ringkasan mingguan per anggota", () => {
  it("istri dapat ringkasan sendiri (dengan belanja Dapur bersama), Rafa juga lihat Dapur", async () => {
    const { ctx, pribadi } = await istriJoins();
    const now = new Date();
    await setDapurBudget(h.ctx, { amount: 1_000_000 });
    await createTransaction(h.ctx, { type: "transfer", amount: 1_000_000, occurredAt: now, fromAccountId: h.bca.id, toAccountId: pribadi.id });
    await createTransaction(h.ctx, { type: "expense", amount: 77_000, occurredAt: now, categoryId: h.food.id, fromAccountId: h.cash.id });
    await createTransaction(ctx, { type: "expense", amount: 100_000, occurredAt: now, categoryId: h.groceries.id, fromAccountId: pribadi.id });
    const istriText = (await weeklySummaryText({ ...ctx, source: "system" }, now))!;
    expect(istriText).toContain("Rp100.000");
    expect(istriText).not.toContain("Rp177.000");
    expect(istriText).toContain("Dapur bulan ini: <b>Rp100.000</b> dari Rp1.000.000 (10%), sisa <b>Rp900.000</b>");
    expect(istriText).toContain("Pribadi Istri <b>Rp900.000</b>");
    const rafaText = (await weeklySummaryText({ ...h.ctx, source: "system" }, now))!;
    expect(rafaText).toContain("Rp177.000");
    expect(rafaText).toContain("sisa <b>Rp900.000</b>");
  });
});
