# Akses dari internet lewat Cloudflare Tunnel

Server Kasku di rumah biasanya cuma bisa diakses di LAN (`http://10.10.20.21:8088`).
Supaya peserta versi publik bisa buka dashboard dan supaya bot bisa pakai **webhook**,
server perlu alamat HTTPS publik. Cloudflare Tunnel memberi itu **tanpa buka port di
router dan tanpa IP publik**: server yang menghubungi Cloudflare, bukan sebaliknya.

Kebutuhan: domain sendiri yang DNS-nya dikelola Cloudflare (paket gratis cukup).

## 1. Bikin tunnel di dashboard Cloudflare

1. Cloudflare Zero Trust → **Networks → Tunnels → Create a tunnel** → pilih *Cloudflared*.
2. Beri nama, mis. `kasku`. Salin **token** yang muncul (dipakai di langkah 2).
3. Tab **Public Hostname** → tambah:
   - Subdomain: `kasku`, Domain: `domainmu.com`
   - Service: `HTTP` → `caddy:80`

## 2. Jalankan cloudflared di Docker Compose

Tambahkan ke `docker-compose.override.yml` di `/opt/kasku` (file ini tidak ditimpa
`git pull`):

```yaml
services:
  cloudflared:
    image: cloudflare/cloudflared:latest
    restart: unless-stopped
    command: tunnel --no-autoupdate run
    environment:
      TUNNEL_TOKEN: ${CLOUDFLARE_TUNNEL_TOKEN}
    depends_on: [caddy]
    networks: [web]
```

Di `.env`:

```bash
CLOUDFLARE_TUNNEL_TOKEN=token-dari-langkah-1
APP_URL=https://kasku.domainmu.com
DOMAIN=:80                 # Caddy cukup HTTP; HTTPS diurus Cloudflare
COOKIE_SECURE=true         # pengunjung tetap lewat HTTPS
```

```bash
docker compose up -d
docker compose logs -f cloudflared     # tunggu "Registered tunnel connection"
```

cloudflared makan RAM sekitar 20–40 MB, aman untuk server 1,9 GB.

## 3. Pindah bot ke webhook (opsional, lebih hemat)

Setelah `https://kasku.domainmu.com/api/health` bisa dibuka dari HP (pakai data seluler):

```bash
docker compose stop bot                                    # matikan polling
docker compose exec app npm run telegram:webhook -- set
docker compose exec app npm run telegram:webhook -- info   # pastikan tanpa error
```

## Pengamanan yang disarankan

- **Batasi /admin**: Zero Trust → **Access → Applications** → *Self-hosted*,
  domain `kasku.domainmu.com`, path `admin`, policy *Allow* email kamu saja. Panel
  admin sudah dikunci login admin server, ini lapisan kedua.
- Jangan pasang Access di path `/api/telegram/webhook`: Telegram harus bisa masuk.
  Webhook sudah dilindungi `TELEGRAM_WEBHOOK_SECRET`.
- **WAF → Rate limiting** untuk path `/login`: mis. 20 permintaan/menit per IP
  (aplikasi juga sudah membatasi 5 percobaan salah per 15 menit).
- Kalau cuma mau akses pribadi dari luar rumah (tanpa peserta publik), lebih aman
  pakai Tailscale dan jangan buka ke internet sama sekali.

## Kalau tunnel mati

Dashboard di LAN (`http://10.10.20.21:8088`) tetap jalan. Bot dengan webhook berhenti
menerima pesan sampai tunnel hidup lagi; Telegram menyimpan pesan sampai 24 jam, jadi
tidak hilang. Darurat: `docker compose --profile polling up -d bot` (hapus webhook dulu
dengan `npm run telegram:polling` sekali, lihat README).
