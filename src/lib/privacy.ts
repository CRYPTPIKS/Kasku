/**
 * Catatan privasi untuk peserta (versi publik/uji coba). Dipakai halaman /privasi
 * dan perintah bot /privasi supaya isinya selalu sama.
 */
export interface PrivacySection {
  title: string;
  points: string[];
}

export function privacySections(adminContact?: string | null): PrivacySection[] {
  const contact = adminContact?.trim() || "admin yang memberimu kode daftar";
  return [
    {
      title: "Data yang disimpan",
      points: [
        "Transaksi, rekening, kategori, anggaran, hutang/piutang, investasi, dan foto struk yang kamu kirim.",
        "Akun Telegram (ID, nama, username) supaya bot tahu ini kamu, plus email & kata sandi dashboard (kata sandi disimpan sebagai hash, bukan teks asli).",
        "Catatan aktivitas (audit log) setiap transaksi dibuat, diubah, atau dihapus.",
      ],
    },
    {
      title: "Siapa yang bisa lihat",
      points: [
        "Cuma anggota keluargamu sendiri. Keluarga lain di server yang sama tidak bisa melihat apa pun, dan ini dicek dengan tes otomatis.",
        "Pasangan yang kamu undang cuma lihat total keuanganmu, bukan rinciannya (kecuali belanja Dapur bersama). Ini mode tertutup, bawaannya.",
        "Mode bersama (semua transaksi pribadimu kelihatan keluarga, hanya-baca) cuma bisa dinyalakan olehmu sendiri, dan bisa ditutup lagi kapan saja.",
        "Panel admin server cuma menampilkan nama keluarga, jumlah anggota, jumlah catatan, dan kapan terakhir aktif. Tanpa nominal atau isi transaksi.",
        "Jujur saja: pengelola server secara teknis bisa membuka database. Kami berjanji tidak membuka data keuanganmu kecuali kamu minta bantuan.",
      ],
    },
    {
      title: "Yang tidak kami lakukan",
      points: [
        "Tidak menjual atau membagikan datamu ke siapa pun.",
        "Tidak memakai AI cloud: tebak kategori & baca struk jalan di server ini sendiri.",
        "Tidak ada iklan atau pelacak di dashboard.",
      ],
    },
    {
      title: "Keamanan & cadangan",
      points: [
        "Database dicadangkan rutin. Cadangan yang disimpan di luar server dienkripsi dulu.",
        "Foto struk tidak punya tautan publik, cuma bisa dibuka setelah login.",
        "Ini versi uji coba: simpan juga catatan pentingmu di tempat lain.",
      ],
    },
    {
      title: "Berhenti & hapus data",
      points: [
        `Mau berhenti atau minta semua datamu dihapus? Hubungi ${contact}.`,
        "Kalau akun keluargamu dinonaktifkan, datanya tetap ada sampai kamu minta dihapus.",
      ],
    },
  ];
}
