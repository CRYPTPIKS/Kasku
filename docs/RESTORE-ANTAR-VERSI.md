# Pulihkan backup ke versi Kasku yang berbeda

Pertanyaan yang sering muncul: *"Kalau gua backup data hari ini, lalu update ke versi
baru (atau balik ke versi lama), datanya masih bisa dipakai?"*

## Backup lama → versi baru: bisa

Ini jalur yang dijaga. Setiap perubahan database dibuat lewat migrasi Prisma yang
**cuma menambah** (tabel baru, kolom baru yang boleh kosong atau punya nilai bawaan).
Tidak ada kolom yang dihapus atau diganti artinya. Jadi:

1. Pasang/naikkan aplikasi ke versi baru seperti biasa.
2. Pulihkan backup lama: `./scripts/restore.sh backups/kasku-YYYYmmdd-HHMMSS.dump`.
   Ini mengganti isi database dengan isi backup (termasuk catatan migrasi versi lama).
3. Jalankan ulang aplikasi: `docker compose up -d app`. Service `app` menjalankan
   `prisma migrate deploy` saat start, sehingga migrasi yang belum ada di backup
   diterapkan di atas data lama.
4. Cek `/api/health`, login, dan `/saldo` di bot.

Contoh: backup Desember (sebelum versi publik) dipulihkan ke versi publik → tabel
`SignupCode`, kolom `isPlatformAdmin`, `disabledAt` ditambahkan otomatis, dan pemilik
keluarga pertama otomatis jadi admin server. Data transaksi tidak berubah.

## Versi baru → kembali ke versi lama (rollback): pulihkan backup dari versi lama

Database yang sudah dinaikkan tidak dijamin cocok dengan kode lama. Cara aman kembali
ke "titik waktu" tertentu adalah memasangkan **kode** dan **backup database** dari
titik yang sama:

1. Kembalikan kode/image ke versi lama (mis. tag image `ghcr.io/cryptpiks/kasku:<sha>`
   atau `git checkout <tag>`). `scripts/update.sh` sudah melakukan ini otomatis kalau
   update gagal.
2. Pulihkan backup yang dibuat **saat versi lama itu jalan**
   (`backups/kasku-preupdate-*.dump` dibuat otomatis sebelum setiap update).

Data yang dicatat setelah titik itu tidak ikut. Kalau perlu memindahkan transaksi
baru ke versi lama, ekspor dulu CSV dari dashboard (Transaksi → Ekspor) lalu catat
ulang atau impor manual.

## Data satu keluarga saja

Backup `pg_dump` berisi **semua keluarga** di server. Restore mengganti semuanya
sekaligus, jadi di server versi publik jangan restore backup lama hanya karena satu
keluarga minta datanya dikembalikan: keluarga lain kehilangan catatan baru mereka.
Untuk satu keluarga, pulihkan backup ke database sementara lalu ekspor CSV keluarga
itu dari sana.

## Checklist sebelum restore di server produksi

- [ ] Bikin backup kondisi sekarang dulu: `./scripts/backup.sh`
- [ ] Pastikan file backup yang mau dipulihkan bisa dibaca: `pg_restore -l file.dump | head`
- [ ] Kabari peserta (versi publik) kalau bot akan berhenti beberapa menit
- [ ] Setelah restore: cek `/api/health`, login dashboard, `/saldo` di bot
