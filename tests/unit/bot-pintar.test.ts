import { describe, expect, it } from "vitest";
import { findAmounts, parseAmount } from "@/lib/parsing/amount";
import { parseTransactionText, splitTransactions, type ParserContext } from "@/lib/parsing/transaction-text";
import { featuresOf, modelSize, predict, trainModel } from "@/lib/ml/category-model";
import { SEED_EXAMPLES } from "@/lib/ml/seed-examples";

const categories: ParserContext["categories"] = [
  { id: "food", name: "Makan & Minum", kind: "expense", keywords: ["makan", "kopi"] },
  { id: "groceries", name: "Belanja Harian", kind: "expense", keywords: ["indomaret"] },
  { id: "transport", name: "Transportasi", kind: "expense", keywords: ["bensin", "parkir"] },
  { id: "family", name: "Keluarga & Anak", kind: "expense", keywords: ["susu"] },
  { id: "salary", name: "Gaji", kind: "income", keywords: ["gaji"] },
  { id: "freelance", name: "Usaha & Freelance", kind: "income", keywords: ["klien"] },
];
const ctx: ParserContext = {
  now: new Date("2026-12-01T10:00:00Z"),
  accounts: [
    { id: "cash", name: "Tunai", aliases: ["cash"] },
    { id: "bca", name: "BCA", aliases: [] },
  ],
  categories,
};

describe("nominal bahasa santai", () => {
  it.each([
    ["ceban", 10_000],
    ["goceng", 5_000],
    ["gocap", 50_000],
    ["cepek", 100],
    ["seceng", 1_000],
    ["2 ceban", 20_000],
    ["120 ribuan", 120_000],
    ["15 rebu", 15_000],
  ])("%s", (s, v) => expect(parseAmount(s)).toBe(v));

  it("slang di tengah kalimat", () => {
    expect(findAmounts("kopi goceng sama roti ceban").map((m) => m.value)).toEqual([5_000, 10_000]);
  });
});

describe("jumlah barang bukan nominal", () => {
  it("1kg / 2 bungkus / 3 tabung dilewati", () => {
    expect(parseTransactionText("beli telur 1kg harganya 28 ribu", ctx).amount).toBe(28_000);
    expect(parseTransactionText("beli 2 bungkus rokok 30rb", ctx).amount).toBe(30_000);
    expect(parseTransactionText("beli 3 tabung gas 60rb", ctx).amount).toBe(60_000);
    expect(parseTransactionText("beli 2 roti 10rb", ctx).amount).toBe(10_000);
  });

  it("'harga 28rb' tanpa nominal lain dipakai sebagai nominal", () => {
    expect(parseTransactionText("beli telur harga 28rb", ctx).amount).toBe(28_000);
  });

  it("investasi tetap memakai satuan lot/gram", () => {
    const r = parseTransactionText("beli 2 lot BBCA di harga 9500", ctx);
    expect(r.intent).toBe("investment_buy");
    expect(r.investment?.units).toBe(2);
  });
});

describe("satu pesan, banyak transaksi", () => {
  it("contoh Rafa", () => {
    const r = splitTransactions("gua tadi gym beli susu 20 ribu, terus beli ltelur 1kg harganya 28 ribu", ctx)!;
    expect(r.map((x) => [x.intent, x.amount, x.description])).toEqual([
      ["expense", 20_000, "Susu"],
      ["expense", 28_000, "Ltelur 1kg"],
    ]);
    expect(r.every((x) => x.missing.includes("fromAccount"))).toBe(true);
  });

  it("rekening disebut sekali, berlaku semua", () => {
    const r = splitTransactions("bensin 20rb\nparkir 5rb\ntol 15rb dari bca", ctx)!;
    expect(r).toHaveLength(3);
    expect(r.every((x) => x.fromAccountId === "bca")).toBe(true);
  });

  it("niat pemasukan diwariskan ke bagian berikutnya", () => {
    const r = splitTransactions("masuk 5jt dari klien A, 2jt klien B ke bca", ctx)!;
    expect(r.map((x) => x.intent)).toEqual(["income", "income"]);
    expect(r.every((x) => x.toAccountId === "bca")).toBe(true);
  });

  it("bagian tanpa nominal digabung ke bagian berikutnya", () => {
    expect(splitTransactions("makan sama teman 50rb", ctx)).toBeNull();
    const r = splitTransactions("makan sama teman 50rb, terus parkir 5rb", ctx)!;
    expect(r.map((x) => x.amount)).toEqual([50_000, 5_000]);
  });

  it("tidak dipecah: satu nominal, nominal majemuk, transfer, hutang", () => {
    expect(splitTransactions("keluar 75rb makan siang pakai cash", ctx)).toBeNull();
    expect(splitTransactions("keluar 1jt 500rb renovasi", ctx)).toBeNull();
    expect(splitTransactions("keluar 1,5jt renovasi, cicilan 500rb", ctx)).not.toBeNull();
    expect(splitTransactions("transfer 500rb dari BCA ke cash, 200rb lagi", ctx)).toBeNull();
    expect(splitTransactions("piutang 2jt ke Deni, cicilan 500rb tiap tanggal 5", ctx)).toBeNull();
  });
});

describe("model penebak kategori", () => {
  const examples = SEED_EXAMPLES.map((s) => ({ text: s.text, label: s.categoryName }));
  const model = trainModel(examples);
  const top = (t: string) => predict(model, t)[0];

  it("kecil dan cepat", () => {
    expect(modelSize(model)).toBeLessThan(300_000);
    const t0 = performance.now();
    for (let i = 0; i < 100; i++) predict(model, "beli telur sama sayur di pasar");
    expect((performance.now() - t0) / 100).toBeLessThan(5);
  });

  it("menebak contoh umum & salah ketik", () => {
    expect(top("indomart")?.label).toBe("Belanja Harian");
    expect(top("spatu baru")?.label).toBe("Belanja Pribadi");
    expect(top("isi pertalite")?.label).toBe("Transportasi");
    expect(top("token pln")?.label).toBe("Tagihan & Utilitas");
  });

  it("teks asing tidak terlihat yakin", () => {
    expect(top("xyzabc")?.p ?? 0).toBeLessThan(0.6);
    expect(predict(model, "12345")).toEqual([]);
  });

  it("predictor dipakai parser hanya bila kata kunci tidak cocok", () => {
    const withModel: ParserContext = { ...ctx, predict: () => [{ id: "transport", p: 0.9 }] };
    expect(parseTransactionText("keluar 20rb kopi", withModel)).toMatchObject({ categoryId: "food", categorySource: "keyword" });
    expect(parseTransactionText("keluar 20rb sesuatu", withModel)).toMatchObject({ categoryId: "transport", categorySource: "model" });
    const unsure: ParserContext = { ...ctx, predict: () => [{ id: "transport", p: 0.4 }] };
    const r = parseTransactionText("keluar 20rb sesuatu", unsure);
    expect(r.categoryId).toBeNull();
    expect(r.categorySuggestions).toEqual([{ id: "transport", p: 0.4 }]);
  });

  it("fitur memakai potongan huruf", () => {
    expect(featuresOf("telur").length).toBeGreaterThan(5);
    expect(featuresOf("di ke dari")).toEqual([]);
  });
});
