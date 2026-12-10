import { describe, expect, it } from "vitest";
import {
  confusableAmounts,
  detectReceiptDate,
  normalizeOcrLine,
  parseReceiptText,
  receiptTextQuality,
  reconcileTotal,
} from "@/lib/parsing/receipt-text";

const ALFAMART = `ALFAMART
PT. SUMBER ALFARIA TRIJAYA, TBK
JL. RAYA BOGOR KM 30
NPWP : 01.336.238.9-054.000
Bon 1A2B3C        Kasir : DEWI
INDOMIE GRG       2   3,100     6,200
AQUA 600ML        1   3,500     3,500
TEH PUCUK 350     3   3,800    11,400
Total Item        6            21,100
HEMAT                          -1,100
Total Belanja                  20,000
TUNAI                          50,000
Kembalian                      30,000
PPN                             1,982
Tgl. 26-11-2026 13:45:10 V.2026`;

const RESTO = `Warung Makan Sederhana
Jl. Melati No. 5, Bandung
Telp 022-123456
26 Nov 2026  19:20
Nasi Goreng Spesial    2 x 35.000    70.000
Es Teh Manis           2 x 8.000     16.000
Subtotal                            86.000
Service Charge 5%                    4.300
PB1 10%                              9.030
Grand Total                         99.330
QRIS                                99.330`;

const INDOMARET = `INDOMARET
CIBUBUR 2
HARGA JUAL :        45.500
DISKON :            -2.500
TOTAL :             43.000
DEBIT BCA :         43.000
PPN : 4.261
2026-11-20 08:15`;

describe("parseReceiptText", () => {
  it("struk minimarket (koma ribuan)", () => {
    const r = parseReceiptText(ALFAMART);
    expect(r.merchant).toBe("Alfamart");
    expect(r.total).toBe(20_000);
    expect(r.discount).toBe(1_100);
    expect(r.tax).toBe(1_982);
    expect(r.paymentMethod).toBe("Tunai");
    expect(r.occurredAt?.toISOString()).toBe("2026-11-26T06:45:00.000Z");
    expect(r.items).toEqual([
      { name: "INDOMIE GRG", qty: 2, unitPrice: 3_100, total: 6_200 },
      { name: "AQUA 600ML", qty: 1, unitPrice: 3_500, total: 3_500 },
      { name: "TEH PUCUK 350", qty: 3, unitPrice: 3_800, total: 11_400 },
    ]);
    expect(r.confidence).toBeGreaterThanOrEqual(0.8);
  });

  it("struk restoran dengan service & PB1", () => {
    const r = parseReceiptText(RESTO);
    expect(r.merchant).toBe("Warung Makan Sederhana");
    expect(r.total).toBe(99_330);
    expect(r.subtotal).toBe(86_000);
    expect(r.serviceCharge).toBe(4_300);
    expect(r.tax).toBe(9_030);
    expect(r.paymentMethod).toBe("QRIS");
    expect(r.occurredAt?.toISOString()).toBe("2026-11-26T12:20:00.000Z");
    expect(r.items.map((i) => i.name)).toEqual(["Nasi Goreng Spesial", "Es Teh Manis"]);
  });

  it("struk dengan label bertitik dua", () => {
    const r = parseReceiptText(INDOMARET);
    expect(r.merchant).toBe("Indomaret");
    expect(r.total).toBe(43_000);
    expect(r.subtotal).toBe(45_500);
    expect(r.discount).toBe(2_500);
    expect(r.paymentMethod).toBe("Kartu debit");
    expect(r.occurredAt?.toISOString()).toBe("2026-11-20T01:15:00.000Z");
  });

  it("tanpa label total: pakai nominal terbesar dengan keyakinan rendah", () => {
    const r = parseReceiptText("TOKO MAJU\nSabun 12.000\nSikat gigi 15.500\nTunai 50.000");
    expect(r.total).toBe(15_500);
    expect(r.confidence).toBeLessThan(0.5);
  });

  it("teks kosong", () => {
    const r = parseReceiptText("");
    expect(r).toMatchObject({ total: null, merchant: null, confidence: 0, items: [] });
  });
});

