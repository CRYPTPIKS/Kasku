import { describe, expect, it } from "vitest";
import { buildSharingView, canReadAccount, canSeeAccount, NO_SHARING, transparentAccountWhere } from "@/server/access";
import type { ServiceContext } from "@/server/context";
import { describeUserAgent } from "@/lib/user-agent";

const rafa: ServiceContext = { householdId: "h1", userId: "rafa", role: "owner", source: "web" };
const istri: ServiceContext = { householdId: "h1", userId: "istri", role: "member", source: "web" };

describe("mode privasi anggota (aturan murni)", () => {
  it("bawaan tertutup: rekening pribadi pasangan tidak terbaca", () => {
    const view = buildSharingView(rafa, [
      { userId: "rafa", role: "owner", visibility: "private" },
      { userId: "istri", role: "member", visibility: "private" },
    ]);
    expect(canReadAccount(rafa, view, { shared: false, ownerUserId: "istri" })).toBe(false);
    expect(canReadAccount(rafa, NO_SHARING, { shared: false, ownerUserId: "istri" })).toBe(false);
  });

  it("istri bersama → Rafa bisa baca (bukan pakai) rekening istri; rekening usaha tetap tertutup", () => {
    const view = buildSharingView(rafa, [
      { userId: "rafa", role: "owner", visibility: "private" },
      { userId: "istri", role: "member", visibility: "transparent" },
    ]);
    const pribadiIstri = { shared: false, ownerUserId: "istri", businessId: null };
    expect(canReadAccount(rafa, view, pribadiIstri)).toBe(true);
    expect(canSeeAccount(rafa, pribadiIstri)).toBe(false); // tetap tidak bisa dipakai/diubah
    expect(canReadAccount(rafa, view, { shared: false, ownerUserId: "istri", businessId: "usaha" })).toBe(false);
  });

  it("mode orang lain tidak membuka dompet sendiri ke diri sendiri: Rafa bersama tidak bikin istri lihat apa-apa kecuali punya Rafa", () => {
    const members = [
      { userId: "rafa", role: "owner" as const, visibility: "transparent" as const },
      { userId: "istri", role: "member" as const, visibility: "private" as const },
    ];
    const forIstri = buildSharingView(istri, members);
    expect(canReadAccount(istri, forIstri, { shared: false, ownerUserId: "rafa" })).toBe(true);
    // Rekening lama tanpa pemilik = milik pemilik household, ikut mode pemilik.
    expect(forIstri.legacyOwnerTransparent).toBe(true);
    const forRafa = buildSharingView(rafa, members);
    expect(canReadAccount(rafa, forRafa, { shared: false, ownerUserId: "istri" })).toBe(false);
  });

  it("rekening lama tanpa pemilik cuma terbuka kalau SEMUA pemilik/admin bersama", () => {
    const view = buildSharingView(istri, [
      { userId: "rafa", role: "owner", visibility: "transparent" },
      { userId: "admin2", role: "admin", visibility: "private" },
      { userId: "istri", role: "member", visibility: "private" },
    ]);
    expect(view.legacyOwnerTransparent).toBe(false);
    expect(canReadAccount(istri, view, { shared: false, ownerUserId: null })).toBe(false);
  });

  it("filter query selalu membuang rekening usaha & dompet bersama", () => {
    const w = transparentAccountWhere(rafa);
    expect(w).toMatchObject({ businessId: null, shared: false });
  });
});

describe("nama perangkat dari user-agent", () => {
  it.each([
    ["Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1", "Safari di iPhone"],
    ["Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36", "Chrome di Mac"],
    ["Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0", "Edge di Windows"],
    ["Mozilla/5.0 (Linux; Android 14; SM-A546E) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/26.0 Chrome/122.0.0.0 Mobile Safari/537.36", "Samsung Internet di Android"],
    ["Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36", "Chrome di Android"],
    ["Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/131.0 Mobile/15E148 Safari/604.1", "Chrome di iPhone"],
    ["Mozilla/5.0 (X11; Ubuntu; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0", "Firefox di Linux"],
    ["Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15", "Safari di Mac"],
  ])("%s", (ua, expected) => {
    expect(describeUserAgent(ua)).toBe(expected);
  });

  it("kosong atau aneh tetap ramah", () => {
    expect(describeUserAgent(null)).toBe("Perangkat tidak dikenal");
    expect(describeUserAgent("curl/8.5.0")).toBe("Perangkat tidak dikenal");
  });
});
