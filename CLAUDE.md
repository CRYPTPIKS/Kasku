# CLAUDE.md — peta kode Kasku

Kasku = pencatat keuangan keluarga self-hosted: dashboard web (Next.js App Router) + bot Telegram (grammY) + worker (BullMQ/Redis) + PostgreSQL (Prisma). Detail arsitektur ada di `docs/ARCHITECTURE.md`, baca kalau perlu saja.

## Aturan proyek (wajib)

- **Bahasa**: semua teks UI, pesan bot, dan pesan error pakai bahasa Indonesia santai. Komentar kode juga bahasa Indonesia.
- **Rekening usaha**: rekening yang punya `businessId` (BRI = rekening usaha) **tidak ikut** total saldo pribadi/kekayaan bersih; ditampilkan terpisah (lihat `services/accounts.ts`, `services/businesses.ts`, `services/networth.ts`).
- **Privasi anggota keluarga** (`server/access.ts`): pemilik (Rafa, role owner) + anggota (istri, role member). Rekening/dompet cuma kelihatan rinci ke pemiliknya (`Account.ownerUserId`), kecuali `shared`. Transaksi kelihatan kalau salah satu rekeningnya kelihatan, atau kalau pengeluaran bertanda Dapur (nama rekening pasangan disamarkan). Bawaannya pasangan cuma lihat TOTAL (`services/family.ts` → `familySummary`). Mode privasi per anggota (`HouseholdMember.visibility`, `services/sharing.ts`): `private` (tertutup, bawaan) / `transparent` (bersama: transaksi terkonfirmasi di rekening pribadinya kelihatan anggota lain, HANYA-BACA, tanpa usaha/hutang/investasi; laporan tetap uang sendiri). Cuma pemilik dompet sendiri yang bisa ganti mode (`setMyVisibility`), owner tidak bisa membuka paksa; jangan tambah mode ketiga. Usaha, hutang, investasi, impor mutasi, pengaturan bot & anggota = `requireOwner`. **Setiap query baru ke Transaction/Account/Budget/Category/Receipt/SavingsGoal wajib pakai filter `*VisibleWhere(ctx)`** — tegakkan di service, bukan cuma di UI.
- **Banyak keluarga** (`services/signup.ts`): `TELEGRAM_ALLOWED_USER_IDS` cuma pemilik instalasi (tertaut ke admin server `User.isPlatformAdmin`). Peserta publik daftar pakai kode `KSD-` → household baru sendiri. Data antar household tidak boleh bocor; tes di `tests/integration/multi-keluarga.test.ts` wajib ikut diperbarui kalau nambah fitur/query baru. Migrasi harus kompatibel mundur (cuma menambah) supaya backup lama bisa dipulihkan ke versi baru.
- **Dapur = label, bukan dompet** (`services/dapur.ts`): pengeluaran bertanda `Transaction.dapur` (otomatis dari `Category.dapur`, atau manual lewat `dapurOverride`) = belanja bersama. Uangnya tetap dari rekening asli (tanpa saldo Dapur); total, rincian & anggaran total Dapur/bulan (`Household.dapurBudget`) kelihatan berdua.
- **Target tabungan = label, bukan dompet** (`services/savings.ts`): setor/ambil cuma catatan progres, tidak masuk ledger & tidak mengubah saldo. Target pribadi cuma kelihatan pemiliknya (mode bersama pun tidak membuka), target `shared` kelihatan & bisa disetor semua anggota.
- **Sesi web**: habis setelah 30 menit nganggur (`lib/session-idle.ts`, dicek di `auth/session.ts`; browser lapor aktivitas ke `/api/sesi` lewat `components/layout/idle-guard.tsx`). Bot Telegram tidak pakai sesi web.
- **Versi & credit**: satu sumber di `lib/app-info.ts` (`APP_VERSION`, sinkron dengan `package.json`, dicek tes). Naikkan di situ kalau rilis.
- **Server kecil** (RAM 1,9 GB, 2 core, tanpa GPU): jangan tambah LLM lokal, AI cloud berbayar, atau dependensi/proses berat. "Pintar" = aturan + model ringan (`lib/ml/category-model.ts`).
- **Data pribadi**: file mutasi bank asli jangan pernah di-commit. Tes pakai contoh anonim di `tests/fixtures/mutasi.ts`.
- **Alur kerja**: jabarkan rencana ke Rafa dulu sebelum ngoding fitur baru; buka PR, **jangan merge tanpa oke Rafa**.

## Peta folder

