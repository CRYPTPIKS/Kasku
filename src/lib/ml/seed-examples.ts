/**
 * Bekal awal model kategori: contoh transaksi umum di Indonesia, dilabeli
 * dengan NAMA kategori. Saat dilatih, nama dicocokkan dengan kategori yang ada
 * di rumah tangga; kategori yang tidak ada dilewati. Transaksi asli pengguna
 * diberi bobot lebih besar sehingga kebiasaan pengguna selalu menang.
 */

const RAW: Record<string, string[]> = {
  // ---------------- Pengeluaran ----------------
  "Makan & Minum": [
    "makan siang", "makan malam", "sarapan", "nasi padang", "nasi goreng", "mie ayam", "bakso", "soto ayam", "sate", "pecel lele",
    "warteg", "warung makan", "rumah makan", "resto", "restoran", "kopi", "ngopi", "kopi kenangan", "janji jiwa", "fore coffee",
    "starbucks", "point coffee", "es teh", "es jeruk", "teh manis", "boba", "chatime", "mixue", "martabak", "gorengan",
    "jajan", "snack", "camilan", "wafer", "roti", "donat", "kue", "mcd", "mcdonalds", "kfc", "burger king", "pizza hut",
    "hokben", "solaria", "richeese", "gofood", "grabfood", "shopeefood", "seblak", "ayam geprek", "nasi uduk", "lontong",
    "bubur ayam", "kebab", "es krim", "minuman", "air mineral", "aqua botol", "makan bareng", "traktir makan", "nongkrong cafe",
  ],
  "Belanja Harian": [
    "indomaret", "alfamart", "alfamidi", "superindo", "hypermart", "transmart", "lotte mart", "giant", "pasar", "sayur",
    "sayuran", "buah", "telur", "beras", "minyak goreng", "gula", "garam", "bumbu dapur", "kecap", "mie instan", "indomie",
    "ikan", "daging", "ayam potong", "tahu tempe", "galon", "gas elpiji rumah", "sabun", "sabun cuci", "deterjen", "rinso",
    "sampo", "odol", "pasta gigi", "sikat gigi", "tisu", "tisu basah", "pembalut", "pewangi", "sunlight", "belanja bulanan",
    "sembako", "kebutuhan dapur", "minimarket", "toko kelontong", "warung sembako", "susu kotak", "susu uht", "kopi sachet",
  ],
  Transportasi: [
    "bensin", "pertalite", "pertamax", "solar", "isi bensin", "spbu", "shell", "bp akr", "parkir", "tol", "e toll", "etoll",
    "gojek", "goride", "gocar", "grab", "grabbike", "grabcar", "maxim", "ojek", "ojol", "taksi", "bluebird", "krl", "commuter",
    "mrt", "lrt", "transjakarta", "busway", "kereta", "tiket kereta", "kai", "bus", "travel", "servis motor", "ganti oli",
    "tambal ban", "ban motor", "cuci motor", "cuci mobil", "bengkel", "sparepart motor", "angkot", "pesawat", "tiket pesawat",
  ],
  "Tagihan & Utilitas": [
    "listrik", "token listrik", "pln", "pdam", "air pdam", "internet", "wifi", "indihome", "biznet", "first media", "myrepublic",
    "pulsa", "paket data", "kuota", "telkomsel", "xl", "indosat", "tri", "smartfren", "bpjs kesehatan", "iuran bpjs",
    "tagihan", "iuran sampah", "iuran rt", "tv kabel",
  ],
  "Tempat Tinggal": ["sewa rumah", "kos", "kost", "kontrakan", "ipl", "cicilan rumah", "kpr", "renovasi", "tukang", "cat tembok", "perabot rumah", "service ac"],
  Kesehatan: [
    "obat", "apotek", "apotik", "kimia farma", "k24", "guardian", "century", "dokter", "klinik", "puskesmas", "rumah sakit", "rs",
    "vitamin", "suplemen", "cek lab", "periksa gigi", "dokter gigi", "halodoc", "alodokter", "masker", "obat batuk", "paracetamol",
  ],
  Pendidikan: ["sekolah", "spp", "kuliah", "ukt", "kursus", "les", "les privat", "buku", "buku pelajaran", "alat tulis", "udemy", "coursera", "pelatihan", "seminar", "workshop"],
  Hiburan: [
    "bioskop", "nonton", "xxi", "cgv", "film", "netflix", "spotify", "youtube premium", "disney hotstar", "vidio", "game",
    "top up game", "voucher game", "steam", "konser", "tiket konser", "liburan", "wisata", "tiket masuk", "karaoke", "hotel", "staycation",
  ],
  "Belanja Pribadi": [
    "baju", "kaos", "celana", "kemeja", "jaket", "sepatu", "sandal", "tas", "dompet", "jam tangan", "tokopedia", "shopee", "lazada",
    "tiktok shop", "skincare", "kosmetik", "parfum", "potong rambut", "cukur", "barbershop", "salon", "aksesoris", "kacamata",
    "headset", "charger", "casing hp", "hp baru", "elektronik",
  ],
  "Keluarga & Anak": ["susu anak", "susu formula", "popok", "pampers", "mainan anak", "uang jajan anak", "orang tua", "kirim ortu", "kiriman ibu", "keperluan anak", "baju anak", "sekolah anak"],
  "Sosial & Donasi": ["zakat", "infaq", "infak", "sedekah", "donasi", "kitabisa", "kondangan", "amplop nikahan", "sumbangan", "arisan", "kado", "hadiah ulang tahun", "takziah", "kas rt"],
  Asuransi: ["asuransi", "premi", "prudential", "allianz", "axa", "manulife", "asuransi mobil", "asuransi motor"],
  "Biaya Admin & Bank": ["biaya admin", "admin bank", "biaya transfer", "admin bulanan", "materai", "bunga kartu kredit", "denda", "biaya bi fast", "biaya topup"],
  Pajak: ["pajak", "pbb", "pph", "stnk", "samsat", "pajak motor", "pajak mobil", "bayar pajak"],
  "Tebus Gas": ["tebus gas", "beli gas", "gas lpg", "lpg", "elpiji", "brimola", "briva brimola", "tabung gas", "gas melon", "stok gas", "tebus tabung"],
  "Langganan & Software": [
    "capcut", "capcut pro", "claude", "anthropic", "chatgpt", "openai", "canva", "canva pro", "transkrip", "turboscribe", "otter",
    "google one", "icloud", "adobe", "lightroom", "notion", "langganan aplikasi", "subscription", "domain", "hosting", "vps",
  ],
  // Kategori usaha contoh dari tombol "Siapkan usaha" (Usaha Toko & Freelance).
  "Pembelian Stok": ["beli stok", "restock", "kulakan", "grosir", "belanja barang dagangan", "modal barang", "bayar supplier", "stok barang", "tambah stok"],
  "Ongkos Kirim": ["ongkir", "ongkos kirim", "kirim paket", "jne", "j&t", "sicepat", "anteraja", "gosend", "grabexpress", "ekspedisi", "resi"],
  Peralatan: ["peralatan kerja", "alat kerja", "beli laptop", "kamera", "mikrofon", "tripod", "keyboard", "mouse", "monitor", "harddisk", "ssd eksternal"],
  "Gym & Sport": ["gym", "fitness", "futsal", "badminton", "bulu tangkis", "sewa lapangan", "renang", "kolam renang", "yoga", "pilates", "personal trainer", "sepatu lari", "raket", "shuttlecock", "protein", "whey", "susu protein", "lari pagi"],
  Membership: ["membership gym", "iuran gym", "langganan gym", "member fitness", "perpanjang membership"],

  // ---------------- Pemasukan ----------------
  Gaji: ["gaji", "gajian", "salary", "upah", "payroll", "gaji bulanan"],
  "Bonus & THR": ["bonus", "thr", "insentif", "komisi", "bonus tahunan"],
  "Usaha & Freelance": ["freelance", "proyek", "project", "klien", "fee", "endorse", "adsense", "tiktok creator", "youtube", "jasa edit", "honor", "invoice"],
  "Hasil Investasi": ["dividen", "bunga deposito", "kupon obligasi", "imbal hasil", "bagi hasil"],
  "Hadiah & Pemberian": ["hadiah", "angpao", "kiriman", "pemberian", "uang kaget", "dikasih"],
  "Pengembalian Dana": ["refund", "cashback", "pengembalian", "reimburse", "pengembalian dana", "retur"],
  "Penjualan Barang": ["jualan", "hasil jualan", "penjualan", "omzet", "barang laku", "setor tunai", "setoran", "transfer pembeli", "pembayaran pesanan"],
  "Proyek Klien": ["bayaran klien", "fee proyek", "invoice", "dp proyek", "termin", "pelunasan proyek", "honor", "jasa desain", "jasa edit"],
  "Penjualan Gas": ["setor tunai", "setoran", "setor", "jualan gas", "penjualan gas", "jual gas", "hasil jual gas"],
};

export interface SeedExample {
  text: string;
  categoryName: string;
}

export const SEED_EXAMPLES: SeedExample[] = Object.entries(RAW).flatMap(([categoryName, texts]) => texts.map((text) => ({ text, categoryName })));
