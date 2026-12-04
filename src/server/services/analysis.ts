/**
 * Analisa keuangan pribadi untuk satu periode (dipakai bot: "analisa bulan ini").
 * Tanpa AI: semua angka & saran dari aturan sederhana. Tidak mengubah DB.
 */
import { jakartaParts } from "@/lib/dates";
import { baselineWindows, type AnalysisRange } from "@/lib/analysis-period";
import { prisma } from "../db";
import type { ServiceContext } from "../context";
import { listBudgetStatus } from "./budgets";
import { businessOf, loadBusinesses, loadLines, personalLines, type BusinessInfo, type RawLine } from "./reports";
import { isSpike, spikeSettings } from "./trends";

export interface AnalysisCategory {
  categoryId: string | null;
  name: string;
  icon: string | null;
  total: number;
  share: number;
  /** Rata-rata 3 periode sebelumnya (panjang sama). */
  average: number;
  spike: boolean;
}

export interface AnalysisTx {
  id: string;
  occurredAt: Date;
  amount: number;
  label: string;
}

export interface AnalysisResult {
  range: AnalysisRange;
  income: number;
  expense: number;
  net: number;
  /** (masuk − keluar) / masuk; null bila belum ada pemasukan. */
  savingsRate: number | null;
  prev: { income: number; expense: number };
  categories: AnalysisCategory[];
  biggest: AnalysisTx[];
  dailyAverage: number;
  /** Week: tanggal paling boros; month: hari dalam seminggu dengan rata-rata tertinggi. */
  busiest: { label: string; amount: number } | null;
  merchants: { label: string; total: number; count: number }[];
  businesses: { name: string; icon: string | null; income: number; expense: number; profit: number }[];
  notes: string[];
  empty: boolean;
}

const WEEKDAYS = ["Minggu", "Senin", "Selasa", "Rabu", "Kamis", "Jumat", "Sabtu"];

function round2(n: number) {
  return Math.round(n * 100) / 100;
}

function sumKinds(lines: ReturnType<typeof personalLines>) {
  let income = 0;
  let expense = 0;
  for (const l of lines) {
    if (l.kind === "income") income += l.amount;
    else expense += l.amount;
  }
  return { income: round2(income), expense: round2(expense) };
}

type Cat = { id: string; name: string; icon: string | null; parentId: string | null };

function rootOf(catById: Map<string, Cat>, id: string): Cat | undefined {
  let c = catById.get(id);
  for (let i = 0; i < 5 && c?.parentId; i++) c = catById.get(c.parentId) ?? c;
  return c;
}

/** Pengeluaran pribadi per kategori induk; baris usaha (mis. "Modal Usaha Toko") jadi baris sendiri. */
function expenseByRoot(lines: ReturnType<typeof personalLines>, catById: Map<string, Cat>) {
  const out = new Map<string, { categoryId: string | null; name: string; icon: string | null; total: number }>();
  for (const l of lines) {
    if (l.kind !== "expense") continue;
    let key: string;
    let row: { categoryId: string | null; name: string; icon: string | null };
    if (l.business) {
      key = `biz:${l.business.id}`;
      row = { categoryId: null, name: l.business.label, icon: l.business.icon };
    } else if (l.categoryId && rootOf(catById, l.categoryId)) {
      const r = rootOf(catById, l.categoryId)!;
      key = r.id;
      row = { categoryId: r.id, name: r.name, icon: r.icon };
    } else {
      key = "none";
      row = { categoryId: null, name: "Tanpa kategori", icon: null };
    }
    const e = out.get(key) ?? { ...row, total: 0 };
    e.total += l.amount;
    out.set(key, e);
  }
  return out;
}

function businessTotals(raw: RawLine[], businesses: BusinessInfo[]) {
  const by = new Map(businesses.map((b) => [b.id, { name: b.name, icon: b.icon, income: 0, expense: 0, profit: 0 }]));
  for (const l of raw) {
    if (l.type === "transfer") continue;
    const id = businessOf(l);
    const b = id ? by.get(id) : undefined;
    if (!b) continue;
    if (l.type === "expense") b.expense += l.amount;
    else b.income += l.amount;
  }
  return [...by.values()]
    .map((b) => ({ ...b, income: round2(b.income), expense: round2(b.expense), profit: round2(b.income - b.expense) }))
    .filter((b) => b.income > 0 || b.expense > 0);
}

