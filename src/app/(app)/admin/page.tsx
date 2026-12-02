import type { Metadata } from "next";
import Link from "next/link";
import { formatDate, formatDateTime } from "@/lib/dates";
import { requirePlatformAdminUser } from "@/server/auth/current";
import { listHouseholdsForAdmin } from "@/server/services/admin";
import { listSignupCodes } from "@/server/services/signup";
import { ActionForm } from "@/components/ui/action-form";
import { Badge, Card, CardHeader, EmptyState, PageHeader } from "@/components/ui/card";
import { ConfirmButton } from "@/components/ui/confirm-button";
import { createSignupCodeAction, revokeSignupCodeAction, setHouseholdDisabledAction } from "./actions";

export const metadata: Metadata = { title: "Admin server" };

/** Panel admin server (versi publik): keluarga peserta & kode daftar. Tanpa angka keuangan. */
export default async function AdminPage() {
  const { ctx } = await requirePlatformAdminUser();
  const [households, codes] = await Promise.all([listHouseholdsForAdmin(ctx), listSignupCodes(ctx)]);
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
          <ActionForm action={createSignupCodeAction} submitLabel="Bikin kode daftar" submitSize="sm" className="grid gap-3 sm:grid-cols-[1fr_7rem_7rem_auto] sm:items-end">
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
          </ActionForm>
          {codes.length > 0 && (
            <ul className="divide-y divide-slate-100">
              {codes.map((c) => (
                <li key={c.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                  <span>
                    <span className="font-medium text-slate-800">{c.label}</span> <Badge tone={c.active ? "green" : "slate"}>{c.active ? "Aktif" : "Nonaktif"}</Badge>
                    <span className="block text-xs text-slate-500">
                      Dipakai {c.usedCount}/{c.maxUses} · sampai {formatDateTime(c.expiresAt)}
                    </span>
                  </span>
                  {c.active && (
                    <ConfirmButton
                      action={revokeSignupCodeAction.bind(null, c.id)}
                      label="Cabut"
                      title="Cabut kode daftar ini?"
                      description="Kode nggak bisa dipakai lagi. Keluarga yang sudah daftar tetap jalan."
                      confirmLabel="Ya, cabut"
                      variant="secondary"
                    />
                  )}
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
      <p className="text-center text-xs text-slate-500">
        Catatan privasi untuk peserta:{" "}
        <Link href="/privasi" className="font-medium text-brand-700">
          /privasi
        </Link>
      </p>
    </div>
  );
}
