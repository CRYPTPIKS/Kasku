import type { Sharp, SharpConstructor } from "sharp";

/**
 * Olah foto struk sebelum OCR supaya Tesseract lebih akurat:
 * 1. putar sesuai EXIF (foto HP sering tersimpan miring),
 * 2. abu-abu + ratakan bayangan/cahaya tidak rata (bagi dengan versi buramnya),
 * 3. perbesar sampai huruf cukup tinggi (foto Telegram dikompres ke ~1280 px),
 * 4. regangkan kontras + pertajam sedikit.
 * Hasilnya PNG abu-abu. Ringan: libvips (sharp) streaming, satu foto per kali.
 */

/** Lebar target (px). Struk 58/80 mm → ~32-48 karakter per baris, cukup ~1600 px. */
const TARGET_WIDTH = Number(process.env.RECEIPT_TARGET_WIDTH ?? 1600);
/** Batas sisi terpanjang supaya RAM & waktu OCR tetap kecil. */
const MAX_SIDE = 4000;

let sharpMod: SharpConstructor | null = null;
async function loadSharp() {
  if (!sharpMod) {
    const mod = await import("sharp");
    sharpMod = mod.default;
    // Server kecil: satu thread libvips & tanpa cache operasi.
    sharpMod.concurrency(1);
    sharpMod.cache(false);
  }
  return sharpMod;
}

export interface PreparedImage {
  data: Buffer;
  width: number;
  height: number;
}

/** Skala supaya lebar mendekati TARGET_WIDTH tanpa melewati MAX_SIDE. */
export function targetScale(width: number, height: number, targetWidth = TARGET_WIDTH): number {
  if (width <= 0 || height <= 0) return 1;
  let scale = targetWidth / width;
  // Jangan perbesar lebih dari 3x (huruf jadi pecah) dan jangan kecilkan foto yang sudah pas.
  scale = Math.min(scale, 3);
  if (scale < 1 && width <= targetWidth * 1.5) scale = 1;
  const longest = Math.max(width, height) * scale;
  if (longest > MAX_SIDE) scale *= MAX_SIDE / longest;
  return scale;
}

/**
 * Ratakan pencahayaan: piksel / buram(piksel). Latar kertas jadi putih rata,
 * tulisan tetap gelap walau ada bayangan tangan/HP. Fungsi murni (mudah dites).
 */
export function flattenIllumination(gray: Uint8Array, blurred: Uint8Array): Buffer {
  const out = Buffer.alloc(gray.length);
  for (let i = 0; i < gray.length; i++) {
    const bg = Math.max(blurred[i]!, 1);
    out[i] = Math.min(255, Math.round((gray[i]! * 255) / bg));
  }
  return out;
}

async function rawGray(img: Sharp) {
  // Pastikan 1 kanal: sharp bisa mengubah raw 1 kanal jadi sRGB 3 kanal setelah blur.
  const { data, info } = await img.toColourspace("b-w").extractChannel(0).raw().toBuffer({ resolveWithObject: true });
  return { data, width: info.width, height: info.height };
}

/** Siapkan foto struk untuk OCR. Jika gagal (format aneh), lempar error → pemanggil pakai foto asli. */
export async function prepareReceiptImage(input: Buffer, opts: { rotate?: 0 | 90 | 180 | 270 } = {}): Promise<PreparedImage> {
  const sharp = await loadSharp();
  // .rotate() tanpa argumen = ikuti EXIF; lalu rotasi tambahan kalau diminta.
  let base = sharp(input, { failOn: "none", limitInputPixels: 40_000_000 }).rotate();
  if (opts.rotate) base = sharp(await base.toBuffer()).rotate(opts.rotate);
  const meta = await sharp(await base.clone().png().toBuffer()).metadata();
  const scale = targetScale(meta.width ?? 0, meta.height ?? 0);
  const width = Math.max(1, Math.round((meta.width ?? 1) * scale));

  const gray = await rawGray(base.clone().resize({ width, kernel: "lanczos3" }).grayscale());
  // Sigma besar (~2% lebar) supaya huruf hilang dan yang tersisa cuma cahaya latar.
  const sigma = Math.max(8, Math.round(gray.width / 50));
  const blurred = await rawGray(
    sharp(gray.data, { raw: { width: gray.width, height: gray.height, channels: 1 } }).blur(sigma),
  );
  const flat = flattenIllumination(gray.data, blurred.data);

  const data = await sharp(flat, { raw: { width: gray.width, height: gray.height, channels: 1 } })
    .normalise({ lower: 1, upper: 99 })
    .sharpen({ sigma: 1 })
    .toColourspace("b-w")
    .withDensity(300)
    .png({ compressionLevel: 3 })
    .toBuffer();
  return { data, width: gray.width, height: gray.height };
}
