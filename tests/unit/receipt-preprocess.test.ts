import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { flattenIllumination, prepareReceiptImage, targetScale } from "@/server/receipts/preprocess";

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
