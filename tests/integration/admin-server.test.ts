/**
 * Panel admin server (versi publik): daftar keluarga tanpa angka keuangan,
 * nonaktifkan keluarga (bot, dashboard, pengingat berhenti; data tetap), /privasi.
 */
import { beforeEach, describe, expect, it } from "vitest";
import { prisma } from "@/server/db";
import type { ServiceContext } from "@/server/context";
import { login } from "@/server/auth/login";
import { createSession, validateSessionToken } from "@/server/auth/session";
import { listHouseholdsForAdmin, setHouseholdDisabled } from "@/server/services/admin";
import { completeAccountSetup } from "@/server/services/family";
import { createSignupCode } from "@/server/services/signup";
import { createTransaction } from "@/server/services/transactions";
import { listAccounts } from "@/server/services/accounts";
import { deliverPendingNotifications } from "@/server/notifications/reminders";
import { resetDb, setupHousehold } from "./helpers";
import { createTestBot } from "./telegram-harness";

const RAFA_TG = 111111;
const BUDI = { id: 555555, first_name: "Budi" };
const t = createTestBot(RAFA_TG);
let a: Awaited<ReturnType<typeof setupHousehold>>;

beforeEach(async () => {
  await resetDb();
  a = await setupHousehold();
  t.reset();
});

async function budiSignsUp() {
  const code = await createSignupCode(a.ctx);
  await t.send(code.code, BUDI);
  const identity = await prisma.telegramIdentity.findUniqueOrThrow({ where: { telegramUserId: BigInt(BUDI.id) } });
  const member = await prisma.householdMember.findFirstOrThrow({ where: { userId: identity.userId } });
  const ctx: ServiceContext = { householdId: member.householdId, userId: identity.userId, role: member.role, source: "web" };
  const token = /token=([\w-]+)/.exec(t.lastText())![1]!;
  return { ctx, userId: identity.userId, token };
}

describe("daftar keluarga untuk admin", () => {
  it("menampilkan keluarga, anggota & aktivitas tanpa nominal atau isi transaksi", async () => {
    const b = await budiSignsUp();
    const [acc] = await listAccounts(b.ctx);
    await createTransaction(b.ctx, { type: "expense", amount: 987_654, occurredAt: new Date(), fromAccountId: acc!.id, description: "rahasia Budi" });
    const rows = await listHouseholdsForAdmin(a.ctx);
    expect(rows).toHaveLength(2);
    const budi = rows.find((r) => r.id === b.ctx.householdId)!;
    expect(budi).toMatchObject({ name: "Keuangan Budi", isMine: false, transactionCount: 1, signupLabel: "Uji coba" });
    expect(budi.members).toEqual([{ name: "Budi", role: "owner", telegram: "Budi", hasLogin: false }]);
    expect(budi.lastActivityAt).not.toBeNull();
    expect(rows.find((r) => r.isMine)?.id).toBe(a.household.id);
    expect(JSON.stringify(rows)).not.toMatch(/987654|rahasia|Tunai|BCA/);
  });

  it("selain admin server ditolak", async () => {
    const b = await budiSignsUp();
    await expect(listHouseholdsForAdmin(b.ctx)).rejects.toThrow("khusus admin server");
    await expect(setHouseholdDisabled(b.ctx, a.household.id, true)).rejects.toThrow("khusus admin server");
  });

  it("keluarga admin sendiri tidak bisa dinonaktifkan", async () => {
    await expect(setHouseholdDisabled(a.ctx, a.household.id, true)).rejects.toThrow("tidak bisa dinonaktifkan");
  });
});

describe("nonaktifkan keluarga", () => {
  it("bot, login, sesi & notifikasi berhenti; data tetap; bisa diaktifkan lagi", async () => {
    const b = await budiSignsUp();
    await completeAccountSetup({ token: b.token, email: "budi@contoh.test", password: "kata-sandi-budi-1" });
    const session = await createSession(b.userId, {});
    await prisma.telegramIdentity.updateMany({ where: { telegramUserId: BigInt(BUDI.id) }, data: { chatId: 2n } });
    await prisma.notification.create({ data: { householdId: b.ctx.householdId, channel: "telegram", kind: "x", title: "x", body: "halo Budi", scheduledAt: new Date("2026-01-01T00:00:00Z") } });

    await setHouseholdDisabled(a.ctx, b.ctx.householdId, true);

    t.reset();
    await t.send("makan 20rb", BUDI);
    expect(t.lastText()).toContain("dinonaktifkan admin");
    expect(await prisma.transaction.count({ where: { householdId: b.ctx.householdId } })).toBe(0);
    await expect(login({ email: "budi@contoh.test", password: "kata-sandi-budi-1" })).rejects.toThrow("dinonaktifkan");
    expect(await validateSessionToken(session.token)).toBeNull();
    const sent: bigint[] = [];
    await deliverPendingNotifications(async (chatId) => void sent.push(chatId), new Date("2026-12-01T05:00:00Z"));
    expect(sent).toHaveLength(0);
    expect(await prisma.account.count({ where: { householdId: b.ctx.householdId } })).toBeGreaterThan(0);
    // Rafa tetap jalan normal.
    t.reset();
    await t.send("/saldo");
    expect(t.lastText()).not.toContain("dinonaktifkan");

    await setHouseholdDisabled(a.ctx, b.ctx.householdId, false);
    expect(await validateSessionToken(session.token)).not.toBeNull();
    t.reset();
    await t.send("makan 20rb", BUDI);
    expect(t.lastText()).not.toContain("dinonaktifkan");
    await deliverPendingNotifications(async (chatId) => void sent.push(chatId), new Date("2026-12-01T05:00:00Z"));
    // chatId ikut diperbarui waktu Budi kirim pesan lagi.
    expect(sent).toContain(BigInt(BUDI.id));
  });
});

describe("/privasi", () => {
  it("bisa dibaca siapa saja, termasuk orang yang belum daftar", async () => {
    await t.send("/privasi", { id: 999999, first_name: "Calon" });
    expect(t.lastText()).toContain("Privasi di Kasku");
    expect(t.lastText()).toContain("Keluarga lain di server yang sama tidak bisa melihat");
    expect(t.lastText()).toContain("/privasi");
    expect(await prisma.telegramIdentity.count({ where: { telegramUserId: 999999n } })).toBe(0);
  });

  it("pesan selamat datang peserta menyebut /privasi", async () => {
    await budiSignsUp();
    expect(t.lastText()).toContain("/privasi");
  });
});
