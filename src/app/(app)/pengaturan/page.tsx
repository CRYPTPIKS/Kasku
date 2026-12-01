import type { Metadata } from "next";
import { formatDateTime } from "@/lib/dates";
import { requireUser } from "@/server/auth/current";
import { prisma } from "@/server/db";
import { isTelegramConfigured } from "@/server/telegram/config";
import { PasswordForm } from "@/components/settings/password-form";
import { ActionForm } from "@/components/ui/action-form";
import { categoryModelStatus } from "@/server/services/category-model";
import { getNotificationSettings } from "@/server/services/notification-settings";
import { retrainCategoryModelAction, setSmartCategoryAction, updateNotificationSettingsAction } from "./actions";
import { Badge, Card, CardHeader, PageHeader } from "@/components/ui/card";

export const metadata: Metadata = { title: "Pengaturan" };

export default async function SettingsPage() {
  const { user, ctx } = await requireUser();
  const telegramReady = isTelegramConfigured();
  const [household, sessions, telegramIds, smart, notif] = await Promise.all([
    prisma.household.findUniqueOrThrow({ where: { id: ctx.householdId } }),
    prisma.session.findMany({ where: { userId: user.id, expiresAt: { gt: new Date() } }, orderBy: { lastSeenAt: "desc" }, take: 10 }),
    prisma.telegramIdentity.findMany({ where: { userId: user.id }, orderBy: { createdAt: "asc" } }),
    categoryModelStatus(ctx),
    getNotificationSettings(ctx),
  ]);
  const model = smart.model;
  return (
    <div className="mx-auto max-w-3xl space-y-5">
      <PageHeader title="Pengaturan" />
      <Card>
        <CardHeader title="Profil" />
        <dl className="grid gap-3 p-4 text-sm sm:grid-cols-2 sm:p-5">
          <div>
            <dt className="text-slate-500">Nama</dt>
            <dd className="font-medium">{user.name}</dd>
          </div>
          <div>
            <dt className="text-slate-500">Email</dt>
            <dd className="font-medium">{user.email}</dd>
          </div>
          <div>
            <dt className="text-slate-500">Ruang keuangan</dt>
            <dd className="font-medium">{household.name}</dd>
          </div>
          <div>
            <dt className="text-slate-500">Mata uang & zona waktu</dt>
            <dd className="font-medium">
              {household.currency} · {household.timezone}
            </dd>
          </div>
        </dl>
      </Card>
      <Card>
        <CardHeader title="Keamanan" />
        <div className="grid grid-cols-1 gap-6 p-4 sm:p-5 md:grid-cols-2">
          <PasswordForm />
          <div className="min-w-0 space-y-4 text-sm">
            <div>
              <p className="font-medium">Verifikasi dua langkah</p>
              <p className="mt-1 text-slate-600">
                <Badge>{user.twoFactorEnabled ? "Aktif" : "Belum tersedia"}</Badge> Akan hadir di versi berikutnya.
              </p>
            </div>
            <div>
              <p className="font-medium">Sesi aktif</p>
              <ul className="mt-1 space-y-1 text-slate-600">
                {sessions.map((s) => (
                  <li key={s.id} className="truncate">
                    {s.userAgent?.slice(0, 60) ?? "Perangkat"} · {formatDateTime(s.lastSeenAt)}
                  </li>
                ))}
              </ul>
            </div>
          </div>
        </div>
      </Card>
      <Card>
        <CardHeader title="Ringkasan & peringatan" subtitle="Dikirim ke Telegram. Tidak ada yang dikirim pukul 21.00–07.00." />
        <div className="p-4 text-sm sm:p-5">
          <ActionForm action={updateNotificationSettingsAction} submitLabel="Simpan" submitSize="sm" className="space-y-4">
            <label className="flex items-start gap-3">
              <input type="checkbox" name="dailySummaryEnabled" defaultChecked={notif.dailySummaryEnabled} className="mt-1" />
              <span>
                <span className="font-medium text-slate-800">Ringkasan harian, 08.00</span>
                <span className="block text-slate-600">Rekap kemarin: total keluar/masuk, kategori terbesar, laba usaha, sisa anggaran. Tidak dikirim kalau kemarin kosong.</span>
              </span>
            </label>
            <label className="flex items-start gap-3">
              <input type="checkbox" name="weeklySummaryEnabled" defaultChecked={notif.weeklySummaryEnabled} className="mt-1" />
              <span>
                <span className="font-medium text-slate-800">Ringkasan mingguan, Minggu 19.00</span>
                <span className="block text-slate-600">Minggu ini dibanding minggu lalu, 5 kategori terbesar, lonjakan, laba usaha, sisa anggaran.</span>
              </span>
            </label>
            <label className="flex items-start gap-3">
              <input type="checkbox" name="spikeAlertEnabled" defaultChecked={notif.spikeAlertEnabled} className="mt-1" />
              <span>
                <span className="font-medium text-slate-800">Peringatan lonjakan kategori</span>
                <span className="block text-slate-600">
                  Sekali per kategori per bulan, saat pengeluaran bulan ini melewati rata-rata 3 bulan sebelumnya. Kedua syarat di bawah harus terpenuhi.
                </span>
              </span>
            </label>
            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <label className="label" htmlFor="spikeThresholdPct">
                  Naik minimal (%)
                </label>
                <input id="spikeThresholdPct" name="spikeThresholdPct" type="number" min={5} max={500} step={1} className="input" defaultValue={notif.spikeThresholdPct} />
              </div>
              <div>
                <label className="label" htmlFor="spikeMinAmount">
                  Selisih minimal (Rp)
                </label>
                <input id="spikeMinAmount" name="spikeMinAmount" type="number" min={0} step={10000} className="input" defaultValue={notif.spikeMinAmount} />
              </div>
            </div>
          </ActionForm>
        </div>
      </Card>
      <Card>
        <CardHeader title="Bot pintar" />
        <div className="space-y-4 p-4 text-sm text-slate-600 sm:p-5">
          <p>
            Status: {smart.enabled ? <Badge tone="green">Aktif</Badge> : <Badge>Mati</Badge>}
          </p>
          <p>
            Saat aktif, bot bisa memecah satu pesan jadi beberapa transaksi (mis. <i>beli susu 20rb, terus telur 28rb</i>) dan menebak kategori
            memakai model kecil yang belajar dari transaksi Anda sendiri. Model dilatih ulang tiap malam pukul 02.00 di server ini, tanpa layanan
            AI luar. Saat dimatikan, bot kembali memakai kata kunci kategori saja.
          </p>
          {model ? (
            <dl className="grid gap-3 sm:grid-cols-3">
              <div>
                <dt className="text-slate-500">Terakhir dilatih</dt>
                <dd className="font-medium text-slate-800">{formatDateTime(model.trainedAt)}</dd>
              </div>
              <div>
                <dt className="text-slate-500">Contoh belajar</dt>
                <dd className="font-medium text-slate-800">
                  {model.examples.toLocaleString("id-ID")} ({model.userExamples.toLocaleString("id-ID")} dari transaksi Anda)
                </dd>
              </div>
              <div>
                <dt className="text-slate-500">Akurasi tebakan</dt>
                <dd className="font-medium text-slate-800">
                  {model.accuracy === null
                    ? "Belum diukur (perlu minimal 20 transaksi)"
                    : `${Math.round(model.accuracy * 100)}% dari ${model.evaluated} transaksi terbaru`}
                </dd>
              </div>
              <div>
                <dt className="text-slate-500">Ukuran model</dt>
                <dd className="font-medium text-slate-800">{Math.max(1, Math.round(model.sizeBytes / 1024))} KB</dd>
              </div>
              <div>
                <dt className="text-slate-500">Lama latihan</dt>
                <dd className="font-medium text-slate-800">{model.trainMs} ms</dd>
              </div>
            </dl>
          ) : (
            smart.enabled && <p>Model belum dilatih. Akan dilatih otomatis saat pesan pertama masuk, atau tekan tombol di bawah.</p>
          )}
          <div className="flex flex-wrap gap-3">
            <ActionForm action={setSmartCategoryAction} submitLabel={smart.enabled ? "Matikan bot pintar" : "Nyalakan bot pintar"} submitVariant="secondary" submitSize="sm" className="space-y-2">
              <input type="hidden" name="enabled" value={smart.enabled ? "0" : "1"} />
            </ActionForm>
            {smart.enabled && (
              <ActionForm action={retrainCategoryModelAction} submitLabel="Latih sekarang" pendingLabel="Melatih…" submitVariant="secondary" submitSize="sm" className="space-y-2">
                <span className="sr-only">Latih ulang model kategori</span>
              </ActionForm>
            )}
          </div>
        </div>
      </Card>
      <Card>
        <CardHeader title="Bot Telegram" />
        <div className="space-y-3 p-4 text-sm text-slate-600 sm:p-5">
          <p>
            Status:{" "}
            {telegramReady ? <Badge tone="green">Bot aktif</Badge> : <Badge tone="amber">Belum dikonfigurasi</Badge>}
          </p>
          {!telegramReady && (
            <p>
              Isi <code>TELEGRAM_BOT_TOKEN</code>, <code>TELEGRAM_WEBHOOK_SECRET</code>, dan <code>TELEGRAM_ALLOWED_USER_IDS</code> di file .env server,
              lalu jalankan <code>npm run telegram:webhook -- set</code>. Panduan lengkap ada di README.
            </p>
          )}
          {telegramIds.length > 0 ? (
            <ul className="space-y-1">
              {telegramIds.map((t) => (
                <li key={t.id}>
                  Terhubung: <span className="font-medium text-slate-800">{t.username ? `@${t.username}` : t.firstName ?? "Akun Telegram"}</span> (ID {t.telegramUserId.toString()})
                </li>
              ))}
            </ul>
          ) : (
            telegramReady && <p>Kirim /start ke bot dari akun Telegram yang diizinkan untuk menghubungkannya.</p>
          )}
        </div>
      </Card>
    </div>
  );
}
