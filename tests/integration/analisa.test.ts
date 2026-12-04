import { beforeEach, describe, expect, it } from "vitest";
import { addMonthsJakarta, jakartaMidnight, jakartaParts } from "@/lib/dates";
import { prisma } from "@/server/db";
import { createAccount, listAccounts, summarizeBalances } from "@/server/services/accounts";
import { setupBusinessTemplates } from "@/server/services/businesses";
import { createTransaction } from "@/server/services/transactions";
import { resetDb, setupHousehold } from "./helpers";
import { createTestBot } from "./telegram-harness";

const t = createTestBot();
let h: Awaited<ReturnType<typeof setupHousehold>>;

beforeEach(async () => {
  await resetDb();
  h = await setupHousehold();
  t.reset();
});

/** Tanggal `day` bulan ke-(n) sebelum bulan berjalan, jam 12.00 WIB. */
const monthsAgo = (n: number, day = 10) => {
  const p = jakartaParts(new Date());
  return new Date(addMonthsJakarta(jakartaMidnight(p.year, p.month, 1), -n, day).getTime() + 5 * 3600_000);
};

async function setupBri() {
  await setupBusinessTemplates(h.ctx);
  const gas = await prisma.business.findFirstOrThrow({ where: { name: "Usaha Toko" } });
  const bri = await createAccount(h.ctx, { name: "BRI", kind: "bank", initialBalance: 3_000_000, aliases: "bri", businessId: gas.id });
  return { gas, bri };
}

describe("saldo rekening usaha", () => {
  it("BRI usaha tidak ikut total saldo, tetap ditampilkan terpisah", async () => {
    await setupBri();
    const s = summarizeBalances(await listAccounts(h.ctx));
    expect(s.net).toBe(11_000_000);
    expect(s.business).toBe(3_000_000);
    await t.send("/saldo");
    expect(t.lastText()).toContain("Total bersih: <b>Rp11.000.000</b>");
    expect(t.lastText()).toContain("Rekening usaha");
    expect(t.lastText()).toContain("BRI: <b>Rp3.000.000</b>");
  });
});

describe("bot: analisa", () => {
  it("analisa bulan lalu: ringkasan, kategori, transaksi terbesar, usaha, catatan", async () => {
    const { bri } = await setupBri();
    const tebus = await prisma.category.findFirstOrThrow({ where: { name: "Pembelian Stok" } });
    const jual = await prisma.category.findFirstOrThrow({ where: { name: "Penjualan Barang" } });
    const spend = (amount: number, n: number, day: number, categoryId: string, description: string) =>
      createTransaction(h.ctx, { type: "expense", amount, occurredAt: monthsAgo(n, day), categoryId, fromAccountId: h.bca.id, description });
    // Pembanding "biasanya": makan 100rb/bulan.
    for (const n of [4, 3, 2]) await spend(100_000, n, 5, h.food.id, "warteg");
    await createTransaction(h.ctx, { type: "income", amount: 5_000_000, occurredAt: monthsAgo(1, 1), categoryId: h.salary.id, toAccountId: h.bca.id, description: "gaji" });
    await spend(400_000, 1, 3, h.food.id, "warteg");
    await spend(200_000, 1, 4, h.food.id, "warteg");
    await spend(150_000, 1, 6, h.groceries.id, "indomaret");
    await createTransaction(h.ctx, { type: "expense", amount: 1_000_000, occurredAt: monthsAgo(1, 7), categoryId: tebus.id, fromAccountId: bri.id, description: "tebus" });
    await createTransaction(h.ctx, { type: "income", amount: 1_400_000, occurredAt: monthsAgo(1, 8), categoryId: jual.id, toAccountId: bri.id, description: "setor" });

    await t.send("analisa bulan lalu");
    const text = t.lastText();
    expect(text).toContain("📊 Analisa");
    expect(text).toContain("Masuk: <b>Rp5.000.000</b>");
    expect(text).toContain("Keluar: <b>Rp750.000</b>");
    expect(text).toContain("nabung 85%");
    expect(text).toMatch(/🔺 .*Makan &amp; Minum: Rp600\.000 \(80%\)/);
    expect(text).toContain("warteg: Rp400.000");
    expect(text).toContain("Sering: warteg 2×");
    expect(text).toContain("Usaha Toko: masuk Rp1.400.000, keluar Rp1.000.000, laba <b>Rp400.000</b>");
    expect(text).toContain("Makan &amp; Minum di atas biasanya (+500%");
    expect(text).toContain("Satu transaksi (warteg) makan 53%");
  });

  it("/analisa → tombol periode; periode kosong dibilang kosong", async () => {
    await t.send("/analisa");
    expect(t.buttons().map((b) => b.text)).toEqual(["Minggu ini", "Minggu lalu", "Bulan ini", "Bulan lalu"]);
    await t.press("q:an_last_week");
    expect(t.lastText()).toContain("Belum ada transaksi di periode ini.");
  });

  it("tanpa masalah → Aman", async () => {
    await createTransaction(h.ctx, { type: "income", amount: 5_000_000, occurredAt: monthsAgo(1, 1), categoryId: h.salary.id, toAccountId: h.bca.id });
    for (const d of [2, 3, 4, 5]) await createTransaction(h.ctx, { type: "expense", amount: 50_000, occurredAt: monthsAgo(1, d), categoryId: h.food.id, fromAccountId: h.bca.id, description: "kopi" });
    await t.send("analisa bulan lalu");
    expect(t.lastText()).toContain("Aman, nggak ada yang perlu dikhawatirin 👍");
  });
});
