import { describe, expect, it } from "vitest";
import { clearFailures, isRateLimited, recordFailure } from "@/server/auth/rate-limit";
import { normalizeLoginEmail } from "@/server/services/family";
import { SIGNUP_CODE_RE } from "@/server/services/signup";
import { LINK_CODE_RE, normalizeLinkCode } from "@/server/services/telegram-link";

describe("kode sambung Telegram (KST-)", () => {
  it("dikenali polos, pakai /start, atau /sambung", () => {
    expect(LINK_CODE_RE.exec("KST-AB23CD")?.[1]).toBe("KST-AB23CD");
    expect(LINK_CODE_RE.exec("/start KST-AB23CD")?.[1]).toBe("KST-AB23CD");
    expect(LINK_CODE_RE.exec("/sambung kstab23cd")?.[1]).toBe("kstab23cd");
    expect(LINK_CODE_RE.exec("makan KST-AB23CD")).toBeNull();
    // Tidak tertukar dengan kode daftar.
    expect(SIGNUP_CODE_RE.exec("KST-AB23CD")).toBeNull();
    expect(LINK_CODE_RE.exec("KSD-AB23CD")).toBeNull();
  });
  it("dinormalisasi ke huruf besar dengan tanda hubung", () => {
    expect(normalizeLinkCode(" kstab23cd ")).toBe("KST-AB23CD");
    expect(normalizeLinkCode("KST-ab23cd")).toBe("KST-AB23CD");
  });
});

describe("email login dashboard", () => {
  it("dirapikan & divalidasi; email sementara bot ditolak", () => {
    expect(normalizeLoginEmail("  Budi@Contoh.ID ")).toBe("budi@contoh.id");
    expect(() => normalizeLoginEmail("budi")).toThrow("Email belum valid");
    expect(() => normalizeLoginEmail("tg-123@anggota.kasku")).toThrow("Email belum valid");
  });
});

describe("rate limit dengan batas per kunci", () => {
  it("batas bawaan 5, bisa dinaikkan", () => {
    const key = `unit-${Math.random()}`;
    for (let i = 0; i < 5; i++) recordFailure(key);
    expect(isRateLimited(key)).toBe(true);
    expect(isRateLimited(key, 30)).toBe(false);
    clearFailures(key);
    expect(isRateLimited(key)).toBe(false);
  });
});
