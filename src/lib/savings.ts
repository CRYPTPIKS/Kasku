/**
 * Hitungan progres target tabungan (murni, tanpa I/O).
 * Target tabungan = label/catatan, bukan dompet: setoran & ambil tidak mengubah saldo rekening.
 */
import { jakartaParts } from "./dates";

export interface SavingsProgress {
  saved: number;
  target: number;
  remaining: number;
  /** 0..n (bisa > 1 kalau lebih dari target). */
  ratio: number;
  achieved: boolean;
  /** Sisa bulan sampai tenggat (bulan berjalan dihitung), null kalau tanpa tenggat. */
  monthsLeft: number | null;
  /** Saran setoran per bulan biar kekejar (dibulatkan ke atas per seribu), null kalau tanpa tenggat / sudah tercapai. */
  perMonth: number | null;
  overdue: boolean;
}

/** Jumlah bulan dari bulan `now` sampai bulan `deadline` (WIB), termasuk keduanya. Minimal 0. */
export function monthsUntil(deadline: Date, now = new Date()): number {
  const a = jakartaParts(now);
  const b = jakartaParts(deadline);
  return Math.max(0, (b.year - a.year) * 12 + (b.month - a.month) + 1);
}

export function savingsProgress(input: { saved: number; target: number; targetDate?: Date | null; now?: Date }): SavingsProgress {
  const now = input.now ?? new Date();
  const saved = Math.round(input.saved * 100) / 100;
  const target = input.target;
  const remaining = Math.max(0, Math.round((target - saved) * 100) / 100);
  const achieved = target > 0 && saved >= target;
  const ratio = target > 0 ? saved / target : 0;
  const hasDeadline = Boolean(input.targetDate);
  const overdue = hasDeadline && !achieved && input.targetDate!.getTime() < now.getTime();
  const monthsLeft = hasDeadline ? monthsUntil(input.targetDate!, now) : null;
  const perMonth = hasDeadline && !achieved && monthsLeft && monthsLeft > 0 ? Math.ceil(remaining / monthsLeft / 1000) * 1000 : null;
  return { saved, target, remaining, ratio, achieved, monthsLeft, perMonth, overdue };
}

/** Jumlahkan setoran (+) dan ambil (−). */
export function sumEntries(entries: { kind: "deposit" | "withdraw"; amount: number }[]): number {
  return Math.round(entries.reduce((s, e) => s + (e.kind === "deposit" ? e.amount : -e.amount), 0) * 100) / 100;
}

/** Normalisasi nama buat cocokkan target dari bot ("dana darurat" ~ "Dana Darurat 🚨"). */
export function goalKey(name: string): string {
  return name
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^\p{L}\p{N} ]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Cari target yang paling cocok dengan teks: sama persis dulu, lalu awalan, lalu
 * mengandung. Kalau teks kosong & cuma ada satu target, pakai itu. Hasil ganda = null + kandidat.
 */
export function matchGoal<T extends { name: string }>(goals: T[], query: string): { goal: T | null; candidates: T[] } {
  const q = goalKey(query);
  if (!q) return goals.length === 1 ? { goal: goals[0]!, candidates: goals } : { goal: null, candidates: goals };
  for (const test of [(k: string) => k === q, (k: string) => k.startsWith(q), (k: string) => k.includes(q) || q.includes(k)]) {
    const hits = goals.filter((g) => {
      const k = goalKey(g.name);
      return k.length > 0 && test(k);
    });
    if (hits.length === 1) return { goal: hits[0]!, candidates: hits };
    if (hits.length > 1) return { goal: null, candidates: hits };
  }
  return { goal: null, candidates: [] };
}