/** Saran berbasis aturan, urut prioritas; maksimal 2. */
export function buildNotes(input: {
  income: number;
  expense: number;
  categories: AnalysisCategory[];
  biggest: AnalysisTx[];
  budget?: { name: string; ratio: number; elapsed: number } | null;
  fmt: (n: number) => string;
}): string[] {
  const notes: string[] = [];
  const { income, expense, fmt } = input;
  if (expense > 0 && income === 0) notes.push("Belum ada pemasukan tercatat di periode ini.");
  else if (income > 0 && expense > income) notes.push(`Pengeluaran lebih besar dari pemasukan, kurang ${fmt(expense - income)}.`);
  if (input.budget) {
    const b = input.budget;
    notes.push(`Anggaran ${b.name} sudah terpakai ${Math.round(b.ratio * 100)}%, padahal bulan baru jalan ${Math.round(b.elapsed * 100)}%.`);
  }
  const spike = input.categories.find((c) => c.spike);
  if (spike) {
    const pct = spike.average > 0 ? Math.round(((spike.total - spike.average) / spike.average) * 100) : 0;
    notes.push(`${spike.name} di atas biasanya (+${pct}%, biasanya ${fmt(spike.average)}).`);
  }
  const top = input.biggest[0];
  if (top && expense > 0 && input.biggest.length > 1 && top.amount / expense > 0.3) {
    notes.push(`Satu transaksi (${top.label}) makan ${Math.round((top.amount / expense) * 100)}% dari pengeluaran.`);
  }
  return notes.slice(0, 2);
}

