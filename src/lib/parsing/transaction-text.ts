/**
 * Parser pesan transaksi berbahasa Indonesia (berbasis aturan, tanpa AI).
 *
 * Contoh yang dipahami:
 *   keluar 75rb makan siang pakai cash
 *   bayar listrik 425000 dari BCA
 *   masuk 12jt gaji bulan November
 *   transfer 500rb dari BCA ke GoPay
 *   piutang 2jt ke Deni, cicilan 500rb tiap tanggal 5
 *   bayar hutang 1jt ke Rina dari Mandiri
 *   beli 2 lot BBCA di harga 9850
 *   jual emas 5 gram senilai 7jt
 *
 * Prinsip: jika ragu, kembalikan hasil dengan `missing` + satu pertanyaan
 * singkat (`question`) alih-alih menebak hal yang berisiko.
 */
import { findAmounts, type AmountMatch } from "./amount";

export type ParsedIntent =
  | "income"
  | "expense"
  | "transfer"
  | "debt_receivable"
  | "debt_payable"
  | "debt_payment"
  | "investment_buy"
  | "investment_sell"
  | "investment_income";

export interface ParserAccount {
  id: string;
  name: string;
  aliases: string[];
}

export interface ParserCategory {
  id: string;
  name: string;
  kind: "income" | "expense";
  keywords: string[];
}

export interface ParserContext {
  accounts: ParserAccount[];
  categories: ParserCategory[];
  /** Kebiasaan: merchant/kata kunci ternormalisasi -> kategori. */
  merchantRules?: { merchantKey: string; categoryId: string }[];
  /**
   * Penebak kategori dari model (opsional). Bila tidak ada, kategori hanya
   * dari kebiasaan merchant + kata kunci seperti sebelumnya.
   */
  predict?: (text: string, kind: "income" | "expense") => CategoryGuess[];
  now?: Date;
}

export interface CategoryGuess {
  id: string;
  /** Keyakinan 0..1. */
  p: number;
}

/** Tebakan model dipakai langsung bila keyakinannya minimal segini. */
export const MODEL_CONFIDENT = 0.6;

export type MissingField = "amount" | "fromAccount" | "toAccount" | "category" | "counterparty";

export interface ParsedTransaction {
  intent: ParsedIntent | null;
  amount: number | null;
  fromAccountId: string | null;
  toAccountId: string | null;
  categoryId: string | null;
  description: string;
  occurredAt: Date;
  /** Pihak terkait untuk hutang/piutang. */
  counterparty: string | null;
  /** Untuk debt_payment: arah hutang yang dibayar. */
  debtDirection: "payable" | "receivable" | null;
  installment: { amount: number; dayOfMonth: number | null } | null;
  investment: {
    assetName: string;
    units: number | null;
    unitLabel: string | null;
    pricePerUnit: number | null;
  } | null;
  /** Tebakan kategori dari model (maks. 3, paling yakin dulu). Kosong bila model tidak aktif. */
  categorySuggestions: CategoryGuess[];
  /** Asal kategori terpilih. */
  categorySource: "rule" | "model" | "keyword" | null;
  missing: MissingField[];
  /** Satu pertanyaan singkat jika ada data penting yang kurang. */
  question: string | null;
}

// ---------------------------------------------------------------------------
// Utilitas teks
// ---------------------------------------------------------------------------

export function normalizeText(s: string): string {
  return s
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^\p{L}\p{N}&]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** Kunci merchant ternormalisasi untuk aturan kebiasaan. */
export function merchantKey(s: string): string {
  return normalizeText(s).slice(0, 60);
}

function escapeRe(s: string) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function hasWord(text: string, word: string) {
  return new RegExp(`(?<![\\p{L}\\p{N}])${escapeRe(word)}(?![\\p{L}\\p{N}])`, "iu").test(text);
}

// ---------------------------------------------------------------------------
// Deteksi niat
// ---------------------------------------------------------------------------

/** Satuan barang belanja: angka di depannya adalah jumlah barang, bukan nominal. */
const QTY_WORDS = [
  "kg", "kilo", "kilogram", "gram", "gr", "ons", "liter", "ltr", "ml", "pcs", "pc", "pack", "pak", "bungkus", "bks", "buah", "biji",
  "botol", "btl", "dus", "kardus", "kotak", "box", "tabung", "butir", "porsi", "gelas", "cup", "lusin", "sachet", "renteng", "ikat",
  "karung", "sak", "lembar", "potong", "mangkok", "piring", "kali", "orang", "tiket",
];

