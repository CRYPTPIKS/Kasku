/**
 * Parser pesan dompet keluarga (murni, tanpa I/O).
 *
 *   "transfer istri 5jt, dapur 4jt jajan 1jt"  → uang dapur 4jt + uang jajan 1jt
 *                                                 (dua-duanya masuk dompet pribadi istri)
 *   "transfer istri dapur 3jt dari bca"        → uang dapur 3jt (sumber BCA)
 *   "setor dapur 500rb"                        → dikenali, tapi Dapur sudah bukan dompet
 *                                                 (bot menjelaskan, tidak dicatat)
 */
import { formatRupiah } from "../money";
import { findAmounts } from "./amount";

export type WalletTarget = "dapur" | "pribadi";

export interface WalletPart {
  target: WalletTarget;
  amount: number;
}

export type WalletCommand =
  | { kind: "split"; total: number | null; parts: WalletPart[]; fromHint: string | null; defaultedToDapur: boolean }
  | { kind: "deposit"; amount: number; fromHint: string | null }
  | { kind: "error"; message: string };

const SPLIT_RE = /^(?:transfer|tf|trf|kirim|kasih|gajian|jatah)\s+(?:ke\s+|buat\s+|untuk\s+)?(?:istri|suami|pasangan|bini|nyonya|ayang)\b/i;
const DEPOSIT_RE = /^(?:setor|tambah|isi|masukin|masukkan)\s+(?:ke\s+|uang\s+)?dapur\b/i;
const DAPUR_RE = /\bdapur\b/i;
const PRIBADI_RE = /\b(?:jajan|pribadi|pegangan|pribadinya|uang\s+saku)\b/i;

function targetOf(label: string): WalletTarget | null {
  const d = label.search(DAPUR_RE);
  const p = label.search(PRIBADI_RE);
  if (d < 0 && p < 0) return null;
  if (d < 0) return "pribadi";
  if (p < 0) return "dapur";
  // Dua-duanya ada: ambil kata kunci yang paling dekat dengan nominal (paling akhir).
  return d > p ? "dapur" : "pribadi";
}

/** Kata setelah "dari" (mis. "dari bca") untuk menebak rekening sumber. */
function fromHintOf(text: string): string | null {
  const m = /\bdari\s+([\p{L}\p{N}][\p{L}\p{N} ]{0,30}?)(?=\s*(?:[,;.]|$|\d))/iu.exec(text);
  return m ? m[1]!.trim().toLowerCase() : null;
}

/** Kenali perintah dompet keluarga; null bila bukan. */
export function parseWalletText(input: string): WalletCommand | null {
  const text = input.trim();
  if (DEPOSIT_RE.test(text)) {
    const amt = findAmounts(text)[0];
    if (!amt || amt.value <= 0) return { kind: "error", message: "Nominalnya berapa? Contoh: <code>setor dapur 500rb</code>" };
    return { kind: "deposit", amount: amt.value, fromHint: fromHintOf(text) };
  }
  const head = SPLIT_RE.exec(text);
  if (!head) return null;
  const rest = text.slice(head[0].length);
  const fromHint = fromHintOf(rest);
  if (findAmounts(rest).filter((a) => a.value > 0).length === 0) {
    return { kind: "error", message: "Nominalnya berapa? Contoh: <code>transfer istri 5jt, dapur 4jt jajan 1jt</code>" };
  }
  let total: number | null = null;
  const parts: WalletPart[] = [];
  let first = true;
  // Per potongan (dipisah koma/titik koma/"dan"): "dapur 4jt", "1jt jajan", "dapur 4jt jajan 1jt".
  for (const seg of rest.split(/[,;]|\bdan\b/i)) {
    const amounts = findAmounts(seg).filter((a) => a.value > 0);
    amounts.forEach((a, j) => {
      const before = seg.slice(j === 0 ? 0 : amounts[j - 1]!.end, a.start);
      const after = j === amounts.length - 1 ? seg.slice(a.end) : "";
      // Kata kunci sebelum nominal didahulukan ("dapur 4jt"); kalau kosong, lihat sesudahnya ("4jt dapur").
      const target = targetOf(before) ?? targetOf(after);
      if (target) parts.push({ target, amount: a.value });
      else if (first) total = a.value;
      else parts.push({ target: "dapur", amount: a.value });
      first = false;
    });
  }
  // Gabungkan bagian dengan tujuan yang sama.
  const merged: WalletPart[] = [];
  for (const p of parts) {
    const m = merged.find((x) => x.target === p.target);
    if (m) m.amount += p.amount;
    else merged.push({ ...p });
  }
  if (merged.length === 0 && total !== null) {
    return { kind: "split", total, parts: [{ target: "dapur", amount: total }], fromHint, defaultedToDapur: true };
  }
  const sum = merged.reduce((a, p) => a + p.amount, 0);
  if (total !== null && Math.round(sum * 100) !== Math.round((total as number) * 100)) {
    const diff = (total as number) - sum;
    // Satu tujuan disebut tanpa nominal sisanya: "transfer istri 5jt, dapur 4jt, sisanya jajan".
    const restTarget = /\bsisa(?:nya)?\b/i.test(rest) ? targetOf(rest.slice(rest.search(/\bsisa/i))) : null;
    if (diff > 0 && restTarget && !merged.some((p) => p.target === restTarget)) {
      merged.push({ target: restTarget, amount: diff });
    } else {
      return { kind: "error", message: `Pecahannya belum pas: total ${fmt(total as number)}, tapi bagian-bagiannya ${fmt(sum)}. Coba lagi ya.` };
    }
  }
  return { kind: "split", total: total ?? sum, parts: merged, fromHint, defaultedToDapur: false };
}

function fmt(n: number) {
  return formatRupiah(n);
}

/**
 * Tanda Dapur yang disebut eksplisit di teks pengeluaran: "dapur" → true,
 * "pribadi" → false, tidak disebut → null (ikut kategori). Kata "jajan" diabaikan
 * karena sering jadi keterangan biasa ("jajan bakso").
 */
export function dapurMention(text: string): boolean | null {
  const explicit = targetOf(text.replace(/\bjajan\b/gi, ""));
  return explicit === null ? null : explicit === "dapur";
}