export async function analyzePeriod(ctx: ServiceContext, range: AnalysisRange, fmt: (n: number) => string, now = new Date()): Promise<AnalysisResult> {
  const base = baselineWindows(range, 3);
  const [businesses, categories, settings, cur, prevRaw, ...baseRaw] = await Promise.all([
    loadBusinesses(ctx),
    prisma.category.findMany({ where: { householdId: ctx.householdId }, select: { id: true, name: true, icon: true, parentId: true } }),
    spikeSettings(ctx.householdId),
    loadLines(ctx, range.start, range.end),
    loadLines(ctx, range.prevStart, range.prevEnd),
    ...base.map((w) => loadLines(ctx, w.start, w.end)),
  ]);
  const catById = new Map(categories.map((c) => [c.id, c]));
  const curLines = personalLines(cur, businesses);
  const totals = sumKinds(curLines);
  const prev = sumKinds(personalLines(prevRaw, businesses));

  // Kategori + pembanding "biasanya" (3 periode sebelumnya, panjang sama).
  const curCats = expenseByRoot(curLines, catById);
  const baseCats = baseRaw.map((r) => expenseByRoot(personalLines(r, businesses), catById));
  // Lonjakan hanya bila riwayat sudah mencakup jendela pembanding tertua.
  const earliest = await prisma.transaction.findFirst({
    where: { householdId: ctx.householdId, status: "confirmed", deletedAt: null },
    orderBy: { occurredAt: "asc" },
    select: { occurredAt: true },
  });
  const hasBaseline = Boolean(earliest && base.length && earliest.occurredAt < base[base.length - 1]!.end);
  const cats: AnalysisCategory[] = [...curCats.entries()]
    .map(([key, c]) => {
      const average = round2(baseCats.reduce((a, m) => a + (m.get(key)?.total ?? 0), 0) / Math.max(1, baseCats.length));
      const total = round2(c.total);
      return {
        ...c,
        total,
        share: totals.expense > 0 ? total / totals.expense : 0,
        average,
        spike: hasBaseline && c.categoryId !== null && isSpike(total, average, settings),
      };
    })
    .filter((c) => c.total > 0)
    .sort((a, b) => b.total - a.total);

  // Detail transaksi pengeluaran pribadi (bukan usaha) untuk pola & transaksi terbesar.
  const perTx = new Map<string, number>();
  for (const l of curLines) {
    if (l.kind !== "expense" || l.business) continue;
    for (const id of l.tids) perTx.set(id, (perTx.get(id) ?? 0) + l.amount / l.tids.length);
  }
  const txs = perTx.size
    ? await prisma.transaction.findMany({
        where: { id: { in: [...perTx.keys()] } },
        select: { id: true, occurredAt: true, description: true, merchant: true, category: { select: { name: true } } },
      })
    : [];
  const items: AnalysisTx[] = txs.map((t) => ({
    id: t.id,
    occurredAt: t.occurredAt,
    amount: round2(perTx.get(t.id) ?? 0),
    label: (t.merchant || t.description || t.category?.name || "Transaksi").trim(),
  }));
  const biggest = [...items].sort((a, b) => b.amount - a.amount).slice(0, 3);

  const personalExpense = items.reduce((a, t) => a + t.amount, 0);
  const dailyAverage = range.days > 0 ? round2(personalExpense / range.days) : 0;
  let busiest: AnalysisResult["busiest"] = null;
  if (items.length) {
    if (range.granularity === "week") {
      const byDay = new Map<string, number>();
      for (const t of items) {
        const p = jakartaParts(t.occurredAt);
        const key = `${WEEKDAYS[new Date(Date.UTC(p.year, p.month - 1, p.day)).getUTCDay()]} ${p.day}/${p.month}`;
        byDay.set(key, (byDay.get(key) ?? 0) + t.amount);
      }
      const [label, amount] = [...byDay.entries()].sort((a, b) => b[1] - a[1])[0]!;
      busiest = { label, amount: round2(amount) };
    } else {
      const sums = Array(7).fill(0) as number[];
      const counts = Array(7).fill(0) as number[];
      for (let d = 0; d < range.days; d++) {
        const p = jakartaParts(new Date(range.start.getTime() + d * 86400000 + 12 * 3600000));
        counts[new Date(Date.UTC(p.year, p.month - 1, p.day)).getUTCDay()]! += 1;
      }
      for (const t of items) {
        const p = jakartaParts(t.occurredAt);
        sums[new Date(Date.UTC(p.year, p.month - 1, p.day)).getUTCDay()]! += t.amount;
      }
      let best = -1;
      for (let i = 0; i < 7; i++) {
        const avg = counts[i] ? sums[i]! / counts[i]! : 0;
        if (avg > 0 && (best < 0 || avg > sums[best]! / counts[best]!)) best = i;
      }
      if (best >= 0) busiest = { label: WEEKDAYS[best]!, amount: round2(sums[best]! / counts[best]!) };
    }
  }

  const merchantMap = new Map<string, { label: string; total: number; count: number }>();
  for (const t of txs) {
    const label = (t.merchant || t.description || "").trim();
    if (!label) continue;
    const key = label.toLowerCase().replace(/[^\p{L}\p{N} ]/gu, "").replace(/\s+/g, " ");
    const m = merchantMap.get(key) ?? { label, total: 0, count: 0 };
    m.total += perTx.get(t.id) ?? 0;
    m.count += 1;
    merchantMap.set(key, m);
  }
  const merchants = [...merchantMap.values()]
    .map((m) => ({ ...m, total: round2(m.total) }))
    .sort((a, b) => b.total - a.total)
    .slice(0, 3);

  // Anggaran lebih cepat dari waktu: hanya untuk bulan yang sedang berjalan.
  let budget: { name: string; ratio: number; elapsed: number } | null = null;
  const np = jakartaParts(now);
  const sp = jakartaParts(range.start);
  if (range.running && range.granularity === "month" && np.year === sp.year && np.month === sp.month) {
    const status = await listBudgetStatus(ctx);
    const monthDays = new Date(Date.UTC(np.year, np.month, 0)).getUTCDate();
    const elapsed = np.day / monthDays;
    const ahead = status.items.find((b) => b.amount > 0 && b.ratio >= 0.5 && b.ratio > elapsed + 0.15);
    if (ahead) budget = { name: ahead.name, ratio: ahead.ratio, elapsed };
  }

  const notes = buildNotes({ income: totals.income, expense: totals.expense, categories: cats, biggest, budget, fmt });
  return {
    range,
    income: totals.income,
    expense: totals.expense,
    net: round2(totals.income - totals.expense),
    savingsRate: totals.income > 0 ? (totals.income - totals.expense) / totals.income : null,
    prev,
    categories: cats,
    biggest,
    dailyAverage,
    busiest,
    merchants,
    businesses: businessTotals(cur, businesses),
    notes,
    empty: totals.income === 0 && totals.expense === 0 && cur.length === 0,
  };
}
