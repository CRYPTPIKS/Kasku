/**
 * v1.1: sesi web habis setelah 30 menit nganggur, target tabungan (service + privasi + bot),
 * credit di /start.
 */
import { beforeEach, describe, expect, it } from "vitest";
import { prisma } from "@/server/db";
import type { ServiceContext } from "@/server/context";
import { createSession, hashToken, validateSessionToken } from "@/server/auth/session";
import { listAllSessionsForAdmin, listMySessions } from "@/server/services/sessions";
import { createInvite } from "@/server/services/family";
import {
  addSavingsEntry,
  createSavingsGoal,
  deleteSavingsEntry,
  deleteSavingsGoal,
  getSavingsGoal,
  listSavingsGoals,
  savingsOverview,
  setSavingsGoalArchived,
  updateSavingsGoal,
} from "@/server/services/savings";
import { getDashboard } from "@/server/services/dashboard";
import { listAccounts } from "@/server/services/accounts";
import { APP_VERSION } from "@/lib/app-info";
import { SESSION_IDLE_MS } from "@/lib/session-idle";
import { resetDb, setupHousehold } from "./helpers";
import { createTestBot } from "./telegram-harness";

const RAFA_TG = 111111;
const ISTRI = { id: 222222, first_name: "Sari", username: "sari" };
const t = createTestBot(RAFA_TG);
let h: Awaited<ReturnType<typeof setupHousehold>>;

beforeEach(async () => {
  await resetDb();
  h = await setupHousehold();
  t.reset();
});

async function istriJoins() {
  const inv = await createInvite(h.ctx, { label: "Istri" });
  await t.send(inv.code, ISTRI);
  const identity = await prisma.telegramIdentity.findUniqueOrThrow({ where: { telegramUserId: BigInt(ISTRI.id) } });
  const member = await prisma.householdMember.findFirstOrThrow({ where: { userId: identity.userId } });
  const ctx: ServiceContext = { householdId: h.household.id, userId: identity.userId, role: member.role, source: "web" };
  return { ctx, userId: identity.userId };
}

const minutesAgo = (m: number) => new Date(Date.now() - m * 60 * 1000);

describe("sesi web habis setelah 30 menit nganggur", () => {
  it("aktif 29 menit lalu masih berlaku dan diperpanjang; 31 menit lalu habis & dihapus", async () => {
    const fresh = await createSession(h.user.id, { userAgent: "Mozilla/5.0 (iPhone)" });
    const stale = await createSession(h.user.id, { userAgent: "Mozilla/5.0 (Windows NT 10.0)" });
    await prisma.session.update({ where: { tokenHash: hashToken(fresh.token) }, data: { lastSeenAt: minutesAgo(29) } });
    await prisma.session.update({ where: { tokenHash: hashToken(stale.token) }, data: { lastSeenAt: minutesAgo(31) } });

    const ok = await validateSessionToken(fresh.token);
    expect(ok).not.toBeNull();
    // Aktivitas memperpanjang: lastSeenAt diperbarui ke sekarang.
    const row = await prisma.session.findUniqueOrThrow({ where: { tokenHash: hashToken(fresh.token) } });
    expect(Date.now() - row.lastSeenAt.getTime()).toBeLessThan(5_000);

    expect(await validateSessionToken(stale.token)).toBeNull();
    expect(await prisma.session.count({ where: { tokenHash: hashToken(stale.token) } })).toBe(0);
  });

  it("aktivitas berulang menjaga sesi tetap hidup lewat dari 30 menit sejak login", async () => {
    const s = await createSession(h.user.id, {});
    await prisma.session.update({ where: { tokenHash: hashToken(s.token) }, data: { createdAt: minutesAgo(90), lastSeenAt: minutesAgo(20) } });
    expect(await validateSessionToken(s.token)).not.toBeNull();
    // 20 menit kemudian (dihitung dari aktivitas terakhir) masih aman.
    await prisma.session.update({ where: { tokenHash: hashToken(s.token) }, data: { lastSeenAt: minutesAgo(20) } });
    expect(await validateSessionToken(s.token)).not.toBeNull();
  });

  it("sesi nganggur tidak muncul di daftar sesi aktif (Pengaturan & Admin)", async () => {
    const live = await createSession(h.user.id, {});
    const idle = await createSession(h.user.id, {});
    await prisma.session.update({ where: { tokenHash: hashToken(idle.token) }, data: { lastSeenAt: new Date(Date.now() - SESSION_IDLE_MS - 60_000) } });
    const liveRow = await prisma.session.findUniqueOrThrow({ where: { tokenHash: hashToken(live.token) } });
    const mine = await listMySessions(h.ctx, liveRow.id);
    expect(mine.map((x) => x.id)).toEqual([liveRow.id]);
    const all = await listAllSessionsForAdmin(h.ctx, liveRow.id);
    expect(all.map((x) => x.id)).toEqual([liveRow.id]);
  });

  it("bot Telegram tidak terpengaruh (tanpa sesi web pun tetap jalan)", async () => {
    await prisma.session.deleteMany();
    await t.send("/saldo");
    expect(t.lastText()).toMatch(/BCA/);
  });
});

