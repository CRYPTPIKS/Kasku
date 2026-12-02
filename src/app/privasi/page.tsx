import type { Metadata } from "next";
import Link from "next/link";
import { privacySections } from "@/lib/privacy";

export const metadata: Metadata = { title: "Privasi" };
export const dynamic = "force-dynamic";

/** Halaman publik: catatan privasi untuk peserta versi publik/uji coba. */
export default function PrivacyPage() {
  const sections = privacySections(process.env.KASKU_ADMIN_CONTACT);
  return (
    <main className="mx-auto max-w-2xl px-4 py-10">
      <div className="mb-6 flex items-center gap-3">
        <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-brand-600 text-sm font-bold text-white">Rp</span>
        <div>
          <h1 className="text-2xl font-bold">Privasi di Kasku</h1>
          <p className="text-sm text-slate-500">Singkatnya: datamu cuma buat keluargamu.</p>
        </div>
      </div>
      <div className="space-y-4">
        {sections.map((s) => (
          <section key={s.title} className="card p-5">
            <h2 className="mb-2 font-semibold">{s.title}</h2>
            <ul className="list-disc space-y-1.5 pl-5 text-sm text-slate-700">
              {s.points.map((p) => (
                <li key={p}>{p}</li>
              ))}
            </ul>
          </section>
        ))}
      </div>
      <p className="mt-6 text-center text-sm">
        <Link href="/" className="font-medium text-brand-700">
          Kembali ke Kasku
        </Link>
      </p>
    </main>
  );
}
