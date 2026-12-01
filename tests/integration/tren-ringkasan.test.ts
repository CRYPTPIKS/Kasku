import { beforeEach, describe, expect, it } from "vitest";
import { addDays, addMonthsJakarta, jakartaMidnight, jakartaParts, startOfJakartaWeek } from "@/lib/dates";
import { prisma } from "@/server/db";
import { generateReminders } from "@/server/notifications/reminders";
import { dailySummaryText, dueSummaries, weeklySummaryText } from "@/server/notifications/summaries";
import { updateNotificationSettings } from "@/server/services/notification-settings";
import { createTransaction } from "@/server/services/transactions";
import { categoryTrends, isSpike } from "@/server/services/trends";
import { resetDb, setupHousehold } from "./helpers";
import { createTestBot } from "./telegram-harness";

const t = createTestBot();
let h: Awaited<ReturnType<typeof setupHousehold>>;

beforeEach(async () => {
  await resetDb();
  h = await setupHousehold();
  t.reset();
});

/** Tanggal 10 bulan ke-(n) sebelum bulan berjalan, jam 12.00 WIB. */
const monthsAgo = (n: number, now = new Date()) => {
  const start = jakartaMidnight(jakartaParts(now).year, jakartaParts(now).month, 1);
  return new Date(addMonthsJakarta(start, -n, 10).getTime() + 5 * 3600_000);
};
/** Hari ini jam hh:mm WIB. */
const todayAt = (hour: number, minute = 0) => {
  const p = jakartaParts(new Date());
  return new Date(jakartaMidnight(p.year, p.month, p.day).getTime() + (hour * 60 + minute) * 60_000);
};

const spend = (amount: number, occurredAt: Date, categoryId = h.food.id, description = "makan") =>
  createTransaction(h.ctx, { type: "expense", amount, occurredAt, categoryId, fromAccountId: h.bca.id, description });

describe("aturan lonjakan", () => {
  it("persen DAN nominal minimal harus terpenuhi", () => {
    const s = { pct: 20, minAmount: 100_000 };
    expect(isSpike(250_000, 100_000, s)).toBe(true);
    expect(isSpike(150_000, 100_000, s)).toBe(false); // +50% tapi selisih cuma 50rb
    expect(isSpike(1_150_000, 1_000_000, s)).toBe(false); // selisih 150rb tapi cuma +15%
    expect(isSpike(500_000, 0, s)).toBe(false); // belum ada pembanding
  });

  it("jadwal ringkasan", () => {
    const at = (iso: string) => dueSummaries(new Date(iso));
    expect(at("2026-12-15T01:05:00Z").daily).toBe("daily:2026-12-15"); // 08.05 WIB
    expect(at("2026-12-15T00:55:00Z").daily).toBeNull(); // 07.55 WIB
    expect(at("2026-12-13T12:00:00Z").weekly).toBe("weekly:2026-12-13"); // Minggu 19.00 WIB
    expect(at("2026-12-14T12:00:00Z").weekly).toBeNull(); // Senin
  });
});

describe("tren kategori", () => {
  it("rata-rata 3 bulan, sub-kategori digabung ke induk, lonjakan terdeteksi", async () => {
    for (const n of [3, 2, 1]) await spend(100_000, monthsAgo(n));
    await spend(400_000, monthsAgo(4)); // di luar pembanding
    const kopi = await prisma.category.create({ data: { householdId: h.household.id, name: "Kopi", kind: "expense", parentId: h.food.id } });
    await spend(200_000, monthsAgo(0));
    await spend(50_000, monthsAgo(0), kopi.id, "kopi");
    await spend(300_000, monthsAgo(0), h.groceries.id, "belanja"); // kategori baru: tidak dianggap lonjakan

    const r = await categoryTrends(h.ctx);
    expect(r.hasBaseline).toBe(true);
    expect(r.months).toHaveLength(6);
    const food = r.items.find((i) => i.categoryId === h.food.id)!;
    expect(food.current).toBe(250_000);
    expect(food.average).toBe(100_000);
    expect(food.change).toBe(1.5);
    expect(food.spike).toBe(true);
    expect(food.series.slice(-4)).toEqual([100_000, 100_000, 100_000, 250_000]);
    expect(r.items.find((i) => i.categoryId === h.groceries.id)!.spike).toBe(false);
  });

  it("riwayat belum 3 bulan: tidak ada lonjakan", async () => {
    await spend(100_000, monthsAgo(1));
    await spend(900_000, monthsAgo(0));
    const r = await categoryTrends(h.ctx);
    expect(r.hasBaseline).toBe(false);
    expect(r.items.every((i) => !i.spike && i.change === null)).toBe(true);
  });
});

