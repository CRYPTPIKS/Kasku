import type { Metadata } from "next";
import { formatDate, toDateInput } from "@/lib/dates";
import { describeSchedule, WEEKDAY_NAMES } from "@/lib/recurring";
import { requireUser } from "@/server/auth/current";
import { canWrite } from "@/server/context";
import { listAccounts } from "@/server/services/accounts";
import { listCategories } from "@/server/services/categories";
import { listDebts } from "@/server/services/debts";
import { isOwner } from "@/server/access";
import { listRecurringRules, scheduleOf } from "@/server/services/recurring";
import { ActionForm } from "@/components/ui/action-form";
import { Badge, Card, CardHeader, EmptyState, PageHeader } from "@/components/ui/card";
import { ConfirmButton } from "@/components/ui/confirm-button";
import { Money } from "@/components/ui/money";
import { createRecurringAction, deleteRecurringAction, toggleRecurringAction, updateRecurringAmountAction } from "./actions";

export const metadata: Metadata = { title: "Transaksi berulang" };

const TYPE_LABELS: Record<string, string> = {
  expense: "Pengeluaran",
  income: "Pemasukan",
  transfer: "Transfer",
  debt_payment: "Cicilan hutang",
};
const MONTHS = ["Januari", "Februari", "Maret", "April", "Mei", "Juni", "Juli", "Agustus", "September", "Oktober", "November", "Desember"];