```
src/app/(app)/<fitur>/     halaman dashboard + actions.ts (server action) per fitur:
                           transaksi, rekening, kategori, anggaran, tabungan, hutang, investasi,
                           usaha, berulang, impor, laporan, pengaturan, admin (admin server)
src/app/atur-akun/         halaman publik: anggota baru atur email & kata sandi (tautan dari bot)
src/app/privasi/           halaman publik: catatan privasi peserta (isi dari lib/privacy.ts, sama dengan /privasi bot)
src/app/api/               route handler: telegram/webhook, export/*, health, transactions
src/components/            tampilan saja (ui/, transactions/, reports/, ...), tanpa logika bisnis
src/lib/                   fungsi murni tanpa I/O (gampang dites)
  parsing/                 parser teks bot: transaction-text, amount, question, receipt-text,
                           wallet-text (transfer gajian dapur/jajan ke dompet istri, kata dapur/pribadi)
  import/                  parser mutasi: bca-pdf.ts, bri-csv.ts, types.ts
  ml/                      model kategori ringan + seed-examples
  app-info.ts (versi & credit) session-idle.ts savings.ts
  money.ts dates.ts recurring.ts analysis-period.ts csv.ts user-agent.ts (nama perangkat sesi)
src/server/
  services/                LOGIKA BISNIS — semua pintu (UI, bot, worker) lewat sini
                           transactions, accounts, categories, budgets, debts, investments,
                           businesses, reports, trends, analysis, recurring, bank-import,
                           category-model, notification-settings, dashboard, networth,
                           family (undangan anggota, dompet Pribadi, total pasangan),
                           dapur (total/rincian/anggaran Dapur bersama + peringatan),
                           signup (kode daftar KSD- → keluarga BARU lewat bot atau halaman Masuk, admin server;
                           bisa tanpa batas waktu, dicabut = dihapus),
                           telegram-link (kode sambung KST-: akun web → Telegram belakangan),
                           admin (panel /admin: daftar keluarga tanpa nominal, nonaktifkan),
                           savings (target tabungan: label progres, privasi pribadi/bersama),
                           sharing (mode privasi tertutup/bersama + riwayat), sessions (sesi login, panel admin)
  telegram/                bot: bot.ts (setup), handlers.ts (registerHandlers), commands.ts,
                           multi.ts (multi-transaksi), questions.ts (tanya jawab), recurring.ts,
                           statement.ts (impor mutasi via bot), format.ts (format pesan),
                           family.ts (kode undangan, /undang /mode /akun /dompet /dapur, transfer ke dompet),
                           signup.ts (daftar keluarga baru pakai KSD-, /kodedaftar),
                           savings.ts (/tabungan /nabung /ambil /target)
  notifications/           reminders.ts, summaries.ts (ringkasan harian/mingguan), telegram-sender.ts
  receipts/ + queue/       OCR struk (tesseract/http/mock) lewat antrean BullMQ
  import/read-statement.ts baca file mutasi → parser di lib/import
  validation/              skema zod semua input
  auth/                    argon2, sesi, rate limit; current.ts: requireUser / requireOwnerUser
  access.ts                aturan privasi antar-anggota (filter query + requireOwner)
  ledger.ts                aturan double-entry (murni)
  context.ts               ServiceContext (household, user, peran, sumber)
src/worker/index.ts        worker: OCR struk, pengingat tiap 15 menit, ringkasan harian 08.00 &
                           mingguan Minggu 19.00, latih model kategori tiap malam 02.00 WIB
prisma/                    schema.prisma, migrations/ (nama: YYYYMMDDHHMMSS_<topik>), seed.ts
scripts/                   update.sh (update aman + backup + rollback), backup.sh, restore.sh,
                           create-user.ts, signup-code.ts, telegram-polling.ts, demo-data.ts
tests/unit/ tests/integration/   vitest; integration butuh Postgres (telegram-harness.ts buat tes bot)
docker-compose.yml         db, app, worker, bot (profil polling), redis, caddy, backup
```

## Konvensi kode

- UI/bot/worker cuma urai input → panggil service dengan `ServiceContext` → tampilkan hasil. Service nggak tahu soal HTTP/cookie.
- Semua data dibatasi `householdId`. Nominal disimpan positif + `type`; saldo = `initialBalance + Σ LedgerEntry` dari transaksi `confirmed` yang tidak dihapus.
- Error untuk pengguna pakai `AppError` (`server/errors.ts`); validasi input pakai zod di `server/validation/`.
- Import pakai alias `@/` (= `src/`). Tanggal pakai WIB (`lib/dates.ts`, `TZ=Asia/Jakarta`).
- Ubah skema → `npm run db:migrate` (bikin folder migrasi baru), jangan edit migrasi lama.
- Fitur baru = tambah tes unit (logika murni) + integration (service/bot).

## Perintah

```bash
npm run lint && npm run typecheck
npm run test:unit                  # cepat, tanpa DB
npm run test:integration           # butuh TEST_DATABASE_URL (Postgres); docker-compose.dev.yml
npm run build
npm run dev / npm run worker / npm run telegram:polling
```

## Deploy

1. PR → CI (`.github/workflows/ci.yml`): lint, typecheck, tes, build, docker smoke test.
2. Merge ke `main` → CI publish image `ghcr.io/cryptpiks/kasku:latest` (+ tag sha).
3. Di server (`/opt/kasku`): `kasku-update` → `scripts/update.sh` (backup DB, git pull, compose pull, up -d, cek health, rollback otomatis kalau gagal). Migrasi jalan otomatis di service `app`.
