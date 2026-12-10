/**
 * Parser teks struk belanja Indonesia (hasil OCR) berbasis aturan.
 * Mengambil merchant, tanggal, total, subtotal, pajak, diskon, biaya layanan,
 * metode pembayaran, dan item bila memungkinkan.
 */
import { normalizeNumber } from "./amount";

export interface ReceiptItem {
  name: string;
  qty: number | null;
  unitPrice: number | null;
  total: number;
}

export interface ReceiptData {
  merchant: string | null;
  occurredAt: Date | null;
  total: number | null;
  subtotal: number | null;
  tax: number | null;
  discount: number | null;
  serviceCharge: number | null;
  paymentMethod: string | null;
  items: ReceiptItem[];
  /** 0..1, perkiraan keyakinan terhadap total. */
  confidence: number;
  /**
   * Nominal lain yang mungkin total (hasil cek silang), untuk tombol pilihan cepat
   * kalau total kurang yakin. Kosong kalau semua sumber sepakat.
   */
  alternatives: number[];
}

const KNOWN_MERCHANTS: [RegExp, string][] = [
  [/indomaret/i, "Indomaret"],
  [/alfamidi/i, "Alfamidi"],
  [/alfamart/i, "Alfamart"],
  [/lawson/i, "Lawson"],
  [/family\s*mart/i, "FamilyMart"],
  [/superindo/i, "Superindo"],
  [/hypermart/i, "Hypermart"],
  [/transmart/i, "Transmart"],
  [/lotte\s*mart/i, "Lotte Mart"],
  [/giant/i, "Giant"],
  [/ranch\s*market/i, "Ranch Market"],
  [/starbucks/i, "Starbucks"],
  [/mcdonald|mc\s*donald/i, "McDonald's"],
  [/\bkfc\b/i, "KFC"],
  [/janji\s*jiwa/i, "Janji Jiwa"],
  [/kopi\s*kenangan/i, "Kopi Kenangan"],
  [/pertamina|spbu/i, "SPBU Pertamina"],
  [/guardian/i, "Guardian"],
  [/watsons/i, "Watsons"],
  [/ace\s*hardware/i, "ACE Hardware"],
  [/informa/i, "Informa"],
  [/uniqlo/i, "Uniqlo"],
  [/rita\s*(pasaraya|supermall)|ritelindo/i, "Rita Pasaraya"],
  [/rocket\s*chicken/i, "Rocket Chicken"],
  [/gacoan/i, "Mie Gacoan"],
  [/hokben|hoka\s*hoka\s*bento/i, "HokBen"],
  [/richeese/i, "Richeese Factory"],
  [/point\s*coffee/i, "Point Coffee"],
];

const PAYMENT_METHODS: [RegExp, string][] = [
  // Q sering terbaca O/G/0 di struk thermal.
  [/\b[qog0]ris\b/i, "QRIS"],
  [/\bgo-?pay\b/i, "GoPay"],
  [/\bovo\b/i, "OVO"],
  [/\bdana\b/i, "DANA"],
  [/shopee\s*pay/i, "ShopeePay"],
  [/link\s*aja/i, "LinkAja"],
  [/kartu\s*kredit|credit\s*card|\bvisa\b|master\s*card/i, "Kartu kredit"],
  [/\bdebit\b|\bdebet\b|\bedc\b/i, "Kartu debit"],
  [/\bflazz\b|e-?money|brizzi|tapcash/i, "Uang elektronik"],
  [/\btunai\b|\bcash\b/i, "Tunai"],
];

const MONTHS: Record<string, number> = {
  jan: 1, januari: 1, january: 1,
  feb: 2, februari: 2, february: 2, peb: 2,
  mar: 3, maret: 3, march: 3,
  apr: 4, april: 4,
  mei: 5, may: 5,
  jun: 6, juni: 6, june: 6,
  jul: 7, juli: 7, july: 7,
  agu: 8, agt: 8, ags: 8, agustus: 8, aug: 8, august: 8,
  sep: 9, sept: 9, september: 9,
  okt: 10, oktober: 10, oct: 10, october: 10,
  nov: 11, nop: 11, november: 11, nopember: 11,
  des: 12, desember: 12, dec: 12, december: 12,
};

const NUM = String.raw`-?\(?(?:rp\.?\s*)?\d{1,3}(?:[.,]\d{3})+(?:[.,]\d{1,2})?\)?|-?(?:rp\.?\s*)?\d+(?:[.,]\d{1,2})?`;
const TRAILING_AMOUNT = new RegExp(String.raw`(${NUM})\s*(?:,-)?\s*$`, "i");

