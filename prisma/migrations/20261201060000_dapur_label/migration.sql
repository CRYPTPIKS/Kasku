-- Dapur jadi label/pos belanja bersama tanpa saldo (bukan dompet lagi).
-- 1) Skema: tanda Dapur di transaksi, anggaran total Dapur per bulan, penanda peringatannya.
-- AlterTable
ALTER TABLE "Household" ADD COLUMN     "dapurBudget" DECIMAL(18,2);

-- AlterTable
ALTER TABLE "Transaction" ADD COLUMN     "dapur" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "dapurOverride" BOOLEAN;

-- CreateTable
CREATE TABLE "DapurBudgetPeriod" (
    "id" TEXT NOT NULL,
    "householdId" TEXT NOT NULL,
    "month" TEXT NOT NULL,
    "notified80At" TIMESTAMPTZ(3),
    "notified100At" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "DapurBudgetPeriod_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "DapurBudgetPeriod_householdId_month_key" ON "DapurBudgetPeriod"("householdId", "month");

-- CreateIndex
CREATE INDEX "Transaction_householdId_dapur_occurredAt_idx" ON "Transaction"("householdId", "dapur", "occurredAt");

-- AddForeignKey
ALTER TABLE "DapurBudgetPeriod" ADD CONSTRAINT "DapurBudgetPeriod_householdId_fkey" FOREIGN KEY ("householdId") REFERENCES "Household"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- ---------------------------------------------------------------------------
-- 2) Tandai pengeluaran Dapur yang sudah ada.
-- ---------------------------------------------------------------------------

-- Ikut kategori: kategori (atau induknya) bertanda Dapur.
UPDATE "Transaction" t
SET "dapur" = true
FROM "Category" c
LEFT JOIN "Category" pc ON pc."id" = c."parentId"
WHERE t."categoryId" = c."id"
  AND t."type" = 'expense'
  AND (c."dapur" OR COALESCE(pc."dapur", false));

-- Pengeluaran yang dulu dibayar dari dompet Dapur tapi kategorinya bukan Dapur
-- (mis. "skincare 50rb dapur") tetap Dapur, sebagai pilihan manual.
UPDATE "Transaction" t
SET "dapur" = true, "dapurOverride" = true
FROM "Account" a
WHERE a."id" = t."fromAccountId"
  AND a."walletKind" = 'dapur'
  AND t."type" = 'expense'
  AND t."dapur" = false;

-- ---------------------------------------------------------------------------
-- 3) Lebur dompet Dapur lama ke dompet pribadi pasangan (istri), karena uang
--    dapur memang dipegang di sana. Total saldo keluarga tidak berubah:
--    - transfer "uang dapur" dari rekening Rafa → jadi transfer ke Pribadi istri,
--    - belanja dari Dapur → jadi belanja dari Pribadi istri (tetap bertanda Dapur),
--    - "setor dapur" dari Pribadi istri → jadi transfer ke diri sendiri → dihapus
--      (saldo netral),
--    - saldo awal Dapur ditambahkan ke saldo awal Pribadi istri.
--    Dompet Dapur lalu diarsipkan (alias "dapur" dilepas). Kalau belum ada dompet
--    pribadi aktif, dompet Dapur dibiarkan apa adanya supaya tidak ada saldo hilang.
-- ---------------------------------------------------------------------------

CREATE TEMP TABLE "_dapur_merge" AS
SELECT d."id" AS "dapurId",
       d."householdId",
       d."initialBalance",
       (SELECT p."id"
          FROM "Account" p
         WHERE p."householdId" = d."householdId"
           AND p."walletKind" = 'personal'
           AND p."isArchived" = false
         ORDER BY p."createdAt" ASC
         LIMIT 1) AS "targetId"
FROM "Account" d
WHERE d."walletKind" = 'dapur';

DELETE FROM "_dapur_merge" WHERE "targetId" IS NULL;

UPDATE "LedgerEntry" e SET "accountId" = m."targetId"
FROM "_dapur_merge" m WHERE e."accountId" = m."dapurId";

UPDATE "Transaction" t SET "fromAccountId" = m."targetId", "updatedAt" = CURRENT_TIMESTAMP
FROM "_dapur_merge" m WHERE t."fromAccountId" = m."dapurId";

UPDATE "Transaction" t SET "toAccountId" = m."targetId", "updatedAt" = CURRENT_TIMESTAMP
FROM "_dapur_merge" m WHERE t."toAccountId" = m."dapurId";

UPDATE "Transaction" t
SET "deletedAt" = CURRENT_TIMESTAMP,
    "updatedAt" = CURRENT_TIMESTAMP,
    "note" = CONCAT_WS(E'\n', t."note", 'Dihapus otomatis: setoran ke dompet Dapur lama (Dapur sekarang label tanpa saldo).')
FROM "_dapur_merge" m
WHERE t."type" = 'transfer'
  AND t."fromAccountId" = m."targetId"
  AND t."toAccountId" = m."targetId"
  AND t."deletedAt" IS NULL;

UPDATE "RecurringRule" r SET "fromAccountId" = m."targetId"
FROM "_dapur_merge" m WHERE r."fromAccountId" = m."dapurId";

UPDATE "RecurringRule" r SET "toAccountId" = m."targetId"
FROM "_dapur_merge" m WHERE r."toAccountId" = m."dapurId";

-- Transfer berulang yang jadi ke diri sendiri dimatikan.
UPDATE "RecurringRule" r SET "isActive" = false
FROM "_dapur_merge" m
WHERE r."fromAccountId" = m."targetId" AND r."toAccountId" = m."targetId";

UPDATE "Account" p SET "initialBalance" = p."initialBalance" + m."initialBalance", "updatedAt" = CURRENT_TIMESTAMP
FROM "_dapur_merge" m WHERE p."id" = m."targetId" AND m."initialBalance" <> 0;

UPDATE "Account" d
SET "isArchived" = true, "initialBalance" = 0, "aliases" = ARRAY[]::TEXT[], "updatedAt" = CURRENT_TIMESTAMP
FROM "_dapur_merge" m WHERE d."id" = m."dapurId";

DROP TABLE "_dapur_merge";
