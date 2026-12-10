import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { estimateSkew, flattenIllumination, otsuThreshold, paperBounds, prepareReceiptImage, targetScale } from "@/server/receipts/preprocess";

describe("olah foto struk", () => {
  it("targetScale: perbesar foto kecil, batasi foto raksasa", () => {
    expect(targetScale(600, 1200, 1600)).toBeCloseTo(1600 / 600);
    expect(targetScale(400, 800, 1600)).toBe(3); // maksimal 3x
    expect(targetScale(2000, 3000, 1600)).toBe(1); // sudah pas, tidak dikecilkan
    expect(targetScale(4000, 3000, 1600)).toBeCloseTo(0.4);
    expect(Math.round(targetScale(1000, 9000, 1600) * 9000)).toBe(4000);
  });

  it("flattenIllumination: bayangan hilang, tulisan tetap gelap", () => {
    // Latar 200 (terang) & 100 (bayangan); tulisan setengah kecerahan latarnya.
    const gray = Uint8Array.from([200, 100, 100, 50]);
    const blurred = Uint8Array.from([200, 200, 100, 100]);
    expect([...flattenIllumination(gray, blurred)]).toEqual([255, 128, 255, 128]);
  });

  it("hasil: PNG abu-abu, diperbesar, ikut EXIF & rotasi", async () => {
    const photo = await sharp({ create: { width: 300, height: 500, channels: 3, background: "#d8d0c0" } })
      .composite([{ input: Buffer.from('<svg width="300" height="500"><text x="10" y="40" font-size="20">TOTAL 43.000</text></svg>') }])
      .jpeg()
      .toBuffer();
    const out = await prepareReceiptImage(photo);
    const meta = await sharp(out.data).metadata();
    expect(meta.format).toBe("png");
    expect(meta.channels).toBe(1);
    expect(out.width).toBe(900); // 300 * 3
    expect(out.height).toBe(1500);

    const rotated = await prepareReceiptImage(photo, { rotate: 90 });
    expect(rotated.width).toBeGreaterThan(rotated.height);
  });
});

/** Gambar abu-abu sintetis: kertas terang di atas meja gelap, dengan baris "teks". */
function syntheticReceipt(width: number, height: number, slopeDeg = 0) {
  const g = new Uint8Array(width * height).fill(60); // meja
  const [x0, x1, y0, y1] = [Math.round(width * 0.25), Math.round(width * 0.75), Math.round(height * 0.1), Math.round(height * 0.95)];
  const tan = Math.tan((slopeDeg * Math.PI) / 180);
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) g[y * width + x] = 235; // kertas
  for (let line = y0 + 20; line < y1 - 20; line += 18) {
    for (let x = x0 + 10; x < x1 - 10; x++) {
      if (x % 7 === 0) continue; // celah antar-huruf
      for (let t = 0; t < 5; t++) {
        const y = Math.round(line + t + (x - x0) * tan);
        if (y > y0 && y < y1) g[y * width + x] = 20;
      }
    }
  }
  return g;
}

describe("potong & luruskan", () => {
  it("otsuThreshold memisahkan dua kelompok", () => {
    const t = otsuThreshold(Uint8Array.from([...Array(50).fill(30), ...Array(50).fill(220)]));
    expect(t).toBeGreaterThanOrEqual(30);
    expect(t).toBeLessThan(220);
  });

  it("paperBounds menemukan kertas di tengah meja", () => {
    const b = paperBounds(syntheticReceipt(200, 300), 200, 300)!;
    expect(b.left).toBeGreaterThanOrEqual(40);
    expect(b.left).toBeLessThanOrEqual(50);
    expect(b.left + b.width).toBeGreaterThanOrEqual(150);
    expect(b.left + b.width).toBeLessThanOrEqual(160);
    expect(b.top).toBeLessThanOrEqual(30);
    expect(b.top + b.height).toBeGreaterThanOrEqual(285);
  });

  it("paperBounds tidak memotong kalau seluruh foto kertas", () => {
    expect(paperBounds(new Uint8Array(100 * 100).fill(240), 100, 100)).toBeNull();
  });

  it("estimateSkew menemukan kemiringan baris teks", () => {
    const tilted = syntheticReceipt(300, 400, 4);
    expect(Math.abs(estimateSkew(tilted, 300, 400) - 4)).toBeLessThanOrEqual(1);
    expect(estimateSkew(syntheticReceipt(300, 400, 0), 300, 400)).toBe(0);
  });
});
