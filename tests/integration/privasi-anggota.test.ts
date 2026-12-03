/**
 * Batch privasi anggota, kode daftar, sesi aktif:
 * - Mode privasi per anggota: tertutup (bawaan) / bersama. Cuma pemilik dompet yang bisa
 *   membuka; menutup berlaku langsung; ditegakkan di service, API, ekspor & bot.
 * - Kode daftar tanpa batas waktu; kode dicabut = dihapus, keluarganya tetap utuh.
 * - Sesi aktif: nama perangkat, keluarkan per sesi / semua perangkat lain, panel admin.
 */
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "@/server/db";
import type { ServiceContext } from "@/server/context";
import { HIDDEN_ACCOUNT_NAME } from "@/server/access";
import { createSession } from "@/server/auth/session";
import { createAccount } from "@/server/services/accounts";
import { listHouseholdsForAdmin } from "@/server/services/admin";
import { createBusiness } from "@/server/services/businesses";
import { createDebt } from "@/server/services/debts";
import { exportTransactionsCsv } from "@/server/services/export";
import { activeInvite, createInvite, familySummary } from "@/server/services/family";
import { periodTotals } from "@/server/services/reports";
import { adminRevokeSession, listAllSessionsForAdmin, listMySessions, revokeMyOtherSessions, revokeMySession } from "@/server/services/sessions";
import { familyVisibility, myVisibility, setMyVisibility } from "@/server/services/sharing";
import { createSignupCode, listSignupCodes, redeemSignupCode, revokeSignupCode } from "@/server/services/signup";
import { createTransaction, deleteTransaction, getTransaction, listTransactions, toInput, updateTransaction } from "@/server/services/transactions";
import { weeklySummaryText } from "@/server/notifications/summaries";
import { parseUndangArgs } from "@/server/telegram/family";
import { currentMonthRange } from "@/lib/dates";
import { resetDb, setupHousehold } from "./helpers";
import { createTestBot } from "./telegram-harness";

let apiCtx: ServiceContext | null = null;
vi.mock("@/server/auth/current", () => ({ getApiContext: async () => apiCtx }));
const txRoute = await import("@/app/api/transactions/route");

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

async function istriJoins(visibility?: "private" | "transparent") {
  const inv = await createInvite(h.ctx, { label: "Istri", visibility });
  await t.send(inv.code, ISTRI);
  const identity = await prisma.telegramIdentity.findUniqueOrThrow({ where: { telegramUserId: BigInt(ISTRI.id) } });
  const member = await prisma.householdMember.findFirstOrThrow({ where: { userId: identity.userId } });
  const ctx: ServiceContext = { householdId: h.household.id, userId: identity.userId, role: member.role, source: "web" };
  const pribadi = await prisma.account.findFirstOrThrow({ where: { walletKind: "personal", ownerUserId: identity.userId } });
  return { ctx, pribadi, userId: identity.userId };
}

const now = () => new Date();
const descs = async (ctx: ServiceContext) => (await listTransactions(ctx, { pageSize: 100 })).items.map((x) => x.description);

