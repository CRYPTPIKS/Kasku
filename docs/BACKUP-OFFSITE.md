# Backup offsite terenkripsi

Backup harian bawaan (`backups/kasku-*.dump`) cuma ada di server yang sama. Kalau disk
rusak, laptop hilang, atau server kena ransomware, backup ikut hilang. Panduan ini
menyalin backup ke luar server, **terenkripsi di server sebelum dikirim**, jadi penyedia
penyimpanan (Google Drive, Backblaze, NAS teman) cuma melihat data acak.

Wajib kalau server dipakai keluarga lain (versi publik): data mereka ikut di backup.

## Apa saja yang perlu dicadangkan

| Isi | Lokasi | Catatan |
|---|---|---|
| Database | `/opt/kasku/backups/*.dump` | Dibuat otomatis tiap 02.00 WIB oleh layanan `backup` |
| Foto struk | volume Docker `kasku_receipts` | Tidak ikut di `.dump` |
| Konfigurasi | `/opt/kasku/.env` | Berisi rahasia (token bot, password DB). Simpan terenkripsi |

## Pilihan alat: restic

[restic](https://restic.net) = satu file program, enkripsi AES-256 bawaan, hemat tempat
(deduplikasi), bisa kirim ke banyak tujuan (SFTP, S3/Backblaze B2, atau Google Drive
lewat rclone). Ringan untuk server 1,9 GB: jalan sebentar lalu selesai, bukan proses
yang nongkrong terus.

```bash
sudo apt install restic        # Ubuntu
restic version
```

### 1. Simpan kata sandi enkripsi

```bash
sudo mkdir -p /etc/kasku-offsite && sudo chmod 700 /etc/kasku-offsite
openssl rand -base64 32 | sudo tee /etc/kasku-offsite/restic-password >/dev/null
sudo chmod 600 /etc/kasku-offsite/restic-password
```

**Salin kata sandi ini ke password manager atau kertas di tempat aman.** Tanpa kata sandi
ini, backup offsite tidak bisa dibuka sama sekali, termasuk oleh kamu.

### 2. Pilih tujuan

Contoh **Backblaze B2** (10 GB pertama gratis):

```bash
sudo tee /etc/kasku-offsite/env >/dev/null <<'ENV'
export RESTIC_REPOSITORY="s3:s3.us-west-004.backblazeb2.com/nama-bucket-kasku"
export RESTIC_PASSWORD_FILE="/etc/kasku-offsite/restic-password"
export AWS_ACCESS_KEY_ID="keyID-dari-B2"
export AWS_SECRET_ACCESS_KEY="applicationKey-dari-B2"
ENV
sudo chmod 600 /etc/kasku-offsite/env
```

Contoh **NAS/server lain lewat SFTP**: `RESTIC_REPOSITORY="sftp:user@10.10.20.30:/backup/kasku"`
(pakai SSH key, bukan password).

Contoh **Google Drive** lewat rclone: setel dulu `rclone config` (remote `gdrive`), lalu
`RESTIC_REPOSITORY="rclone:gdrive:kasku-backup"`.

Lalu sekali saja:

```bash
sudo bash -c 'source /etc/kasku-offsite/env && restic init'
```

### 3. Skrip backup offsite

`/usr/local/bin/kasku-offsite`:

```bash
#!/usr/bin/env bash
# Kirim backup Kasku ke luar server (terenkripsi restic).
set -euo pipefail
source /etc/kasku-offsite/env
cd /opt/kasku

# Foto struk: salin isi volume ke folder sementara.
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
docker run --rm -v kasku_receipts:/data:ro -v "$tmp":/out alpine tar -C /data -cf /out/receipts.tar .

restic backup --tag kasku \
  /opt/kasku/backups \
  /opt/kasku/.env \
  "$tmp/receipts.tar"

# Simpan 14 harian, 8 mingguan, 12 bulanan; sisanya dibuang.
restic forget --tag kasku --keep-daily 14 --keep-weekly 8 --keep-monthly 12 --prune
# Cek sebagian kecil data tiap kali jalan supaya backup rusak cepat ketahuan.
restic check --read-data-subset=2%
```

```bash
sudo chmod 700 /usr/local/bin/kasku-offsite
sudo /usr/local/bin/kasku-offsite     # coba sekali
```

### 4. Jadwalkan tiap hari 03.00 WIB (setelah backup harian 02.00)

```bash
echo '0 3 * * * root /usr/local/bin/kasku-offsite >> /var/log/kasku-offsite.log 2>&1' | sudo tee /etc/cron.d/kasku-offsite
```

## Memulihkan dari offsite

```bash
sudo bash -c 'source /etc/kasku-offsite/env && restic snapshots --tag kasku'
sudo bash -c 'source /etc/kasku-offsite/env && restic restore latest --tag kasku --target /tmp/kasku-pulih'
ls /tmp/kasku-pulih/opt/kasku/backups/     # pilih .dump yang diinginkan
```

Database lalu dipulihkan dengan `./scripts/restore.sh <file.dump>` (lihat
[RESTORE-ANTAR-VERSI.md](RESTORE-ANTAR-VERSI.md)). Foto struk:

```bash
docker run --rm -v kasku_receipts:/data -v /tmp/kasku-pulih/tmp:/in alpine \
  sh -c 'tar -C /data -xf /in/*/receipts.tar'
```

## Latihan pemulihan

Backup yang belum pernah dicoba pulihkan belum tentu bisa dipulihkan. Minimal sebulan
sekali: `restic restore` ke folder sementara, lalu pulihkan `.dump`-nya ke database uji
(bukan database produksi), misalnya di VM/LXC terpisah.
