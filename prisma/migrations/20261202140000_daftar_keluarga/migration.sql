-- Daftar keluarga baru (versi publik/uji coba).
-- Migrasi ini cuma MENAMBAH (tabel + kolom nullable/berdefault), tidak mengubah atau
-- menghapus data lama, jadi backup dari versi sebelumnya tetap bisa dipulihkan lalu
-- dinaikkan ke versi ini.

CREATE TABLE "SignupCode" (
    "id" TEXT NOT NULL,
    "codeHash" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "maxUses" INTEGER NOT NULL DEFAULT 1,
    "usedCount" INTEGER NOT NULL DEFAULT 0,
    "expiresAt" TIMESTAMPTZ(3) NOT NULL,
    "revokedAt" TIMESTAMPTZ(3),
    "createdById" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SignupCode_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "SignupCode_codeHash_key" ON "SignupCode"("codeHash");
CREATE INDEX "SignupCode_createdAt_idx" ON "SignupCode"("createdAt");

ALTER TABLE "Household" ADD COLUMN "signupCodeId" TEXT;
ALTER TABLE "Household" ADD CONSTRAINT "Household_signupCodeId_fkey" FOREIGN KEY ("signupCodeId") REFERENCES "SignupCode"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "User" ADD COLUMN "isPlatformAdmin" BOOLEAN NOT NULL DEFAULT false;

-- Pemilik keluarga pertama (instalasi lama = Rafa) otomatis jadi admin server.
UPDATE "User" SET "isPlatformAdmin" = true
WHERE "id" = (
  SELECT m."userId" FROM "HouseholdMember" m
  JOIN "Household" h ON h."id" = m."householdId"
  WHERE m."role" = 'owner'
  ORDER BY h."createdAt" ASC, m."createdAt" ASC
  LIMIT 1
);
