import { beforeEach, describe, expect, it } from "vitest";
import { prisma } from "@/server/db";
import { getAccount } from "@/server/services/accounts";
import { createTransaction } from "@/server/services/transactions";
import { categoryModelStatus, getCategoryPredictor, setSmartCategoryEnabled, trainCategoryModel } from "@/server/services/category-model";
import { resetDb, setupHousehold } from "./helpers";
import { createTestBot } from "./telegram-harness";

const t = createTestBot();
let h: Awaited<ReturnType<typeof setupHousehold>>;

beforeEach(async () => {
  await resetDb();
  h = await setupHousehold();
  t.reset();
});

const pressButton = async (label: RegExp) => {
  const b = t.buttons().find((x) => label.test(x.text));
  if (!b) throw new Error(`Tombol ${label} tidak ada: ${t.buttons().map((x) => x.text).join(", ")}`);
  await t.press(b.callback_data);
};

const EXAMPLE = "gua tadi gym beli susu 20 ribu, terus beli ltelur 1kg harganya 28 ribu";

describe("bot pintar: satu pesan banyak transaksi", () => {
  it("contoh Rafa jadi 2 draf, rekening ditanya sekali, simpan semua", async () => {
    await t.send(EXAMPLE);
    const text = t.lastText();
    expect(text).toContain("2 transaksi dari satu pesan");
    expect(text).toContain("Rp20.000");
    expect(text).toContain("Rp28.000");
    expect(text).toContain("Total pengeluaran: <b>Rp48.000</b>");
    expect(t.buttons().map((b) => b.text)).toEqual(["Pilih rekening", "✅ Simpan semua", "Ubah satu-satu", "🗑 Batal"]);
    const drafts = await prisma.transaction.findMany({ where: { status: "draft" }, orderBy: { amount: "asc" } });
    expect(drafts.map((d) => [Number(d.amount), d.description])).toEqual([
      [20_000, "Susu"],
      [28_000, "Ltelur 1kg"],
    ]);
    // Telur ditebak Belanja Harian walau salah ketik.
    expect(drafts[1]!.categoryId).toBe(h.groceries.id);

    // Simpan tanpa rekening -> diminta pilih rekening dulu.
    await pressButton(/Simpan semua/);
    expect(t.lastText()).toContain("Pilih rekening untuk semua");
    await pressButton(/^Tunai$/);
    expect(t.lastText()).toContain("Rekening: Tunai");
    await pressButton(/Simpan semua/);
    expect(t.lastText()).toContain("tersimpan");
    expect(await prisma.transaction.count({ where: { status: "confirmed" } })).toBe(2);
    expect((await getAccount(h.ctx, h.cash.id)).balance).toBe(952_000);
  });

  it("rekening yang disebut sekali berlaku untuk semua", async () => {
    await t.send("bensin 20rb\nparkir 5rb\ntol 15rb pakai bca");
    expect(t.lastText()).toContain("3 transaksi");
    expect(t.lastText()).toContain("Rekening: BCA");
    await pressButton(/Simpan semua/);
    expect((await getAccount(h.ctx, h.bca.id)).balance).toBe(10_000_000 - 40_000);
  });

  it("Batal menghapus semua draf", async () => {
    await t.send("kopi goceng sama roti ceban pakai tunai");
    expect(t.lastText()).toContain("Rp5.000");
    expect(t.lastText()).toContain("Rp10.000");
    await pressButton(/Batal/);
    expect(await prisma.transaction.count({ where: { deletedAt: null } })).toBe(0);
  });

  it("Ubah satu-satu mengirim draf terpisah", async () => {
    await t.send("makan siang 30rb, kopi 15rb pakai tunai");
    await pressButton(/satu-satu/);
    const drafts = t.messages().filter((m) => String(m.payload.text).includes("draf, belum disimpan"));
    expect(drafts.length).toBeGreaterThanOrEqual(2);
  });

  it("transfer & satu nominal tetap seperti biasa", async () => {
    await t.send("transfer 500rb dari BCA ke GoPay");
    expect(t.lastText()).not.toContain("transaksi dari satu pesan");
    await t.send("keluar 1jt 500rb renovasi pakai tunai");
    expect(t.lastText()).not.toContain("transaksi dari satu pesan");
    expect(t.lastText()).toContain("Rp1.500.000");
  });
});

describe("bot pintar: tombol mati", () => {
  it("dimatikan -> pesan dua nominal diproses seperti dulu (satu draf)", async () => {
    await setSmartCategoryEnabled(h.ctx, false);
    expect(await getCategoryPredictor(h.ctx)).toBeNull();
    await t.send(EXAMPLE);
    expect(t.lastText()).not.toContain("transaksi dari satu pesan");
    expect(await prisma.transaction.count({ where: { deletedAt: null } })).toBe(1);
  });

  it("viewer tidak boleh mengubah", async () => {
    await expect(setSmartCategoryEnabled({ ...h.ctx, role: "viewer" }, false)).rejects.toThrow();
  });
});

describe("bot pintar: model & tebakan", () => {
  it("kategori belum yakin -> tebakan bertanda ⭐ di atas", async () => {
    await t.send("keluar 40rb nota toko pakai tunai");
    expect(t.lastText()).toContain("Pilih kategori");
    const labels = t.buttons().map((b) => b.text);
    expect(labels[0]).toBe("⭐ 🛒 Belanja Harian");
    expect(labels.filter((l) => l.startsWith("⭐")).length).toBeLessThanOrEqual(3);
    // Kategori bertanda tidak muncul dua kali.
    expect(labels.filter((l) => l.includes("Belanja Harian")).length).toBe(1);
    await pressButton(/⭐/);
    expect(t.lastText()).toContain("Kategori: Belanja Harian");
  });

  it("salah ketik tetap ditebak", async () => {
    await t.send("keluar 25rb indomart pakai tunai");
    expect(t.lastText()).toContain("Kategori: Belanja Harian");
  });

  it("belajar dari transaksi pengguna dan mengukur akurasi", async () => {
    const gym = await prisma.category.create({ data: { householdId: h.household.id, name: "Gym & Sport", kind: "expense", keywords: [] } });
    for (let i = 0; i < 25; i++) {
      await createTransaction(h.ctx, {
        type: "expense",
        amount: 10_000 + i,
        occurredAt: new Date(Date.now() - i * 3600_000),
        description: i % 2 ? "Fitspace harian" : "Shuttlecock futsal",
        categoryId: gym.id,
        fromAccountId: h.cash.id,
      });
    }
    const r = await trainCategoryModel(h.household.id);
    expect(r.userExamples).toBe(25);
    expect(r.evaluated).toBe(5);
    expect(r.accuracy).toBe(1);
    const status = await categoryModelStatus(h.ctx);
    expect(status.model?.examples).toBeGreaterThan(500);
    const predict = (await getCategoryPredictor(h.ctx))!;
    expect(predict("fitspace", "expense")[0]?.id).toBe(gym.id);
    // Salah ketik tetap kena.
    expect(predict("fitspce", "expense")[0]?.id).toBe(gym.id);
  });
});
