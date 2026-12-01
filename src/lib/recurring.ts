/**
 * Jadwal transaksi berulang (murni, tanpa DB): hitung jatuh tempo & baca
 * jadwal dari teks bot ("tiap tgl 5", "tiap senin", "tiap tahun 17 agustus").
 * Semua tanggal = 00:00 WIB.
 */
import { addDays, jakartaMidnight, jakartaParts, startOfJakartaDay, startOfJakartaWeek } from "./dates";

export type Frequency = "weekly" | "monthly" | "yearly";

export interface Schedule {
  frequency: Frequency;
  /** monthly/yearly: tanggal 1–31; weekly: 1=Senin … 7=Minggu. */
  day: number;
  /** yearly: bulan 1–12. */
  month?: number | null;
}

export const WEEKDAY_NAMES = ["Senin", "Selasa", "Rabu", "Kamis", "Jumat", "Sabtu", "Minggu"];
const MONTH_NAMES = ["Januari", "Februari", "Maret", "April", "Mei", "Juni", "Juli", "Agustus", "September", "Oktober", "November", "Desember"];

function daysInMonth(year: number, month: number) {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

function clampDate(year: number, month: number, day: number) {
  return jakartaMidnight(year, month, Math.min(day, daysInMonth(year, month)));
}

/** Jatuh tempo pertama pada atau setelah `from` (dibulatkan ke awal hari WIB). */
export function dueOnOrAfter(s: Schedule, from: Date): Date {
  const start = startOfJakartaDay(from);
  const p = jakartaParts(start);
  switch (s.frequency) {
    case "weekly": {
      const d = addDays(startOfJakartaWeek(start), s.day - 1);
      return d < start ? addDays(d, 7) : d;
    }
    case "monthly": {
      const d = clampDate(p.year, p.month, s.day);
      if (d >= start) return d;
      const n = p.month === 12 ? { y: p.year + 1, m: 1 } : { y: p.year, m: p.month + 1 };
      return clampDate(n.y, n.m, s.day);
    }
    case "yearly": {
      const m = s.month ?? 1;
      const d = clampDate(p.year, m, s.day);
      return d >= start ? d : clampDate(p.year + 1, m, s.day);
    }
  }
}

/** Jatuh tempo berikutnya setelah `due`. */
export function nextDue(s: Schedule, due: Date): Date {
  return dueOnOrAfter(s, addDays(startOfJakartaDay(due), 1));
}

export function describeSchedule(s: Schedule): string {
  switch (s.frequency) {
    case "weekly":
      return `tiap ${WEEKDAY_NAMES[s.day - 1] ?? "minggu"}`;
    case "monthly":
      return `tiap tanggal ${s.day}`;
    case "yearly":
      return `tiap ${s.day} ${MONTH_NAMES[(s.month ?? 1) - 1]}`;
  }
}

const WEEKDAYS: Record<string, number> = { senin: 1, selasa: 2, rabu: 3, kamis: 4, jumat: 5, sabtu: 6, minggu: 7, ahad: 7 };
const MONTHS: Record<string, number> = {
  januari: 1, jan: 1, februari: 2, feb: 2, maret: 3, mar: 3, april: 4, apr: 4, mei: 5, juni: 6, jun: 6, juli: 7, jul: 7,
  agustus: 8, agu: 8, agt: 8, september: 9, sep: 9, oktober: 10, okt: 10, november: 11, nov: 11, desember: 12, des: 12,
};

export interface ParsedRecurring extends Schedule {
  /** Jumlah kali (mis. cicilan 12x), null = tanpa batas. */
  count: number | null;
  /** Sisa teks tanpa kata jadwal, untuk dibaca parser transaksi biasa. */
  rest: string;
}

/**
 * Baca jadwal dari teks yang sudah dinormalisasi (huruf kecil, tanpa tanda baca).
 * Null bila tidak ada kata jadwal ("tiap/setiap/per").
 */
export function parseRecurringText(t: string, now = new Date()): ParsedRecurring | null {
  let rest = ` ${t} `;
  const cut = (re: RegExp) => {
    rest = rest.replace(re, " ");
  };
  const today = jakartaParts(now);
  let count: number | null = null;
  const c = /\bselama (\d{1,3}) ?(?:x|kali|bulan|bln|minggu|pekan|tahun)\b/.exec(rest) ?? /\b(\d{1,3}) ?(?:x|kali)\b/.exec(rest);
  if (c) {
    count = Number(c[1]);
    cut(new RegExp(`\\b${c[0]}\\b`));
  }

  // tiap tahun 17 agustus / tiap tanggal 17 agustus
  const y = /\b(?:tiap|setiap|per) tahun(?: (?:tgl|tanggal))? (\d{1,2}) ([a-z]+)\b/.exec(rest) ?? /\b(?:tiap|setiap) (?:tgl|tanggal) (\d{1,2}) ([a-z]+)\b/.exec(rest);
  if (y && MONTHS[y[2]!]) {
    cut(new RegExp(y[0]));
    return { frequency: "yearly", day: clampDay(Number(y[1])), month: MONTHS[y[2]!]!, count, rest: tidy(rest) };
  }
  if (/\b(?:tiap|setiap|per) tahun\b/.test(rest)) {
    cut(/\b(?:tiap|setiap|per) tahun\b/);
    return { frequency: "yearly", day: today.day, month: today.month, count, rest: tidy(rest) };
  }

  // tiap tgl 5 / setiap tanggal 25 / tiap bulan tgl 5 / tgl 5 tiap bulan
  const m =
    /\b(?:tiap|setiap|per) (?:bulan |bln )?(?:tgl|tanggal) (\d{1,2})\b/.exec(rest) ??
    /\b(?:tgl|tanggal) (\d{1,2}) (?:tiap|setiap|per) (?:bulan|bln)\b/.exec(rest);
  if (m) {
    cut(new RegExp(m[0]));
    return { frequency: "monthly", day: clampDay(Number(m[1])), count, rest: tidy(rest) };
  }
  if (/\b(?:tiap|setiap|per) (?:bulan|bln)\b|\bbulanan\b/.test(rest)) {
    cut(/\b(?:tiap|setiap|per) (?:bulan|bln)\b|\bbulanan\b/);
    return { frequency: "monthly", day: today.day, count, rest: tidy(rest) };
  }

  // tiap senin / tiap minggu / mingguan
  const w =
    /\b(?:tiap|setiap) (?:minggu |pekan )?(?:hari )?(senin|selasa|rabu|kamis|jumat|sabtu|ahad)\b/.exec(rest) ??
    /\b(?:tiap|setiap) (?:minggu |pekan )?hari (minggu)\b/.exec(rest);
  if (w) {
    cut(new RegExp(w[0]));
    return { frequency: "weekly", day: WEEKDAYS[w[1]!]!, count, rest: tidy(rest) };
  }
  if (/\b(?:tiap|setiap|per) (?:minggu|pekan)\b|\bmingguan\b/.test(rest)) {
    cut(/\b(?:tiap|setiap|per) (?:minggu|pekan)\b|\bmingguan\b/);
    const wd = new Date(Date.UTC(today.year, today.month - 1, today.day)).getUTCDay();
    return { frequency: "weekly", day: wd === 0 ? 7 : wd, count, rest: tidy(rest) };
  }
  return null;
}

function clampDay(d: number) {
  return Math.min(31, Math.max(1, d));
}

function tidy(s: string) {
  return s.replace(/\s+/g, " ").trim();
}
