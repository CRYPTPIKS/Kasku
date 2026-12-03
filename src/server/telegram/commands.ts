/** Daftar perintah yang muncul di menu bot Telegram. */
export const BOT_COMMANDS = [
  { command: "saldo", description: "Saldo semua rekening" },
  { command: "ringkasan", description: "Ringkasan bulan ini" },
  { command: "transaksi", description: "10 transaksi terakhir" },
  { command: "anggaran", description: "Anggaran bulan ini" },
  { command: "dapur", description: "Belanja Dapur bulan ini & sisa anggaran" },
  { command: "analisa", description: "Analisa keuangan per periode" },
  { command: "tren", description: "Tren pengeluaran per kategori" },
  { command: "berulang", description: "Daftar transaksi berulang" },
  { command: "hutang", description: "Daftar hutang" },
  { command: "piutang", description: "Daftar piutang" },
  { command: "investasi", description: "Ringkasan investasi" },
  { command: "batal", description: "Batalkan input yang berjalan" },
  { command: "bantuan", description: "Cara memakai bot" },
  { command: "privasi", description: "Siapa yang bisa lihat datamu" },
  { command: "mode", description: "Mode privasi dompetmu: tertutup/bersama" },
];
