import type { Metadata } from "next";
import Link from "next/link";
import { copyrightLine, versionLabel } from "@/lib/app-info";
import { formatDate, formatDateTime } from "@/lib/dates";
import { requireUser } from "@/server/auth/current";
import { prisma } from "@/server/db";
import { isTelegramConfigured } from "@/server/telegram/config";
import { PasswordForm } from "@/components/settings/password-form";
import { ActionForm } from "@/components/ui/action-form";
import { categoryModelStatus } from "@/server/services/category-model";
import { getNotificationSettings } from "@/server/services/notification-settings";
import {
  createInviteAction,
  createTelegramLinkAction,
  removeMemberAction,
  retrainCategoryModelAction,
  revokeOtherSessionsAction,
  revokeSessionAction,
  setMyVisibilityAction,
  setSmartCategoryAction,
  updateNotificationSettingsAction,
} from "./actions";
import { ConfirmButton } from "@/components/ui/confirm-button";
import { familyVisibility, VISIBILITY_LABELS } from "@/server/services/sharing";
import { listMySessions } from "@/server/services/sessions";
import { isOwner } from "@/server/access";
import { activeInvite, listMembers } from "@/server/services/family";
import { Badge, Card, CardHeader, PageHeader } from "@/components/ui/card";
import { ThemePicker } from "@/components/layout/theme-toggle";
import { parseThemePreference } from "@/lib/theme";

export const metadata: Metadata = { title: "Pengaturan" };

