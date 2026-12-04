import type { Metadata } from "next";
import Link from "next/link";
import { APP_NAME, copyrightLine, versionLabel } from "@/lib/app-info";
import { requireUser } from "@/server/auth/current";
import { Card, CardHeader, PageHeader } from "@/components/ui/card";
import { SESSION_IDLE_MINUTES } from "@/lib/session-idle";

export const metadata: Metadata = { title: "Tentang" };

/** Halaman Tentang: nama aplikasi, versi, dan hak cipta. */
export default async function AboutPage() {
  await requireUser();
  return (
    <div className="mx-auto max-w-3xl space-y-5">
      <PageHeader title="Tentang" />
      <Card>
        <div className="flex items-center gap-4 p-5">
          <span className="flex h-14 w-14 shrink-0 items-center justify-center rounded-2xl bg-brand-600 text-xl font-bold text-white">Rp</span>
          <div>
            <h2 className="text-xl font-bold">{APP_NAME}</h2>
            <p className="text-sm text-slate-500">Pencatat keuangan keluarga: dashboard web + bot Telegram</p>
          </div>
        </div>
      </Card>
      <Card>
        <CardHeader title="Info aplikasi" />
        <dl className="grid gap-3 p-4 text-sm sm:grid-cols-2 sm:p-5">
          <div>
            <dt className="text-slate-500">Aplikasi</dt>
            <dd className="font-medium">{APP_NAME}</dd>
          </div>
          <div>
            <dt className="text-slate-500">Versi</dt>
            <dd className="font-medium">{versionLabel()}</dd>
          </div>
          <div>
            <dt className="text-slate-500">Hak cipta</dt>
            <dd className="font-medium">{copyrightLine()}</dd>
          </div>
          <div>
            <dt className="text-slate-500">Keamanan sesi</dt>
            <dd className="font-medium">Otomatis keluar setelah {SESSION_IDLE_MINUTES} menit nggak aktif</dd>
          </div>
        </dl>
        <p className="border-t border-slate-100 px-4 py-3 text-sm sm:px-5">
          <Link href="/privasi" className="font-medium text-brand-700">
            Catatan privasi →
          </Link>
        </p>
      </Card>
    </div>
  );
}
