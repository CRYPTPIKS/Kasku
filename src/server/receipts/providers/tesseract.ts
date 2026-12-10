import { copyFile, mkdir, stat } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { parseReceiptText, receiptTextQuality } from "@/lib/parsing/receipt-text";
import { prepareReceiptImage } from "../preprocess";
import { logger } from "../../logger";
import type { ReceiptExtractionProvider, ReceiptImage } from "./types";

type TesseractWorker = import("tesseract.js").Worker;

const INIT_TIMEOUT_MS = Number(process.env.TESSERACT_INIT_TIMEOUT_MS ?? 120_000);
const RECOGNIZE_TIMEOUT_MS = Number(process.env.TESSERACT_TIMEOUT_MS ?? 90_000);
/**
 * Mode segmentasi Tesseract. 6 = satu blok teks seragam: baris struk tetap
 * utuh (label + nominal satu baris). Mode 3 (bawaan) sering memisah kolom
 * sehingga "TOTAL" dan nominalnya terpisah jauh.
 */
const PSM = process.env.TESSERACT_PSM ?? "6";
/** Di bawah skor ini teks dianggap sampah (foto kemungkinan miring 90°/terbalik). */
const GARBAGE_SCORE = 0.45;

function withTimeout<T>(p: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: NodeJS.Timeout;
  return Promise.race([
    p,
    new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`${what} melebihi ${Math.round(ms / 1000)} detik`)), ms);
    }),
  ]).finally(() => clearTimeout(timer));
}

type Rotation = 0 | 90 | 180 | 270;
interface Attempt {
  text: string;
  parsed: ReturnType<typeof parseReceiptText>;
  ocr: number;
  score: number;
  variant: string;
  rotate: Rotation;
}

/**
 * Data bahasa diambil dari paket npm @tesseract.js-data/* yang ikut terpasang,
 * sehingga OCR berjalan offline (tanpa unduhan CDN saat runtime). Semua bahasa
 * disalin ke satu folder karena tesseract.js hanya menerima satu langPath.
 * Mengembalikan null jika ada bahasa yang paketnya tidak terpasang (fallback CDN).
 */
async function bundledLangPath(langs: string[], cacheDir: string): Promise<string | null> {
  const req = createRequire(path.join(process.cwd(), "package.json"));
  const dir = path.join(cacheDir, "lang");
  try {
    await mkdir(dir, { recursive: true });
    for (const lang of langs) {
      const pkgDir = path.dirname(req.resolve(`@tesseract.js-data/${lang}/package.json`));
      const file = `${lang}.traineddata.gz`;
      const target = path.join(dir, file);
      if (!(await stat(target).catch(() => null))) await copyFile(path.join(pkgDir, "4.0.0_best_int", file), target);
    }
    return dir;
  } catch {
    return null;
  }
}

/**
 * OCR lokal gratis memakai Tesseract (tesseract.js, WebAssembly).
 * Bahasa default "ind+eng". Data bahasa: TESSERACT_LANG_PATH jika diisi,
 * lalu paket npm yang ikut terpasang, terakhir CDN jsDelivr.
 */
export class TesseractReceiptProvider implements ReceiptExtractionProvider {
  readonly name = "tesseract";
  private workerPromise: Promise<TesseractWorker> | null = null;

  private worker() {
    this.workerPromise ??= withTimeout(
      (async () => {
        const { createWorker } = await import("tesseract.js");
        const langs = (process.env.TESSERACT_LANGS ?? "ind+eng").split("+").filter(Boolean);
        const cachePath = process.env.TESSERACT_CACHE_DIR ?? "./storage/tesseract";
        const langPath = process.env.TESSERACT_LANG_PATH || (await bundledLangPath(langs, cachePath));
        return createWorker(langs, 1, {
          cachePath,
          ...(langPath ? { langPath } : {}),
          // Tanpa errorHandler, tesseract.js melempar error tak tertangkap dan mematikan proses.
          errorHandler: (err: unknown) => logger.warn("Tesseract error", { reason: String(err) }),
        });
      })(),
      INIT_TIMEOUT_MS,
      "Memuat Tesseract",
    ).catch((e) => {
      this.workerPromise = null;
      throw new Error(`Tesseract belum siap: ${e instanceof Error ? e.message : String(e)}`);
    });
    return this.workerPromise;
  }

