"use client";

import { useActionState } from "react";
import { saveCategoryAction } from "@/app/(app)/kategori/actions";
import { Alert } from "../ui/card";
import { Button } from "../ui/button";

export interface CategoryFormValues {
  id?: string;
  name: string;
  kind: "income" | "expense";
  parentId: string;
  icon: string;
  color: string;
  keywords: string;
  businessId?: string;
  dapur?: boolean;
  ownerOnly?: boolean;
}

export function CategoryForm({
  initial,
  parents,
  businesses = [],
}: {
  initial: CategoryFormValues;
  parents: { id: string; name: string; kind: "income" | "expense" }[];
  businesses?: { id: string; name: string; icon: string | null }[];
}) {
  const [state, action, pending] = useActionState(saveCategoryAction, {});
  const v = state.values;
  const fe = state.fieldErrors ?? {};
  return (
    <form action={action} className="space-y-4">
      {initial.id && <input type="hidden" name="id" value={initial.id} />}
      {state.error && <Alert>{state.error}</Alert>}
      <div className="grid grid-cols-[4.5rem_1fr] gap-3">
        <div>
          <label className="label" htmlFor="icon">
            Ikon
          </label>
          <input id="icon" name="icon" className="input text-center" maxLength={8} placeholder="🍜" defaultValue={v?.icon ?? initial.icon} />
        </div>
        <div>
          <label className="label" htmlFor="name">
            Nama kategori
          </label>
          <input id="name" name="name" className="input" required maxLength={60} defaultValue={v?.name ?? initial.name} />
          {fe.name && <p className="mt-1 text-sm text-red-600">{fe.name}</p>}
        </div>
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <div>
          <label className="label" htmlFor="kind">
            Jenis
          </label>
          <select id="kind" name="kind" className="input" defaultValue={v?.kind ?? initial.kind}>
            <option value="expense">Pengeluaran</option>
            <option value="income">Pemasukan</option>
          </select>
        </div>
        <div>
          <label className="label" htmlFor="parentId">
            Induk (opsional)
          </label>
          <select id="parentId" name="parentId" className="input" defaultValue={v?.parentId ?? initial.parentId}>
            <option value="">— Tidak ada —</option>
            {parents
              .filter((p) => p.id !== initial.id)
              .map((p) => (
                <option key={p.id} value={p.id}>
                  {p.kind === "income" ? "↑ " : "↓ "}
                  {p.name}
                </option>
              ))}
          </select>
        </div>
      </div>
      <div>
        <label className="label" htmlFor="keywords">
          Kata kunci (untuk saran otomatis)
        </label>
        <input id="keywords" name="keywords" className="input" placeholder="mis. kopi, starbucks" defaultValue={v?.keywords ?? initial.keywords} />
        <p className="mt-1 text-xs text-slate-500">Jika keterangan atau nama toko mengandung kata ini, kategori ini akan disarankan.</p>
      </div>
      <div>
        <label className="label" htmlFor="color">
          Warna
        </label>
        <input id="color" name="color" type="color" className="h-10 w-16 rounded border border-slate-300" defaultValue={v?.color ?? (initial.color || "#10b981")} />
      </div>
      {businesses.length > 0 && (
        <div>
          <label className="label" htmlFor="businessId">
            Milik usaha
          </label>
          <select id="businessId" name="businessId" className="input" defaultValue={v?.businessId ?? initial.businessId ?? ""}>
            <option value="">— Pribadi —</option>
            {businesses.map((b) => (
              <option key={b.id} value={b.id}>
                {b.icon ? `${b.icon} ` : ""}
                {b.name}
              </option>
            ))}
          </select>
          <p className="mt-1 text-xs text-slate-500">Pemasukan & pengeluaran kategori usaha dihitung di halaman Usaha; laporan pribadi hanya menampilkan laba bersihnya. Subkategori ikut induknya.</p>
        </div>
      )}
      <div className="space-y-2 rounded-lg border border-slate-200 p-3">
        <label className="flex items-start gap-2 text-sm">
          <input type="checkbox" name="dapur" className="mt-0.5" defaultChecked={initial.dapur ?? false} />
          <span>
            <b>Dapur</b>: pengeluaran di kategori ini otomatis ditandai belanja Dapur (bersama), siapa pun yang bayar. Uangnya tetap dari
            rekening yang dipakai; totalnya kelihatan berdua dan masuk anggaran Dapur.
          </span>
        </label>
        <label className="flex items-start gap-2 text-sm">
          <input type="checkbox" name="ownerOnly" className="mt-0.5" defaultChecked={initial.ownerOnly ?? false} />
          <span>
            <b>Pribadi</b>: kategori ini cuma kelihatan buat pemilik, tidak buat anggota lain.
          </span>
        </label>
      </div>
      <Button type="submit" disabled={pending}>
        {pending ? "Menyimpan…" : "Simpan kategori"}
      </Button>
    </form>
  );
}
