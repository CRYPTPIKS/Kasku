/**
 * Model kecil penebak kategori (Naive Bayes multinomial) — tanpa layanan AI.
 *
 * Fitur: kata, pasangan kata, dan potongan huruf (3–4 huruf) tiap kata yang
 * di-hash ke 2^18 ember. Potongan huruf membuat salah ketik ("indomart",
 * "kpi knangan") tetap mirip dengan contoh yang benar. Ukuran model hanya
 * menyimpan ember yang pernah muncul, biasanya beberapa ratus KB.
 */

export const MODEL_VERSION = 1;
const BUCKETS = 1 << 18;
const ALPHA = 0.05;

export interface Example {
  text: string;
  label: string;
  weight?: number;
}

export interface ClassStats {
  label: string;
  /** Jumlah (berbobot) contoh. */
  docs: number;
  /** Total (berbobot) fitur. */
  total: number;
  /** ember -> hitungan berbobot. */
  counts: Record<number, number>;
}

export interface CategoryModelData {
  v: number;
  classes: ClassStats[];
  /** Jumlah ember berbeda yang pernah muncul (untuk smoothing). */
  vocab: number;
}

export interface Prediction {
  label: string;
  /**
   * Perkiraan keyakinan 0..1: peluang antar kategori yang diizinkan, dikali
   * akar porsi fitur teks yang pernah dilihat model.
   */
  p: number;
}

/** Kata pengisi yang tidak membantu menebak kategori. */
const STOP = new Set(
  "di ke dari pakai pake via lewat dengan dan sama terus trus lalu yang yg buat untuk utk tadi kemarin kemaren hari ini itu gua gue aku saya ku beli bayar bayarin keluar masuk total harga harganya seharga sebesar rp ribu rb k jt juta ribuan rebu an nya lagi juga aja doang sih dong deh kg kilo gram gr ons liter ltr ml pcs pack bungkus biji butir porsi gua gue gw ane tadi barusan terus".split(
    " ",
  ),
);

export function normalizeForModel(s: string): string {
  return s
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/\d+/g, " ")
    .replace(/[^\p{L}&]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function fnv1a(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0) % BUCKETS;
}

/** Ember fitur unik untuk satu teks. */
export function featuresOf(text: string): number[] {
  const words = normalizeForModel(text)
    .split(" ")
    .filter((w) => w.length >= 2 && !STOP.has(w));
  const out = new Set<number>();
  for (let i = 0; i < words.length; i++) {
    const w = words[i]!;
    out.add(fnv1a(`w:${w}`));
    if (i + 1 < words.length) out.add(fnv1a(`b:${w}_${words[i + 1]}`));
    const padded = `^${w}$`;
    for (const n of [3, 4]) {
      for (let j = 0; j + n <= padded.length; j++) out.add(fnv1a(`c${n}:${padded.slice(j, j + n)}`));
    }
  }
  return [...out];
}

export function trainModel(examples: Example[]): CategoryModelData {
  const byLabel = new Map<string, ClassStats>();
  const seen = new Set<number>();
  for (const ex of examples) {
    const feats = featuresOf(ex.text);
    if (feats.length === 0) continue;
    const w = ex.weight ?? 1;
    let c = byLabel.get(ex.label);
    if (!c) {
      c = { label: ex.label, docs: 0, total: 0, counts: {} };
      byLabel.set(ex.label, c);
    }
    c.docs += w;
    for (const f of feats) {
      c.counts[f] = (c.counts[f] ?? 0) + w;
      c.total += w;
      seen.add(f);
    }
  }
  return { v: MODEL_VERSION, classes: [...byLabel.values()], vocab: Math.max(1, seen.size) };
}

/**
 * Tebak kategori. `allowed` membatasi pilihan (mis. hanya kategori pengeluaran).
 * Mengembalikan daftar urut dari yang paling mungkin; kosong bila teks tidak
 * punya fitur yang pernah dilihat model.
 */
export function predict(model: CategoryModelData, text: string, allowed?: Set<string>): Prediction[] {
  const feats = featuresOf(text);
  if (feats.length === 0) return [];
  const classes = model.classes.filter((c) => !allowed || allowed.has(c.label));
  if (classes.length === 0) return [];
  // Hanya fitur yang pernah dilihat kelas mana pun yang dihitung; sisanya netral.
  const known = feats.filter((f) => classes.some((c) => c.counts[f] !== undefined));
  if (known.length === 0) return [];
  const totalDocs = classes.reduce((a, c) => a + c.docs, 0);
  const scores = classes.map((c) => {
    let s = Math.log((c.docs + 1) / (totalDocs + classes.length));
    const denom = Math.log(c.total + ALPHA * model.vocab);
    for (const f of known) s += Math.log((c.counts[f] ?? 0) + ALPHA) - denom;
    return { label: c.label, s };
  });
  // Naive Bayes terlalu yakin bila fiturnya banyak; skor dibagi jumlah fitur
  // supaya keyakinan lebih masuk akal untuk ambang "yakin / ragu".
  const scale = Math.max(1, known.length / 4);
  const max = Math.max(...scores.map((x) => x.s / scale));
  const exps = scores.map((x) => ({ label: x.label, e: Math.exp(x.s / scale - max) }));
  const sum = exps.reduce((a, x) => a + x.e, 0);
  // Teks yang sebagian besar belum pernah dilihat (mis. nama toko baru) tidak
  // boleh terlihat yakin: keyakinan dikali akar porsi fitur yang dikenal.
  const coverage = Math.sqrt(known.length / feats.length);
  return exps.map((x) => ({ label: x.label, p: (x.e / sum) * coverage })).sort((a, b) => b.p - a.p);
}

/** Ukuran model (byte) saat disimpan sebagai JSON. */
export function modelSize(model: CategoryModelData): number {
  return JSON.stringify(model).length;
}
