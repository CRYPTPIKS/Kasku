/**
 * Dapur = pos/label belanja bersama (tanpa saldo). Fungsi murni untuk status
 * anggaran total Dapur per bulan.
 */

export const DAPUR_WARN_RATIO = 0.8;

export type DapurLevel = "none" | "ok" | "warn" | "over";

export interface DapurBudgetStatus {
  /** Batas bulan ini; null = belum diatur. */
  budget: number | null;
  spent: number;
  /** Sisa (bisa minus kalau kelewatan); null kalau belum ada anggaran. */
  remaining: number | null;
  ratio: number;
  level: DapurLevel;
  /** Sisa per hari sampai akhir bulan (hanya bulan berjalan & masih ada sisa). */
  dailyAllowance: number;
}

export function dapurBudgetStatus(input: { spent: number; budget: number | null; daysLeft: number }): DapurBudgetStatus {
  const spent = Math.round(input.spent * 100) / 100;
  const budget = input.budget !== null && input.budget > 0 ? input.budget : null;
  if (budget === null) return { budget: null, spent, remaining: null, ratio: 0, level: "none", dailyAllowance: 0 };
  const remaining = budget - spent;
  const ratio = spent / budget;
  const level: DapurLevel = ratio >= 1 ? "over" : ratio >= DAPUR_WARN_RATIO ? "warn" : "ok";
  const dailyAllowance = input.daysLeft > 0 && remaining > 0 ? remaining / input.daysLeft : 0;
  return { budget, spent, remaining, ratio, level, dailyAllowance };
}

/** Ambang peringatan yang baru terlewati (null kalau belum/sudah dikabari). */
export function dapurAlertThreshold(level: DapurLevel, notified: { at80: boolean; at100: boolean }): 80 | 100 | null {
  if (level === "over" && !notified.at100) return 100;
  if (level === "warn" && !notified.at80) return 80;
  return null;
}