function parseMoney(token: string): number | null {
  const negative = /^-|^\(.*\)$/.test(token.trim());
  const cleaned = token.replace(/[()\s-]/g, "").replace(/^rp\.?/i, "");
  // Deretan angka panjang tanpa pemisah = no. struk/NPWP/telp, bukan uang.
  if (/^\d{8,}$/.test(cleaned)) return null;
  // Struk sering memakai koma sebagai pemisah ribuan ("9,700"). normalizeNumber
  // menangani keduanya: satu pemisah + 3 digit = ribuan.
  const n = normalizeNumber(cleaned, false);
  if (n === null) return null;
  return negative ? -n : n;
}

interface Line {
  text: string;
  label: string;
  amount: number | null;
}

// ---------------------------------------------------------------------------
// Perbaikan salah baca OCR yang umum di struk thermal
// ---------------------------------------------------------------------------

/** Huruf yang sering terbaca menggantikan angka di dalam nominal. */
const DIGIT_LOOKALIKE: Record<string, string> = { O: "0", o: "0", D: "0", Q: "0", l: "1", I: "1", "|": "1", "!": "1", S: "5", s: "5", B: "8", Z: "2", z: "2" };
/** Angka yang sering terbaca menggantikan huruf di dalam label. */
const LETTER_LOOKALIKE: Record<string, string> = { "0": "o", "1": "l", "5": "s", "8": "b", "4": "a", "|": "l", "!": "l", "$": "s" };

/** Kata kunci label struk; salah baca 1 huruf (≥5 huruf) dibetulkan ke kata ini. */
const LABEL_WORDS = [
  "total", "subtotal", "tunai", "kembali", "kembalian", "diskon", "discount", "belanja", "bayar", "pembayaran",
  "harga", "grand", "jumlah", "pajak", "debit", "hemat", "service", "kartu", "kredit", "potongan",
  "tagihan", "voucher", "layanan",
];

/** Jarak Levenshtein sederhana (kata pendek saja). */
export function editDistance(a: string, b: string): number {
  if (a === b) return 0;
  const prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let diag = prev[0]!;
    prev[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const tmp = prev[j]!;
      prev[j] = Math.min(prev[j]! + 1, prev[j - 1]! + 1, diag + (a[i - 1] === b[j - 1] ? 0 : 1));
      diag = tmp;
    }
  }
  return prev[b.length]!;
}

/** Betulkan token nominal: "43.0OO" -> "43.000", "-l.5O0" -> "-1.500". */
function fixNumericToken(tok: string): string {
  const prefix = /^[-(]*(?:rp\.?)?/i.exec(tok)![0];
  const core = tok.slice(prefix.length);
  const digits = (core.match(/\d/g) ?? []).length;
  if (digits < 2 || !/^[\dOoDQlI|!SsBZz.,]+(?:,-|\))?$/.test(core)) return tok;
  // Harus tetap kelihatan seperti nominal: berbentuk ribuan ("43.0OO", diawali
  // angka asli) atau mayoritas angka asli.
  const X = "[\\dOoDQlI|!SsBZz]";
  const moneyShape = new RegExp(`^\\d${X}{0,2}(?:[.,]${X}{3})+(?:,-|\\))?$`).test(core);
  const lookalikes = core.replace(/[\d.,)-]/g, "").length;
  if (!moneyShape && lookalikes > digits / 2) return tok;
  return prefix + core.replace(/[OoDQlI|!SsBZz]/g, (c) => DIGIT_LOOKALIKE[c] ?? c);
}

/** Betulkan kata label: "T0TAL" -> "total", "KEMBAL1AN" -> "kembalian". */
function fixLabelWord(word: string): string {
  const lower = word.toLowerCase();
  // Cuma kata yang mayoritas huruf ("600ml", "pb1", "350" dibiarkan).
  const letterCount = (lower.match(/\p{L}/gu) ?? []).length;
  if (letterCount < 3 || letterCount < lower.length - 2) return lower;
  const letters = lower.replace(/[0-9|!$]/g, (c) => LETTER_LOOKALIKE[c] ?? c);
  if (!/^\p{L}+$/u.test(letters)) return lower;
  if (letters.length < 5 || LABEL_WORDS.includes(letters)) return letters;
  for (const kw of LABEL_WORDS) {
    if (kw.length >= 5 && Math.abs(kw.length - letters.length) <= 1 && editDistance(letters, kw) <= 1) return kw;
  }
  return letters;
}

