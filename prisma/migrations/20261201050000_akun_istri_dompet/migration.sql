-- Akun anggota keluarga (istri), kode undangan, dompet Dapur/Pribadi, privasi per anggota.
-- CreateEnum
CREATE TYPE "WalletKind" AS ENUM ('dapur', 'personal');

-- AlterEnum
ALTER TYPE "AccountKind" ADD VALUE 'wallet';

-- DropIndex
DROP INDEX "Budget_householdId_categoryId_key";

-- AlterTable
ALTER TABLE "Account" ADD COLUMN     "ownerUserId" TEXT,
ADD COLUMN     "shared" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "walletKind" "WalletKind";

-- AlterTable
ALTER TABLE "Budget" ADD COLUMN     "ownerUserId" TEXT;

-- AlterTable
ALTER TABLE "Category" ADD COLUMN     "dapur" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "ownerOnly" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "Receipt" ADD COLUMN     "uploadedById" TEXT;

-- CreateTable
CREATE TABLE "HouseholdInvite" (
    "id" TEXT NOT NULL,
    "householdId" TEXT NOT NULL,
    "codeHash" TEXT NOT NULL,
    "role" "HouseholdRole" NOT NULL DEFAULT 'member',
    "label" TEXT NOT NULL,
    "createdById" TEXT,
    "expiresAt" TIMESTAMPTZ(3) NOT NULL,
    "usedAt" TIMESTAMPTZ(3),
    "usedById" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "HouseholdInvite_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "LoginSetupToken" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "expiresAt" TIMESTAMPTZ(3) NOT NULL,
    "usedAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "LoginSetupToken_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "HouseholdInvite_codeHash_key" ON "HouseholdInvite"("codeHash");

-- CreateIndex
CREATE INDEX "HouseholdInvite_householdId_createdAt_idx" ON "HouseholdInvite"("householdId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "LoginSetupToken_tokenHash_key" ON "LoginSetupToken"("tokenHash");

-- CreateIndex
CREATE INDEX "LoginSetupToken_userId_idx" ON "LoginSetupToken"("userId");

-- CreateIndex
CREATE INDEX "Account_ownerUserId_idx" ON "Account"("ownerUserId");

-- CreateIndex
CREATE UNIQUE INDEX "Budget_householdId_ownerUserId_categoryId_key" ON "Budget"("householdId", "ownerUserId", "categoryId");

-- AddForeignKey
ALTER TABLE "HouseholdInvite" ADD CONSTRAINT "HouseholdInvite_householdId_fkey" FOREIGN KEY ("householdId") REFERENCES "Household"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LoginSetupToken" ADD CONSTRAINT "LoginSetupToken_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Account" ADD CONSTRAINT "Account_ownerUserId_fkey" FOREIGN KEY ("ownerUserId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Budget" ADD CONSTRAINT "Budget_ownerUserId_fkey" FOREIGN KEY ("ownerUserId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Data lama: rekening & anggaran yang sudah ada milik pemilik household pertama.
UPDATE "Account" a SET "ownerUserId" = m."userId"
FROM (SELECT DISTINCT ON ("householdId") "householdId", "userId" FROM "HouseholdMember" WHERE role = 'owner' ORDER BY "householdId", "createdAt") m
WHERE a."householdId" = m."householdId" AND a."ownerUserId" IS NULL;

UPDATE "Budget" b SET "ownerUserId" = m."userId"
FROM (SELECT DISTINCT ON ("householdId") "householdId", "userId" FROM "HouseholdMember" WHERE role = 'owner' ORDER BY "householdId", "createdAt") m
WHERE b."householdId" = m."householdId" AND b."ownerUserId" IS NULL;

-- Kategori uang Dapur bawaan: belanja dapur, listrik/air/internet, anak, kos/cicilan rumah.
UPDATE "Category" SET "dapur" = true
WHERE kind = 'expense' AND name IN ('Belanja Harian', 'Tagihan & Utilitas', 'Tempat Tinggal', 'Keluarga & Anak');