  private async reset() {
    const w = this.workerPromise;
    this.workerPromise = null;
    await w?.then((x) => x.terminate()).catch(() => undefined);
  }

  private async recognizeOnce(worker: TesseractWorker, data: Buffer, psm: string) {
    await worker.setParameters({
      tessedit_pageseg_mode: psm as never,
      // Jaga jarak antar-kolom supaya "TOTAL     43.000" tetap satu baris.
      preserve_interword_spaces: "1",
    });
    try {
      return (await withTimeout(worker.recognize(data), RECOGNIZE_TIMEOUT_MS, "Membaca struk")).data;
    } catch (err) {
      // Worker bisa macet setelah error; mulai baru untuk struk berikutnya.
      await this.reset();
      throw err;
    }
  }

  async extract(image: ReceiptImage) {
    const started = Date.now();
    const attempts: { variant: string; ocr: number; score: number; total: number | null }[] = [];
    let best: Attempt | null = null;

    const tryVariant = async (variant: string, rotate: Rotation, psm: string) => {
      let input = image.data;
      try {
        input = (await prepareReceiptImage(image.data, { rotate })).data;
      } catch (err) {
        // Olah foto gagal (format aneh): pakai foto asli, OCR tetap jalan.
        if (rotate) return;
        logger.warn("Olah foto struk gagal, pakai foto asli", { reason: String(err) });
      }
      const worker = await this.worker();
      const data = await this.recognizeOnce(worker, input, psm);
      const text = data.text ?? "";
      const parsed = parseReceiptText(text);
      const ocr = typeof data.confidence === "number" ? data.confidence / 100 : 0.5;
      const score = receiptTextQuality(text, parsed) * (0.5 + 0.5 * ocr);
      attempts.push({ variant, ocr, score: Math.round(score * 1000) / 1000, total: parsed.total });
      if (!best || score > best.score) best = { text, parsed, ocr, score, variant, rotate };
    };

    await tryVariant("normal", 0, PSM);
    // Belum meyakinkan: coba foto diputar (HP sering simpan foto miring tanpa EXIF)
    // lalu mode baca per kolom. Berhenti begitu ada yang bagus / waktu habis.
    const fallbacks: [string, Rotation | "terbaik", string][] = [
      ["kolom", 0, "4"],
      ["putar-90", 90, PSM],
      ["putar-270", 270, PSM],
      ["putar-kolom", "terbaik", "4"],
      ["putar-180", 180, PSM],
    ];
    for (const [variant, rotate, psm] of fallbacks) {
      const current = best as Attempt | null;
      // Total sudah lolos cek silang → cukup.
      if (current && current.parsed.total !== null && current.parsed.confidence >= 0.85) break;
      if (Date.now() - started > RECOGNIZE_TIMEOUT_MS) break;
      // Teks sudah wajar (bukan sampah) → tidak perlu putar.
      const rotating = rotate === "terbaik" ? (current?.rotate ?? 0) !== 0 : rotate !== 0;
      if (rotating && current && current.score >= GARBAGE_SCORE) continue;
      if (rotate === "terbaik" && !current?.rotate) continue;
      await tryVariant(variant, rotate === "terbaik" ? (current?.rotate ?? 0) : rotate, psm);
    }

    const chosen = best as Attempt | null;
    if (!chosen) throw new Error("Struk tidak terbaca");
    // Gabungkan keyakinan OCR dengan keyakinan parser.
    return {
      ...chosen.parsed,
      confidence: Math.round(chosen.parsed.confidence * Math.max(chosen.ocr, 0.5) * 100) / 100,
      rawText: chosen.text,
      rawResponse: { variant: chosen.variant, attempts, alternatives: chosen.parsed.alternatives, ms: Date.now() - started },
    };
  }
}