describe("mode privasi anggota", () => {
  it("bawaan tertutup: pasangan saling lihat total saja", async () => {
    const istri = await istriJoins();
    await createTransaction(istri.ctx, { type: "expense", amount: 120_000, occurredAt: now(), fromAccountId: istri.pribadi.id, description: "skincare istri" });
    await createTransaction(h.ctx, { type: "expense", amount: 80_000, occurredAt: now(), fromAccountId: h.bca.id, description: "rokok rafa" });
    expect(await myVisibility(istri.ctx)).toMatchObject({ visibility: "private" });
    expect(await descs(h.ctx)).not.toContain("skincare istri");
    expect(await descs(istri.ctx)).not.toContain("rokok rafa");
    const f = await familySummary(h.ctx);
    expect(f.partners[0]).toMatchObject({ visibility: "private", monthExpense: 120_000, accounts: null });
  });

  it("istri nyalakan bersama → Rafa lihat transaksinya (hanya-baca), di service, API, ekspor & bot", async () => {
    const istri = await istriJoins();
    const tx = await createTransaction(istri.ctx, { type: "expense", amount: 120_000, occurredAt: now(), fromAccountId: istri.pribadi.id, description: "skincare istri" });
    await createTransaction(istri.ctx, { type: "expense", status: "draft", amount: 5_000, occurredAt: now(), fromAccountId: istri.pribadi.id, description: "draf istri" });
    const gone = await createTransaction(istri.ctx, { type: "expense", amount: 7_000, occurredAt: now(), fromAccountId: istri.pribadi.id, description: "dihapus istri" });
    await deleteTransaction(istri.ctx, gone.id);

    await setMyVisibility(istri.ctx, "transparent");
    const list = await descs(h.ctx);
    expect(list).toContain("skincare istri");
    // Draf & yang sudah dihapus tetap urusan pemiliknya.
    expect(list).not.toContain("draf istri");
    expect(list).not.toContain("dihapus istri");
    expect((await listTransactions(h.ctx, { deleted: "only" })).items.map((x) => x.description)).not.toContain("dihapus istri");

    const seen = await getTransaction(h.ctx, tx.id);
    expect(seen.viewOnly).toBe(true);
    expect(seen.fromAccount?.name).toBe("Pribadi Istri");
    await expect(updateTransaction(h.ctx, tx.id, toInput(seen, { amount: 1 }))).rejects.toThrow(/tidak bisa diubah/);
    await expect(deleteTransaction(h.ctx, tx.id)).rejects.toThrow(/tidak bisa diubah/);
    // Rekening istri tetap tidak bisa dipakai Rafa untuk mencatat.
    await expect(createTransaction(h.ctx, { type: "expense", amount: 1_000, occurredAt: now(), fromAccountId: istri.pribadi.id })).rejects.toThrow(/Rekening tidak ditemukan/);

    // Laporan Rafa tetap uang Rafa sendiri.
    const m = currentMonthRange(now());
    expect((await periodTotals(h.ctx, m.start, m.end)).expense).toBe(0);
    const f = await familySummary(h.ctx);
    expect(f.partners[0]).toMatchObject({ visibility: "transparent", accounts: [{ name: "Pribadi Istri", balance: -120_000 }] });

    apiCtx = h.ctx;
    const res = await txRoute.GET(new NextRequest("http://localhost/api/transactions"));
    expect(JSON.stringify(await res.json())).toContain("skincare istri");
    expect(await exportTransactionsCsv(h.ctx, {})).toContain("skincare istri");

    await t.send("/transaksi");
    expect(t.lastText()).toContain("skincare istri");
  });

  it("menutup berlaku langsung", async () => {
    const istri = await istriJoins("transparent");
    const tx = await createTransaction(istri.ctx, { type: "expense", amount: 50_000, occurredAt: now(), fromAccountId: istri.pribadi.id, description: "jajan istri" });
    expect(await descs(h.ctx)).toContain("jajan istri");
    await setMyVisibility(istri.ctx, "private");
    expect(await descs(h.ctx)).not.toContain("jajan istri");
    await expect(getTransaction(h.ctx, tx.id)).rejects.toThrow(/tidak ditemukan/);
    expect(await exportTransactionsCsv(h.ctx, {})).not.toContain("jajan istri");
    expect((await familySummary(h.ctx)).partners[0]?.accounts).toBeNull();
  });

  it("pemilik keluarga tidak bisa membuka dompet istri; mode Rafa cuma membuka punya Rafa", async () => {
    const istri = await istriJoins();
    await createTransaction(istri.ctx, { type: "expense", amount: 30_000, occurredAt: now(), fromAccountId: istri.pribadi.id, description: "rahasia istri" });
    await setMyVisibility(h.ctx, "transparent");
    expect((await myVisibility(istri.ctx)).visibility).toBe("private");
    expect(await descs(h.ctx)).not.toContain("rahasia istri");
    // Bot: /mode cuma mengubah mode pengirimnya sendiri.
    await t.send("/mode bersama");
    expect((await myVisibility(istri.ctx)).visibility).toBe("private");
  });

  it("Rafa bersama → istri lihat transaksi pribadi Rafa, tapi bukan usaha, hutang, atau investasi", async () => {
    const istri = await istriJoins();
    const usaha = await createBusiness(h.ctx, { name: "Gas" });
    const bri = await createAccount(h.ctx, { name: "BRI Usaha", kind: "bank", initialBalance: 0, businessId: usaha.id });
    await createTransaction(h.ctx, { type: "expense", amount: 40_000, occurredAt: now(), fromAccountId: h.bca.id, description: "bensin rafa" });
    await createTransaction(h.ctx, { type: "income", amount: 900_000, occurredAt: now(), toAccountId: bri.id, categoryId: h.salary.id, description: "omzet usaha" });
    const transfer = await createTransaction(h.ctx, { type: "transfer", amount: 100_000, occurredAt: now(), fromAccountId: h.bca.id, toAccountId: bri.id, description: "modal usaha" });
    const debt = await createDebt(h.ctx, { direction: "payable", counterparty: "Pak Rahasia", principalAmount: 2_000_000, startDate: now() });
    const cicilan = await createTransaction(h.ctx, { type: "expense", amount: 200_000, occurredAt: now(), fromAccountId: h.bca.id, description: "cicilan rahasia" });
    await prisma.transaction.update({ where: { id: cicilan.id }, data: { debtId: debt.id } });

    await setMyVisibility(h.ctx, "transparent");
    const list = await descs(istri.ctx);
    expect(list).toContain("bensin rafa");
    expect(list).not.toContain("omzet usaha");
    expect(list).not.toContain("cicilan rahasia");
    // Transfer BCA → rekening usaha kelihatan (BCA bersama), tapi nama rekening usaha disamarkan.
    const tr = await getTransaction(istri.ctx, transfer.id);
    expect(tr.fromAccount?.name).toBe("BCA");
    expect(tr.toAccount?.name).toBe(HIDDEN_ACCOUNT_NAME);
    expect(tr.viewOnly).toBe(true);
    // Ringkasan mingguan istri tetap tanpa uang Rafa.
    expect((await weeklySummaryText(istri.ctx)) ?? "").not.toContain("bensin");
  });

  it("undangan dengan mode awal bersama + riwayat perubahan tercatat", async () => {
    await createInvite(h.ctx, { label: "Istri", visibility: "transparent" });
    expect((await activeInvite(h.ctx))?.visibility).toBe("transparent");
    const istri = await istriJoins("transparent");
    expect(t.lastText()).toContain("bersama");
    expect((await myVisibility(istri.ctx)).visibility).toBe("transparent");
    await setMyVisibility(istri.ctx, "private");
    const v = await familyVisibility(h.ctx);
    expect(v.members.map((m) => [m.isSelf, m.visibility])).toEqual([
      [true, "private"],
      [false, "private"],
    ]);
    expect(v.history.map((x) => x.visibility)).toEqual(["private", "transparent"]);
    expect(v.history[0]?.name).toBe("Sari");
  });

  it("bot: /undang istri transparan, /mode lihat & ganti", async () => {
    expect(parseUndangArgs("istri transparan")).toEqual({ label: "istri", visibility: "transparent" });
    expect(parseUndangArgs("Mama")).toEqual({ label: "Mama", visibility: "private" });
    expect(parseUndangArgs("")).toEqual({ label: "Istri", visibility: "private" });

    await t.send("/undang istri transparan");
    expect(t.lastText()).toContain("Mode awal: <b>bersama</b>");
    const code = /KSK-[A-Z0-9]{6}/.exec(t.lastText())![0];
    await t.send(code, ISTRI);
    await t.send("/mode", ISTRI);
    expect(t.lastText()).toContain("Sari (kamu)");
    expect(t.lastText()).toContain("bersama");
    await t.send("/mode tertutup", ISTRI);
    expect(t.lastText()).toContain("tertutup");
    const identity = await prisma.telegramIdentity.findUniqueOrThrow({ where: { telegramUserId: BigInt(ISTRI.id) } });
    expect((await prisma.householdMember.findFirstOrThrow({ where: { userId: identity.userId } })).visibility).toBe("private");
    await t.send("/mode ngawur", ISTRI);
    expect(t.lastText()).toContain("Pilih salah satu");
  });
});