describe("detectReceiptDate", () => {
  it.each([
    ["26/11/2026", "2026-11-26T05:00:00.000Z"],
    ["26-11-26 07:05", "2026-11-26T00:05:00.000Z"],
    ["5 Desember 2026", "2026-12-05T05:00:00.000Z"],
  ])("%s", (input, iso) => {
    expect(detectReceiptDate(input)?.toISOString()).toBe(iso);
  });
  it("tanggal tidak valid -> null", () => {
    expect(detectReceiptDate("99/99/2026")).toBeNull();
  });
});

describe("tahan salah baca OCR", () => {
  it("membetulkan huruf di dalam nominal & label", () => {
    expect(normalizeOcrLine("T0TAL :   43.0OO")).toBe("T0TAL : 43.000");
    expect(normalizeOcrLine("TUNAI Rp 5O. 000")).toBe("TUNAI Rp50.000");
    // Kode/alamat tidak diubah.
    expect(normalizeOcrLine("Bon 1A2B3C Kasir : DEWI")).toBe("Bon 1A2B3C Kasir : DEWI");
    expect(normalizeOcrLine("AQUA 600ML 1 3.500")).toBe("AQUA 600ML 1 3.500");
  });

  it("label salah baca tetap dikenali (T0TAL, KEMBAL1AN, TUNA1)", () => {
    const r = parseReceiptText(`ALFAMART
T0TAL BELANJA   20.000
TUNA1           50.000
KEMBAL1AN       30.000`);
    expect(r.total).toBe(20_000);
    expect(r.confidence).toBeGreaterThanOrEqual(0.9);
    expect(r.alternatives).toEqual([]);
  });

  it("total salah baca dikalahkan subtotal-diskon & nominal debit", () => {
    const r = parseReceiptText(`INDOMARET
HARGA JUAL :   45.500
DISKON :       -2.500
TOTAL :        48.000
DEBIT BCA :    43.OOO`);
    expect(r.total).toBe(43_000);
    expect(r.alternatives).toEqual([48_000]);
    expect(r.confidence).toBeLessThan(0.9);
  });

  it("0 terbaca 6/8 dibetulkan dari dua sumber yang beda salah bacanya", () => {
    const r = parseReceiptText(`ALFAMART
Total Belanja   26,000
TUNAI           50,600
Kembalian       30,000`);
    expect(r.total).toBe(20_000);
  });

  it("nominal turun ke baris berikutnya", () => {
    const r = parseReceiptText("TOKO MAJU\nTOTAL :\n25.500\nTUNAI 30.000\nKEMBALI 4.500");
    expect(r.total).toBe(25_500);
    expect(r.confidence).toBeGreaterThanOrEqual(0.9);
  });

  it("item tanpa harga satuan dipakai kalau jumlahnya cocok", () => {
    const r = parseReceiptText(`INDOMARET
ROTI TAWAR      1   16.500
SUSU UHT 1L     2   37.000
HARGA JUAL :        53.500
TOTAL :             53.500`);
    expect(r.items.map((i) => [i.name, i.qty, i.total])).toEqual([
      ["ROTI TAWAR", 1, 16_500],
      ["SUSU UHT 1L", 2, 37_000],
    ]);
  });

  it("item lepas yang jumlahnya tidak cocok dibuang", () => {
    const r = parseReceiptText("WARUNG\nJL. MAWAR NO 12\nMeja 7 1.000\nTOTAL 25.000");
    expect(r.items).toEqual([]);
  });

  it("nama toko besar salah baca & sisa tepi foto", () => {
    expect(parseReceiptText("INDOMARFT\nTOTAL 10.000").merchant).toBe("Indomaret");
    expect(parseReceiptText("| Warung Bu Sri\nTOTAL 10.000").merchant).toBe("Warung Bu Sri");
  });

  it("nomor panjang (no. struk, NPWP) bukan nominal", () => {
    const r = parseReceiptText("TOKO\nNo 202611260001\nSabun 12.000");
    expect(r.total).toBe(12_000);
  });

  it("tahun salah baca 2826 -> 2026", () => {
    expect(detectReceiptDate("26 Nov 2826 19:20")?.toISOString()).toBe("2026-11-26T12:20:00.000Z");
  });
});

