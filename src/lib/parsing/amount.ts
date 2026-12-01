/**
 * Parser nominal Rupiah berbasis aturan.
 *
 * Mendukung contoh:
 *   75rb, 75 ribu, 75k, 1,5jt, 1.5jt, 2 juta, 12jt, 1M, 2 miliar,
 *   Rp 25.000, Rp25.000,-, 25.000,50, 425000, 1jt 500rb
 *
 * Aturan pemisah:
 * - Ada "." dan "," sekaligus -> yang terakhir adalah pemisah desimal.
 * - Satu jenis pemisah muncul berkali-kali -> pemisah ribuan (grup harus 3 digit).
 * - Satu pemisah muncul sekali:
 *     - dengan satuan (rb/jt/...) -> desimal ("1,5jt", "1.25jt")
 *     - tanpa satuan & tepat 3 digit di belakang -> ribuan ("25.000")
 *     - selain itu -> desimal ("25,5")
 */

const UNIT_MULTIPLIERS: Record<string, number> = {
  rb: 1e3,
  rbu: 1e3,
  ribu: 1e3,
  ribuan: 1e3,
  rebu: 1e3,
  rban: 1e3,
  k: 1e3,
  jt: 1e6,
  juta: 1e6,
  m: 1e9,
  miliar: 1e9,
  milyar: 1e9,
  t: 1e12,
  triliun: 1e12,
};

// Urutan: yang lebih panjang dulu agar "juta" tidak terbaca "j".
const UNIT_PATTERN = "ribuan|ribu|rebu|rban|rbu|rb|k|juta|jt|miliar|milyar|m|triliun|t";

export interface AmountMatch {
  value: number;
  raw: string;
  start: number;
  end: number;
  /** Ada satuan seperti rb/jt. */
  hasUnit: boolean;
  /** Diawali "Rp". */
  hasCurrency: boolean;
}

const TOKEN_RE = new RegExp(
  String.raw`(?<![\p{L}\p{N}])(rp\.?\s*)?(\d+(?:[.,]\d+)*)(?:\s*(${UNIT_PATTERN}))?(?:\s*,-)?(?![\p{L}\p{N}])`,
  "giu",
);

/**
 * Bahasa gaul nominal: "ceban" = 10rb, "goceng" = 5rb, dst. Boleh diawali
 * jumlah ("2 ceban" = 20rb).
 */
const SLANG: Record<string, number> = {
  cepek: 100,
  gopek: 500,
  seceng: 1e3,
  noceng: 2e3,
  goceng: 5e3,
  ceban: 1e4,
  goban: 5e4,
  gocap: 5e4,
  cepban: 1e5,
  sejuta: 1e6,
};
const SLANG_RE = new RegExp(String.raw`(?<![\p{L}\p{N}])(?:(\d{1,3})\s*)?(${Object.keys(SLANG).join("|")})(?![\p{L}\p{N}])`, "giu");

/** Ubah string angka dengan pemisah Indonesia/Inggris menjadi number. null jika tidak valid. */
export function normalizeNumber(input: string, hasUnit: boolean): number | null {
  const s = input.trim();
  if (!/^\d+(?:[.,]\d+)*$/.test(s)) return null;

  const dots = (s.match(/\./g) ?? []).length;
  const commas = (s.match(/,/g) ?? []).length;

  let intPart: string;
  let fracPart = "";

  if (dots > 0 && commas > 0) {
    const decimalSep = s.lastIndexOf(",") > s.lastIndexOf(".") ? "," : ".";
    const thousandSep = decimalSep === "," ? "." : ",";
    const [left, right, ...rest] = s.split(decimalSep);
    if (rest.length > 0 || left === undefined || right === undefined) return null;
    if (!validThousandGroups(left, thousandSep)) return null;
    intPart = left.split(thousandSep).join("");
    fracPart = right;
  } else if (dots + commas === 0) {
    intPart = s;
  } else {
    const sep = dots > 0 ? "." : ",";
    const count = dots + commas;
    const parts = s.split(sep);
    if (count > 1) {
      if (!validThousandGroups(s, sep)) return null;
      intPart = parts.join("");
    } else {
      const [left = "", right = ""] = parts;
      if (!hasUnit && right.length === 3) {
        intPart = left + right;
      } else {
        intPart = left;
        fracPart = right;
      }
    }
  }

  const value = Number(fracPart ? `${intPart}.${fracPart}` : intPart);
  return Number.isFinite(value) ? value : null;
}