/** Normalisasi satu baris hasil OCR sebelum diurai. */
export function normalizeOcrLine(line: string): string {
  let t = line.replace(/\s+/g, " ").trim();
  // Pemisah ribuan yang terpisah spasi: "43. 000" / "43 .000" -> "43.000".
  t = t.replace(/(\d[\dOo]?)\s*([.,])\s+(\d{3})(?!\d)/g, "$1$2$3").replace(/(\d[\dOo]?)\s+([.,])(\d{3})(?!\d)/g, "$1$2$3");
  // "Rp 43.000" -> "Rp43.000" supaya satu token.
  t = t.replace(/\b(rp\.?)\s+(?=\d)/gi, "$1");
  return t
    .split(" ")
    .map((tok) => fixNumericToken(tok))
    .join(" ");
}

/** Label baris: huruf kecil + kata kunci yang salah baca dibetulkan. */
function normalizeLabel(label: string): string {
  return label
    // Huruf berspasi khas struk: "T O T A L" -> "TOTAL".
    .replace(/(?<![\p{L}\p{N}])(?:\p{L} ){2,}\p{L}(?![\p{L}\p{N}])/gu, (m) => m.replace(/ /g, ""))
    // Sisa titik/tanda di depan nominal: "TL ·49.501", "TOTAL : -".
    .replace(/[\s:=.·•*~\-_|]+$/u, "")
    .trim()
    .split(/\s+/)
    .map(fixLabelWord)
    .join(" ");
}

function splitLines(raw: string): Line[] {
  const lines: Line[] = raw
    .split(/\r?\n/)
    .map(normalizeOcrLine)
    .filter(Boolean)
    .map((text) => {
      const m = TRAILING_AMOUNT.exec(text);
      const amount = m?.[1] ? parseMoney(m[1]) : null;
      const label = normalizeLabel(m ? text.slice(0, m.index) : text);
      return { text, label, amount };
    });
  // Nominal turun ke baris berikutnya: "TOTAL :" lalu "43.000" sendirian.
  for (let i = 0; i < lines.length - 1; i++) {
    const cur = lines[i]!;
    const next = lines[i + 1]!;
    if (cur.amount === null && /\p{L}/u.test(cur.label) && next.amount !== null && !next.label) {
      cur.amount = next.amount;
      next.amount = null;
    }
  }
  return lines;
}

function findLabeled(lines: Line[], patterns: RegExp[], exclude?: RegExp): number | null {
  for (const p of patterns) {
    // Ambil kemunculan terakhir (biasanya ringkasan di bawah).
    for (let i = lines.length - 1; i >= 0; i--) {
      const l = lines[i]!;
      if (l.amount === null || !l.label) continue;
      if (exclude?.test(l.label)) continue;
      if (p.test(l.label)) return l.amount;
    }
  }
  return null;
}

function detectMerchant(lines: Line[], raw: string): string | null {
  for (const [re, name] of KNOWN_MERCHANTS) if (re.test(raw)) return name;
  // Nama toko besar yang salah baca 1-2 huruf ("INDOMARFT", "ALFAMAKT").
  for (const l of lines.slice(0, 8)) {
    for (const word of l.text.toLowerCase().split(/[^\p{L}0-9]+/u)) {
      if (word.length < 6) continue;
      for (const [, name] of KNOWN_MERCHANTS) {
        const key = name.toLowerCase().replace(/[^a-z]/g, "");
        if (key.length >= 6 && Math.abs(key.length - word.length) <= 1 && editDistance(word, key) <= 2) return name;
      }
    }
  }
  for (const l of lines.slice(0, 6)) {
    const t = l.text;
    if (/^(jl\.?|jalan|telp|tel\.|npwp|no\.|ruko|kel\.|kec\.|kota|www\.|http)/i.test(t)) continue;
    const letters = (t.match(/\p{L}/gu) ?? []).length;
    const digits = (t.match(/\d/g) ?? []).length;
    // Baris sampah OCR ("Ee A Gt Laiiiite") isinya kebanyakan potongan 1-2 huruf.
    const words = t.split(/\s+/).filter((w) => /\p{L}/u.test(w));
    const short = words.filter((w) => (w.match(/\p{L}/gu) ?? []).length <= 2).length;
    const hasWord = words.some((w) => (w.match(/\p{L}/gu) ?? []).length >= 4);
    if (!hasWord || short * 2 >= words.length) continue;
    if (letters >= 3 && digits <= letters / 2 && !/struk|receipt|invoice|nota|kasir|cashier/i.test(t)) {
      return t
        // Sisa garis tepi foto yang ikut terbaca: "| Warung", "© Toko".
        .replace(/^[^\p{L}\p{N}]+/u, "")
        .toLowerCase()
        .replace(/\b\p{L}/gu, (c) => c.toUpperCase())
        .replace(/\b(Pt|Cv|Tbk)\b/g, (s) => s.toUpperCase())
        .slice(0, 80);
    }
  }
  return null;
}

