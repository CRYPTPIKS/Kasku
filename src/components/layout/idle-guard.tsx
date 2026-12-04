"use client";

import { useEffect } from "react";
import { SESSION_IDLE_MS, SESSION_PING_MS } from "@/lib/session-idle";

const STORAGE_KEY = "kasku:aktif-terakhir";
const ACTIVITY_EVENTS = ["pointerdown", "keydown", "scroll", "touchstart", "mousemove"] as const;

function readShared(): number {
  try {
    return Number(window.localStorage.getItem(STORAGE_KEY)) || 0;
  } catch {
    return 0;
  }
}

function writeShared(t: number) {
  try {
    window.localStorage.setItem(STORAGE_KEY, String(t));
  } catch {
    // Mode privat/penyimpanan diblokir: cukup pakai catatan di tab ini.
  }
}

/**
 * Penjaga sesi nganggur di browser. Aktivitas (klik, ketik, gulir) dilaporkan ke server
 * paling sering tiap 1 menit supaya sesi diperpanjang walau halaman nggak pindah. Kalau
 * 30 menit nggak ada aktivitas (di tab mana pun), langsung pindah ke halaman Masuk.
 * Penentu tetap server (sesi di database), ini cuma biar layar nggak menampilkan data lama.
 */
export function IdleGuard() {
  useEffect(() => {
    let lastActivity = Date.now();
    let lastPing = Date.now();
    let done = false;
    writeShared(lastActivity);

    const expire = () => {
      if (done) return;
      done = true;
      // Muat ulang penuh (bukan router.push) supaya data halaman lama ikut dibuang dari memori.
      // eslint-disable-next-line @next/next/no-location-assign-relative-destination
      window.location.assign("/login?habis=1");
    };

    const ping = () => {
      lastPing = Date.now();
      fetch("/api/sesi", { method: "POST", credentials: "same-origin", cache: "no-store" })
        .then((r) => {
          if (r.status === 401) expire();
        })
        .catch(() => undefined);
    };

    const onActivity = () => {
      const now = Date.now();
      if (now - lastActivity < 5000) return; // cukup dicatat tiap 5 detik
      lastActivity = now;
      writeShared(now);
      if (now - lastPing >= SESSION_PING_MS) ping();
    };

    const check = () => {
      const last = Math.max(lastActivity, readShared());
      if (Date.now() - last > SESSION_IDLE_MS) expire();
    };

    const onVisible = () => {
      if (document.visibilityState === "visible") check();
    };

    for (const e of ACTIVITY_EVENTS) window.addEventListener(e, onActivity, { passive: true });
    document.addEventListener("visibilitychange", onVisible);
    const timer = window.setInterval(check, 30 * 1000);
    return () => {
      for (const e of ACTIVITY_EVENTS) window.removeEventListener(e, onActivity);
      document.removeEventListener("visibilitychange", onVisible);
      window.clearInterval(timer);
    };
  }, []);
  return null;
}
