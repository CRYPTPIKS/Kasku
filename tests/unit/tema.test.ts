import { describe, expect, it } from "vitest";
import { parseThemePreference, resolveTheme, toggledTheme } from "@/lib/theme";

describe("tema / mode malam", () => {
  it("nilai asing dianggap ikut sistem", () => {
    expect(parseThemePreference("dark")).toBe("dark");
    expect(parseThemePreference("light")).toBe("light");
    expect(parseThemePreference("gelap")).toBe("system");
    expect(parseThemePreference(undefined)).toBe("system");
    expect(parseThemePreference(null)).toBe("system");
  });

  it("ikut sistem mengikuti setting gelap perangkat", () => {
    expect(resolveTheme("system", true)).toBe("dark");
    expect(resolveTheme("system", false)).toBe("light");
    expect(resolveTheme("light", true)).toBe("light");
    expect(resolveTheme("dark", false)).toBe("dark");
  });

  it("tombol 🌙/☀ pindah ke kebalikan tema yang sedang tampil", () => {
    expect(toggledTheme("system", true)).toBe("light");
    expect(toggledTheme("system", false)).toBe("dark");
    expect(toggledTheme("dark", true)).toBe("light");
    expect(toggledTheme("light", true)).toBe("dark");
  });
});
