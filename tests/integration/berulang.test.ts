import { beforeEach, describe, expect, it } from "vitest";
import { jakartaMidnight } from "@/lib/dates";
import { prisma } from "@/server/db";
import { deliverPendingNotifications, generateReminders } from "@/server/notifications/reminders";
import { getAccount } from "@/server/services/accounts";
import { createDebt } from "@/server/services/debts";
import { createRecurringRule, generateRecurringDrafts, setRecurringActive } from "@/server/services/recurring";
import { resetDb, setupHousehold } from "./helpers";
import { createTestBot } from "./telegram-harness";

const t = createTestBot();
let h: Awaited<ReturnType<typeof setupHousehold>>;

beforeEach(async () => {
  await resetDb();
  h = await setupHousehold();
  t.reset();
});

const at = (y: number, m: number, d: number, hour = 8) => new Date(jakartaMidnight(y, m, d).getTime() + hour * 3600_000);

async function kos() {
  return createRecurringRule(h.ctx, {
    name: "Kos",
    type: "expense",
    amount: "1,5jt",
    categoryId: h.food.id,
    fromAccountId: h.bca.id,
    frequency: "monthly",
    day: 5,
    startDate: "2026-12-01",
  });
}

describe("transaksi berulang", () => {
  it("jatuh tempo → satu draf (tidak dobel), belum mengubah saldo", async () => {
    const rule = await kos();
    expect(rule.nextDueAt).toEqual(jakartaMidnight(2026, 12, 5));
    expect(await generateRecurringDrafts(h.ctx, at(2026, 12, 4))).toEqual([]);
    const drafts = await generateRecurringDrafts(h.ctx, at(2026, 12, 5));
    expect(drafts).toHaveLength(1);
    expect(await generateRecurringDrafts(h.ctx, at(2026, 12, 5, 9))).toEqual([]);
    const tx = await prisma.transaction.findUniqueOrThrow({ where: { id: drafts[0]!.transactionId } });
    expect(tx.status).toBe("draft");
    expect(Number(tx.amount)).toBe(1_500_000);
    expect((await getAccount(h.ctx, h.bca.id)).balance).toBe(10_000_000);
    expect((await prisma.recurringRule.findUniqueOrThrow({ where: { id: rule.id } })).nextDueAt).toEqual(jakartaMidnight(2027, 1, 5));
  });

  it("susulan setelah worker mati, dan berhenti setelah N kali", async () => {
    const rule = await createRecurringRule(h.ctx, {
      name: "Cicilan HP", type: "expense", amount: 500_000, categoryId: h.food.id, fromAccountId: h.bca.id,
      frequency: "monthly", day: 10, startDate: "2026-12-01", count: 2,
    });
    const drafts = await generateRecurringDrafts(h.ctx, at(2027, 3, 1));
    expect(drafts.map((d) => d.dueAt)).toEqual([jakartaMidnight(2026, 12, 10), jakartaMidnight(2027, 1, 10)]);
    const after = await prisma.recurringRule.findUniqueOrThrow({ where: { id: rule.id } });
    expect(after.isActive).toBe(false);
    expect(after.remainingCount).toBe(0);
  });

  it("notifikasi dengan tombol, Catat → masuk saldo; pengingat sekali besoknya", async () => {
    await t.send("/start");
    await kos();
    await generateReminders(at(2026, 12, 5));
    const n = await prisma.notification.findFirstOrThrow({ where: { kind: "recurring_due" } });
    expect(n.body).toContain("Kos");
    expect(n.body).toContain("Rp1.500.000");
    const sent: { html: string; markup: unknown }[] = [];
    await deliverPendingNotifications(async (_c, html, markup) => void sent.push({ html, markup }), at(2026, 12, 5));
    expect(sent).toHaveLength(1);
    const kb = (sent[0]!.markup as { inline_keyboard: { text: string; callback_data: string }[][] }).inline_keyboard.flat();
    expect(kb.map((b) => b.text)).toEqual(["✅ Catat", "✏️ Ubah nominal", "⏭ Lewati"]);

    // Belum dipencet: besok diingatkan sekali saja.
    await generateReminders(at(2026, 12, 6));
    await generateReminders(at(2026, 12, 7));
    expect(await prisma.notification.count({ where: { kind: "recurring_reminder" } })).toBe(1);
    expect(await prisma.transaction.count({ where: { status: "confirmed" } })).toBe(0);

    await t.press(kb[0]!.callback_data);
    expect((await getAccount(h.ctx, h.bca.id)).balance).toBe(8_500_000);
  });

  it("Lewati → draf dihapus, saldo tetap", async () => {
    await kos();
    const [d] = await generateRecurringDrafts(h.ctx, at(2026, 12, 5));
    await t.press(`rec:skip:${d!.transactionId}`);
    expect(t.lastText()).toContain("dilewati");
    expect((await prisma.transaction.findUniqueOrThrow({ where: { id: d!.transactionId } })).deletedAt).not.toBeNull();
    expect((await getAccount(h.ctx, h.bca.id)).balance).toBe(10_000_000);
  });

  it("cicilan: konfirmasi mengurangi sisa hutang; pengingat hutang biasa tidak dobel; lunas → berhenti", async () => {
    const debt = await createDebt(h.ctx, { direction: "payable", counterparty: "Dealer Motor", principalAmount: 2_000_000, startDate: at(2026, 11, 1) });
    const rule = await createRecurringRule(h.ctx, {
      name: "Cicilan motor", type: "debt_payment", amount: 1_000_000, debtId: debt.id, fromAccountId: h.bca.id,
      frequency: "monthly", day: 5, startDate: "2026-12-01",
    });
    const [d1] = await generateRecurringDrafts(h.ctx, at(2026, 12, 5));
    await t.press(`tx:save:${d1!.transactionId}`);
    expect(Number((await prisma.debt.findUniqueOrThrow({ where: { id: debt.id } })).remainingAmount)).toBe(1_000_000);
    const [d2] = await generateRecurringDrafts(h.ctx, at(2027, 1, 5));
    await t.press(`tx:save:${d2!.transactionId}`);
    expect((await prisma.debt.findUniqueOrThrow({ where: { id: debt.id } })).status).toBe("paid");
    await generateRecurringDrafts(h.ctx, at(2027, 2, 5));
    expect((await prisma.recurringRule.findUniqueOrThrow({ where: { id: rule.id } })).isActive).toBe(false);
  });

  it("dijeda lalu aktif lagi: jadwal terlewat tidak disusul", async () => {
    const rule = await kos();
    await setRecurringActive(h.ctx, rule.id, false);
    expect(await generateRecurringDrafts(h.ctx, at(2026, 12, 5))).toEqual([]);
    await prisma.recurringRule.update({ where: { id: rule.id }, data: { nextDueAt: jakartaMidnight(2026, 1, 5) } });
    const back = await setRecurringActive(h.ctx, rule.id, true);
    expect(back.nextDueAt.getTime()).toBeGreaterThan(Date.now() - 86400_000);
  });
});

describe("bot: transaksi berulang", () => {
  it("berulang kos 1,5jt tiap tgl 5 pakai bca → aturan tersimpan; /berulang menampilkannya", async () => {
    await t.send("berulang bayar sewa kos 1,5jt tiap tgl 5 pakai bca");
    expect(t.lastText()).toContain("🔁 Tersimpan");
    expect(t.lastText()).toContain("tiap tanggal 5");
    const rule = await prisma.recurringRule.findFirstOrThrow();
    expect(Number(rule.amount)).toBe(1_500_000);
    expect(rule.fromAccountId).toBe(h.bca.id);
    expect(rule.type).toBe("expense");
    await t.send("/berulang");
    expect(t.lastText()).toContain("Rp1.500.000");
    await t.press(`rec:delrule:${rule.id}`);
    expect(await prisma.recurringRule.count()).toBe(0);
  });

  it("tanpa rekening → diminta melengkapi, tidak tersimpan", async () => {
    await t.send("langganan kopi 55rb tiap tgl 12");
    expect(t.lastText()).toContain("Masih kurang");
    expect(await prisma.recurringRule.count()).toBe(0);
  });
});