export default async function SettingsPage({ searchParams }: { searchParams: Promise<{ baru?: string }> }) {
  const { baru } = await searchParams;
  const { user, ctx, sessionId } = await requireUser();
  const telegramReady = isTelegramConfigured();
  const owner = isOwner(ctx);
  const [household, sessions, telegramIds, privacy] = await Promise.all([
    prisma.household.findUniqueOrThrow({ where: { id: ctx.householdId } }),
    listMySessions(ctx, sessionId),
    prisma.telegramIdentity.findMany({ where: { userId: user.id }, orderBy: { createdAt: "asc" } }),
    familyVisibility(ctx),
  ]);
  const me = privacy.members.find((m) => m.isSelf);
  const otherSessions = sessions.filter((s) => !s.isCurrent).length;
  // Bagian di bawah khusus pemilik: pengaturan bot, ringkasan, anggota keluarga.
  const [smart, notif, members, invite] = owner
    ? await Promise.all([categoryModelStatus(ctx), getNotificationSettings(ctx), listMembers(ctx), activeInvite(ctx)])
    : [null, null, [], null];
  const model = smart?.model;
  return (
    <div className="mx-auto max-w-3xl space-y-5">
      <PageHeader title="Pengaturan" />
      {baru && (
        <p className="rounded-lg bg-green-50 p-3 text-sm text-green-800">
          Ruang keuangan <b>{household.name}</b> sudah jadi. 🎉 Datamu terpisah dari keluarga lain. Biar bisa catat dari Telegram, sambungkan botnya di bagian
          Bot Telegram di bawah.
        </p>
      )}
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
        <CardHeader title="Tampilan" subtitle="Mode malam. Pilihan ini cuma berlaku untuk akun ini, anggota lain bisa beda." />
        <div className="p-4 sm:p-5">
          <ThemePicker initial={parseThemePreference(user.themePreference)} />
          <p className="mt-2 text-xs text-slate-500">&quot;Ikut sistem&quot; = otomatis gelap kalau HP/laptop lagi mode gelap. Tombol 🌙/☀️ di menu juga bisa dipakai.</p>
        </div>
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
          </div>
        </div>
      </Card>
      <Card>
        <CardHeader
          title={`Sesi aktif akun lo (${user.name})`}
          subtitle="Perangkat yang lagi login ke dashboard. Ada yang nggak lo kenal? Keluarkan, lalu ganti kata sandi."
          action={
            otherSessions > 0 ? (
              <ConfirmButton
                action={revokeOtherSessionsAction}
                label="Keluar dari semua perangkat lain"
                title="Keluar dari semua perangkat lain?"
                description={`${otherSessions} perangkat lain harus login ulang. Sesi ini tetap login.`}
                confirmLabel="Ya, keluarkan"
                variant="secondary"
              />
            ) : undefined
          }
        />
        <ul className="divide-y divide-slate-100 text-sm">
          {sessions.map((s) => (
            <li key={s.id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 sm:px-5">
              <span className="min-w-0">
                <span className="font-medium text-slate-800">{s.device}</span> {s.isCurrent && <Badge tone="blue">Sesi ini</Badge>}
                <span className="block text-xs text-slate-500">
                  Terakhir aktif {formatDateTime(s.lastSeenAt)} · login {formatDateTime(s.createdAt)}
                </span>
              </span>
              {!s.isCurrent && (
                <ConfirmButton
                  action={revokeSessionAction.bind(null, s.id)}
                  label="Keluarkan"
                  title={`Keluarkan ${s.device}?`}
                  description="Perangkat itu harus login ulang."
                  confirmLabel="Ya, keluarkan"
                  variant="secondary"
                />
              )}
            </li>
          ))}
        </ul>
      </Card>
      {(privacy.members.length > 1 || me?.visibility === "transparent") && me && (
        <Card>
          <CardHeader
            title="Mode privasi"
            subtitle="Tiap orang atur dompet & rekening pribadinya sendiri. Nggak ada yang bisa membuka dompet orang lain, termasuk pemilik keluarga."
          />
          <div className="space-y-4 p-4 text-sm text-slate-600 sm:p-5">
            <ul className="space-y-1">
              {privacy.members.map((m) => (
                <li key={m.userId}>
                  <span className="font-medium text-slate-800">{m.isSelf ? `${m.name} (lo)` : m.name}</span>:{" "}
                  <Badge tone={m.visibility === "transparent" ? "green" : "slate"}>{VISIBILITY_LABELS[m.visibility]}</Badge> sejak {formatDate(m.since)}
                </li>
              ))}
            </ul>
            <p>
              <b>Tertutup</b>: anggota lain cuma lihat total saldo & pengeluaran lo. <b>Bersama</b>: semua transaksi pribadi lo kelihatan (cuma bisa
              dilihat, nggak bisa diubah). Rekening usaha, hutang & investasi tetap nggak kelihatan. Menutup berlaku saat itu juga.
            </p>
            {me.visibility === "transparent" ? (
              <ConfirmButton
                action={setMyVisibilityAction.bind(null, "private")}
                label="Tutup dompet gua (tertutup)"
                title="Ganti ke mode tertutup?"
                description="Mulai sekarang anggota lain cuma lihat total saldo & pengeluaran lo."
                confirmLabel="Ya, tutup"
                variant="secondary"
              />
            ) : (
              <ConfirmButton
                action={setMyVisibilityAction.bind(null, "transparent")}
                label="Buka dompet gua (bersama)"
                title="Ganti ke mode bersama?"
                description="Anggota keluarga bisa melihat semua transaksi di dompet & rekening pribadi lo (tanpa bisa mengubah). Bisa ditutup lagi kapan saja."
                confirmLabel="Ya, buka"
                variant="secondary"
              />
            )}
            {privacy.history.length > 0 && (
              <div>
                <p className="font-medium text-slate-800">Riwayat perubahan</p>
                <ul className="mt-1 space-y-0.5 text-xs text-slate-500">
                  {privacy.history.map((h, i) => (
                    <li key={i}>
                      {formatDateTime(h.at)} · {h.name} → {VISIBILITY_LABELS[h.visibility]}
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        </Card>
      )}
      {owner && (
        <Card>
          <CardHeader title="Anggota keluarga" subtitle="Anggota punya akun & dompet sendiri. Bawaannya tertutup (cuma totalnya yang kelihatan); tiap orang bisa membuka dompetnya sendiri di Mode privasi." />
          <div className="space-y-4 p-4 text-sm text-slate-600 sm:p-5">
            <ul className="divide-y divide-slate-100">
              {members.map((m) => (
                <li key={m.userId} className="flex flex-wrap items-center justify-between gap-2 py-2">
                  <span>
                    <span className="font-medium text-slate-800">{m.name}</span> <Badge>{m.role === "owner" ? "Pemilik" : "Anggota"}</Badge>
                    <span className="block text-xs text-slate-500">
                      {m.email ?? "Belum atur login dashboard"} · {m.telegram ?? "Telegram belum tersambung"}
                    </span>
                  </span>
                  {!m.isSelf && m.role !== "owner" && (
                    <ActionForm action={removeMemberAction} submitLabel="Keluarkan" submitVariant="secondary" submitSize="sm">
                      <input type="hidden" name="userId" value={m.userId} />
                    </ActionForm>
                  )}
                </li>
              ))}
            </ul>
            {invite && (
              <p>
                Ada kode undangan aktif untuk <b>{invite.label}</b> (mode awal {VISIBILITY_LABELS[invite.visibility]}) sampai {formatDateTime(invite.expiresAt)}. Bikin kode baru akan membatalkan kode lama.
              </p>
            )}
            <ActionForm action={createInviteAction} submitLabel="Bikin kode undangan" submitSize="sm" className="space-y-2">
              <label className="label" htmlFor="inviteLabel">
                Panggilan anggota (untuk nama dompet pribadinya)
              </label>
              <input id="inviteLabel" name="label" className="input" defaultValue="Istri" maxLength={30} />
              <label className="label" htmlFor="inviteVisibility">
                Mode privasi awal anggota
              </label>
              <select id="inviteVisibility" name="visibility" className="input" defaultValue="private">
                <option value="private">Tertutup: saling lihat total saja (disarankan)</option>
                <option value="transparent">Bersama: transaksi pribadinya kelihatan keluarga</option>
              </select>
              <p className="text-xs text-slate-500">
                Kode berlaku 48 jam, sekali pakai. Anggota cukup kirim kode itu ke bot Kasku di Telegram-nya. Dompet pribadinya dibuat otomatis, dan belanja
                kategori Dapur dari kalian berdua masuk hitungan Dapur bersama. Mode awal cuma titik mulai: setelah gabung, cuma anggota itu sendiri yang
                bisa mengganti modenya. Kode juga bisa dibuat lewat bot dengan /undang (mis. /undang istri transparan).
              </p>
            </ActionForm>
          </div>
        </Card>
      )}
      {!owner && (
        <Card>
          <CardHeader title="Akun keluarga" />
          <p className="p-4 text-sm text-slate-600 sm:p-5">
            Kamu anggota keluarga di ruang keuangan ini. Rincian dompet pribadimu cuma kelihatan buat kamu kecuali kamu pilih mode bersama di atas;
            mode tertutup = pasangan cuma lihat totalnya. Belanja Dapur
            (total, rincian & anggarannya) kelihatan berdua. Pengaturan bot, usaha, hutang, investasi, dan impor mutasi diatur oleh pemilik.
          </p>
        </Card>
      )}
      {owner && notif && (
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
      )}
      {owner && smart && (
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
      )}
      <div id="telegram" className="scroll-mt-20">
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
            telegramReady && <p>Belum ada akun Telegram yang tersambung ke akun ini.</p>
          )}
          {telegramReady && (
            <ActionForm action={createTelegramLinkAction} submitLabel="Bikin kode sambung Telegram" pendingLabel="Membuat…" submitVariant={telegramIds.length ? "secondary" : "primary"} submitSize="sm" className="space-y-2">
              <p className="text-xs text-slate-500">
                Kode sekali pakai (KST-…), berlaku 30 menit. Kirim kodenya ke bot Kasku dari Telegram kamu, nanti akun Telegram itu tersambung ke akun ini.
              </p>
            </ActionForm>
          )}
        </div>
      </Card>
      </div>
      <Link href="/pengaturan/tentang" className="block">
        <Card className="flex items-center justify-between gap-3 p-4 text-sm hover:bg-slate-50 sm:p-5">
          <span>
            <span className="font-semibold">Tentang Kasku</span>
            <span className="block text-slate-500">
              Versi {versionLabel()} · {copyrightLine()}
            </span>
          </span>
          <span aria-hidden>→</span>
        </Card>
      </Link>
    </div>
  );
}
