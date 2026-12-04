import { APP_NAME, copyrightLine, versionLabel } from "@/lib/app-info";

/** Credit di bawah halaman (Masuk/Daftar & dashboard). Tahun otomatis ikut tahun berjalan (WIB). */
export function CreditFooter({ className = "" }: { className?: string }) {
  return (
    <footer className={`text-center text-xs text-slate-400 ${className}`}>
      <p>
        {copyrightLine()} · {APP_NAME} {versionLabel()}
      </p>
    </footer>
  );
}