const UNIT_WORDS = ["lot", "lembar", "saham", "gram", "gr", "unit", "koin", "coin", "btc", "eth", "sol", "usdt"];
const ASSET_WORDS = ["emas", "saham", "reksa dana", "reksadana", "rd", "kripto", "crypto", "btc", "eth", "obligasi", "sbn", "ori", "sukuk", "deposito"];

function detectIntent(t: string): { intent: ParsedIntent | null; debtDirection: "payable" | "receivable" | null } {
  const first = t.split(" ")[0] ?? "";

  // Pembayaran hutang / penerimaan cicilan piutang
  if (/\b(bayar|cicil|lunasi|nyicil)\s+(hutang|utang)\b/.test(t)) return { intent: "debt_payment", debtDirection: "payable" };
  if (/\b(terima|dapat)\s+(cicilan|bayaran|pembayaran)\b/.test(t) || /\b(bayar|cicil|lunas)\s+piutang\b/.test(t) || /\bpiutang\s+(dibayar|lunas|masuk)\b/.test(t)) {
    return { intent: "debt_payment", debtDirection: "receivable" };
  }
  // Hutang / piutang baru
  if (/^(piutang|pinjamkan|pinjemin|minjemin|meminjamkan|kasih pinjam)\b/.test(t) || /\bpiutang\b/.test(t)) return { intent: "debt_receivable", debtDirection: null };
  if (/^(hutang|utang|pinjam|minjam|ngutang)\b/.test(t) || /\b(hutang|utang)\s+(ke|dari|sama)\b/.test(t)) return { intent: "debt_payable", debtDirection: null };

  // Investasi
  const mentionsUnits = UNIT_WORDS.some((u) => new RegExp(`\\d\\s*${u}\\b`).test(t));
  const mentionsAsset = ASSET_WORDS.some((a) => hasWord(t, a));
  if (/\b(dividen|kupon|bunga deposito|imbal hasil)\b/.test(t)) return { intent: "investment_income", debtDirection: null };
  if (first === "beli" && (mentionsUnits || mentionsAsset)) return { intent: "investment_buy", debtDirection: null };
  if (first === "jual" && (mentionsUnits || mentionsAsset)) return { intent: "investment_sell", debtDirection: null };

  // Transfer antar-rekening
  if (/^(transfer|tf|trf|pindah|pindahkan|mutasi|topup|top up|isi saldo|isi)\b/.test(t)) return { intent: "transfer", debtDirection: null };

  // Pemasukan
  if (/^(masuk|terima|dapat|dapet|pemasukan|income|gaji|gajian|bonus|thr|cashback|refund|setor|setoran|nyetor)\b/.test(t)) return { intent: "income", debtDirection: null };

  // Pengeluaran
  if (/^(keluar|bayar|beli|belanja|jajan|pengeluaran|expense|makan|ngopi|isi bensin|bensin)\b/.test(t)) return { intent: "expense", debtDirection: null };

  // Jual non-investasi -> pemasukan
  if (first === "jual") return { intent: "income", debtDirection: null };

  return { intent: null, debtDirection: null };
}

// ---------------------------------------------------------------------------
// Rekening
// ---------------------------------------------------------------------------

interface AccountHit {
  id: string;
  index: number;
  length: number;
  preposition: string | null;
}

function accountTerms(a: ParserAccount): string[] {
  return [...new Set([a.name, ...a.aliases].map((x) => normalizeText(x)).filter(Boolean))].sort((x, y) => y.length - x.length);
}

