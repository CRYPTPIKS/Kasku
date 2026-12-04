/**
 * Urai argumen perintah bot target tabungan:
 *   /nabung dana darurat 500rb      → { name: "dana darurat", amount: 500000 }
 *   /ambil liburan 1jt buat tiket   → nominal diambil, sisanya nama (+ catatan setelah "buat"/"untuk")
 *   /target bersama Liburan Bali 15jt → { name: "Liburan Bali", amount: 15000000, shared: true }
 */
import { findAmounts, type AmountMatch } from "./amount";

export interface SavingsCommand {
  name: string;
  amount: number | null;
  note: string | null;
  shared: boolean;
}

/** Nominal bersatuan (rb/jt) atau ber-"Rp" lebih dipercaya; kalau tidak ada, angka terakhir. */
function pickAmount(found: AmountMatch[]): AmountMatch | null {
  if (!found.length) return null;
  return found.find((a) => a.hasUnit || a.hasCurrency) ?? found[found.length - 1]!;
}

export function parseSavingsCommand(text: string): SavingsCommand {
  let rest = text.trim();
  let shared = false;
  const sharedRe = /^(bersama|berdua|keluarga)\b\s*/i;
  if (sharedRe.test(rest)) {
    shared = true;
    rest = rest.replace(sharedRe, "");
  }
  const amount = pickAmount(findAmounts(rest));
  let note: string | null = null;
  if (amount) rest = `${rest.slice(0, amount.start)} ${rest.slice(amount.end)}`;
  const noteMatch = /\s(?:buat|untuk|utk|catatan:?)\s+(.+)$/i.exec(` ${rest}`);
  if (noteMatch) {
    note = noteMatch[1]!.trim() || null;
    rest = ` ${rest}`.slice(0, noteMatch.index).trim();
  }
  const name = rest.replace(/\s+/g, " ").replace(/^[-:,\s]+|[-:,\s]+$/g, "").trim();
  return { name, amount: amount && amount.value > 0 ? amount.value : null, note, shared };
}