export default async function RecurringPage() {
  const { ctx } = await requireUser();
  const [rules, accounts, categories, debts] = await Promise.all([
    listRecurringRules(ctx),
    listAccounts(ctx),
    listCategories(ctx),
    isOwner(ctx) ? listDebts(ctx) : Promise.resolve([]),
  ]);
  // Atur transaksi berulang khusus pemilik; anggota cuma lihat yang lewat dompet bersama.
  const writable = canWrite(ctx) && isOwner(ctx);
  const expenseCats = categories.filter((c) => c.kind === "expense");
  const incomeCats = categories.filter((c) => c.kind === "income");

  return (
    <div className="mx-auto max-w-3xl space-y-4">
      <PageHeader
        title="Transaksi berulang"
        description="Langganan, kos, cicilan. Tiap jatuh tempo bot Telegram mengirim draf untuk kamu konfirmasi; belum masuk saldo sebelum kamu tekan Catat."
      />

      <Card>
        <CardHeader title="Daftar" subtitle="Draf dibuat pagi hari pada tanggal jatuh tempo" />
        {rules.length === 0 ? (
          <EmptyState icon="🔁" title="Belum ada transaksi berulang" description='Tambahkan di bawah, atau kirim ke bot: "berulang kos 1,5jt tiap tgl 5 pakai bca".' />
        ) : (
          <ul className="divide-y divide-slate-100">
            {rules.map((r) => {
              const where =
                r.type === "debt_payment"
                  ? `${r.debt?.direction === "receivable" ? "Piutang" : "Hutang"} ${r.debt?.counterparty ?? ""}`
                  : [r.category ? `${r.category.icon ?? ""} ${r.category.name}`.trim() : null, r.fromAccount?.name, r.toAccount ? `→ ${r.toAccount.name}` : null]
                      .filter(Boolean)
                      .join(" · ");
              return (
                <li key={r.id} className="px-4 py-3 sm:px-5">
                  <div className="flex flex-wrap items-baseline justify-between gap-2">
                    <p className="font-medium">
                      {r.name}
                      <span className="ml-2">
                        <Badge tone={r.type === "debt_payment" ? "amber" : r.type === "income" ? "green" : "slate"}>{TYPE_LABELS[r.type]}</Badge>
                      </span>
                      {!r.isActive && (
                        <span className="ml-2">
                          <Badge>Nonaktif</Badge>
                        </span>
                      )}
                    </p>
                    <Money value={Number(r.amount)} className="font-semibold" tone="plain" />
                  </div>
                  <p className="mt-0.5 text-xs text-slate-500">
                    {describeSchedule(scheduleOf(r))}
                    {r.isActive && <> · berikutnya {formatDate(r.nextDueAt)}</>}
                    {r.remainingCount !== null && <> · sisa {r.remainingCount}×</>}
                    {where && <> · {where}</>}
                  </p>
                  {writable && (
                    <details className="mt-2">
                      <summary className="cursor-pointer text-sm font-medium text-brand-700">Atur</summary>
                      <ActionForm action={updateRecurringAmountAction} submitLabel="Ubah nominal" submitSize="sm" className="mt-2 flex flex-wrap items-end gap-2">
                        <input type="hidden" name="id" value={r.id} />
                        <input name="amount" className="input max-w-48" inputMode="decimal" defaultValue={String(Number(r.amount))} aria-label="Nominal" required />
                      </ActionForm>
                      <div className="mt-2 flex flex-wrap gap-2">
                        <ConfirmButton
                          action={toggleRecurringAction.bind(null, r.id, !r.isActive)}
                          label={r.isActive ? "Jeda" : "Aktifkan lagi"}
                          title={r.isActive ? `Jeda "${r.name}"?` : `Aktifkan lagi "${r.name}"?`}
                          description={r.isActive ? "Tidak ada draf baru sampai diaktifkan lagi." : "Jadwal yang terlewat selama dijeda tidak disusul."}
                          confirmLabel={r.isActive ? "Jeda" : "Aktifkan"}
                          variant="secondary"
                        />
                        <ConfirmButton
                          action={deleteRecurringAction.bind(null, r.id)}
                          label="Hapus"
                          title={`Hapus "${r.name}"?`}
                          description="Transaksi yang sudah tercatat tidak ikut terhapus."
                          confirmLabel="Hapus"
                        />
                      </div>
                    </details>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </Card>

      {writable && (
        <Card className="p-4 sm:p-5">
          <h2 className="mb-3 font-semibold">Tambah</h2>
          <ActionForm action={createRecurringAction} submitLabel="Simpan" resetOnSuccess>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label className="label" htmlFor="name">Nama</label>
                <input id="name" name="name" className="input" placeholder="mis. Kos, Spotify, Cicilan motor" required maxLength={80} />
              </div>
              <div>
                <label className="label" htmlFor="amount">Nominal</label>
                <input id="amount" name="amount" className="input" inputMode="decimal" placeholder="mis. 1,5jt" required />
              </div>
              <div>
                <label className="label" htmlFor="type">Jenis</label>
                <select id="type" name="type" className="input" defaultValue="expense">
                  {Object.entries(TYPE_LABELS).map(([k, v]) => (
                    <option key={k} value={k}>{v}</option>
                  ))}
                </select>
              </div>
              <div>
                <label className="label" htmlFor="categoryId">Kategori</label>
                <select id="categoryId" name="categoryId" className="input" defaultValue="">
                  <option value="">— Tidak perlu untuk transfer/cicilan —</option>
                  <optgroup label="Pengeluaran">
                    {expenseCats.map((c) => (
                      <option key={c.id} value={c.id}>{`${c.icon ?? ""} ${c.name}`.trim()}</option>
                    ))}
                  </optgroup>
                  <optgroup label="Pemasukan">
                    {incomeCats.map((c) => (
                      <option key={c.id} value={c.id}>{`${c.icon ?? ""} ${c.name}`.trim()}</option>
                    ))}
                  </optgroup>
                </select>
              </div>
              <div>
                <label className="label" htmlFor="fromAccountId">Dari rekening</label>
                <select id="fromAccountId" name="fromAccountId" className="input" defaultValue="">
                  <option value="">— Untuk pengeluaran, transfer, bayar hutang —</option>
                  {accounts.map((a) => (
                    <option key={a.id} value={a.id}>{a.name}</option>
                  ))}
                </select>
              </div>
              <div>
                <label className="label" htmlFor="toAccountId">Ke rekening</label>
                <select id="toAccountId" name="toAccountId" className="input" defaultValue="">
                  <option value="">— Untuk pemasukan, transfer, terima piutang —</option>
                  {accounts.map((a) => (
                    <option key={a.id} value={a.id}>{a.name}</option>
                  ))}
                </select>
              </div>
              <div className="sm:col-span-2">
                <label className="label" htmlFor="debtId">Hutang/piutang (khusus cicilan)</label>
                <select id="debtId" name="debtId" className="input" defaultValue="">
                  <option value="">— Bukan cicilan —</option>
                  {debts.map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.direction === "payable" ? "Hutang ke" : "Piutang dari"} {d.counterparty} (sisa {Number(d.remainingAmount).toLocaleString("id-ID")})
                    </option>
                  ))}
                </select>
                <p className="mt-1 text-xs text-slate-500">Saat draf cicilan dikonfirmasi, sisa hutang otomatis berkurang. Aturan berhenti sendiri saat lunas.</p>
              </div>
              <div>
                <label className="label" htmlFor="frequency">Jadwal</label>
                <select id="frequency" name="frequency" className="input" defaultValue="monthly">
                  <option value="monthly">Tiap bulan</option>
                  <option value="weekly">Tiap minggu</option>
                  <option value="yearly">Tiap tahun</option>
                </select>
              </div>
              <div>
                <label className="label" htmlFor="day">Tanggal (bulanan/tahunan)</label>
                <input id="day" name="day" type="number" min={1} max={31} className="input" defaultValue={1} />
                <p className="mt-1 text-xs text-slate-500">Tanggal 29–31 di bulan yang lebih pendek jatuh di hari terakhir.</p>
              </div>
              <div>
                <label className="label" htmlFor="weekday">Hari (mingguan)</label>
                <select id="weekday" name="weekday" className="input" defaultValue="1">
                  {WEEKDAY_NAMES.map((n, i) => (
                    <option key={n} value={i + 1}>{n}</option>
                  ))}
                </select>
              </div>
              <div>
                <label className="label" htmlFor="month">Bulan (tahunan)</label>
                <select id="month" name="month" className="input" defaultValue="">
                  <option value="">—</option>
                  {MONTHS.map((n, i) => (
                    <option key={n} value={i + 1}>{n}</option>
                  ))}
                </select>
              </div>
              <div>
                <label className="label" htmlFor="startDate">Mulai</label>
                <input id="startDate" name="startDate" type="date" className="input" defaultValue={toDateInput(new Date())} />
              </div>
              <div>
                <label className="label" htmlFor="count">Berapa kali (opsional)</label>
                <input id="count" name="count" type="number" min={1} className="input" placeholder="kosong = terus" />
              </div>
            </div>
          </ActionForm>
        </Card>
      )}
    </div>
  );
}
