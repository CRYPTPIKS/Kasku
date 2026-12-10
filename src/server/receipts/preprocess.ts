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
/** Putar cuma kalau proyeksi baris teks jauh lebih tajam dari posisi asli. */
const MIN_SKEW_GAIN = 1.25;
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
/** Ambang Otsu dari piksel abu-abu (0..255). */
export function otsuThreshold(gray: Uint8Array): number {
  const hist = new Array<number>(256).fill(0);
  for (const v of gray) hist[v]!++;
  const total = gray.length;
  let sum = 0;
  for (let i = 0; i < 256; i++) sum += i * hist[i]!;
  let sumB = 0;
  let wB = 0;
  let best = 0;
  let threshold = 127;
  for (let t = 0; t < 256; t++) {
    wB += hist[t]!;
    if (!wB) continue;
    const wF = total - wB;
    if (!wF) break;
    sumB += t * hist[t]!;
    const mB = sumB / wB;
    const mF = (sum - sumB) / wF;
    const between = wB * wF * (mB - mF) ** 2;
    if (between > best) {
      best = between;
      threshold = t;
    }
  }
  return threshold;
}

/** Rentang terpanjang yang nilainya di atas batas (celah kecil dimaafkan). */
function longestRun(values: number[], min: number, maxGap: number): [number, number] | null {
  let best: [number, number] | null = null;
  let start = -1;
  let lastOk = -1;
  for (let i = 0; i <= values.length; i++) {
    const ok = i < values.length && values[i]! >= min;
    if (ok) {
      if (start === -1 || i - lastOk > maxGap + 1) start = i;
      lastOk = i;
    }
    if (start !== -1 && (i === values.length || (!ok && i - lastOk > maxGap))) {
      if (!best || lastOk - start > best[1] - best[0]) best = [start, lastOk];
      start = -1;
    }
  }
  return best;
}

/**
 * Cari kotak kertas struk (area terang terbesar) supaya latar meja/jari yang
 * bertekstur tidak ikut dibaca jadi teks sampah. null = tidak yakin, jangan potong.
 */
export function paperBounds(gray: Uint8Array, width: number, height: number): { left: number; top: number; width: number; height: number } | null {
  const t = otsuThreshold(gray);
  const bright = (x: number, y: number) => gray[y * width + x]! > t;
  const colFrac = (y0: number, y1: number) =>
    Array.from({ length: width }, (_, x) => {
      let n = 0;
      for (let y = y0; y <= y1; y++) if (bright(x, y)) n++;
      return n / (y1 - y0 + 1);
    });
  const rowFrac = (x0: number, x1: number) =>
    Array.from({ length: height }, (_, y) => {
      let n = 0;
      for (let x = x0; x <= x1; x++) if (bright(x, y)) n++;
      return n / (x1 - x0 + 1);
    });
  let cols = longestRun(colFrac(0, height - 1), 0.3, Math.round(width * 0.02));
  if (!cols) return null;
  // Longgar di arah vertikal: bagian bawah struk sering lebih gelap/tercoret,
  // lebih baik ikut terpotong sedikit latar daripada kehilangan baris TOTAL.
  const rows = longestRun(rowFrac(cols[0], cols[1]), 0.3, Math.round(height * 0.05));
  if (!rows) return null;
  cols = longestRun(colFrac(rows[0], rows[1]), 0.5, Math.round(width * 0.02)) ?? cols;
  const mx = Math.round(width * 0.015);
  const my = Math.round(height * 0.03);
  const left = Math.max(0, cols[0] - mx);
  const top = Math.max(0, rows[0] - my);
  const w = Math.min(width, cols[1] + mx + 1) - left;
  const h = Math.min(height, rows[1] + my + 1) - top;
  // Terlalu kecil / hampir seluruh foto → tidak perlu dipotong.
  if (w < width * 0.25 || h < height * 0.25) return null;
  if (w > width * 0.95 && h > height * 0.95) return null;
  return { left, top, width: w, height: h };
}

/**
 * Perkiraan kemiringan baris teks (derajat, positif = turun ke kanan) dengan
 * proyeksi: pada sudut yang benar, piksel tulisan menumpuk di baris yang sama.
 */
export function estimateSkew(gray: Uint8Array, width: number, height: number, maxDeg = 10, step = 0.5): number {
  const t = otsuThreshold(gray);
  const xs: number[] = [];
  const ys: number[] = [];
  // Abaikan tepi (sisa latar/garis kertas yang miring sendiri), cukup isi tengah.
  const mx = Math.round(width * 0.1);
  const my = Math.round(height * 0.05);
  for (let y = my; y < height - my; y++) {
    for (let x = mx; x < width - mx; x++) {
      if (gray[y * width + x]! < t) {
        xs.push(x);
        ys.push(y);
      }
    }
  }
  if (xs.length < 50) return 0;
  const scoreAt = (a: number) => {
    const tan = Math.tan((a * Math.PI) / 180);
    const bins = new Float64Array(height + 2 * offset + 1);
    for (let i = 0; i < xs.length; i++) bins[Math.round(ys[i]! - xs[i]! * tan) + offset]!++;
    // Beda antar-baris berurutan: tajam kalau baris teks & spasi terpisah rapi.
    let score = 0;
    for (let i = 1; i < bins.length; i++) score += (bins[i]! - bins[i - 1]!) ** 2;
    return score;
  };
  const offset = Math.ceil(width * Math.tan((maxDeg * Math.PI) / 180)) + 1;
  const flat = scoreAt(0);
  let bestAngle = 0;
  let bestScore = flat;
  for (let a = -maxDeg; a <= maxDeg + 1e-9; a += step) {
    const score = scoreAt(a);
    if (score > bestScore) {
      bestScore = score;
      bestAngle = a;
    }
  }
  if (process.env.DEBUG_SKEW) console.log("skew", bestAngle, (bestScore / Math.max(flat, 1)).toFixed(3));
  // Cuma putar kalau jelas lebih rapi (foto melengkung bisa menipu).
  if (bestScore < flat * MIN_SKEW_GAIN) return 0;
  return bestAngle;
}