/** Tanggal struk diartikan sebagai waktu WIB. */
function wib(y: number, m: number, d: number, hh = 12, mm = 0): Date | null {
  if (y < 100) y += 2000;
  // OCR sering membaca 0 sebagai 8/6/9 pada tahun: 2826 -> 2026.
  if (y > 2100 && y < 3000) y = 2000 + (y % 100);
  if (m < 1 || m > 12 || d < 1 || d > 31 || y < 2000 || y > 2100) return null;
  return new Date(Date.UTC(y, m - 1, d, hh, mm) - 7 * 3600 * 1000);
}

export function detectReceiptDate(raw: string): Date | null {
  // Jam dicari di baris yang sama, tepat setelah tanggal.
  const timeAfter = (m: RegExpExecArray) => {
    const rest = raw.slice(m.index + m[0].length).split(/\r?\n/)[0] ?? "";
    const t = /^\D{0,6}?(\d{1,2})[:.](\d{2})(?![\d.,])/.exec(rest) ?? /^\D{0,6}?(\d{1,2}):(\d{2})/.exec(rest);
    const hh = t ? Number(t[1]) : 12;
    const mm = t ? Number(t[2]) : 0;
    return hh < 24 && mm < 60 ? { hh, mm } : { hh: 12, mm: 0 };
  };
  // 2026-11-26
  let m = /\b(20\d{2})[-/.](\d{1,2})[-/.](\d{1,2})\b/.exec(raw);
  if (m) {
    const { hh, mm } = timeAfter(m);
    return wib(Number(m[1]), Number(m[2]), Number(m[3]), hh, mm);
  }
  // 26-11-2026, 26/11/26, 26.11.2026 (format Indonesia: hari dulu)
  m = /\b(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})\b/.exec(raw);
  if (m) {
    const { hh, mm } = timeAfter(m);
    return wib(Number(m[3]), Number(m[2]), Number(m[1]), hh, mm);
  }
  // 26 Nov 2026 / 26 November 2026
  m = /\b(\d{1,2})\s*[- ]\s*([a-z]{3,9})\.?\s*[- ]\s*(\d{2,4})\b/i.exec(raw);
  if (m) {
    const month = MONTHS[m[2]!.toLowerCase()];
    if (month) {
      const { hh, mm } = timeAfter(m);
      return wib(Number(m[3]), month, Number(m[1]), hh, mm);
    }
  }
  return null;
}

function detectItems(lines: Line[]): ReceiptItem[] {
  const items: ReceiptItem[] = [];
  const stop = /total|subtotal|sub total|harga jual|ppn|pajak|tunai|cash|kembali|diskon|hemat|bayar|service|change|qris|debit/i;
  for (let i = 0; i < lines.length; i++) {
    const t = lines[i]!.text;
    if (stop.test(t)) continue;
    // NAMA  QTY  HARGA  TOTAL  |  NAMA  QTY x HARGA  TOTAL
    let m = new RegExp(String.raw`^(.*?\p{L}.*?)\s+(\d{1,3})\s*[xX@]?\s*(${NUM})\s+(${NUM})$`, "u").exec(t);
    if (m) {
      const qty = Number(m[2]);
      const unit = parseMoney(m[3]!);
      const total = parseMoney(m[4]!);
      if (unit !== null && total !== null && Math.abs(qty * unit - total) <= Math.max(1, total * 0.02)) {
        items.push({ name: m[1]!.trim(), qty, unitPrice: unit, total });
        continue;
      }
    }
    // Baris kuantitas di bawah nama: "2 x 3.100   6.200"
    m = new RegExp(String.raw`^(\d{1,3})\s*[xX@]\s*(${NUM})\s+(${NUM})$`).exec(t);
    const prev = lines[i - 1];
    if (m && prev && prev.amount === null && /\p{L}/u.test(prev.text)) {
      const qty = Number(m[1]);
      const unit = parseMoney(m[2]!);
      const total = parseMoney(m[3]!);
      if (unit !== null && total !== null) items.push({ name: prev.text, qty, unitPrice: unit, total });
    }
  }
  return items.slice(0, 100);
}

