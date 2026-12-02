"use client";

import { useTransition } from "react";
import { setThemeAction } from "@/app/(app)/pengaturan/actions";
import { THEME_LABELS, THEME_PREFERENCES, parseThemePreference, toggledTheme, type ThemePreference } from "@/lib/theme";

function systemDark() {
  return typeof window !== "undefined" && window.matchMedia("(prefers-color-scheme: dark)").matches;
}

/** Ganti tema langsung di halaman (tanpa nunggu server), lalu simpan ke akun. */
function applyTheme(pref: ThemePreference) {
  document.documentElement.dataset.theme = pref;
}

function currentPref(): ThemePreference {
  return parseThemePreference(document.documentElement.dataset.theme);
}

/** Tombol 🌙/☀: 🌙 tampil saat terang (klik → gelap), ☀ saat gelap (klik → terang). */
export function ThemeToggle({ className = "" }: { className?: string }) {
  const [, startTransition] = useTransition();
  function onClick() {
    const next = toggledTheme(currentPref(), systemDark());
    applyTheme(next);
    startTransition(async () => {
      await setThemeAction(next);
    });
  }
  return (
    <button
      type="button"
      onClick={onClick}
      className={`flex h-9 w-9 items-center justify-center rounded-lg text-lg hover:bg-slate-100 ${className}`}
      aria-label="Ganti mode terang/gelap"
      title="Ganti mode terang/gelap"
    >
      <span className="theme-icon-light" aria-hidden>
        🌙
      </span>
      <span className="theme-icon-dark" aria-hidden>
        ☀️
      </span>
    </button>
  );
}

/** Pilihan lengkap di Pengaturan, termasuk "Ikut sistem". */
export function ThemePicker({ initial }: { initial: ThemePreference }) {
  const [pending, startTransition] = useTransition();
  return (
    <fieldset className="flex flex-wrap gap-2" disabled={pending}>
      <legend className="sr-only">Tema tampilan</legend>
      {THEME_PREFERENCES.map((pref) => (
        <label key={pref} className="flex cursor-pointer items-center gap-2 rounded-lg border border-slate-300 px-3 py-2 text-sm has-checked:border-brand-500 has-checked:bg-brand-50 has-checked:text-brand-700 dark:has-checked:text-emerald-300">
          <input
            type="radio"
            name="theme"
            value={pref}
            defaultChecked={pref === initial}
            className="accent-brand-600"
            onChange={() => {
              applyTheme(pref);
              startTransition(async () => {
                await setThemeAction(pref);
              });
            }}
          />
          {pref === "system" ? "🖥️" : pref === "light" ? "☀️" : "🌙"} {THEME_LABELS[pref]}
        </label>
      ))}
    </fieldset>
  );
}
