/** Satu baris mutasi rekening hasil baca file bank (sebelum jadi transaksi). */
export interface StatementRow {
  /** Kunci stabil untuk deteksi impor ganda (file sama diimpor dua kali). */
  key: string;
  /** Waktu transaksi (WIB). */
  occurredAt: Date;
  amount: number;
  direction: "debit" | "credit";
  /** Keterangan lengkap dari bank, sudah dirapikan. */
  description: string;
  /** Nama pihak/merchant bila bisa ditebak (mis. "ARMADACOM", "BRIMOLA Supply Chain Pertamina"). */
  merchant: string | null;
  /** Petunjuk jenis: penarikan tunai, transfer antarbank, top up e-wallet, biaya, bunga. */
  hint: "cash_withdrawal" | "cash_deposit" | "transfer" | "topup" | "fee" | "interest" | null;
  /** Teks petunjuk rekening lawan (nama bank/e-wallet/nomor) untuk mencari rekening sendiri. */
  counterpartHint: string | null;
}

export interface Statement {
  bank: "bca" | "bri";
  accountNumber: string | null;
  rows: StatementRow[];
  /** Saldo awal/akhir & total dari bank untuk pengecekan. */
  opening: number | null;
  closing: number | null;
  /** Peringatan pembacaan (mis. total tidak cocok). */
  warnings: string[];
}

export function round2(n: number) {
  return Math.round(n * 100) / 100;
}

/** "1,234,567.89" → 1234567.89 */
export function parseEnAmount(s: string): number {
  return round2(Number(s.replace(/,/g, "")));
}
