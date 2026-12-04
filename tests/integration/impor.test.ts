import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { parseBcaItems } from "@/lib/import/bca-pdf";
import { parseBriCsv } from "@/lib/import/bri-csv";
import { prisma } from "@/server/db";
import { createAccount, getAccount } from "@/server/services/accounts";
import { batchSummary, commitImportBatch, createImportBatch, getImportBatch } from "@/server/services/bank-import";
import { setupBusinessTemplates } from "@/server/services/businesses";
import { createTransaction } from "@/server/services/transactions";
import { setTelegramDownloader } from "@/server/telegram/files";
import { BCA_PAGES, BRI_CSV } from "../fixtures/mutasi";
import { resetDb, setupHousehold } from "./helpers";
import { createTestBot } from "./telegram-harness";

const t = createTestBot();
let h: Awaited<ReturnType<typeof setupHousehold>>;
let bri: Awaited<ReturnType<typeof createAccount>>;
let dana: Awaited<ReturnType<typeof createAccount>>;

beforeEach(async () => {
  await resetDb();
  h = await setupHousehold();
  await prisma.account.update({ where: { id: h.bca.id }, data: { accountNumberLast4: "7890" } });
  await setupBusinessTemplates(h.ctx);
  const gas = await prisma.business.findFirstOrThrow({ where: { name: "Usaha Toko" } });
  bri = await createAccount(h.ctx, { name: "BRI", kind: "bank", initialBalance: 0, aliases: "bri", businessId: gas.id });
  dana = await createAccount(h.ctx, { name: "DANA", kind: "ewallet", initialBalance: 0, aliases: "dana" });
  t.reset();
});
afterEach(() => setTelegramDownloader(null));

const both = () => [
  { statement: parseBcaItems(BCA_PAGES), filename: "bca.pdf" },
  { statement: parseBriCsv(BRI_CSV), filename: "bri.csv" },
];

describe("impor mutasi", () => {
  it("rekening ditebak, transfer BCA→BRI digabung, top up & tarik tunai jadi transfer", async () => {
    const b = await createImportBatch(h.ctx, both());
    const { files, rows } = (await getImportBatch(h.ctx, b.id)).data;
    expect(files.map((f) => f.accountId)).toEqual([h.bca.id, bri.id]);
    const bif = rows.find((r) => r.amount === 2_200_000 && r.direction === "debit")!;
    expect(bif).toMatchObject({ type: "transfer", otherAccountId: bri.id, status: "new" });
    expect(rows.find((r) => r.amount === 2_200_000 && r.direction === "credit")).toMatchObject({ status: "paired", include: false });
    expect(rows.find((r) => r.amount === 50_000)).toMatchObject({ type: "transfer", otherAccountId: dana.id }); // VA DANA dari BCA
    expect(rows.find((r) => r.amount === 200_000)).toMatchObject({ type: "transfer", otherAccountId: dana.id }); // Top Up DANA dari BRI
    expect(rows.find((r) => r.amount === 500_000)).toMatchObject({ type: "transfer", otherAccountId: h.cash.id }); // tarik tunai
    expect(rows.find((r) => r.amount === 350_000)).toMatchObject({ type: "income", otherAccountId: null }); // transfer dari orang lain
  });

  it("simpan → saldo cocok dengan file; impor ulang = duplikat; kategori diingat", async () => {
    const b = await createImportBatch(h.ctx, both());
    const { rows } = (await getImportBatch(h.ctx, b.id)).data;
    const briva = rows.find((r) => r.merchant?.startsWith("BRIMOLA"))!;
    const tebus = await prisma.category.findFirstOrThrow({ where: { name: "Pembelian Stok" } });
    const res = await commitImportBatch(h.ctx, b.id, new Map([[briva.i, { include: true, categoryId: tebus.id }]]));
    expect(res).toEqual({ created: 11, skipped: 0, errors: [] });
    // BCA: 10jt − 25rb − 50rb − 2,2jt − 2,5rb − 500rb + 1jt = 8.222.500 (sama dengan saldo akhir di PDF).
    expect((await getAccount(h.ctx, h.bca.id)).balance).toBe(8_222_500);
    // BRI mulai 0: +350rb −1jt +2,2jt +1,85jt −200rb −8rb.
    expect((await getAccount(h.ctx, bri.id)).balance).toBe(3_192_000);
    expect((await getAccount(h.ctx, dana.id)).balance).toBe(250_000);
    expect(await prisma.importBatch.count()).toBe(0);

    const again = await createImportBatch(h.ctx, both());
    const s = batchSummary((await getImportBatch(h.ctx, again.id)).data);
    expect(s.new).toBe(0);
    expect(s.duplicate + s.paired).toBe(12);
    const rule = await prisma.categoryMerchantRule.findFirstOrThrow({ where: { merchantKey: { contains: "brimola" } } });
    expect(rule.categoryId).toBe(tebus.id);
  });

  it("transaksi yang sudah dicatat manual → 'mungkin sudah dicatat', tidak dicentang", async () => {
    await createTransaction(h.ctx, { type: "expense", amount: 25_000, occurredAt: new Date("2026-10-02T03:00:00Z"), fromAccountId: h.bca.id, categoryId: h.food.id, description: "kopi" });
    const b = await createImportBatch(h.ctx, [both()[0]!]);
    const r = (await getImportBatch(h.ctx, b.id)).data.rows.find((x) => x.amount === 25_000)!;
    expect(r).toMatchObject({ status: "maybe", include: false });
    expect(r.note).toContain("kopi");
  });

  it("bot: kirim CSV → ringkasan + link pratinjau", async () => {
    setTelegramDownloader(async () => Buffer.from(BRI_CSV));
    const { processUpdate } = await import("@/server/telegram/bot");
    await processUpdate(t.bot, {
      update_id: 999,
      message: { message_id: 5, date: Math.floor(Date.now() / 1000), chat: { id: 111111, type: "private" }, from: { id: 111111, is_bot: false, first_name: "R" }, document: { file_id: "f1", file_unique_id: "u1", file_name: "mutasi-bri.csv", mime_type: "text/csv", file_size: 2000 } },
    } as never);
    expect(t.lastText()).toContain("Mutasi BRI");
    expect(t.lastText()).toContain("6 baris");
    expect(t.lastText()).toMatch(/\/impor\/\w+/);
    expect(await prisma.importBatch.count()).toBe(1);
  });
});
