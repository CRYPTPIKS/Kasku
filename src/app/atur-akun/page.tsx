import type { Metadata } from "next";
import Link from "next/link";
import { checkSetupToken } from "@/server/services/family";
import { SetupForm } from "./setup-form";
import { CreditFooter } from "@/components/layout/credit-footer";

export const metadata: Metadata = { title: "Atur akun" };
export const dynamic = "force-dynamic";

/** Halaman publik: anggota keluarga baru mengatur email & kata sandi dari tautan bot. */
export default async function SetupAccountPage({ searchParams }: { searchParams: Promise<{ token?: string }> }) {
  const { token = "" } = await searchParams;
  const info = await checkSetupToken(token);
  return (
    <main className="flex min-h-dvh items-center justify-center px-4 py-10">
      <div className="w-full max-w-sm">
        <div className="mb-6 text-center">
          <div className="mx-auto mb-3 flex h-12 w-12 items-center justify-center rounded-2xl bg-brand-600 text-lg font-bold text-white">Rp</div>
          <h1 className="text-2xl font-bold">Atur login dashboard</h1>
          {info && <p className="text-sm text-slate-500">Halo, {info.name}! Pilih email & kata sandi untuk masuk ke dashboard Kasku.</p>}
        </div>
        <div className="card p-6">
          {info ? (
            <SetupForm token={token} email={info.email} />
          ) : (
            <p className="text-sm text-slate-600">
              Tautan ini sudah kedaluwarsa atau sudah dipakai. Kirim <code>/akun</code> ke bot Kasku untuk minta tautan baru, atau{" "}
              <Link href="/login" className="font-medium text-brand-700">
                masuk
              </Link>{" "}
              kalau sudah pernah atur.
            </p>
          )}
        </div>
        <CreditFooter className="mt-8" />
      </div>
    </main>
  );
}
