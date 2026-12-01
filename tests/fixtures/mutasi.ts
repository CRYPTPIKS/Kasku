/** Contoh mutasi ANONIM (nama, nomor rekening, nominal dikarang) mengikuti format asli BCA & BRI. */
import type { PdfItem } from "@/lib/import/bca-pdf";

const H = '"ID","NOREK","TGL_TRAN","TGL_EFEKTIF","JAM_TRAN","SEQ","DESK_TRAN","SALDO_AWAL_MUTASI","MUTASI_DEBET","MUTASI_KREDIT","SALDO_AKHIR_MUTASI","GLSIGN","TRUSER","KODE_TRAN","KODE_TRAN_TELLER","TRREMK","TLBDS1","TLBDS2","REMARK_CUSTOM"';
const row = (id: number, tgl: string, seq: number, desk: string, awal: string, db: string, cr: string, akhir: string, remark: string) =>
  `"${id}","000111222333444","${tgl}","${tgl}","0","${seq}","${desk}","${awal}","${db}","${cr}","${akhir}","Cr","1","1","1","${desk}","","","${remark}"`;

export const BRI_CSV = [
  H,
  row(1, "2026-10-01 07:04:01", 101, "NBMB Budi Santoso TO PEMILIK ESB:NBMB:1", "1000000.00", ".00", "350000.00", "1350000.00", "Transfer Dari Budi Santoso via BRImo"),
  row(2, "2026-10-02 07:26:43", 102, "BRIVA1124NBMBAgen 1 BRIVA 1124", "1350000.00", "1000000.00", ".00", "350000.00", "Pembayaran BRIVA ke BRIMOLA Supply Chain Pertamina - 1124000000000001 - Agen"),
  row(3, "2026-10-06 22:23:04", 103, "BFST0111PEMILIK:CENAIDJA 20261006", "350000.00", ".00", "2200000.00", "2550000.00", "Transfer BI-Fast dari BANK CENTRAL ASIA - 1234567890 - Pemilik Kasku"),
  row(4, "2026-10-11 20:51:20", 104, "0112010000000000 ESB:ATM0:000DJ00D:7", "2550000.00", ".00", "1850000.00", "4400000.00", "0112010000000000"),
  row(5, "2026-10-15 07:34:16", 105, "BRIVA8881NBMBDNID PEMILIK BRIVA 8881", "4400000.00", "200000.00", ".00", "4200000.00", "Top Up DANA 0812xxxx000 PEMILIK via BRImo"),
  row(6, "2026-10-16 23:59:59", 106, "Admin Fee", "4200000.00", "8000.00", ".00", "4192000.00", "Admin Fee"),
].join("\n");

// Posisi kolom mengikuti e-statement BCA asli (x dalam pt, y turun per baris).
const it = (str: string, x: number, y: number, w = str.length * 4.2): PdfItem => ({ str, x, y, w });
const amt = (s: string, y: number, right = 437) => it(s, right - s.length * 4, y, s.length * 4);
const head = (page: number): PdfItem[] => [
  it("REKENING TAHAPAN XPRESI", 167, 796),
  it("NO. REKENING", 324, 755), it(":", 417, 755), it("1234567890", 435, 755),
  it("HALAMAN", 324, 739), it(":", 417, 739), it(`${page} / 2`, 436, 740),
  it("PERIODE", 324, 723), it(":", 417, 723), it("OKTOBER 2026", 435, 723),
  it("TANGGAL", 33, 597, 40), it("KETERANGAN", 164, 597, 56), it("CBG", 308, 597, 18), it("MUTASI", 380, 597, 32), it("SALDO", 501, 597, 28),
];

export const BCA_PAGES: PdfItem[][] = [
  [
    ...head(1),
    it("01/10", 44, 576), it("SALDO AWAL", 89, 576), amt("10,000,000.00", 576, 569),
    it("01/10", 44, 562), it("TRANSAKSI DEBIT", 89, 562), it("TGL: 01/10", 194, 562), amt("25,000.00", 562), it("DB", 442, 562, 10),
    it("QR 014", 194, 550), it("00000.00WARUNG KOPI", 194, 538),
    it("02/10", 44, 524), it("TRSF E-BANKING DB", 89, 524), it("0210/FTFVA/WS95271", 194, 524), amt("50,000.00", 524), it("DB", 442, 524, 10),
    it("39010/DANA", 194, 512),
    it("07/10", 44, 498), it("BI-FAST DB", 89, 498), it("BIF TRANSFER KE", 194, 498), amt("2,200,000.00", 498), it("DB", 442, 498, 10),
    it("TANGGAL :06/10", 89, 486), it("002", 194, 486), it("PEMILIK KASKU", 194, 474), it("MyBCA", 194, 462),
    it("07/10", 44, 448), it("BI-FAST DB", 89, 448), it("BIF BIAYA TXN KE", 194, 448), amt("2,500.00", 448), it("DB", 442, 448, 10), amt("7,722,500.00", 448, 569),
    it("TANGGAL :06/10", 89, 436), it("002", 194, 436),
    it("Bersambung ke halaman berikut", 400, 300),
  ],
  [
    ...head(2),
    it("08/10", 44, 576), it("TARIKAN ATM", 89, 576), it("08/10", 194, 576), amt("500,000.00", 576), it("DB", 442, 576, 10),
    it("9088905451380", 194, 564),
    it("26/10", 44, 550), it("KR OTOMATIS", 89, 550), it("LLG-BANK OF AMERIC", 194, 550), amt("1,000,000.00", 550), amt("8,222,500.00", 550, 569),
    it("PAYPAL PTE LTD", 194, 538),
    it("SALDO AWAL", 209, 480), it(":", 265, 480), it("10,000,000.00", 318, 480),
    it("MUTASI CR", 209, 468), it(":", 265, 468), it("1,000,000.00", 319, 468), it("1", 412, 468),
    it("MUTASI DB", 209, 456), it(":", 265, 456), it("2,777,500.00", 322, 456), it("5", 408, 456),
    it("SALDO AKHIR", 209, 444), it(":", 265, 444), it("8,222,500.00", 319, 444),
  ],
];