function validThousandGroups(s: string, sep: string): boolean {
  const groups = s.split(sep);
  if (groups.length === 1) return true;
  const [first, ...rest] = groups;
  if (!first || first.length > 3) return false;
  return rest.every((g) => g.length === 3);
}

function roundMoney(n: number): number {
  return Math.round(n * 100) / 100;
}

/**
 * Temukan semua nominal di dalam teks. Nominal majemuk seperti "1jt 500rb"
 * digabung menjadi satu (1.500.000) bila satuannya menurun.
 */
export function findAmounts(text: string): AmountMatch[] {
  const raw: AmountMatch[] = [];
  for (const m of text.matchAll(TOKEN_RE)) {
    const [full, currency, digits, unitRaw] = m;
    if (digits === undefined || m.index === undefined) continue;
    const unit = unitRaw?.toLowerCase();
    const multiplier = unit ? (UNIT_MULTIPLIERS[unit] ?? 1) : 1;
    const base = normalizeNumber(digits, Boolean(unit));
    if (base === null) continue;
    raw.push({
      value: roundMoney(base * multiplier),
      raw: full.trim(),
      start: m.index,
      end: m.index + full.length,
      hasUnit: Boolean(unit),
      hasCurrency: Boolean(currency),
    });
  }

  for (const m of text.matchAll(SLANG_RE)) {
    if (m.index === undefined) continue;
    const count = m[1] ? Number(m[1]) : 1;
    // Angka di depan slang sudah terbaca sebagai nominal biasa -> ganti.
    const start = m.index;
    const end = start + m[0].length;
    for (let i = raw.length - 1; i >= 0; i--) if (raw[i]!.start >= start && raw[i]!.end <= end) raw.splice(i, 1);
    raw.push({ value: roundMoney(count * SLANG[m[2]!.toLowerCase()]!), raw: m[0], start, end, hasUnit: true, hasCurrency: false });
  }
  raw.sort((a, b) => a.start - b.start);

  // Gabungkan "1jt 500rb" -> 1.500.000
  const merged: AmountMatch[] = [];
  for (const cur of raw) {
    const prev = merged[merged.length - 1];
    if (
      prev &&
      prev.hasUnit &&
      cur.hasUnit &&
      !cur.hasCurrency &&
      /^\s*(?:dan\s+)?$/i.test(text.slice(prev.end, cur.start)) &&
      unitMagnitude(cur.raw) < unitMagnitude(prev.raw)
    ) {
      merged[merged.length - 1] = {
        ...prev,
        value: roundMoney(prev.value + cur.value),
        raw: text.slice(prev.start, cur.end),
        end: cur.end,
      };
    } else {
      merged.push(cur);
    }
  }
  return merged;
}

function unitMagnitude(raw: string): number {
  const m = new RegExp(String.raw`(${UNIT_PATTERN})\s*(?:,-)?$`, "i").exec(raw);
  return m?.[1] ? (UNIT_MULTIPLIERS[m[1].toLowerCase()] ?? 1) : 1;
}

/**
 * Parse teks yang seluruhnya berupa nominal (mis. isian form atau balasan bot).
 * Mengembalikan null jika teks bukan nominal tunggal yang valid.
 */
export function parseAmount(text: string): number | null {
  const trimmed = text.trim();
  if (!trimmed) return null;
  const matches = findAmounts(trimmed);
  if (matches.length !== 1) return null;
  const [only] = matches;
  if (!only) return null;
  const rest = (trimmed.slice(0, only.start) + trimmed.slice(only.end)).trim();
  if (rest !== "") return null;
  return only.value;
}
