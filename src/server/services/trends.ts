/**
 * Tren pengeluaran per kategori & deteksi lonjakan.
 *
 * Polanya mengikuti insight "Spending Exceeded Average" (Yodlee): pengeluaran
 * kategori bulan berjalan dibandingkan rata-rata 3 bulan penuh sebelumnya, dan
 * baru dianggap lonjakan bila melewati ambang persen DAN selisih nominal
 * minimal. Hanya pengeluaran pribadi; sub-kategori digabung ke induknya.
 */
import { jakartaParts, monthRange } from "@/lib/dates";
import { prisma } from "../db";
import type { ServiceContext } from "../context";
import { loadBusinesses, loadLines, personalLines } from "./reports";

export const BASELINE_MONTHS = 3;

export interface SpikeSettings {
  /** Ambang persen di atas rata-rata (mis. 20 = 20%). */
  pct: number;
  /** Selisih minimal dari rata-rata (Rupiah). */
  minAmount: number;
}

export interface CategoryTrend {
  categoryId: string;
  name: string;
  icon: string | null;
  color: string | null;
  /** Total per bulan, urut sama dengan `months`; elemen terakhir = bulan berjalan. */
  series: number[];
  current: number;
  /** Rata-rata 3 bulan penuh sebelum bulan berjalan. */
  average: number;
  /** Perubahan relatif terhadap rata-rata (0.38 = +38%), null bila belum ada pembanding. */
  change: number | null;
  spike: boolean;
}

export interface TrendReport {
  months: string[];
  items: CategoryTrend[];
  /** false bila riwayat belum mencapai 3 bulan penuh: lonjakan tidak dihitung. */
  hasBaseline: boolean;
  settings: SpikeSettings;
}

/** Aturan lonjakan: di atas rata-rata + pct% DAN selisih ≥ minAmount. Rata-rata 0 tidak dihitung. */
export function isSpike(current: number, average: number, s: SpikeSettings): boolean {
  if (average <= 0) return false;
  return current > average * (1 + s.pct / 100) && current - average >= s.minAmount;
}

function monthKeyOf(year: number, month: number) {
  return `${year}-${String(month).padStart(2, "0")}`;
}

function shiftMonth(year: number, month: number, delta: number) {
  const d = new Date(Date.UTC(year, month - 1 + delta, 1));
  return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1 };
}

export async function spikeSettings(householdId: string): Promise<SpikeSettings & { enabled: boolean }> {
  const h = await prisma.household.findUniqueOrThrow({
    where: { id: householdId },
    select: { spikeAlertEnabled: true, spikeThresholdPct: true, spikeMinAmount: true },
  });
  return { enabled: h.spikeAlertEnabled, pct: h.spikeThresholdPct, minAmount: h.spikeMinAmount };
}

/**
 * Tren `months` bulan terakhir (termasuk bulan berjalan) per kategori
 * pengeluaran, diurutkan dari yang terbesar.
 */
export async function categoryTrends(ctx: ServiceContext, opts: { now?: Date; months?: number; settings?: SpikeSettings } = {}): Promise<TrendReport> {
  const now = opts.now ?? new Date();
  const p = jakartaParts(now);
  const span = Math.max(opts.months ?? 6, BASELINE_MONTHS + 1);
  const keys: string[] = [];
  for (let i = span - 1; i >= 0; i--) {
    const m = shiftMonth(p.year, p.month, -i);
    keys.push(monthKeyOf(m.year, m.month));
  }
  const first = shiftMonth(p.year, p.month, -(span - 1));
  const from = monthRange(first.year, first.month).start;
  const to = monthRange(p.year, p.month).end;
  // Riwayat dianggap cukup bila sudah ada transaksi di bulan pertama pembanding.
  const baselineReady = (() => {
    const b = shiftMonth(p.year, p.month, -BASELINE_MONTHS);
    return monthRange(b.year, b.month).end;
  })();

  const [raw, businesses, categories, earliest, stored] = await Promise.all([
    loadLines(ctx, from, to),
    loadBusinesses(ctx),
    prisma.category.findMany({ where: { householdId: ctx.householdId }, select: { id: true, name: true, icon: true, color: true, parentId: true } }),
    prisma.transaction.findFirst({
      where: { householdId: ctx.householdId, status: "confirmed", deletedAt: null },
      orderBy: { occurredAt: "asc" },
      select: { occurredAt: true },
    }),
    opts.settings ? Promise.resolve(null) : spikeSettings(ctx.householdId),
  ]);
  const settings = opts.settings ?? { pct: stored!.pct, minAmount: stored!.minAmount };
  const catById = new Map(categories.map((c) => [c.id, c]));
  const rootOf = (id: string) => {
    let c = catById.get(id);
    for (let i = 0; i < 5 && c?.parentId; i++) c = catById.get(c.parentId) ?? c;
    return c;
  };

  const table = new Map<string, number[]>();
  const index = new Map(keys.map((k, i) => [k, i]));
  for (const l of personalLines(raw, businesses)) {
    if (l.kind !== "expense" || l.business || !l.categoryId) continue;
    const root = rootOf(l.categoryId);
    const i = index.get(l.month);
    if (!root || i === undefined) continue;
    const row = table.get(root.id) ?? keys.map(() => 0);
    row[i]! += l.amount;
    table.set(root.id, row);
  }

  const hasBaseline = Boolean(earliest && earliest.occurredAt < baselineReady);
  const round = (n: number) => Math.round(n * 100) / 100;
  const items: CategoryTrend[] = [];
  for (const [id, row] of table) {
    const c = catById.get(id)!;
    const series = row.map(round);
    const current = series[series.length - 1]!;
    const base = series.slice(-1 - BASELINE_MONTHS, -1);
    const average = round(base.reduce((a, x) => a + x, 0) / BASELINE_MONTHS);
    items.push({
      categoryId: id,
      name: c.name,
      icon: c.icon,
      color: c.color,
      series,
      current,
      average,
      change: hasBaseline && average > 0 ? round((current - average) / average) : null,
      spike: hasBaseline && isSpike(current, average, settings),
    });
  }
  items.sort((a, b) => b.current + b.average - (a.current + a.average));
  return { months: keys.slice(-(opts.months ?? 6)), items: items.map((i) => ({ ...i, series: i.series.slice(-(opts.months ?? 6)) })), hasBaseline, settings };
}