/** Label baris pembayaran non-tunai (nominalnya biasanya = total). */
const NON_CASH_PAYMENT =
  /\b(debit|debet|kredit|credit|[qog0]ris|go-?pay|ovo|dana|shopee\s*pay|link\s*aja|flazz|e-?money|brizzi|tapcash|edc|kartu|card|non\s*tunai)\b/;

/**
 * Item tanpa harga satuan ("ROTI TAWAR  1  16.500" atau "SABUN  12.000").
 * Rawan salah (alamat, no. meja), jadi cuma dipakai kalau jumlahnya cocok
 * dengan subtotal/total.
 */
function detectLooseItems(lines: Line[], targets: (number | null)[]): ReceiptItem[] {
  const summary = /total|subtotal|harga jual|ppn|pajak|tunai|cash|kembali|diskon|hemat|bayar|service|layanan|change|qris|debit|kartu|jumlah|pb1/i;
  const header = /^(jl\.?|jalan|telp|tel\.|npwp|no\.|ruko|kel\.|kec\.|kota|bon|kasir|meja|table|order|struk|tgl|tanggal)/i;
  const firstSummary = lines.findIndex((l) => summary.test(l.text) && l.amount !== null);
  const scope = firstSummary === -1 ? lines : lines.slice(0, firstSummary);
  const items: ReceiptItem[] = [];
  for (const l of scope) {
    if (l.amount === null || l.amount < 100 || header.test(l.text)) continue;
    const m = /^(.*?\p{L}.*?)(?:\s+(\d{1,3})(?:\s*[xX@])?)?\s+\S+$/u.exec(l.text);
    if (!m) continue;
    const qty = m[2] ? Number(m[2]) : null;
    items.push({ name: m[1]!.trim(), qty, unitPrice: qty ? Math.round(l.amount / qty) : null, total: l.amount });
  }
  const sum = items.reduce((a, i) => a + i.total, 0);
  const ok = items.length >= 1 && targets.some((t) => t !== null && near(sum, t));
  return ok ? items.slice(0, 100) : [];
}

/** Pasangan angka yang sering tertukar di font struk thermal (0 berlubang/bertitik). */
const ZERO_LOOKALIKES = new Set(["6", "8", "9"]);

/**
 * Kalau dua nominal cuma beda karena 0 terbaca 6/8/9 ("26.000" vs "20.600"),
 * kembalikan versi yang dibetulkan ("20.000"); selain itu null.
 */
export function confusableAmounts(a: number, b: number): number | null {
  if (!Number.isInteger(a) || !Number.isInteger(b) || a < 1000 || b < 1000) return null;
  const x = String(a);
  const y = String(b);
  if (x.length !== y.length || x === y) return null;
  let out = "";
  for (let i = 0; i < x.length; i++) {
    if (x[i] === y[i]) out += x[i];
    else if ((x[i] === "0" && ZERO_LOOKALIKES.has(y[i]!)) || (y[i] === "0" && ZERO_LOOKALIKES.has(x[i]!))) out += "0";
    else return null;
  }
  return Number(out);
}

/** Dua nominal dianggap sama (toleransi pembulatan). */
function near(a: number, b: number): boolean {
  return Math.abs(a - b) <= Math.max(1, Math.abs(b) * 0.002);
}

export interface TotalSources {
  labeled: number | null;
  subtotal: number | null;
  discount: number | null;
  tax: number | null;
  serviceCharge: number | null;
  /** Nominal baris pembayaran non-tunai (Debit/QRIS/...). */
  paid: number | null;
  /** Uang tunai yang diserahkan & kembaliannya. */
  cash: number | null;
  change: number | null;
  itemsSum: number | null;
}

/**
 * Cek silang total dari beberapa sumber di struk. Satu angka salah baca
 * (mis. 43.000 jadi 48.000) ketahuan karena tidak cocok dengan
 * subtotal - diskon, nominal Debit/QRIS, atau tunai - kembalian.
 */
