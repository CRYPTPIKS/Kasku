import type { Metadata } from "next";
import Link from "next/link";
import { formatDate } from "@/lib/dates";
import { requireOwnerUser } from "@/server/auth/current";
import { listAccounts } from "@/server/services/accounts";
import { batchSummary, getImportBatch, type RowStatus } from "@/server/services/bank-import";
import { listCategories } from "@/server/services/categories";
import { ActionForm } from "@/components/ui/action-form";
import { Alert, Badge, Card, PageHeader } from "@/components/ui/card";
import { ConfirmButton } from "@/components/ui/confirm-button";
import { Money } from "@/components/ui/money";
import { cancelImportAction, commitImportAction } from "../actions";

export const metadata: Metadata = { title: "Pratinjau impor" };

const STATUS: Record<RowStatus, { label: string; tone: "green" | "amber" | "slate" | "blue" }> = {
  new: { label: "Baru", tone: "green" },
  maybe: { label: "Mungkin sudah dicatat", tone: "amber" },
  duplicate: { label: "Duplikat", tone: "slate" },
  paired: { label: "Pasangan transfer", tone: "blue" },
};

export default async function ImportPreviewPage({ params }: { params: Promise<{ id: string }> }) {
  const { ctx } = await requireOwnerUser();
  const { id } = await params;
  const [batch, accounts, categories] = await Promise.all([getImportBatch(ctx, id), listAccounts(ctx), listCategories(ctx)]);
  const { files, rows } = batch.data;
  const s = batchSummary(batch.data);
  const accName = (aid: string | null) => accounts.find((a) => a.id === aid)?.name ?? "—";
  const expenseCats = categories.filter((c) => c.kind === "expense");
  const incomeCats = categories.filter((c) => c.kind === "income");
  const editable = rows.filter((r) => r.status !== "paired");

  return (
    <div className="mx-auto max-w-5xl space-y-4">
      <PageHeader
        title="Pratinjau impor"
        description={`${s.total} baris: ${s.new} baru, ${s.maybe} mungkin sudah dicatat, ${s.duplicate} duplikat, ${s.paired} digabung sebagai transfer.`}
      />
      {files.map((f, i) => (
        <Card key={i} className="p-4 text-sm">
          <p className="font-medium">
            {f.filename} → {accName(f.accountId)} <span className="text-slate-500">({f.count} baris)</span>
          </p>
          {f.opening !== null && f.closing !== null && (
            <p className="text-xs text-slate-500">
              Saldo di file: awal <Money value={f.opening} tone="plain" /> → akhir <Money value={f.closing} tone="plain" />
            </p>
          )}
          {f.warnings.map((w) => (
            <p key={w} className="mt-1 text-xs text-amber-700">⚠️ {w}</p>
          ))}
        </Card>
      ))}

      <ActionForm action={commitImportAction.bind(null, id)} submitLabel="Simpan yang dicentang" pendingLabel="Menyimpan…" className="space-y-3">
        <input type="hidden" name="rows" value={editable.map((r) => r.i).join(",")} />
        <Card>
          <ul className="divide-y divide-slate-100">
            {rows.map((r) => {
              const credit = r.direction === "credit";
              if (r.status === "paired") {
                return (
                  <li key={r.i} className="flex flex-wrap items-center justify-between gap-2 px-4 py-2 text-xs text-slate-500 sm:px-5">
                    <span>
                      <Badge tone="blue">{STATUS.paired.label}</Badge> {formatDate(new Date(r.occurredAt))} · {accName(r.accountId)} · {r.description}
                    </span>
                    <Money value={r.amount} tone="plain" />
                  </li>
                );
              }
              return (
                <li key={r.i} className={`px-4 py-3 sm:px-5 ${r.include ? "" : "bg-slate-50"}`}>
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <label className="flex min-w-0 flex-1 items-start gap-2">
                      <input type="checkbox" name={`inc_${r.i}`} defaultChecked={r.include} className="mt-1" />
                      <span className="min-w-0">
                        <span className="block text-xs text-slate-500">
                          {formatDate(new Date(r.occurredAt))} · {accName(r.accountId)} <Badge tone={STATUS[r.status].tone}>{STATUS[r.status].label}</Badge>
                        </span>
                        <input name={`desc_${r.i}`} defaultValue={r.merchant ? `${r.merchant}` : r.description} className="input mt-1 py-1 text-sm" aria-label="Keterangan" maxLength={200} />
                        <span className="mt-0.5 block truncate text-xs text-slate-400">{r.description}</span>
                        {r.note && <span className="block text-xs text-amber-700">{r.note}</span>}
                      </span>
                    </label>
                    <span className={`font-semibold ${credit ? "text-emerald-600" : ""}`}>
                      {credit ? "+" : "−"}
                      <Money value={r.amount} tone="plain" />
                    </span>
                  </div>
                  <div className="mt-2 grid grid-cols-1 gap-2 pl-6 sm:grid-cols-3">
                    <select name={`type_${r.i}`} defaultValue={r.type} className="input py-1 text-sm" aria-label="Jenis">
                      <option value={credit ? "income" : "expense"}>{credit ? "Pemasukan" : "Pengeluaran"}</option>
                      <option value="transfer">Transfer antar rekeningku</option>
                    </select>
                    <select name={`cat_${r.i}`} defaultValue={r.categoryId ?? ""} className="input py-1 text-sm" aria-label="Kategori">
                      <option value="">— Tanpa kategori —</option>
                      {(credit ? incomeCats : expenseCats).map((c) => (
                        <option key={c.id} value={c.id}>{`${c.icon ?? ""} ${c.name}`.trim()}</option>
                      ))}
                    </select>
                    <select name={`other_${r.i}`} defaultValue={r.otherAccountId ?? ""} className="input py-1 text-sm" aria-label="Rekening lawan transfer">
                      <option value="">{credit ? "Transfer dari…" : "Transfer ke…"}</option>
                      {accounts
                        .filter((a) => a.id !== r.accountId)
                        .map((a) => (
                          <option key={a.id} value={a.id}>{a.name}</option>
                        ))}
                    </select>
                  </div>
                </li>
              );
            })}
          </ul>
        </Card>
        <Alert tone="amber">Kategori hanya dipakai untuk pemasukan/pengeluaran; rekening lawan hanya untuk transfer. Kategori yang kamu pilih diingat untuk impor berikutnya.</Alert>
      </ActionForm>
      <div className="flex items-center gap-3">
        <ConfirmButton action={cancelImportAction.bind(null, id)} label="Batalkan impor" title="Batalkan impor ini?" description="Belum ada yang tersimpan; pratinjau dihapus." confirmLabel="Batalkan" />
        <Link href="/impor" className="text-sm text-slate-500 underline">Impor file lain</Link>
      </div>
    </div>
  );
}
