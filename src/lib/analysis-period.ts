/**
 * Periode untuk fitur "analisa" di bot. Murni (tanpa DB) supaya mudah dites.
 *
 * Perbandingan adil: periode yang masih berjalan (minggu/bulan ini) dibanding
 * jumlah hari yang sama di awal periode sebelumnya.
 */
import { addDays, addMonthsJakarta, formatMonth, jakartaMidnight, jakartaParts, monthRange, startOfJakartaDay, startOfJakartaWeek } from "./dates";

export type AnalysisPeriod =
  | { kind: "week" | "last_week" | "month" | "last_month" }
  | { kind: "named_month"; year: number; month: number }
  | { kind: "last_n_months"; n: number };

export interface AnalysisRange {
  label: string;
  /** Label pembanding, mis. "minggu lalu (hari yang sama)". */
  prevLabel: string;
  start: Date;
  /** Akhir eksklusif; untuk periode berjalan = besok 00:00 WIB. */
  end: Date;
  prevStart: Date;
  prevEnd: Date;
  /** Jumlah hari yang dianalisa. */
  days: number;
  /** "week": hari paling boros = tanggal; selain itu = hari dalam seminggu. */
  granularity: "week" | "month";
  /** Masih berjalan (dipotong sampai hari ini). */
  running: boolean;
}

const MONTHS: Record<string, number> = {
  januari: 1, jan: 1, februari: 2, feb: 2, pebruari: 2, maret: 3, mar: 3, april: 4, apr: 4, mei: 5,
  juni: 6, jun: 6, juli: 7, jul: 7, agustus: 8, agu: 8, agt: 8, ags: 8, aug: 8, september: 9, sep: 9, sept: 9,
  oktober: 10, okt: 10, oct: 10, november: 11, nov: 11, nopember: 11, desember: 12, des: 12, dec: 12,
};

export const ANALYSIS_TRIGGER = /\b(analisa|analisis|analisi|analisanya|analisisnya|evaluasi|evaluasiin)\b/;

/** Ambil periode dari teks yang sudah dinormalisasi (huruf kecil). Bawaan: bulan ini. */
export function parseAnalysisPeriod(t: string, now = new Date()): AnalysisPeriod {
  const n = /\b(\d{1,2}) ?(bulan|bln) (terakhir|belakangan|kebelakang|ke belakang)\b/.exec(t);
  if (n) return { kind: "last_n_months", n: Math.min(12, Math.max(1, Number(n[1]))) };
  if (/\b(minggu|pekan) (lalu|kemar[ie]n|kemaren)\b/.test(t)) return { kind: "last_week" };
  if (/\b(minggu|pekan) (ini|sekarang)\b|\bmingguan\b/.test(t)) return { kind: "week" };
  if (/\bbulan (lalu|kemar[ie]n|kemaren)\b/.test(t)) return { kind: "last_month" };
  for (const word of t.split(" ")) {
    const m = MONTHS[word];
    if (!m) continue;
    const y = new RegExp(`\\b${word} (20\\d\\d)\\b`).exec(t);
    const p = jakartaParts(now);
    let year = y ? Number(y[1]) : p.year;
    if (!y && m > p.month) year -= 1; // "analisa oktober" di bulan Maret → Oktober tahun lalu
    if (year === p.year && m === p.month) return { kind: "month" };
    return { kind: "named_month", year, month: m };
  }
  return { kind: "month" };
}

function shift(year: number, month: number, delta: number) {
  const d = new Date(Date.UTC(year, month - 1 + delta, 1));
  return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1 };
}

function dayCount(a: Date, b: Date) {
  return Math.round((b.getTime() - a.getTime()) / 86400000);
}