describe("total saldo satu keluarga", () => {
  it("cuma satu anggota: tidak ada baris total keluarga (saldo sendiri = total)", async () => {
    expect((await familySummary(h.ctx)).householdTotal).toBeNull();
    await t.send("/saldo");
    expect(t.lastText()).not.toContain("Total keluarga");
  });

  it("saldo Rafa + istri, sama dari dua sisi, transfer antar anggota tidak mengubah total, usaha tidak ikut", async () => {
    const istri = await istriJoins();
    const usaha = await createBusiness(h.ctx, { name: "Gas" });
    await createAccount(h.ctx, { name: "BRI Usaha", kind: "bank", initialBalance: 5_000_000, businessId: usaha.id });
    // Rafa: Tunai 1jt + BCA 10jt + GoPay 0 = 11jt.
    expect((await familySummary(h.ctx)).householdTotal).toBe(11_000_000);
    await createTransaction(h.ctx, { type: "transfer", amount: 500_000, occurredAt: now(), fromAccountId: h.bca.id, toAccountId: istri.pribadi.id, description: "uang jajan" });
    expect((await familySummary(h.ctx)).householdTotal).toBe(11_000_000);
    await createTransaction(istri.ctx, { type: "expense", amount: 120_000, occurredAt: now(), fromAccountId: istri.pribadi.id, description: "skincare" });
    const fromRafa = await familySummary(h.ctx);
    const fromIstri = await familySummary(istri.ctx);
    expect(fromRafa.householdTotal).toBe(10_880_000);
    expect(fromIstri.householdTotal).toBe(10_880_000);
    // Mode tertutup: istri tetap cuma dapat total, tanpa rincian rekening Rafa.
    expect(fromIstri.partners[0]?.accounts).toBeNull();
    await t.send("/dompet");
    expect(t.lastText()).toContain("Total keluarga");
    expect(t.lastText()).toContain("10.880.000");
  });
});