describe("ringkasan & peringatan", () => {
  it("ringkasan harian: kosong tidak dikirim, ada isi dikirim sekali", async () => {
    const now = todayAt(8, 5);
    expect(await dailySummaryText(h.ctx, now)).toBeNull();
    await generateReminders(now);
    expect(await prisma.notification.count({ where: { kind: "daily_summary" } })).toBe(0);

    await spend(75_000, addDays(todayAt(12), -1));
    const text = (await dailySummaryText(h.ctx, now))!;
    expect(text).toContain("Ringkasan kemarin");
    expect(text).toContain("Rp75.000");
    await generateReminders(now);
    await generateReminders(addDays(now, 0)); // jalan lagi: tidak dobel
    expect(await prisma.notification.count({ where: { kind: "daily_summary" } })).toBe(1);
  });

  it("ringkasan mingguan dibanding minggu lalu", async () => {
    const monday = startOfJakartaWeek(todayAt(12));
    const sunday1930 = new Date(addDays(monday, 6).getTime() + 19.5 * 3600_000);
    await spend(200_000, new Date(monday.getTime() + 12 * 3600_000));
    await spend(100_000, new Date(addDays(monday, -7).getTime() + 12 * 3600_000));
    const text = (await weeklySummaryText(h.ctx, sunday1930))!;
    expect(text).toContain("Ringkasan minggu ini");
    expect(text).toContain("Rp200.000");
    expect(text).toContain("▲ 100%");
    await generateReminders(sunday1930);
    expect(await prisma.notification.count({ where: { kind: "weekly_summary" } })).toBe(1);
  });

  it("peringatan lonjakan sekali per bulan, ikut saklar & ambang", async () => {
    for (const n of [3, 2, 1]) await spend(100_000, monthsAgo(n));
    await spend(250_000, monthsAgo(0));
    const now = todayAt(10);
    await generateReminders(now);
    await generateReminders(now);
    const n = await prisma.notification.findMany({ where: { kind: "category_spike" } });
    expect(n).toHaveLength(1);
    expect(n[0]!.body).toContain("Makan &amp; Minum");
    expect(n[0]!.body).toContain("+150%");

    await prisma.notification.deleteMany({});
    await updateNotificationSettings(h.ctx, { dailySummaryEnabled: false, weeklySummaryEnabled: false, spikeAlertEnabled: true, spikeThresholdPct: 200, spikeMinAmount: 0 });
    await generateReminders(now);
    expect(await prisma.notification.count({ where: { kind: "category_spike" } })).toBe(0);

    await updateNotificationSettings(h.ctx, { dailySummaryEnabled: false, weeklySummaryEnabled: false, spikeAlertEnabled: false, spikeThresholdPct: 20, spikeMinAmount: 0 });
    await generateReminders(now);
    expect(await prisma.notification.count({ where: { kind: "category_spike" } })).toBe(0);
  });

  it("validasi pengaturan & hak akses", async () => {
    const base = { dailySummaryEnabled: true, weeklySummaryEnabled: true, spikeAlertEnabled: true, spikeMinAmount: 0 };
    await expect(updateNotificationSettings(h.ctx, { ...base, spikeThresholdPct: 1 })).rejects.toThrow();
    await expect(updateNotificationSettings({ ...h.ctx, role: "viewer" }, { ...base, spikeThresholdPct: 20 })).rejects.toThrow();
  });
});

describe("bot: tren", () => {
  it("/tren dan 'tren makan'", async () => {
    for (const n of [3, 2, 1]) await spend(100_000, monthsAgo(n));
    await spend(250_000, monthsAgo(0));
    await t.send("/tren");
    expect(t.lastText()).toContain("Tren pengeluaran bulan ini");
    expect(t.lastText()).toContain("🔺");
    expect(t.lastText()).toContain("▲150%");
    await t.send("tren makan gimana?");
    expect(t.lastText()).toContain("Tren 🍜 Makan &amp; Minum");
    expect(t.lastText()).toContain("Rata-rata 3 bulan sebelumnya: <b>Rp100.000</b>");
  });
});
