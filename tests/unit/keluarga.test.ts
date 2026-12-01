import { describe, expect, it } from "vitest";
import { parseWalletText, dapurMention } from "@/lib/parsing/wallet-text";
import { dapurAlertThreshold, dapurBudgetStatus } from "@/lib/dapur";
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

describe("dapurMention: tanda Dapur manual di teks", () => {
  it("tidak disebut → ikut kategori (null)", () => {
    expect(dapurMention("sayur 25rb")).toBeNull();
    // "jajan" bukan penanda (itu jenis pengeluaran).
    expect(dapurMention("jajan bakso 20rb")).toBeNull();
  });
  it("kata dapur/pribadi menang", () => {
    expect(dapurMention("skincare 120rb dapur")).toBe(true);
    expect(dapurMention("sayur 25rb pribadi")).toBe(false);
    expect(dapurMention("bumbu dapur 15rb")).toBe(true);
  });
});

describe("status anggaran Dapur", () => {
  it("tanpa anggaran", () => {
    expect(dapurBudgetStatus({ spent: 100_000, budget: null, daysLeft: 10 })).toMatchObject({ level: "none", remaining: null, ratio: 0 });
    expect(dapurBudgetStatus({ spent: 100_000, budget: 0, daysLeft: 10 }).budget).toBeNull();
  });
  it("sisa, level & jatah per hari", () => {
    expect(dapurBudgetStatus({ spent: 1_000_000, budget: 4_000_000, daysLeft: 10 })).toEqual({
      budget: 4_000_000,
      spent: 1_000_000,
      remaining: 3_000_000,
      ratio: 0.25,
      level: "ok",
      dailyAllowance: 300_000,
    });
    expect(dapurBudgetStatus({ spent: 3_200_000, budget: 4_000_000, daysLeft: 0 })).toMatchObject({ level: "warn", dailyAllowance: 0 });
    expect(dapurBudgetStatus({ spent: 4_500_000, budget: 4_000_000, daysLeft: 5 })).toMatchObject({ level: "over", remaining: -500_000, dailyAllowance: 0 });
  });
  it("peringatan cuma sekali per ambang", () => {
    expect(dapurAlertThreshold("warn", { at80: false, at100: false })).toBe(80);
    expect(dapurAlertThreshold("warn", { at80: true, at100: false })).toBeNull();
    expect(dapurAlertThreshold("over", { at80: true, at100: false })).toBe(100);
    expect(dapurAlertThreshold("over", { at80: true, at100: true })).toBeNull();
    expect(dapurAlertThreshold("ok", { at80: false, at100: false })).toBeNull();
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
