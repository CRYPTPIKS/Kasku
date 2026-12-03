import type { Metadata } from "next";
import Link from "next/link";
import { formatDate, formatDateTime } from "@/lib/dates";
import { requirePlatformAdminUser } from "@/server/auth/current";
import { listHouseholdsForAdmin } from "@/server/services/admin";
import { listSignupCodes } from "@/server/services/signup";
import { listAllSessionsForAdmin } from "@/server/services/sessions";
import { ActionForm } from "@/components/ui/action-form";
import { Badge, Card, CardHeader, EmptyState, PageHeader } from "@/components/ui/card";
import { ConfirmButton } from "@/components/ui/confirm-button";
import { adminRevokeSessionAction, createSignupCodeAction, revokeSignupCodeAction, setHouseholdDisabledAction } from "./actions";

export const metadata: Metadata = { title: "Admin server" };

/** Panel admin server (versi publik): keluarga peserta & kode daftar. Tanpa angka keuangan. */
export default async function AdminPage() {
  const { ctx, sessionId } = await requirePlatformAdminUser();
  const [households, codes, sessions] = await Promise.all([listHouseholdsForAdmin(ctx), listSignupCodes(ctx), listAllSessionsForAdmin(ctx, sessionId)]);
  const active = households.filter((h) => !h.disabledAt).length;
  return (
    <div className="mx-auto max-w-4xl space-y-5">
      <PageHeader
        title="Admin server"
        description={`${households.length} keluarga di server ini (${active} aktif). Panel ini sengaja nggak menampilkan nominal atau isi transaksi keluarga lain.`}
      />

      <Card>
        <CardHeader title="Kode daftar keluarga baru" subtitle="Peserta kirim kode KSD- ke bot Telegram, lalu dapat ruang keuangan sendiri. Bisa juga lewat /kodedaftar di bot." />
        <div className="space-y-4 p-4 text-sm sm:p-5">
          <ActionForm action={createSignupCodeAction} submitLabel="Bikin kode daftar" submitSize="sm" className="grid gap-3 sm:grid-cols-[1fr_7rem_7rem_auto_auto] sm:items-end">
            <div>
              <label className="label" htmlFor="label">
                Catatan
              </label>
              <input id="label" name="label" className="input" placeholder="mis. Teman kantor" maxLength={40} />
            </div>
            <div>
              <label className="label" htmlFor="maxUses">
                Jumlah keluarga
              </label>
              <input id="maxUses" name="maxUses" type="number" min={1} max={50} defaultValue={1} className="input" />
            </div>
            <div>
              <label className="label" htmlFor="ttlDays">
                Berlaku (hari)
              </label>
              <input id="ttlDays" name="ttlDays" type="number" min={1} max={90} defaultValue={14} className="input" />
            </div>
            <label className="flex items-center gap-2 pb-2 text-slate-700">
              <input type="checkbox" name="noExpiry" />
              Tanpa batas waktu
            </label>
          </ActionForm>
          {codes.length > 0 && (
            <ul className="divide-y divide-slate-100">
              {codes.map((c) => (
                <li key={c.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                  <span>
                    <span className="font-medium text-slate-800">{c.label}</span> <Badge tone={c.active ? "green" : "slate"}>{c.active ? "Aktif" : "Nonaktif"}</Badge>
                    <span className="block text-xs text-slate-500">
                      Dipakai {c.usedCount}/{c.maxUses} · {c.expiresAt ? `sampai ${formatDateTime(c.expiresAt)}` : "tanpa batas waktu"}
                    </span>
                  </span>
                  <ConfirmButton
                    action={revokeSignupCodeAction.bind(null, c.id)}
                    label="Cabut"
                    title="Cabut kode daftar ini?"
                    description="Kode dihapus dari daftar dan nggak bisa dipakai lagi. Keluarga yang sudah daftar pakai kode ini tetap utuh."
                    confirmLabel="Ya, cabut"
                    variant="secondary"
                  />
                </li>
              ))}
            </ul>
          )}
        </div>
      </Card>

      <Card>
        <CardHeader title="Keluarga" subtitle="Aktivitas terakhir = transaksi terakhir dicatat atau login terakhir." />
        {households.length === 0 ? (
          <EmptyState title="Belum ada keluarga" />
        ) : (
          <ul className="divide-y divide-slate-100 text-sm">
            {households.map((h) => (
              <li key={h.id} className="flex flex-wrap items-start justify-between gap-3 p-4 sm:px-5">
                <div className="min-w-0">
                  <p className="font-medium text-slate-800">
                    {h.name} {h.isMine && <Badge tone="blue">Keluargamu</Badge>} {h.disabledAt && <Badge tone="red">Nonaktif</Badge>}
                  </p>
                  <p className="text-xs text-slate-500">
                    Daftar {formatDate(h.createdAt)}
                    {h.signupLabel ? ` · kode "${h.signupLabel}"` : ""} · {h.transactionCount.toLocaleString("id-ID")} catatan · aktif terakhir{" "}
                    {h.lastActivityAt ? formatDateTime(h.lastActivityAt) : "belum pernah"}
                  </p>
                  <p className="mt-1 text-xs text-slate-600">
                    {h.members.map((m, i) => (
                      <span key={i}>
                        {i > 0 && " · "}
                        {m.name} ({m.role === "owner" ? "pemilik" : "anggota"}
                        {m.telegram ? `, ${m.telegram}` : ""}
                        {m.hasLogin ? "" : ", belum atur login"})
                      </span>
                    ))}
                  </p>
                </div>
                {!h.isMine &&
                  (h.disabledAt ? (
                    <ConfirmButton
                      action={setHouseholdDisabledAction.bind(null, h.id, false)}
                      label="Aktifkan"
                      title={`Aktifkan lagi ${h.name}?`}
                      description="Bot, dashboard, dan pengingat keluarga ini jalan lagi."
                      confirmLabel="Ya, aktifkan"
                      variant="secondary"
                    />
                  ) : (
                    <ConfirmButton
                      action={setHouseholdDisabledAction.bind(null, h.id, true)}
                      label="Nonaktifkan"
                      title={`Nonaktifkan ${h.name}?`}
                      description="Bot, dashboard, dan pengingat keluarga ini berhenti. Datanya TIDAK dihapus dan bisa diaktifkan lagi kapan saja."
                      confirmLabel="Ya, nonaktifkan"
                    />
                  ))}
              </li>
            ))}
          </ul>
        )}
      </Card>
      <Card>
        <CardHeader title="Sesi login semua akun" subtitle="Sesi dashboard yang masih aktif di server ini. Tanpa IP atau token. Keluarkan kalau ada yang mencurigakan." />
        {sessions.length === 0 ? (
          <EmptyState title="Belum ada sesi aktif" />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[36rem] text-left text-sm">
              <thead className="text-xs text-slate-500">
                <tr className="border-b border-slate-100">
                  <th className="px-4 py-2 font-medium sm:px-5">Akun</th>
                  <th className="px-2 py-2 font-medium">Keluarga</th>
                  <th className="px-2 py-2 font-medium">Perangkat</th>
                  <th className="px-2 py-2 font-medium">Terakhir aktif</th>
                  <th className="px-4 py-2 sm:px-5" />
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {sessions.map((s) => (
                  <tr key={s.id}>
                    <td className="px-4 py-2 font-medium text-slate-800 sm:px-5">{s.userName}</td>
                    <td className="px-2 py-2 text-slate-600">{s.householdName ?? "-"}</td>
                    <td className="px-2 py-2 text-slate-600">
                      {s.device} {s.isCurrent && <Badge tone="blue">Sesi ini</Badge>}
                    </td>
                    <td className="px-2 py-2 text-slate-600">{formatDateTime(s.lastSeenAt)}</td>
                    <td className="px-4 py-2 text-right sm:px-5">
                      {!s.isCurrent && (
                        <ConfirmButton
                          action={adminRevokeSessionAction.bind(null, s.id)}
                          label="Keluarkan"
                          title={`Keluarkan ${s.userName} dari ${s.device}?`}
                          description="Perangkat itu harus login ulang. Data nggak berubah."
                          confirmLabel="Ya, keluarkan"
                          variant="secondary"
                        />
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
      <p className="text-center text-xs text-slate-500">
        Catatan privasi untuk peserta:{" "}
        <Link href="/privasi" className="font-medium text-brand-700">
          /privasi
        </Link>
      </p>
    </div>
  );
}