function findAccounts(t: string, accounts: ParserAccount[]): AccountHit[] {
  const hits: AccountHit[] = [];
  for (const a of accounts) {
    for (const term of accountTerms(a)) {
      const re = new RegExp(`(?:\\b(dari|pakai|pake|via|lewat|ke|ke rekening|di|dengan|pakai kartu)\\s+)?(?<![\\p{L}\\p{N}])${escapeRe(term)}(?![\\p{L}\\p{N}])`, "giu");
      for (const m of t.matchAll(re)) {
        const prep = m[1]?.toLowerCase() ?? null;
        hits.push({ id: a.id, index: m.index ?? 0, length: m[0].length, preposition: prep });
      }
    }
  }
  // Satu posisi hanya untuk satu rekening (ambil yang paling panjang).
  hits.sort((x, y) => x.index - y.index || y.length - x.length);
  const out: AccountHit[] = [];
  for (const h of hits) {
    const last = out[out.length - 1];
    if (last && h.index < last.index + last.length) continue;
    out.push(h);
  }
  return out;
}

const FROM_PREPS = new Set(["dari", "pakai", "pake", "via", "lewat", "dengan", "pakai kartu"]);
const TO_PREPS = new Set(["ke", "ke rekening"]);

// ---------------------------------------------------------------------------
// Kategori
// ---------------------------------------------------------------------------

export function suggestCategory(
  text: string,
  kind: "income" | "expense",
  categories: ParserCategory[],
  merchantRules: ParserContext["merchantRules"] = [],
): string | null {
  return categoryByRule(text, kind, categories, merchantRules) ?? categoryByKeyword(text, kind, categories);
}

/** Kebiasaan pengguna (merchant yang pernah dikonfirmasi). */
function categoryByRule(text: string, kind: "income" | "expense", categories: ParserCategory[], merchantRules: ParserContext["merchantRules"] = []): string | null {
  const t = normalizeText(text);
  if (!t) return null;
  const ids = new Set(categories.filter((c) => c.kind === kind).map((c) => c.id));
  let best: { id: string; score: number } | null = null;
  for (const r of merchantRules) {
    if (!ids.has(r.categoryId) || !r.merchantKey) continue;
    if (t === r.merchantKey || hasWord(t, r.merchantKey)) {
      const score = 1000 + r.merchantKey.length;
      if (!best || score > best.score) best = { id: r.categoryId, score };
    }
  }
  return best?.id ?? null;
}

/** Kata kunci kategori & nama kategori (yang terpanjang menang). */
function categoryByKeyword(text: string, kind: "income" | "expense", categories: ParserCategory[]): string | null {
  const t = normalizeText(text);
  if (!t) return null;
  const candidates = categories.filter((c) => c.kind === kind);
  let best: { id: string; score: number } | null = null;
  for (const c of candidates) {
    const terms = [...c.keywords, c.name].map((k) => normalizeText(k)).filter(Boolean);
    for (const k of terms) {
      if (hasWord(t, k)) {
        const score = k.length + (k.includes(" ") ? 5 : 0);
        if (!best || score > best.score) best = { id: c.id, score };
      }
    }
  }
  return best?.id ?? null;
}

// ---------------------------------------------------------------------------
// Tanggal
// ---------------------------------------------------------------------------

function detectDate(t: string, now: Date): Date {
  if (/\bkemarin lusa\b/.test(t)) return new Date(now.getTime() - 2 * 86400000);
  if (/\bkemarin\b/.test(t)) return new Date(now.getTime() - 86400000);
  return now;
}

// ---------------------------------------------------------------------------
// Parser utama
// ---------------------------------------------------------------------------

const INTENT_WORDS =
  /^(keluar|bayar|beli|belanja|jajan|pengeluaran|expense|masuk|terima|dapat|dapet|pemasukan|income|setor|setoran|nyetor|transfer|tf|trf|pindah|pindahkan|mutasi|topup|top up|isi saldo|piutang|hutang|utang|pinjamkan|pinjemin|minjemin|pinjam|minjam|ngutang|jual)\s+/i;

const FILLER = /\b(sebesar|senilai|seharga|harganya|total|sejumlah|rp|untuk|buat|kemarin lusa|kemarin|tadi|hari ini)\b/gi;
/** Kata pembuka obrolan yang tidak perlu masuk keterangan. */
const LEAD_FILLER = /^(gua|gue|gw|aku|saya|ane|terus|trus|lalu|kemudian|abis|habis|barusan|tadi|sama|dan|plus)\s+/i;

export interface ParseOptions {
  /** Niat bila pesan tidak menyebut kata kerja (bawaan: pengeluaran). */
  defaultIntent?: ParsedIntent;
}