export function reconcileTotal(s: TotalSources): { total: number | null; confidence: number; alternatives: number[] } {
  const candidates: { value: number; source: string }[] = [];
  const add = (value: number | null, source: string) => {
    if (value !== null && Number.isFinite(value) && value > 0) candidates.push({ value: Math.round(value * 100) / 100, source });
  };
  add(s.labeled, "label");
  if (s.paid !== null && s.cash !== null && s.cash > (s.change ?? 0)) {
    // Bayar sebagian QRIS/debit + sebagian tunai: totalnya dijumlah.
    add(s.paid + s.cash - (s.change ?? 0), "bayar");
    add(s.paid, "bayar");
  } else {
    add(s.paid, "bayar");
    if (s.cash !== null && s.change !== null && s.cash > s.change) add(s.cash - s.change, "tunai");
    // Tanpa baris kembalian: tunai bisa pas = total, tapi bisa juga uang yang
    // diserahkan. Cuma dipakai sebagai pendukung, tidak pernah dipilih sendirian.
    else if (s.cash !== null && s.change === null) add(s.cash, "tunai-pas");
  }
  const disc = s.discount ?? 0;
  const extra = (s.serviceCharge ?? 0) + (s.tax ?? 0);
  for (const base of [s.subtotal, s.itemsSum]) {
    if (base === null) continue;
    // Jumlah item & subtotal dihitung satu sumber ("hitung"): cocoknya keduanya
    // cuma membuktikan subtotal, bukan total.
    const src = "hitung";
    add(base - disc, src);
    if (extra) add(base - disc + extra, src);
    // Pajak sudah termasuk tapi service belum (umum di resto).
    if (s.serviceCharge && s.tax) add(base - disc + s.serviceCharge, src);
  }

  // Kelompokkan nominal yang sama (atau cuma beda salah baca 0↔6/8/9);
  // dukungan = jumlah jenis sumber berbeda.
  const groups: { value: number; sources: Set<string> }[] = [];
  for (const c of candidates) {
    const g = groups.find((x) => near(x.value, c.value) || confusableAmounts(x.value, c.value) !== null);
    if (g) {
      g.sources.add(c.source);
      if (!near(g.value, c.value)) g.value = confusableAmounts(g.value, c.value)!;
    } else groups.push({ value: c.value, sources: new Set([c.source]) });
  }
  const support = (g: { sources: Set<string> }) => g.sources.size;
  const labeled = s.labeled !== null ? groups.find((g) => g.sources.has("label")) : undefined;
  const ranked = [...groups].sort((a, b) => support(b) - support(a));
  // Pilihan lain untuk tombol: cuma nominal yang benar-benar tertulis sebagai
  // total/pembayaran (hasil hitungan sering keliru, mis. HARGA JUAL = DPP).
  const others = (chosen: { value: number; sources: Set<string> }, onlyLabel = false) =>
    ranked
      .filter((g) => g !== chosen && (g.sources.has("label") || (!onlyLabel && (g.sources.has("bayar") || g.sources.has("tunai")))))
      // Nominal yang beda jauh (mis. 493.501 vs 49.501) jelas salah baca, bukan pilihan.
      .filter((g) => g.value >= chosen.value / 3 && g.value <= chosen.value * 3)
      .map((g) => g.value)
      .slice(0, 3);

  const pick = (g: { value: number; sources: Set<string> }, confidence: number, alternatives = others(g)) => ({ total: g.value, confidence, alternatives });
  // Label & sumber lain sepakat → yakin, tanpa tombol pilihan.
  if (labeled && support(labeled) >= 2) return pick(labeled, 0.95, []);
  const best = ranked[0];
  if (best && support(best) >= 2) return pick(best, 0.85, others(best, true));
  if (labeled) return pick(labeled, 0.7);
  const paidGroup = groups.find((g) => g.sources.has("bayar"));
  if (paidGroup) return pick(paidGroup, 0.6);
  const cashGroup = groups.find((g) => g.sources.has("tunai"));
  if (cashGroup) return pick(cashGroup, 0.5);
  return { total: null, confidence: 0, alternatives: [] };
}

