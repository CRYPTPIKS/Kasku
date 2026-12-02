/** Aturan tema dashboard (mode malam) — fungsi murni, tanpa I/O. */

export const THEME_PREFERENCES = ["system", "light", "dark"] as const;
export type ThemePreference = (typeof THEME_PREFERENCES)[number];

export const THEME_LABELS: Record<ThemePreference, string> = {
  system: "Ikut sistem",
  light: "Terang",
  dark: "Gelap",
};

/** Nilai asing/kosong dianggap "ikut sistem". */
export function parseThemePreference(value: unknown): ThemePreference {
  return typeof value === "string" && (THEME_PREFERENCES as readonly string[]).includes(value) ? (value as ThemePreference) : "system";
}

/** Tema yang benar-benar tampil, dengan memperhitungkan setting gelap sistem. */
export function resolveTheme(pref: ThemePreference, systemDark: boolean): "light" | "dark" {
  if (pref === "system") return systemDark ? "dark" : "light";
  return pref;
}

/** Tombol 🌙/☀: selalu pindah ke kebalikan dari tema yang sedang tampil. */
export function toggledTheme(pref: ThemePreference, systemDark: boolean): "light" | "dark" {
  return resolveTheme(pref, systemDark) === "dark" ? "light" : "dark";
}