describe("kode daftar tanpa batas waktu & dicabut = dihapus", () => {
  it("kode tanpa batas waktu tetap wajib batas pakai", async () => {
    const c = await createSignupCode(h.ctx, { label: "Komunitas", maxUses: 2, noExpiry: true });
    expect(c.expiresAt).toBeNull();
    expect((await listSignupCodes(h.ctx)).find((x) => x.id === c.id)).toMatchObject({ expiresAt: null, active: true });
    await redeemSignupCode(c.code, { telegramUserId: 901n, chatId: null, username: null, firstName: "A" });
    await redeemSignupCode(c.code, { telegramUserId: 902n, chatId: null, username: null, firstName: "B" });
    await expect(redeemSignupCode(c.code, { telegramUserId: 903n, chatId: null, username: null, firstName: "C" })).rejects.toThrow(/habis/);
    await expect(createSignupCode(h.ctx, { noExpiry: true, maxUses: 0 })).rejects.toThrow(/Jumlah keluarga/);
    await t.send("/kodedaftar 5 selamanya Teman kantor");
    expect(t.lastText()).toContain("tanpa batas waktu");
    expect(t.lastText()).toContain("Teman kantor");
  });

  it("kode dicabut hilang dari daftar, tidak bisa dipakai, keluarga yang sudah daftar tetap utuh", async () => {
    const c = await createSignupCode(h.ctx, { label: "Uji coba", maxUses: 3 });
    const made = await redeemSignupCode(c.code, { telegramUserId: 911n, chatId: null, username: null, firstName: "Budi" });
    await revokeSignupCode(h.ctx, c.id);
    expect((await listSignupCodes(h.ctx)).map((x) => x.id)).not.toContain(c.id);
    expect(await prisma.signupCode.count({ where: { id: c.id } })).toBe(0);
    await expect(redeemSignupCode(c.code, { telegramUserId: 912n, chatId: null, username: null, firstName: null })).rejects.toThrow(/salah/);
    const hh = await prisma.household.findUniqueOrThrow({ where: { id: made.household.id }, include: { members: true } });
    expect(hh.members).toHaveLength(1);
    expect(hh.disabledAt).toBeNull();
    expect((await listHouseholdsForAdmin(h.ctx)).find((x) => x.id === made.household.id)?.signupLabel).toBe("Uji coba");
    await expect(revokeSignupCode(h.ctx, c.id)).rejects.toThrow(/tidak ditemukan/);
  });

  it("kode lama yang dicabut sebelum versi ini juga tidak muncul", async () => {
    const c = await createSignupCode(h.ctx);
    await prisma.signupCode.update({ where: { id: c.id }, data: { revokedAt: new Date() } });
    expect((await listSignupCodes(h.ctx)).map((x) => x.id)).not.toContain(c.id);
  });
});

