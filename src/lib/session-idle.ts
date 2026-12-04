/**
 * Batas sesi web nganggur (idle timeout). Berlaku untuk SEMUA akun dashboard; bot Telegram
 * tidak pakai sesi web jadi tidak terpengaruh. Murni tanpa I/O supaya bisa dipakai server
 * (validasi sesi) dan browser (penjaga idle yang mengarahkan ke halaman Masuk).
 */

/** Sesi habis kalau tidak ada aktivitas selama ini. */
export const SESSION_IDLE_MINUTES = 30;
export const SESSION_IDLE_MS = SESSION_IDLE_MINUTES * 60 * 1000;

/** `lastSeenAt` di database diperbarui paling sering tiap 1 menit (hemat tulis ke DB). */
export const SESSION_TOUCH_MS = 60 * 1000;

/** Browser lapor "masih aktif" ke server paling sering tiap 1 menit, cuma kalau ada aktivitas. */
export const SESSION_PING_MS = 60 * 1000;

/** Sesi sudah nganggur melewati batas? */
export function isSessionIdle(lastSeenAt: Date, now = new Date()): boolean {
  return now.getTime() - lastSeenAt.getTime() > SESSION_IDLE_MS;
}

/** Waktu paling awal `lastSeenAt` yang masih dihitung aktif (buat filter query). */
export function idleCutoff(now = new Date()): Date {
  return new Date(now.getTime() - SESSION_IDLE_MS);
}

/** Perlu tulis ulang `lastSeenAt`? (dibatasi tiap SESSION_TOUCH_MS) */
export function shouldTouchSession(lastSeenAt: Date, now = new Date()): boolean {
  return now.getTime() - lastSeenAt.getTime() >= SESSION_TOUCH_MS;
}
