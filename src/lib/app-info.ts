/**
 * Identitas aplikasi: SATU-SATUNYA sumber nama versi & credit. Dipakai footer, halaman
 * Tentang, bot /start, dan dicek tes supaya sama dengan `version` di package.json.
 */
import { jakartaParts } from "./dates";

export const APP_NAME = "Kasku";
/** Nama versi: nomor saja (v1.1, v1.2, ...). Naikkan di sini kalau rilis baru. */
export const APP_VERSION = "1.1";
export const COPYRIGHT_HOLDER = "CRYPT";

/** "v1.1" */
export function versionLabel(version = APP_VERSION): string {
  return `v${version}`;
}

/** Tahun berjalan (WIB), otomatis ganti tiap tahun baru. */
export function copyrightYear(now = new Date()): number {
  return jakartaParts(now).year;
}

/** "© 2026 CRYPT. Hak cipta dilindungi." */
export function copyrightLine(now = new Date()): string {
  return `© ${copyrightYear(now)} ${COPYRIGHT_HOLDER}. Hak cipta dilindungi.`;
}

/** Versi ringkas, mis. untuk bot: "© 2026 CRYPT · Kasku v1.1" */
export function creditShort(now = new Date()): string {
  return `© ${copyrightYear(now)} ${COPYRIGHT_HOLDER} · ${APP_NAME} ${versionLabel()}`;
}