export function resolveAnalysisPeriod(period: AnalysisPeriod, now = new Date()): AnalysisRange {
  const p = jakartaParts(now);
  const tomorrow = addDays(startOfJakartaDay(now), 1);
  switch (period.kind) {
    case "week":
    case "last_week": {
      const thisWeek = startOfJakartaWeek(now);
      if (period.kind === "last_week") {
        const start = addDays(thisWeek, -7);
        return { label: "minggu lalu", prevLabel: "minggu sebelumnya", start, end: thisWeek, prevStart: addDays(start, -7), prevEnd: start, days: 7, granularity: "week", running: false };
      }
      const days = dayCount(thisWeek, tomorrow);
      const prevStart = addDays(thisWeek, -7);
      return { label: "minggu ini", prevLabel: days < 7 ? `${days} hari pertama minggu lalu` : "minggu lalu", start: thisWeek, end: tomorrow, prevStart, prevEnd: addDays(prevStart, days), days, granularity: "week", running: true };
    }
    case "month": {
      const { start, end } = monthRange(p.year, p.month);
      const e = tomorrow < end ? tomorrow : end;
      const days = dayCount(start, e);
      const prev = shift(p.year, p.month, -1);
      const pr = monthRange(prev.year, prev.month);
      const prevEnd = addDays(pr.start, days) < pr.end ? addDays(pr.start, days) : pr.end;
      return {
        label: `bulan ini (${formatMonth(p.year, p.month)})`,
        prevLabel: `${formatMonth(prev.year, prev.month)} tgl 1–${dayCount(pr.start, prevEnd)}`,
        start, end: e, prevStart: pr.start, prevEnd, days, granularity: "month", running: e < end,
      };
    }
    case "last_month":
    case "named_month": {
      const m = period.kind === "named_month" ? { year: period.year, month: period.month } : shift(p.year, p.month, -1);
      const r = monthRange(m.year, m.month);
      const prev = shift(m.year, m.month, -1);
      const pr = monthRange(prev.year, prev.month);
      const running = r.end > now;
      const end = running ? (tomorrow < r.end ? tomorrow : r.end) : r.end;
      return {
        label: formatMonth(m.year, m.month), prevLabel: formatMonth(prev.year, prev.month),
        start: r.start, end, prevStart: pr.start, prevEnd: pr.end, days: dayCount(r.start, end), granularity: "month", running,
      };
    }
    case "last_n_months": {
      const n = period.n;
      const thisMonth = jakartaMidnight(p.year, p.month, 1);
      const start = addMonthsJakarta(thisMonth, -n, 1);
      const prevStart = addMonthsJakarta(thisMonth, -2 * n, 1);
      return {
        label: `${n} bulan terakhir`, prevLabel: `${n} bulan sebelumnya`,
        start, end: thisMonth, prevStart, prevEnd: start, days: dayCount(start, thisMonth), granularity: "month", running: false,
      };
    }
  }
}

/** Rentang pembanding "biasanya": `count` jendela sebelumnya dengan panjang sama, dari belakang. */
export function baselineWindows(r: AnalysisRange, count = 3): { start: Date; end: Date }[] {
  const out: { start: Date; end: Date }[] = [];
  const len = r.end.getTime() - r.start.getTime();
  if (r.granularity === "week") {
    for (let i = 1; i <= count; i++) {
      const start = addDays(r.start, -7 * i);
      out.push({ start, end: new Date(start.getTime() + len) });
    }
    return out;
  }
  // Bulanan: geser per jumlah bulan yang dicakup, potong sesuai jumlah hari berjalan.
  const sp = jakartaParts(r.start);
  const months = Math.max(1, Math.round(r.days / 30));
  for (let i = 1; i <= count; i++) {
    const s = shift(sp.year, sp.month, -months * i);
    const start = jakartaMidnight(s.year, s.month, 1);
    const fullEnd = addMonthsJakarta(start, months, 1);
    const cut = r.running ? addDays(start, r.days) : fullEnd;
    out.push({ start, end: cut < fullEnd ? cut : fullEnd });
  }
  return out;
}
