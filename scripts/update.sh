#!/usr/bin/env bash
# Update Kasku dengan aman:
#   1. backup database dulu (disimpan beberapa versi di backups/kasku-preupdate-*.dump)
#   2. git pull + docker compose pull + up -d
#   3. cek aplikasi sehat (endpoint /api/health) dan bot jalan
#   4. kalau gagal: otomatis balik ke image sebelumnya + tampilkan cara pulihkan DB
#
# Pakai:   ./scripts/update.sh
# Opsi (variabel lingkungan):
#   KASKU_PROFILES="polling"   profil compose yang ikut dijalankan (kosongkan kalau pakai webhook)
#   KEEP_UPDATE_BACKUPS=5      jumlah backup pra-update yang disimpan
#   HEALTH_TIMEOUT=180         detik menunggu aplikasi sehat
set -euo pipefail
cd "$(dirname "$0")/.."

PROFILES="${KASKU_PROFILES-polling}"
KEEP="${KEEP_UPDATE_BACKUPS:-5}"
TIMEOUT="${HEALTH_TIMEOUT:-180}"
ROLLBACK_TAG="kasku-rollback:latest"

compose_args=()
for p in $PROFILES; do compose_args+=(--profile "$p"); done
dc() { docker compose "${compose_args[@]}" "$@"; }

say() { printf '\n\033[1m==> %s\033[0m\n' "$*"; }
warn() { printf '\033[33m%s\033[0m\n' "$*" >&2; }

# Cek aplikasi sehat: endpoint health di dalam container app, lalu bot (kalau ada) berstatus running.
wait_healthy() {
  local waited=0
  while [ "$waited" -lt "$TIMEOUT" ]; do
    if dc exec -T app node -e "fetch('http://127.0.0.1:3000/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))" >/dev/null 2>&1; then
      local bad=""
      for svc in worker bot; do
        id="$(dc ps -q "$svc" 2>/dev/null || true)"
        [ -z "$id" ] && continue
        state="$(docker inspect -f '{{.State.Status}} {{.RestartCount}}' "$id" 2>/dev/null || echo "missing 0")"
        case "$state" in running*) ;; *) bad="$bad $svc($state)" ;; esac
      done
      if [ -z "$bad" ]; then return 0; fi
      warn "Belum siap:$bad"
    fi
    sleep 5
    waited=$((waited + 5))
  done
  return 1
}

# --- 0. Catat versi yang sedang jalan -------------------------------------
say "Mencatat versi yang sedang jalan"
old_commit="$(git rev-parse --short HEAD)"
old_image=""
app_id="$(dc ps -q app 2>/dev/null || true)"
if [ -n "$app_id" ]; then
  old_image="$(docker inspect -f '{{.Image}}' "$app_id")"
  # Tag lokal supaya image lama tidak ikut terhapus oleh `image prune`.
  docker tag "$old_image" "$ROLLBACK_TAG"
  echo "Commit $old_commit, image ${old_image:7:12} (disimpan sebagai $ROLLBACK_TAG)"
else
  warn "Container app belum jalan; rollback otomatis tidak tersedia untuk update ini."
fi

# --- 1. Backup database ----------------------------------------------------
say "Backup database"
mkdir -p backups
backup="backups/kasku-preupdate-$(date +%Y%m%d-%H%M%S).dump"
if ! dc exec -T db sh -c 'pg_dump -Fc -U "$POSTGRES_USER" -d "$POSTGRES_DB"' >"$backup.tmp"; then
  rm -f "$backup.tmp"
  warn "Backup GAGAL. Update dibatalkan, tidak ada yang diubah."
  exit 1
fi
mv "$backup.tmp" "$backup"
echo "Tersimpan: $backup ($(du -h "$backup" | cut -f1))"
# Simpan hanya $KEEP backup pra-update terbaru (backup harian 02.00 tidak disentuh).
ls -1t backups/kasku-preupdate-*.dump 2>/dev/null | tail -n +"$((KEEP + 1))" | xargs -r rm -f

# --- 2. Ambil versi baru ---------------------------------------------------
say "Mengambil versi baru"
git pull --ff-only
dc pull

# --- 3. Jalankan & cek sehat ----------------------------------------------
say "Menjalankan versi baru"
# Compose hanya membuat ulang container yang image/konfigurasinya berubah (migrasi otomatis di app).
dc up -d --remove-orphans
if wait_healthy; then
  docker image prune -f >/dev/null
  say "Update berhasil ✅ (commit $(git rev-parse --short HEAD))"
  echo "Backup sebelum update: $backup"
  exit 0
fi

# --- 4. Rollback -----------------------------------------------------------
warn ""
warn "Versi baru TIDAK sehat dalam ${TIMEOUT} detik. Log terakhir app:"
dc logs --tail 30 app >&2 || true
if [ -z "$old_image" ]; then
  warn "Tidak ada image lama untuk rollback. Cek log: docker compose logs -f app"
  exit 1
fi

say "Rollback ke image sebelumnya"
KASKU_IMAGE="$ROLLBACK_TAG" dc up -d --pull never --remove-orphans
if KASKU_IMAGE="$ROLLBACK_TAG" wait_healthy; then
  echo "Aplikasi kembali jalan dengan versi lama."
else
  warn "Versi lama juga belum sehat. Kemungkinan database sudah dimigrasi oleh versi baru."
fi
cat >&2 <<EOF

Yang perlu kamu tahu:
  • Sekarang jalan pakai image lama ($ROLLBACK_TAG). Selama versi baru belum
    diperbaiki, supaya tidak ketimpa saat restart/update, tambahkan di .env:
        KASKU_IMAGE=$ROLLBACK_TAG
    (hapus baris itu lagi kalau sudah ada perbaikan, lalu jalankan update lagi)
  • Kalau versi baru sempat mengubah struktur database (migrasi) dan versi lama
    error, pulihkan database dari backup sebelum update:
        ./scripts/restore.sh $backup
EOF
exit 1