describe("sesi aktif", () => {
  const IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1";
  const MAC = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

  async function sessionId(userId: string, ua: string) {
    await createSession(userId, { userAgent: ua });
    return (await prisma.session.findFirstOrThrow({ where: { userId }, orderBy: { createdAt: "desc" } })).id;
  }

  it("nama perangkat manusiawi, sesi ini di atas, keluarkan satu / semua perangkat lain", async () => {
    const iphone = await sessionId(h.user.id, IPHONE);
    const mac = await sessionId(h.user.id, MAC);
    const extra = await sessionId(h.user.id, MAC);
    const rows = await listMySessions(h.ctx, mac);
    expect(rows[0]).toMatchObject({ id: mac, isCurrent: true, device: "Chrome di Mac" });
    expect(rows.find((r) => r.id === iphone)?.device).toBe("Safari di iPhone");
    await expect(revokeMySession(h.ctx, mac, mac)).rejects.toThrow(/sedang kamu pakai/);
    await revokeMySession(h.ctx, iphone, mac);
    expect(await prisma.session.count({ where: { id: iphone } })).toBe(0);
    expect(await revokeMyOtherSessions(h.ctx, mac)).toBe(1);
    expect((await listMySessions(h.ctx, mac)).map((r) => r.id)).toEqual([mac]);
    expect(await prisma.session.count({ where: { id: extra } })).toBe(0);
  });

  it("tidak bisa mengeluarkan sesi akun lain dari Pengaturan; panel admin khusus admin server", async () => {
    const istri = await istriJoins();
    const istriSession = await sessionId(istri.userId, IPHONE);
    const rafaSession = await sessionId(h.user.id, MAC);
    await expect(revokeMySession(h.ctx, istriSession, rafaSession)).rejects.toThrow(/tidak ditemukan/);
    await expect(listAllSessionsForAdmin(istri.ctx, istriSession)).rejects.toThrow("khusus admin server");
    await expect(adminRevokeSession(istri.ctx, rafaSession, istriSession)).rejects.toThrow("khusus admin server");

    const all = await listAllSessionsForAdmin(h.ctx, rafaSession);
    expect(all.find((s) => s.id === istriSession)).toMatchObject({ userName: "Sari", device: "Safari di iPhone", householdName: h.household.name });
    expect(JSON.stringify(all)).not.toMatch(/tokenHash|ipAddress/);
    await adminRevokeSession(h.ctx, istriSession, rafaSession);
    expect(await prisma.session.count({ where: { id: istriSession } })).toBe(0);
    await expect(adminRevokeSession(h.ctx, rafaSession, rafaSession)).rejects.toThrow(/sedang kamu pakai/);
  });
});