describe("target tabungan", () => {
  it("bikin, setor, ambil, tercapai, dan saldo rekening tidak berubah", async () => {
    const before = (await listAccounts(h.ctx)).map((a) => a.balance);
    const g = await createSavingsGoal(h.ctx, { name: "Dana darurat", icon: "🚨", targetAmount: "1jt" });
    expect(Number(g.targetAmount)).toBe(1_000_000);

    const r1 = await addSavingsEntry(h.ctx, g.id, { kind: "deposit", amount: "600rb" });
    expect(r1).toMatchObject({ saved: 600_000, justAchieved: false });
    await expect(addSavingsEntry(h.ctx, g.id, { kind: "withdraw", amount: "700rb" })).rejects.toThrow(/nggak bisa ambil lebih/);
    const r2 = await addSavingsEntry(h.ctx, g.id, { kind: "deposit", amount: 400_000, note: "bonus" });
    expect(r2).toMatchObject({ saved: 1_000_000, justAchieved: true });
    const r3 = await addSavingsEntry(h.ctx, g.id, { kind: "deposit", amount: 50_000 });
    expect(r3.justAchieved).toBe(false);

    const { goal, entries } = await getSavingsGoal(h.ctx, g.id);
    expect(goal).toMatchObject({ saved: 1_050_000, achieved: true, remaining: 0 });
    expect(goal.achievedAt).not.toBeNull();
    expect(entries).toHaveLength(3);

    // Ambil sampai di bawah target → status tercapai dicabut lagi.
    await addSavingsEntry(h.ctx, g.id, { kind: "withdraw", amount: 300_000, note: "servis motor" });
    expect((await getSavingsGoal(h.ctx, g.id)).goal).toMatchObject({ saved: 750_000, achieved: false, achievedAt: null });

    // Label, bukan dompet: saldo rekening & ledger tidak tersentuh.
    expect((await listAccounts(h.ctx)).map((a) => a.balance)).toEqual(before);
    expect(await prisma.transaction.count()).toBe(0);
  });

  it("hapus catatan menyesuaikan progres; setoran yang sudah diambil tidak bisa dihapus duluan", async () => {
    const g = await createSavingsGoal(h.ctx, { name: "Laptop", targetAmount: 10_000_000 });
    const { entry: dep } = await addSavingsEntry(h.ctx, g.id, { kind: "deposit", amount: 2_000_000 });
    const { entry: wd } = await addSavingsEntry(h.ctx, g.id, { kind: "withdraw", amount: 1_500_000 });
    await expect(deleteSavingsEntry(h.ctx, dep.id)).rejects.toThrow(/sudah ada yang diambil/);
    await deleteSavingsEntry(h.ctx, wd.id);
    expect((await getSavingsGoal(h.ctx, g.id)).goal.saved).toBe(2_000_000);
    await deleteSavingsEntry(h.ctx, dep.id);
    expect((await getSavingsGoal(h.ctx, g.id)).goal.saved).toBe(0);
  });

  it("arsip, ubah target, hapus; tenggat menghasilkan saran setoran per bulan", async () => {
    const g = await createSavingsGoal(h.ctx, { name: "Liburan", targetAmount: 12_000_000, targetDate: "2027-05-31" });
    const [st] = await listSavingsGoals(h.ctx, { now: new Date("2026-12-04T03:00:00Z") });
    expect(st).toMatchObject({ monthsLeft: 6, perMonth: 2_000_000 });

    await setSavingsGoalArchived(h.ctx, g.id, true);
    expect(await listSavingsGoals(h.ctx)).toHaveLength(0);
    expect(await listSavingsGoals(h.ctx, { includeArchived: true })).toHaveLength(1);
    await expect(addSavingsEntry(h.ctx, g.id, { kind: "deposit", amount: 1 })).rejects.toThrow(/diarsipkan/);
    await setSavingsGoalArchived(h.ctx, g.id, false);

    await addSavingsEntry(h.ctx, g.id, { kind: "deposit", amount: 3_000_000 });
    await updateSavingsGoal(h.ctx, g.id, { name: "Liburan Bali", targetAmount: 3_000_000 });
    expect((await getSavingsGoal(h.ctx, g.id)).goal).toMatchObject({ name: "Liburan Bali", achieved: true });

    await deleteSavingsGoal(h.ctx, g.id);
    expect(await prisma.savingsGoal.count()).toBe(0);
    expect(await prisma.savingsEntry.count()).toBe(0);
  });

  it("validasi: nama & nominal wajib, viewer tidak bisa menulis", async () => {
    await expect(createSavingsGoal(h.ctx, { name: "", targetAmount: 1 })).rejects.toThrow();
    await expect(createSavingsGoal(h.ctx, { name: "X", targetAmount: 0 })).rejects.toThrow();
    await expect(createSavingsGoal({ ...h.ctx, role: "viewer" }, { name: "X", targetAmount: 1 })).rejects.toThrow(/akses/);
  });

  it("privasi: target pribadi cuma kelihatan pemiliknya, target bersama kelihatan & bisa disetor berdua", async () => {
    const istri = await istriJoins();
    const rafaPribadi = await createSavingsGoal(h.ctx, { name: "Motor impian Rafa", targetAmount: 30_000_000 });
    await addSavingsEntry(h.ctx, rafaPribadi.id, { kind: "deposit", amount: 7_700_000 });
    const istriPribadi = await createSavingsGoal(istri.ctx, { name: "Tas istri", targetAmount: 5_000_000 });
    await addSavingsEntry(istri.ctx, istriPribadi.id, { kind: "deposit", amount: 1_100_000 });
    const bersama = await createSavingsGoal(h.ctx, { name: "Liburan keluarga", targetAmount: 20_000_000, shared: true });

    const names = async (ctx: ServiceContext) => (await listSavingsGoals(ctx)).map((g) => g.name).sort();
    expect(await names(h.ctx)).toEqual(["Liburan keluarga", "Motor impian Rafa"]);
    expect(await names(istri.ctx)).toEqual(["Liburan keluarga", "Tas istri"]);

    // Istri tidak bisa membuka/menyetor/menghapus target pribadi Rafa, dan sebaliknya.
    await expect(getSavingsGoal(istri.ctx, rafaPribadi.id)).rejects.toThrow(/tidak ditemukan/);
    await expect(addSavingsEntry(istri.ctx, rafaPribadi.id, { kind: "deposit", amount: 1 })).rejects.toThrow(/tidak ditemukan/);
    await expect(deleteSavingsGoal(h.ctx, istriPribadi.id)).rejects.toThrow(/tidak ditemukan/);

    // Target bersama: istri setor; tapi ubah/hapus cuma pembuat atau pemilik keluarga.
    const { entry } = await addSavingsEntry(istri.ctx, bersama.id, { kind: "deposit", amount: 500_000 });
    await addSavingsEntry(h.ctx, bersama.id, { kind: "deposit", amount: 1_000_000 });
    const view = await getSavingsGoal(h.ctx, bersama.id);
    expect(view.goal.saved).toBe(1_500_000);
    expect(view.entries.map((e) => e.byName)).toContain("Sari");
    await expect(deleteSavingsGoal(istri.ctx, bersama.id)).rejects.toThrow(/pembuatnya atau pemilik/);
    await expect(updateSavingsGoal(istri.ctx, bersama.id, { name: "Dibajak", targetAmount: 1, shared: true })).rejects.toThrow(/pembuatnya atau pemilik/);
    // Istri boleh hapus catatan setorannya sendiri.
    await deleteSavingsEntry(istri.ctx, entry.id);

    // Mode bersama (transparent) TIDAK membuka target pribadi.
    await prisma.householdMember.updateMany({ where: { userId: h.user.id }, data: { visibility: "transparent" } });
    expect(await names(istri.ctx)).not.toContain("Motor impian Rafa");

    // Dashboard istri tidak memuat target/nominal pribadi Rafa.
    const dash = await getDashboard(istri.ctx);
    expect(JSON.stringify(dash.savings)).not.toMatch(/Motor impian|7700000/);
    expect((await savingsOverview(h.ctx)).saved).toBe(7_700_000 + 1_000_000);
  });
});

