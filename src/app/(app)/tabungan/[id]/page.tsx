import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { AppError } from "@/server/errors";
import { formatDate, toDateInput } from "@/lib/dates";
import { requireUser } from "@/server/auth/current";
import { canWrite } from "@/server/context";
import { getSavingsGoal } from "@/server/services/savings";
import { ActionForm } from "@/components/ui/action-form";
import { Badge, Card, CardHeader, EmptyState } from "@/components/ui/card";
import { ConfirmButton } from "@/components/ui/confirm-button";
import { Money } from "@/components/ui/money";
import { GoalProgress } from "@/components/savings/goal-progress";
import { addEntryAction, archiveGoalAction, deleteEntryAction, deleteGoalAction, updateGoalAction } from "../actions";

export const metadata: Metadata = { title: "Target tabungan" };

export default async function SavingsGoalPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { ctx } = await requireUser();
  const { goal: g, entries } = await getSavingsGoal(ctx, id, { entries: 50 }).catch((e) => {
    if (e instanceof AppError && e.code === "not_found") notFound();
    throw e;
  });
  const writable = canWrite(ctx);

  return (
    <div className="mx-auto max-w-3xl space-y-4">
      <div>
        <Link href="/tabungan" className="text-sm font-medium text-brand-700">
          ← Target tabungan
        </Link>
        <h1 className="mt-2 flex flex-wrap items-center gap-2 text-2xl font-bold tracking-tight">
          {g.icon && <span aria-hidden>{g.icon}</span>}
          {g.name}
          <Badge tone={g.shared ? "blue" : "slate"}>{g.shared ? "Bersama" : "Pribadi"}</Badge>
          {g.archivedAt && <Badge tone="amber">Diarsipkan</Badge>}
        </h1>
      </div>

      <Card className="p-4 sm:p-5">
        <GoalProgress g={g} />
        {g.achievedAt && <p className="mt-2 text-sm text-emerald-700">Tercapai sejak {formatDate(g.achievedAt)}. Mantap! 🎉</p>}
        {writable && !g.archivedAt && (
          <ActionForm action={addEntryAction.bind(null, g.id)} submitLabel="Catat" submitSize="sm" resetOnSuccess className="mt-4 space-y-2">
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
              <select name="kind" className="input" defaultValue="deposit" aria-label="Jenis">
                <option value="deposit">Setor (nabung)</option>
                <option value="withdraw">Ambil</option>
              </select>
              <input name="amount" className="input" inputMode="decimal" placeholder="mis. 500rb" aria-label="Nominal" required />
              <input name="note" className="input" placeholder="Catatan (opsional)" aria-label="Catatan" maxLength={200} />
            </div>
          </ActionForm>
        )}
      </Card>

      <Card>
        <CardHeader title="Riwayat" subtitle="Catatan progres saja, saldo rekening nggak berubah" />
        {entries.length === 0 ? (
          <EmptyState icon="🐷" title="Belum ada setoran" description="Catat setoran pertama di atas, atau dari Telegram pakai /nabung." />
        ) : (
          <ul className="divide-y divide-slate-100">
            {entries.map((e) => (
              <li key={e.id} className="flex items-center justify-between gap-3 px-4 py-3 sm:px-5">
                <div className="min-w-0 text-sm">
                  <p className="font-medium">
                    {e.kind === "deposit" ? "Setor" : "Ambil"}
                    {e.note && <span className="font-normal text-slate-600"> · {e.note}</span>}
                  </p>
                  <p className="text-xs text-slate-500">
                    {formatDate(e.occurredAt)}
                    {g.shared && e.byName && <> · {e.byName}</>}
                  </p>
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  <Money value={e.kind === "deposit" ? e.amount : -e.amount} signed className="font-semibold" />
                  {writable && e.canDelete && (
                    <ConfirmButton
                      action={deleteEntryAction.bind(null, e.id)}
                      label="Hapus"
                      variant="ghost"
                      title="Hapus catatan ini?"
                      description="Progres target ikut menyesuaikan. Saldo rekening nggak terpengaruh."
                      confirmLabel="Hapus"
                    />
                  )}
                </div>
              </li>
            ))}
          </ul>
        )}
      </Card>

      {writable && g.canManage && (
        <Card className="p-4 sm:p-5">
          <details>
            <summary className="cursor-pointer font-semibold">Ubah target</summary>
            <ActionForm action={updateGoalAction.bind(null, g.id)} submitLabel="Simpan" className="mt-3 space-y-3">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-[5rem_1fr]">
                <input name="icon" className="input" defaultValue={g.icon ?? ""} placeholder="🏖️" maxLength={8} aria-label="Ikon" />
                <input name="name" className="input" defaultValue={g.name} maxLength={60} required aria-label="Nama target" />
              </div>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <input name="targetAmount" className="input" inputMode="decimal" defaultValue={String(g.target)} required aria-label="Target" />
                <input name="targetDate" type="date" className="input" defaultValue={g.targetDate ? toDateInput(g.targetDate) : ""} aria-label="Tenggat" />
              </div>
              {g.isMine ? (
                <label className="flex items-center gap-2 text-sm">
                  <input type="checkbox" name="shared" defaultChecked={g.shared} /> Target bersama keluarga
                </label>
              ) : (
                g.shared && <input type="hidden" name="shared" value="on" />
              )}
            </ActionForm>
          </details>
          <div className="mt-4 flex flex-wrap gap-2 border-t border-slate-100 pt-4">
            <ConfirmButton
              action={archiveGoalAction.bind(null, g.id, !g.archivedAt)}
              label={g.archivedAt ? "Aktifkan lagi" : "Arsipkan"}
              variant="secondary"
              title={g.archivedAt ? "Aktifkan lagi target ini?" : "Arsipkan target ini?"}
              description={g.archivedAt ? undefined : "Target pindah ke Arsip. Riwayatnya tetap ada dan bisa diaktifkan lagi."}
              confirmLabel={g.archivedAt ? "Aktifkan" : "Arsipkan"}
            />
            <ConfirmButton
              action={deleteGoalAction.bind(null, g.id)}
              label="Hapus target"
              title={`Hapus target ${g.name}?`}
              description="Target & semua riwayat setorannya dihapus permanen. Saldo rekening nggak terpengaruh."
              confirmLabel="Hapus"
              redirectTo="/tabungan"
            />
          </div>
        </Card>
      )}
    </div>
  );
}