describe("cek silang total", () => {
  const base = { labeled: null, subtotal: null, discount: null, tax: null, serviceCharge: null, paid: null, cash: null, change: null, itemsSum: null };
  it("label + debit cocok → yakin", () => {
    expect(reconcileTotal({ ...base, labeled: 43_000, paid: 43_000 })).toEqual({ total: 43_000, confidence: 0.95, alternatives: [] });
  });
  it("label sendirian → sedang", () => {
    expect(reconcileTotal({ ...base, labeled: 43_000 })).toMatchObject({ total: 43_000, confidence: 0.7 });
  });
  it("subtotal + service + pajak resto", () => {
    expect(reconcileTotal({ ...base, labeled: 99_330, subtotal: 86_000, serviceCharge: 4_300, tax: 9_030 }).confidence).toBe(0.95);
  });
  it("tanpa label: pakai nominal QRIS", () => {
    expect(reconcileTotal({ ...base, paid: 15_000 })).toMatchObject({ total: 15_000, confidence: 0.6 });
  });
  it("confusableAmounts", () => {
    expect(confusableAmounts(26_000, 20_600)).toBe(20_000);
    expect(confusableAmounts(48_000, 43_000)).toBeNull();
    expect(confusableAmounts(500, 800)).toBeNull();
  });
});

describe("receiptTextQuality", () => {
  it("teks struk rapi > teks sampah (foto miring)", () => {
    const good = "INDOMARET\nTOTAL : 43.000\nDEBIT BCA : 43.000";
    const junk = "S¥If3gEegergy |\na SEZXgs€n c |\n~~ OD - >» O° %";
    expect(receiptTextQuality(good, parseReceiptText(good))).toBeGreaterThan(0.7);
    expect(receiptTextQuality(junk, parseReceiptText(junk))).toBeLessThan(0.45);
    expect(receiptTextQuality("", parseReceiptText(""))).toBe(0);
  });
});

describe("pola struk asli (dari foto HP)", () => {
  it("bayar sebagian QRIS + sebagian tunai, Q terbaca O", () => {
    const r = parseReceiptText(`ALFAMART CABANG CONTOH
Total Item 4            37,500
Total Disc.                800
Total Belanja           36,700
ORIS CPM BCA            33,800
Tunai                    2, 900
Kerbalian                    0`);
    expect(r.total).toBe(36_700);
    expect(r.paymentMethod).toBe("QRIS");
    expect(r.confidence).toBe(0.95);
    expect(r.alternatives).toEqual([]);
  });

  it("huruf berspasi 'T O T A L' & QRIS terbaca GRIS", () => {
    const r = parseReceiptText(`TOKO SWALAYAN CONTOH
WALLS ICE CORNETTO      37.500
T O T A L               53.500
GRIS BCA <100 5545^     53.500
KEMBALI                      0`);
    expect(r.total).toBe(53_500);
    expect(r.confidence).toBe(0.95);
  });

  it("singkatan TL dengan titik di depan nominal (kasir resto)", () => {
    const r = parseReceiptText(`RESTO AYAM CONTOH
SUBTOTAL          ·45,001
TAX                ·4,500
TL               · 49,501
CASH              ·49,501`);
    expect(r.total).toBe(49_501);
    expect(r.confidence).toBe(0.95);
  });

  it("label TOTAL salah baca jauh → ikut subtotal+pajak & tunai pas, tanpa tombol aneh", () => {
    const r = parseReceiptText(`RESTO AYAM CONTOH
SUBTOTAL           45,001
TAX                 4,500
TL                493,501
CASH               49,501`);
    expect(r.total).toBe(49_501);
    expect(r.alternatives).toEqual([]);
  });

  it("tunai tanpa kembalian tidak dipilih sendirian", () => {
    expect(parseReceiptText("TOKO\nSabun 12.000\nTunai 50.000").total).toBe(12_000);
  });

  it("baris sampah OCR tidak jadi nama toko", () => {
    expect(parseReceiptText("Ee A Gt Laiiiite.\nWarung Bu Sri\nTOTAL 10.000").merchant).toBe("Warung Bu Sri");
  });
});
