import type { Metadata } from "next";
import { requireOwnerUser } from "@/server/auth/current";
import { canWrite } from "@/server/context";
import { listAccounts } from "@/server/services/accounts";
import { ActionForm } from "@/components/ui/action-form";
import { Alert, Card, PageHeader } from "@/components/ui/card";
import { uploadStatementsAction } from "./actions";

export const metadata: Metadata = { title: "Impor mutasi" };

export default async function ImportPage() {
  const { ctx } = await requireOwnerUser();
  const accounts = (await listAccounts(ctx)).filter((a) => a.kind === "bank" || a.kind === "ewallet");
  const slot = (n: number) => (
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
      <div>
        <label className="label" htmlFor={`file${n}`}>File {n}{n === 2 ? " (opsional)" : ""}</label>
        <input id={`file${n}`} name={`file${n}`} type="file" accept=".pdf,.csv,application/pdf,text/csv" className="input" required={n === 1} />
      </div>
      <div>
        <label className="label" htmlFor={`account${n}`}>Rekening</label>
        <select id={`account${n}`} name={`account${n}`} className="input" defaultValue="">
          <option value="">Tebak otomatis (dari nomor rekening / nama bank)</option>
          {accounts.map((a) => (
            <option key={a.id} value={a.id}>{a.name}</option>
          ))}
        </select>
      </div>
    </div>
  );
  return (
    <div className="mx-auto max-w-3xl space-y-4">
      <PageHeader title="Impor mutasi" description="Masukkan mutasi rekening dari file bank. Kamu cek dulu di pratinjau sebelum disimpan." />
      {!canWrite(ctx) ? (
        <Alert tone="amber">Akunmu hanya bisa melihat.</Alert>
      ) : (
        <Card className="p-4 sm:p-5">
          <ActionForm action={uploadStatementsAction} submitLabel="Baca file" pendingLabel="Membaca…" className="space-y-4">
            {slot(1)}
            {slot(2)}
            <ul className="list-disc space-y-1 pl-5 text-xs text-slate-500">
              <li>Didukung: e-statement <b>PDF BCA</b> (dari myBCA/KlikBCA, bukan hasil scan) dan <b>CSV mutasi BRI</b> (internet banking/BRImo).</li>
              <li>Upload BCA dan BRI sekaligus supaya transfer antar rekeningmu digabung jadi satu transaksi transfer.</li>
              <li>File yang sama diimpor dua kali otomatis dilewati. Transaksi yang mirip dengan catatanmu (nominal sama, tanggal ±1 hari) tidak dicentang.</li>
              <li>Bisa juga: kirim file ke bot Telegram, nanti dapat link pratinjaunya.</li>
            </ul>
          </ActionForm>
        </Card>
      )}
    </div>
  );
}