describe("bot: target tabungan & credit", () => {
  it("/target, /nabung, /ambil, /tabungan", async () => {
    await t.send("/target Dana darurat 2jt");
    expect(t.lastText()).toMatch(/Dana darurat.*Rp\s?2\.000\.000.*pribadi/s);
    await t.send("/target bersama Liburan Bali 10jt");
    expect(t.lastText()).toMatch(/bersama/);
    expect(await prisma.savingsGoal.findFirst({ where: { name: "Liburan Bali" } })).toMatchObject({ shared: true });

    await t.send("/nabung darurat 500rb");
    expect(t.lastText()).toMatch(/Nabung <b>Rp\s?500\.000<\/b> ke Dana darurat/);
    await t.send("/nabung 100rb");
    expect(t.lastText()).toMatch(/Mau ke target yang mana/);
    await t.send("/nabung mobil 100rb");
    expect(t.lastText()).toMatch(/nggak ketemu/);
    await t.send("/ambil darurat 1jt");
    expect(t.lastText()).toMatch(/nggak bisa ambil lebih/);
    await t.send("/ambil darurat 200rb buat obat");
    expect(t.lastText()).toMatch(/Ambil <b>Rp\s?200\.000<\/b>/);
    await t.send("/nabung darurat 1,7jt");
    expect(t.lastText()).toMatch(/Target tercapai/);

    await t.send("/tabungan");
    expect(t.lastText()).toMatch(/Target tabungan<\/b> \(2\)/);
    expect(t.lastText()).toMatch(/Dana darurat/);
    const entries = await prisma.savingsEntry.findMany({ orderBy: { createdAt: "asc" } });
    expect(entries.map((e) => [e.kind, Number(e.amount), e.note])).toEqual([
      ["deposit", 500_000, null],
      ["withdraw", 200_000, "obat"],
      ["deposit", 1_700_000, null],
    ]);
  });

  it("/start menampilkan credit dengan versi & tahun berjalan", async () => {
    await t.send("/start");
    const year = new Date(Date.now() + 7 * 3600_000).getUTCFullYear();
    expect(t.lastText()).toContain(`© ${year} CRYPT · Kasku v${APP_VERSION}`);
    await t.send("/bantuan");
    expect(t.lastText()).not.toContain("CRYPT");
  });
});
