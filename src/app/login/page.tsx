import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getCurrentSession } from "@/server/auth/current";
import { LoginForm } from "./login-form";
import { SignupForm } from "./signup-form";
import { CreditFooter } from "@/components/layout/credit-footer";

export const metadata: Metadata = { title: "Masuk" };

export default async function LoginPage({ searchParams }: { searchParams: Promise<{ setup?: string; kode?: string; habis?: string }> }) {
  const { setup, kode, habis } = await searchParams;
  // Tautan dari admin boleh membawa kode: /login?kode=KSD-XXXXXX (form daftar langsung terbuka).
  const initialCode = /^KSD-?[A-Z0-9]{6}$/i.test(kode ?? "") ? kode!.toUpperCase() : "";
  if (await getCurrentSession()) redirect("/");
  return (
    <main className="flex min-h-dvh items-center justify-center px-4 py-10">
      <div className="w-full max-w-sm">
        <div className="mb-6 text-center">
          <div className="mx-auto mb-3 flex h-12 w-12 items-center justify-center rounded-2xl bg-brand-600 text-lg font-bold text-white">Rp</div>
          <h1 className="text-2xl font-bold">Kasku</h1>
          <p className="text-sm text-slate-500">Masuk untuk melihat keuanganmu</p>
        </div>
        {habis && !setup && (
          <p className="mb-4 rounded-lg bg-amber-50 p-3 text-sm text-amber-800">Sesi kamu sudah habis (30 menit nggak ada aktivitas). Masuk lagi ya.</p>
        )}
        {setup && <p className="mb-4 rounded-lg bg-green-50 p-3 text-sm text-green-800">Akun siap. Silakan masuk dengan email & kata sandi barumu.</p>}
        <div className="card p-6">
          <LoginForm />
        </div>
        <details className="card mt-4 p-6" open={Boolean(initialCode)}>
          <summary className="cursor-pointer select-none text-sm font-medium">Punya kode daftar (KSD-)? Daftar keluarga baru</summary>
          <div className="mt-4">
            <SignupForm initialCode={initialCode} />
          </div>
        </details>
        <CreditFooter className="mt-8" />
      </div>
    </main>
  );
}
