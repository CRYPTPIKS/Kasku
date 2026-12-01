import { describe, expect, it } from "vitest";
import { parseBcaItems, looksLikeBcaStatement } from "@/lib/import/bca-pdf";
import { looksLikeBriCsv, parseBriCsv } from "@/lib/import/bri-csv";
import { parseCsv } from "@/lib/csv";
import { BCA_PAGES, BRI_CSV } from "../fixtures/mutasi";

describe("CSV", () => {
  it("kutip, koma di dalam kutip, CRLF", () => {
    expect(parseCsv('a,b\r\n"x, y","say ""hi"""\r\n')).toEqual([["a", "b"], ["x, y", 'say "hi"']]);
    expect(parseCsv("a;b\n1;2")).toEqual([["a", "b"], ["1", "2"]]);
  });
});

describe("mutasi BRI (CSV)", () => {
  const s = parseBriCsv(BRI_CSV);
  it("baca semua baris + saldo", () => {
    expect(looksLikeBriCsv(BRI_CSV)).toBe(true);
    expect(s.accountNumber).toBe("000111222333444");
    expect(s.rows).toHaveLength(6);
    expect(s.opening).toBe(1_000_000);
    expect(s.closing).toBe(4_192_000);
    expect(s.warnings).toEqual([]);
  });
  it("keterangan & petunjuk", () => {
    const [tf, briva, bif, atm, topup, fee] = s.rows;
    expect(tf).toMatchObject({ direction: "credit", amount: 350_000, merchant: "Budi Santoso", hint: "transfer" });
    expect(briva).toMatchObject({ direction: "debit", amount: 1_000_000, merchant: "BRIMOLA Supply Chain Pertamina", hint: null });
    expect(bif).toMatchObject({ hint: "transfer", counterpartHint: "BANK CENTRAL ASIA 1234567890" });
    expect(atm).toMatchObject({ description: "Setor tunai ATM/CRM", hint: "cash_deposit" });
    expect(topup).toMatchObject({ hint: "topup", merchant: "DANA" });
    expect(fee).toMatchObject({ hint: "fee", amount: 8000 });
    expect(tf!.occurredAt.toISOString()).toBe("2026-10-01T00:04:01.000Z");
  });
  it("saldo tidak nyambung → peringatan", () => {
    const broken = BRI_CSV.split("\n").filter((_, i) => i !== 2).join("\n");
    expect(parseBriCsv(broken).warnings).toHaveLength(1);
  });
});

describe("e-statement BCA (PDF)", () => {
  const s = parseBcaItems(BCA_PAGES);
  it("baca transaksi lintas halaman, cocok dengan ringkasan", () => {
    expect(looksLikeBcaStatement(BCA_PAGES)).toBe(true);
    expect(s.accountNumber).toBe("1234567890");
    expect(s.opening).toBe(10_000_000);
    expect(s.closing).toBe(8_222_500);
    expect(s.warnings).toEqual([]);
    expect(s.rows.map((r) => [r.direction, r.amount])).toEqual([
      ["debit", 25_000], ["debit", 50_000], ["debit", 2_200_000], ["debit", 2_500], ["debit", 500_000], ["credit", 1_000_000],
    ]);
  });
  it("merchant, tanggal transaksi asli BI-FAST, petunjuk", () => {
    const [qr, va, bif, fee, atm, kr] = s.rows;
    expect(qr).toMatchObject({ merchant: "WARUNG KOPI", description: "TRANSAKSI DEBIT WARUNG KOPI" });
    expect(va).toMatchObject({ merchant: "DANA", hint: null });
    expect(bif).toMatchObject({ hint: "transfer", merchant: "PEMILIK KASKU", counterpartHint: "kode bank 002" });
    expect(bif!.occurredAt.toISOString()).toBe("2026-10-06T05:00:00.000Z"); // TANGGAL :06/10, bukan tanggal buku 07/10
    expect(fee).toMatchObject({ hint: "fee" });
    expect(atm).toMatchObject({ hint: "cash_withdrawal" });
    expect(kr).toMatchObject({ direction: "credit", merchant: "PAYPAL PTE LTD" });
  });
  it("kunci unik & stabil", () => {
    expect(new Set(s.rows.map((r) => r.key)).size).toBe(s.rows.length);
    expect(parseBcaItems(BCA_PAGES).rows.map((r) => r.key)).toEqual(s.rows.map((r) => r.key));
  });
  it("total tidak cocok → peringatan", () => {
    const pages = [BCA_PAGES[0]!, BCA_PAGES[1]!.filter((i) => i.str !== "TARIKAN ATM" && !(i.y === 576 && i.x < 450))];
    expect(parseBcaItems(pages).warnings.length).toBeGreaterThan(0);
  });
});
