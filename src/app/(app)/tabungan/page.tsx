import type { Metadata } from "next";
import { requireUser } from "@/server/auth/current";
import { canWrite } from "@/server/context";
import { listSavingsGoals } from "@/server/services/savings";
import { ActionForm } from "@/components/ui/action-form";
import { Card, CardHeader, EmptyState, PageHeader } from "@/components/ui/card";
import { Money } from "@/components/ui/money";
import { Stat } from "@/components/ui/stat";
import { ProgressBar } from "@/components/ui/progress";
import { formatPercent } from "@/lib/money";
import { GoalProgress } from "@/components/savings/goal-progress";
import { addEntryAction, createGoalAction } from "./actions";

export const metadata: Metadata = { title: "Target tabungan" };

export default async function SavingsPage() {
  const { ctx } = await requireUser();
  const all = await listSavingsGoals(ctx, { includeArchived: true });
  const active = all.filter((g) => !g.archivedAt);
  const archived = all.filter((g) => g.archivedAt);
  const writable = canWrite(ctx);
  const saved = active.reduce((s, g) => s + g.saved, 0);
  const target = active.reduce((s, g) => s + g.target, 0);

  return (
    <div className="mx-auto max-w-3xl space-y-4">
      <PageHeader
        title="Target tabungan"
        description="Catat progres nabung buat dana darurat, liburan, dll. Uangnya tetap di rekening aslinya, ini cuma catatan biar kelihatan sudah sejauh mana."
      />

      {active.length > 0 && (
        <Card className="p-4 sm:p-5">
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
            <Stat label="Terkumpul" value={<Money value={saved} />} hint={formatPercent(target > 0 ? saved / target : 0)} />
            <Stat label="Total target" value={<Money value={target} />} />
            <Stat label="Target aktif" value={String(active.length)} />
          </div>
          <div className="mt-4">
            <ProgressBar ratio={target > 0 ? saved / target : 0} tone="ok" />
          </div>
        </Card>
      )}

      <Card>
        <CardHeader title="Target aktif" subtitle="Pribadi cuma kelihatan olehmu; Bersama kelihatan & bisa disetor semua anggota" />
        {active.length === 0 ? (
          <EmptyState icon="🐷" title="Belum ada target" description="Bikin target pertama, misalnya Dana darurat 20jt atau Liburan 10jt." />
        ) : (
          <ul className="divide-y divide-slate-100">
            {active.map((g) => (
              <li key={g.id} className="px-4 py-4 sm:px-5">
                <GoalProgress g={g} href={`/tabungan/${g.id}`} />
                {writable && (
                  <details className="mt-2">
                    <summary className="cursor-pointer text-sm font-medium text-brand-700">Setor / ambil</summary>
                    <ActionForm action={addEntryAction.bind(null, g.id)} submitLabel="Catat" submitSize="sm" resetOnSuccess className="mt-2 space-y-2">
                      <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                        <select name="kind" className="input" defaultValue="deposit" aria-label="Jenis">
                          <option value="deposit">Setor (nabung)</option>
                          <option value="withdraw">Ambil</option>
                        </select>
                        <input name="amount" className="input" inputMode="decimal" placeholder="mis. 500rb" aria-label="Nominal" required />
                        <input name="note" className="input" placeholder="Catatan (opsional)" aria-label="Catatan" maxLength={200} />
                      </div>
                    </ActionForm>
                  </details>
                )}
              </li>
            ))}
          </ul>
        )}
      </Card>

      {writable && (
        <Card className="p-4 sm:p-5">
          <h2 className="mb-3 font-semibold">Bikin target baru</h2>
          <ActionForm action={createGoalAction} submitLabel="Bikin target" resetOnSuccess>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-[5rem_1fr]">
              <div>
                <label className="label" htmlFor="icon">
                  Ikon
                </label>
                <input id="icon" name="icon" className="input" placeholder="🏖️" maxLength={8} />
              </div>
              <div>
                <label className="label" htmlFor="name">
                  Nama target
                </label>
                <input id="name" name="name" className="input" placeholder="mis. Dana darurat" maxLength={60} required />
              </div>
            </div>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label className="label" htmlFor="targetAmount">
                  Target
                </label>
                <input id="targetAmount" name="targetAmount" className="input" inputMode="decimal" placeholder="mis. 20jt" required />
              </div>
              <div>
                <label className="label" htmlFor="targetDate">
                  Tenggat (opsional)
                </label>
                <input id="targetDate" name="targetDate" type="date" className="input" />
              </div>
            </div>
            <label className="flex items-start gap-2 text-sm">
              <input type="checkbox" name="shared" className="mt-1" />
              <span>
                Target <b>bersama</b> keluarga
                <span className="block text-xs text-slate-500">Kelihatan & bisa disetor semua anggota. Kalau nggak dicentang, cuma kamu yang lihat.</span>
              </span>
            </label>
          </ActionForm>
        </Card>
      )}

      {archived.length > 0 && (
        <Card>
          <CardHeader title="Arsip" subtitle="Target yang sudah selesai atau disimpan dulu" />
          <ul className="divide-y divide-slate-100">
            {archived.map((g) => (
              <li key={g.id} className="px-4 py-3 opacity-80 sm:px-5">
                <GoalProgress g={g} compact href={`/tabungan/${g.id}`} />
              </li>
            ))}
          </ul>
        </Card>
      )}

      <p className="text-center text-xs text-slate-500">
        Dari Telegram: <code>/tabungan</code>, <code>/nabung darurat 500rb</code>, <code>/ambil liburan 1jt</code>, <code>/target Liburan 10jt</code>.
      </p>
    </div>
  );
}