/**
 * Kemiringan yang sama di separuh atas & bawah. Kertas melengkung (atas miring,
 * bawah lurus) malah rusak kalau diputar, jadi dibiarkan.
 */
function consistentSkew(gray: Uint8Array, width: number, height: number): number {
  const all = estimateSkew(gray, width, height);
  if (!all) return 0;
  const half = Math.floor(height / 2);
  const top = estimateSkew(gray.subarray(0, half * width), width, half);
  const bottom = estimateSkew(gray.subarray(half * width, half * 2 * width), width, half);
  if (process.env.DEBUG_SKEW) console.log("skew atas/bawah", top, bottom);
  return Math.abs(top - bottom) <= 4 && Math.sign(top) === Math.sign(all) && Math.sign(bottom) === Math.sign(all) ? all : 0;
}

async function smallGray(sharp: SharpConstructor, data: Buffer, width: number, height: number, target: number) {
  const scale = Math.min(1, target / width);
  return rawGray(
    sharp(data, { raw: { width, height, channels: 1 } }).resize({ width: Math.max(1, Math.round(width * scale)), kernel: "linear" }),
  );
}

/** Siapkan foto struk untuk OCR. Jika gagal (format aneh), lempar error → pemanggil pakai foto asli. */
export async function prepareReceiptImage(input: Buffer, opts: { rotate?: 0 | 90 | 180 | 270 } = {}): Promise<PreparedImage> {
  const sharp = await loadSharp();
  // .rotate() tanpa argumen = ikuti EXIF; lalu rotasi tambahan kalau diminta.
  let base = sharp(input, { failOn: "none", limitInputPixels: 40_000_000 }).rotate();
  if (opts.rotate) base = sharp(await base.toBuffer()).rotate(opts.rotate);
  // Abu-abu ukuran asli (dibatasi) untuk mencari kertas.
  let gray = await rawGray(base.resize({ width: MAX_SIDE, height: MAX_SIDE, fit: "inside", withoutEnlargement: true }).grayscale());

  // 1) Potong ke kertas struk.
  const small = await smallGray(sharp, gray.data, gray.width, gray.height, 400);
  const box = paperBounds(small.data, small.width, small.height);
  if (box) {
    const k = gray.width / small.width;
    const left = Math.min(gray.width - 1, Math.floor(box.left * k));
    const top = Math.min(gray.height - 1, Math.floor(box.top * k));
    const region = {
      left,
      top,
      width: Math.max(1, Math.min(gray.width - left, Math.ceil(box.width * k))),
      height: Math.max(1, Math.min(gray.height - top, Math.ceil(box.height * k))),
    };
    gray = await rawGray(sharp(gray.data, { raw: { width: gray.width, height: gray.height, channels: 1 } }).extract(region));
  }

  // 2) Perbesar/perkecil ke lebar target.
  const scale = targetScale(gray.width, gray.height);
  if (Math.abs(scale - 1) > 0.01) {
    gray = await rawGray(
      sharp(gray.data, { raw: { width: gray.width, height: gray.height, channels: 1 } }).resize({
        width: Math.max(1, Math.round(gray.width * scale)),
        kernel: "lanczos3",
      }),
    );
  }

  // 3) Ratakan bayangan. Sigma besar (~2% lebar) supaya huruf hilang, tinggal cahaya latar.
  const sigma = Math.max(8, Math.round(gray.width / 50));
  const blurred = await rawGray(sharp(gray.data, { raw: { width: gray.width, height: gray.height, channels: 1 } }).blur(sigma));
  const flat = flattenIllumination(gray.data, blurred.data);

  // 4) Luruskan kalau miring sedikit (foto dari tangan jarang benar-benar lurus).
  let img = sharp(flat, { raw: { width: gray.width, height: gray.height, channels: 1 } });
  const probe = await smallGray(sharp, flat, gray.width, gray.height, 600);
  const angle = consistentSkew(probe.data, probe.width, probe.height);
  if (Math.abs(angle) >= 0.5) {
    // Putar dengan latar putih, lalu kembali ke 1 kanal untuk langkah berikutnya.
    const rotated = await rawGray(img.rotate(-angle, { background: "#ffffff" }));
    img = sharp(rotated.data, { raw: { width: rotated.width, height: rotated.height, channels: 1 } });
  }

  const { data, info } = await img
    .normalise({ lower: 1, upper: 99 })
    .sharpen({ sigma: 1 })
    .toColourspace("b-w")
    .withDensity(300)
    .png({ compressionLevel: 3 })
    .toBuffer({ resolveWithObject: true });
  return { data, width: info.width, height: info.height };
}