export function parseReceiptText(raw: string): ReceiptData {
  const lines = splitLines(raw);
  const notTotal = /item|qty|jumlah item|jml item|disc|diskon|hemat|potongan|sub\s*total|ppn|pajak|tax|kembali|change/;

  const labeledTotal = findLabeled(
    lines,
    [
      /grand\s*total/,
      /total\s*(bayar|belanja|pembayaran|tagihan|harga|akhir)/,
      /jumlah\s*(bayar|tagihan|pembayaran)/,
      /^total\b|\btotal$/,
      // Singkatan di struk resto/kasir lama: "TL", "TTL".
      /^(tl|ttl)$/,
      /\btotal\b/,
      /\bjumlah\b/,
    ],
    notTotal,
  );

  const subtotal = findLabeled(lines, [/sub\s*total/, /harga\s*jual/, /total\s*item/]);
  const taxRaw = findLabeled(lines, [/\bppn\b/, /\bpb\s*1\b/, /\bpajak\b/, /\btax\b/], /dpp|non\s*ppn|bebas|kena\s*pajak/);
  const discountRaw = findLabeled(lines, [/diskon|discount|\bdisc\b|potongan|hemat|promo|voucher/], /total\s*(bayar|belanja)/);
  const service = findLabeled(lines, [/service|layanan|\bsc\b/]);

  const discount = discountRaw !== null ? Math.abs(discountRaw) : null;
  const tax = taxRaw !== null ? Math.abs(taxRaw) : null;
  const serviceCharge = service !== null ? Math.abs(service) : null;
  const cleanSubtotal = subtotal !== null && subtotal > 0 ? subtotal : null;

  // Sumber lain untuk cek silang total.
  const paid = findLabeled(lines, [NON_CASH_PAYMENT], /kembali|change|dpp|ppn|\bno\b|nomor|\bref|approval|\bappr|batch|trace|\btid\b|\bmid\b/);
  const cash = findLabeled(lines, [/\btunai\b|\bcash\b|\bdibayar\b|\bbayar\b/], /total|kembali|change|non/);
  const change = findLabeled(lines, [/kembali|change/]);
  let items = detectItems(lines);
  if (!items.length) items = detectLooseItems(lines, [cleanSubtotal, labeledTotal, paid]);
  const itemsSum = items.length >= 2 ? items.reduce((a, i) => a + i.total, 0) : null;

  let { total, confidence, alternatives } = reconcileTotal({
    labeled: labeledTotal,
    subtotal: cleanSubtotal,
    discount,
    tax,
    serviceCharge,
    paid,
    cash,
    change,
    itemsSum,
  });
  if (total === null) {
    // Cadangan: nominal terbesar yang bukan uang dibayar/kembalian.
    const candidates = lines.filter((l) => l.amount !== null && l.amount > 0 && !/tunai|cash|kembali|change|bayar|dibayar|npwp|telp/.test(l.label));
    const max = Math.max(...candidates.map((l) => l.amount!), 0);
    total = max > 0 ? max : null;
    confidence = total !== null ? 0.3 : 0;
  }
  if (total !== null && total <= 0) {
    total = null;
    confidence = 0;
  }
  alternatives = alternatives.filter((a) => a !== total);

  let paymentMethod: string | null = null;
  const tail = lines.slice(Math.max(0, lines.length - 15)).map((l) => l.text).join("\n");
  for (const [re, name] of PAYMENT_METHODS) {
    if (re.test(tail)) {
      paymentMethod = name;
      break;
    }
  }

  return {
    merchant: detectMerchant(lines, raw),
    occurredAt: detectReceiptDate(raw),
    total,
    subtotal: cleanSubtotal,
    tax,
    discount,
    serviceCharge,
    paymentMethod,
    items,
    confidence,
    alternatives,
  };
}

/**
 * Skor kelayakan hasil OCR (0..1) untuk memilih antara beberapa percobaan
 * (foto diputar, mode baca lain). Teks sampah dari foto miring berisi banyak
 * token aneh; teks struk yang benar berisi kata & nominal yang rapi.
 */
export function receiptTextQuality(text: string, parsed: Pick<ReceiptData, "total" | "confidence">): number {
  const tokens = text.split(/\s+/).filter(Boolean);
  if (!tokens.length) return 0;
  const clean = tokens.filter((t) => /^[\p{L}]{2,}[.:,]?$/u.test(t) || /^[-(]?(rp\.?)?[\d.,:/-]+\)?$/i.test(t)).length;
  const ratio = clean / tokens.length;
  const volume = Math.min(1, clean / 30);
  return Math.round((0.45 * ratio + 0.15 * volume + 0.4 * (parsed.total !== null ? parsed.confidence : 0)) * 1000) / 1000;
}
