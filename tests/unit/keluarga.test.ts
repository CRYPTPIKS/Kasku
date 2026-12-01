import { describe, expect, it } from "vitest";
import { parseWalletText, pickWallet } from "@/lib/parsing/wallet-text";
import { accountVisibleWhere, canSeeAccount, categoryVisibleWhere, isOwner, transactionVisibleWhere } from "@/server/access";
import type { ServiceContext } from "@/server/context";

const rafa: ServiceContext = { householdId: "h", userId: "rafa", role: "owner", source: "web" };
const istri: ServiceContext = { householdId: "h", userId: "istri", role: "member", source: "telegram" };
const sistem: ServiceContext = { householdId: "h", userId: null, role: "owner", source: "system" };

describe("parseWalletText: transfer gajian dipecah", () => {
  it("transfer istri 5jt, dapur 4jt jajan 1jt", () => {
    expect(parseWalletText("transfer istri 5jt, dapur 4jt jajan 1jt")).toEqual({
      kind: "split",
      total: 5_000_000,
      parts: [
        { target: "dapur", amount: 4_000_000 },
        { target: "pribadi", amount: 1_000_000 },
      ],
      fromHint: null,
      defaultedToDapur: false,
    });
  });

  it("tanpa total, dengan rekening sumber", () => {
    const r = parseWalletText("tf istri dapur 3jt pribadi 500rb dari bca");
    expect(r).toMatchObject({ kind: "split", total: 3_500_000, fromHint: "bca" });
  });

  it("nominal sebelum kata kunci: 4jt dapur, 1jt jajan", () => {
    const r = parseWalletText("kirim ke istri 4jt dapur, 1jt jajan");
    expect(r).toMatchObject({ kind: "split", parts: [{ target: "dapur", amount: 4_000_000 }, { target: "pribadi", amount: 1_000_000 }] });
  });

  it("sisanya jajan", () => {
    const r = parseWalletText("transfer istri 5jt, dapur 4jt, sisanya jajan");
    expect(r).toMatchObject({ kind: "split", total: 5_000_000, parts: [{ target: "dapur", amount: 4_000_000 }, { target: "pribadi", amount: 1_000_000 }] });
  });

  it("cuma total → semua ke Dapur (ditandai)", () => {
    expect(parseWalletText("transfer istri 2jt")).toMatchObject({ kind: "split", parts: [{ target: "dapur", amount: 2_000_000 }], defaultedToDapur: true });
  });

  it("pecahan tidak pas → pesan error", () => {
    const r = parseWalletText("transfer istri 5jt, dapur 3jt jajan 1jt");
    expect(r?.kind).toBe("error");
  });

  it("setor dapur dari dompet pribadi", () => {
    expect(parseWalletText("setor dapur 500rb")).toEqual({ kind: "deposit", amount: 500_000, fromHint: null });
    expect(parseWalletText("setor ke dapur 250rb dari gopay")).toEqual({ kind: "deposit", amount: 250_000, fromHint: "gopay" });
  });

  it("pesan biasa bukan perintah dompet", () => {
    expect(parseWalletText("transfer 500rb dari BCA ke GoPay")).toBeNull();
    expect(parseWalletText("belanja dapur 200rb")).toBeNull();
    expect(parseWalletText("jajan bakso 20rb")).toBeNull();
  });
});

describe("pickWallet: pengeluaran anggota", () => {
  it("ikut kategori", () => {
    expect(pickWallet("sayur 25rb", true)).toBe("dapur");
    expect(pickWallet("skincare 120rb", false)).toBe("pribadi");
    expect(pickWallet("sesuatu 10rb", null)).toBe("pribadi");
  });
  it("kata dapur/pribadi menang", () => {
    expect(pickWallet("skincare 120rb dapur", false)).toBe("dapur");
    expect(pickWallet("sayur 25rb pribadi", true)).toBe("pribadi");
    // "jajan" bukan penanda dompet (itu jenis pengeluaran).
    expect(pickWallet("jajan bakso 20rb", true)).toBe("dapur");
  });
});

describe("aturan privasi", () => {
  const rekRafa = { shared: false, ownerUserId: "rafa" };
  const rekLama = { shared: false, ownerUserId: null };
  const dapur = { shared: true, ownerUserId: null };
  const pribadiIstri = { shared: false, ownerUserId: "istri" };

  it("istri lihat Dapur & dompetnya, tidak rekening Rafa", () => {
    expect(canSeeAccount(istri, dapur)).toBe(true);
    expect(canSeeAccount(istri, pribadiIstri)).toBe(true);
    expect(canSeeAccount(istri, rekRafa)).toBe(false);
    expect(canSeeAccount(istri, rekLama)).toBe(false);
  });

  it("Rafa tidak lihat dompet pribadi istri", () => {
    expect(canSeeAccount(rafa, rekRafa)).toBe(true);
    expect(canSeeAccount(rafa, rekLama)).toBe(true);
    expect(canSeeAccount(rafa, dapur)).toBe(true);
    expect(canSeeAccount(rafa, pribadiIstri)).toBe(false);
  });

  it("konteks sistem tanpa batas; fitur pemilik", () => {
    expect(canSeeAccount(sistem, pribadiIstri)).toBe(true);
    expect(accountVisibleWhere(sistem)).toEqual({});
    expect(transactionVisibleWhere(sistem)).toEqual({});
    expect(isOwner(rafa)).toBe(true);
    expect(isOwner(istri)).toBe(false);
    expect(categoryVisibleWhere(rafa)).toEqual({});
    expect(categoryVisibleWhere(istri)).toMatchObject({ ownerOnly: false, businessId: null });
  });
});