/** Nominal "jelas": ada satuan/Rp atau ≥ 1.000 (bukan "2" dari "2 roti"). */
function isStrongAmount(m: AmountMatch) {
  return m.hasUnit || m.hasCurrency || m.value >= 1000;
}

function isQtyCount(text: string, m: AmountMatch) {
  return !m.hasUnit && new RegExp(`^\\s*(${QTY_WORDS.join("|")})(?![\\p{L}])`, "iu").test(text.slice(m.end));
}

export function parseTransactionText(input: string, ctx: ParserContext, opts: ParseOptions = {}): ParsedTransaction {
  const now = ctx.now ?? new Date();
  const raw = input.trim().replace(/\s+/g, " ");
  const t = raw.toLowerCase();
  const { intent: detected, debtDirection } = detectIntent(normalizeText(raw));
  const amounts = findAmounts(raw);

  // Tandai angka yang bukan nominal uang.
  const isUnitCount = (m: AmountMatch) =>
    !m.hasUnit && new RegExp(`^\\s*(${UNIT_WORDS.join("|")})\\b`, "i").test(raw.slice(m.end));
  const isDayNumber = (m: AmountMatch) => /(tanggal|tgl|tiap tgl|setiap tanggal)\s*$/i.test(raw.slice(0, m.start)) && m.value <= 31;
  const isPrice = (m: AmountMatch) => /(harga|@|per\s+\w+)\s*$/i.test(raw.slice(0, m.start));
  const isInstallment = (m: AmountMatch) => /(cicilan|cicil|angsuran)\s*$/i.test(raw.slice(0, m.start));

  let intent = detected;
  let investment: ParsedTransaction["investment"] = null;
  let amount: number | null = null;
  let installment: ParsedTransaction["installment"] = null;
  const used = new Set<AmountMatch>();

  if (intent === "investment_buy" || intent === "investment_sell") {
    const unitsM = amounts.find(isUnitCount);
    // "2 lot BBCA di 9500" -> 9500 adalah harga per lembar.
    const priceM = amounts.find((m) => isPrice(m) || (m !== unitsM && /\bdi\s*$/i.test(raw.slice(0, m.start)) && !m.hasUnit));
    const totalM = amounts.find((m) => m !== unitsM && m !== priceM && !isDayNumber(m));
    const unitLabel = unitsM ? (/^\s*(\w+)/.exec(raw.slice(unitsM.end))?.[1]?.toLowerCase() ?? null) : null;
    const units = unitsM?.value ?? null;
    const price = priceM?.value ?? null;
    const sharesPerUnit = unitLabel === "lot" ? 100 : 1;
    // Nama aset: kata setelah satuan, atau kata kunci aset.
    let assetName = "";
    if (unitsM) {
      const after = raw
        .slice(unitsM.end)
        .replace(/^\s*\w+\s*/, "")
        // Buang mulai dari kata depan/harga, dan token nominal (3jt, 9.500, Rp10rb).
        .replace(/(^|\s)(di|@|dengan|harga|senilai|seharga|dari|ke|pakai|pake|via|total)(\s.*|$)/i, "")
        .replace(/@.*$/, "")
        .replace(/(^|\s)(rp\.?\s*)?\d[\d.,]*\s*(rb|ribu|k|jt|juta|m|miliar)?(?=\s|$)/gi, " ")
        .trim();
      assetName = /^([\p{L}\p{N}.-]+(?:\s+[\p{L}\p{N}.-]+)?)/u.exec(after)?.[1] ?? "";
    }
    if (!assetName) {
      const asset = ASSET_WORDS.find((a) => hasWord(t, a));
      assetName = asset ?? "";
    }
    if (!assetName || /^(di|harga|senilai)$/i.test(assetName)) {
      const beforeUnits = raw.slice(0, unitsM?.start ?? raw.length).replace(INTENT_WORDS, "").trim();
      assetName = beforeUnits || assetName;
    }
    investment = { assetName: assetName.trim(), units, unitLabel, pricePerUnit: price };
    if (totalM) {
      amount = totalM.value;
      used.add(totalM);
    } else if (units !== null && price !== null) {
      amount = Math.round(units * sharesPerUnit * price * 100) / 100;
    }
    for (const m of [unitsM, priceM]) if (m) used.add(m);
  } else {
    const candidates: AmountMatch[] = [];
    const prices: AmountMatch[] = [];
    for (const m of amounts) {
      if (isPrice(m)) prices.push(m);
      if (isUnitCount(m) || isDayNumber(m) || isPrice(m) || isQtyCount(raw, m)) {
        used.add(m);
        continue;
      }
      if ((intent === "debt_receivable" || intent === "debt_payable") && isInstallment(m)) {
        installment = { amount: m.value, dayOfMonth: null };
        used.add(m);
        continue;
      }
      candidates.push(m);
    }
    // "beli 2 roti 10rb": utamakan nominal yang jelas daripada angka kecil polos.
    const pick = candidates.find(isStrongAmount) ?? candidates[0] ?? prices.find((m) => !isDayNumber(m));
    if (pick) {
      amount = pick.value;
      used.add(pick);
    }
    if (installment) {
      const day = amounts.find(isDayNumber);
      if (day) installment.dayOfMonth = day.value;
    }
  }

  // Jika tidak ada kata kerja tetapi ada nominal -> anggap pengeluaran (paling umum),
  // namun tetap draf sehingga pengguna bisa mengoreksi.
  if (!intent && amount !== null) intent = opts.defaultIntent ?? "expense";

  // Rekening
  const hits = findAccounts(t, ctx.accounts);
  let fromAccountId: string | null = null;
  let toAccountId: string | null = null;
  if (intent === "transfer") {
    const from = hits.find((h) => h.preposition && FROM_PREPS.has(h.preposition));
    const to = hits.find((h) => h.preposition && TO_PREPS.has(h.preposition));
    fromAccountId = from?.id ?? null;
    toAccountId = to?.id ?? null;
    const rest = hits.filter((h) => h !== from && h !== to);
    if (!fromAccountId && rest[0]) fromAccountId = rest.shift()!.id;
    if (!toAccountId && rest[0]) toAccountId = rest.shift()!.id;
    if (fromAccountId && fromAccountId === toAccountId) toAccountId = null;
  } else if (intent === "income" || intent === "investment_income" || intent === "investment_sell" || intent === "debt_payable") {
    const h = hits.find((x) => !x.preposition || TO_PREPS.has(x.preposition) || x.preposition === "di") ?? hits[0];
    toAccountId = h?.id ?? null;
  } else if (intent === "debt_payment") {
    const h = hits[0];
    if (debtDirection === "receivable") toAccountId = h?.id ?? null;
    else fromAccountId = h?.id ?? null;
  } else if (intent) {
    const h = hits.find((x) => !x.preposition || FROM_PREPS.has(x.preposition)) ?? hits.find((x) => x.preposition !== "ke");
    fromAccountId = h?.id ?? null;
  }

  // Pihak terkait hutang/piutang
  let counterparty: string | null = null;
  if (intent === "debt_receivable" || intent === "debt_payable" || intent === "debt_payment") {
    const m = /\b(?:ke|dari|sama|kepada|oleh|untuk)\s+([\p{Lu}][\p{L}.'-]*(?:\s+[\p{Lu}][\p{L}.'-]*)*)/u.exec(raw);
    const accountNames = new Set(ctx.accounts.flatMap(accountTerms));
    const candidate = m?.[1]?.trim() ?? null;
    counterparty = candidate && !accountNames.has(normalizeText(candidate)) ? candidate : null;
    if (!counterparty) {
      const m2 = /\b(?:ke|dari|sama|kepada)\s+([\p{L}][\p{L}.'-]*)/u.exec(raw);
      const c2 = m2?.[1] ?? null;
      if (c2 && !accountNames.has(normalizeText(c2))) counterparty = c2.charAt(0).toUpperCase() + c2.slice(1);
    }
  }

  // Keterangan: hapus kata kerja, nominal, frasa rekening.
  let description = raw;
  const spans: [number, number][] = [...used].map((m) => [m.start, m.end]);
  for (const h of hits) {
    // posisi pada teks lowercase == posisi pada raw (panjang sama)
    spans.push([h.index, h.index + h.length]);
  }
  spans.sort((a, b) => b[0] - a[0]);
  for (const [s, e] of spans) description = description.slice(0, s) + " " + description.slice(e);
  description = description
    .replace(INTENT_WORDS, "")
    .replace(/\b(cicilan|angsuran)\b.*$/i, "")
    .replace(/\b(tiap|setiap)\s+(tanggal|tgl)\b.*$/i, "")
    .replace(/\b(di harga|harga|di|@)\s*$/i, "")
    .replace(FILLER, " ")
    .replace(/[,;]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  // Teks untuk model: keterangan sebelum dipangkas (konteks seperti "gym" tetap ada).
  const modelText = description;
  for (let i = 0; i < 4 && LEAD_FILLER.test(description); i++) description = description.replace(LEAD_FILLER, "");
  if (intent === "expense") {
    // "gym beli susu" -> "susu": kata setelah kata kerja beli/bayar adalah barangnya.
    const mid = /^.*\s(?:beli|beliin|bayar|bayarin)\s+(\S.*)$/i.exec(description);
    if (mid?.[1]) description = mid[1];
  }
  if (intent === "debt_payment" || intent === "debt_receivable" || intent === "debt_payable") {
    description = description.replace(/^(hutang|utang|piutang)\b\s*/i, "").replace(/\b(ke|dari|sama|kepada)\s*$/i, "").trim();
  }
  description = description.charAt(0).toUpperCase() + description.slice(1);

  // Kategori: kebiasaan merchant -> kata kunci -> model (bila yakin). Model hanya mengisi yang belum terjawab.
  let categoryId: string | null = null;
  let categorySource: ParsedTransaction["categorySource"] = null;
  let categorySuggestions: CategoryGuess[] = [];
  if (intent === "expense" || intent === "income" || intent === "investment_income") {
    const kind = intent === "expense" ? "expense" : "income";
    const catText = `${description} ${raw}`;
    categoryId = categoryByRule(catText, kind, ctx.categories, ctx.merchantRules);
    if (categoryId) categorySource = "rule";
    if (!categoryId) {
      categoryId = categoryByKeyword(catText, kind, ctx.categories);
      if (categoryId) categorySource = "keyword";
    }
    if (ctx.predict) {
      try {
        categorySuggestions = ctx.predict(modelText || catText, kind).slice(0, 3);
      } catch {
        categorySuggestions = [];
      }
      const top = categorySuggestions[0];
      if (!categoryId && top && top.p >= MODEL_CONFIDENT) {
        categoryId = top.id;
        categorySource = "model";
      }
    }
  }

  const missing = missingFields({ intent, amount, fromAccountId, toAccountId, categoryId, counterparty });

  return {
    intent,
    amount,
    fromAccountId,
    toAccountId,
    categoryId,
    description,
    occurredAt: detectDate(t, now),
    counterparty,
    debtDirection,
    installment,
    investment,
    categorySuggestions,
    categorySource,
    missing,
    question: questionFor(missing, intent),
  };
}

function missingFields(p: Pick<ParsedTransaction, "intent" | "amount" | "fromAccountId" | "toAccountId" | "categoryId" | "counterparty">): MissingField[] {
  const { intent, amount, fromAccountId, toAccountId, categoryId, counterparty } = p;
  const missing: MissingField[] = [];
  if (amount === null) missing.push("amount");
  if (intent === "transfer") {
    if (!fromAccountId) missing.push("fromAccount");
    if (!toAccountId) missing.push("toAccount");
  } else if (intent === "expense" || intent === "investment_buy") {
    if (!fromAccountId) missing.push("fromAccount");
  } else if (intent === "income" || intent === "investment_sell" || intent === "investment_income") {
    if (!toAccountId) missing.push("toAccount");
  }
  if ((intent === "expense" || intent === "income") && !categoryId) missing.push("category");
  if ((intent === "debt_receivable" || intent === "debt_payable" || intent === "debt_payment") && !counterparty) missing.push("counterparty");
  return missing;
}

// ---------------------------------------------------------------------------
// Satu pesan, banyak transaksi
// ---------------------------------------------------------------------------

/** Pemisah antar-transaksi: baris baru, ";", koma (bukan desimal), dan kata sambung. */
const SEPARATOR_RE = /\s*(?:\n|;|(?<!\d),|,(?!\d)|\s(?:terus|trus|lalu|kemudian|sama|dan|plus|abis itu|habis itu|setelah itu|sesudah itu)(?=\s))\s*/giu;
const LEAD_CONNECTOR = /^(?:terus|trus|lalu|kemudian|sama|dan|plus|abis itu|habis itu|setelah itu|sesudah itu)\s+/i;
export const MAX_SPLIT = 10;

/**
 * Pecah pesan berisi beberapa belanjaan ("beli susu 20rb, terus telur 28rb")
 * menjadi beberapa transaksi pemasukan/pengeluaran. Mengembalikan null bila
 * pesan cukup diproses sebagai satu transaksi (hanya satu nominal, atau
 * berisi transfer/hutang/investasi).
 */
export function splitTransactions(input: string, ctx: ParserContext): ParsedTransaction[] | null {
  const text = input.trim();
  const whole = detectIntent(normalizeText(text)).intent;
  if (whole && whole !== "income" && whole !== "expense") return null;
  const strong = findAmounts(text).filter((m) => isStrongAmount(m) && !isQtyCount(text, m));
  if (strong.length < 2) return null;

  // Potong per pemisah, lalu gabungkan potongan tanpa nominal ke potongan berikutnya.
  const ranges: [number, number][] = [];
  let pos = 0;
  for (const m of text.matchAll(SEPARATOR_RE)) {
    const idx = m.index ?? 0;
    if (idx > pos) ranges.push([pos, idx]);
    pos = idx + m[0].length;
  }
  if (pos < text.length) ranges.push([pos, text.length]);
  const hasMoney = ([s, e]: [number, number]) => strong.some((m) => m.start >= s && m.end <= e);
  const merged: [number, number][] = [];
  let carry: number | null = null;
  for (const r of ranges) {
    const start: number = carry ?? r[0];
    if (!hasMoney(r)) {
      carry = start;
      continue;
    }
    carry = null;
    merged.push([start, r[1]]);
  }
  if (carry !== null && merged.length) merged[merged.length - 1]![1] = text.length;
  if (merged.length < 2 || merged.length > MAX_SPLIT) return null;
  // Satu potongan berisi dua nominal (mis. "susu 20rb telur 28rb") -> biarkan apa adanya.
  if (merged.some(([s, e]) => strong.filter((m) => m.start >= s && m.end <= e).length > 1)) return null;

  const now = ctx.now ?? new Date();
  const occurredAt = detectDate(text.toLowerCase(), now);
  const out: ParsedTransaction[] = [];
  let lastIntent: ParsedIntent = whole ?? "expense";
  for (const [s, e] of merged) {
    const chunk = text.slice(s, e).replace(LEAD_CONNECTOR, "").trim();
    const own = detectIntent(normalizeText(chunk)).intent;
    if (own && own !== "income" && own !== "expense") return null;
    const p = parseTransactionText(chunk, ctx, { defaultIntent: own ?? lastIntent });
    if (p.intent !== "income" && p.intent !== "expense") return null;
    if (own) lastIntent = own;
    out.push({ ...p, occurredAt });
  }

  // Rekening disebut sekali untuk semua ("..., semua pakai cash").
  const accountOf = (p: ParsedTransaction) => (p.intent === "expense" ? p.fromAccountId : p.toAccountId);
  const named = [...new Set(out.map(accountOf).filter((x): x is string => Boolean(x)))];
  if (named.length === 1) {
    for (const p of out) {
      if (accountOf(p)) continue;
      if (p.intent === "expense") p.fromAccountId = named[0]!;
      else p.toAccountId = named[0]!;
    }
  }
  for (const p of out) {
    p.missing = missingFields(p);
    p.question = questionFor(p.missing, p.intent);
  }
  return out;
}

export function questionFor(missing: MissingField[], intent: ParsedIntent | null): string | null {
  const first = missing[0];
  switch (first) {
    case "amount":
      return "Berapa nominalnya?";
    case "fromAccount":
      return intent === "transfer" ? "Transfer dari rekening mana?" : "Pakai rekening mana?";
    case "toAccount":
      return intent === "transfer" ? "Transfer ke rekening mana?" : "Masuk ke rekening mana?";
    case "category":
      return "Masuk kategori apa?";
    case "counterparty":
      return "Dengan siapa?";
    default:
      return null;
  }
}
