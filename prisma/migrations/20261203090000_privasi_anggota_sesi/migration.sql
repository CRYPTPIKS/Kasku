-- Mode privasi anggota (tertutup/bersama) + kode daftar tanpa batas waktu.
-- Cuma MENAMBAH (enum, kolom ber-default, isi salinan label), jadi backup versi lama
-- tetap bisa dipulihkan ke versi ini, dan image lama (rollback) tetap jalan.

CREATE TYPE "MemberVisibility" AS ENUM ('private', 'transparent');

ALTER TABLE "HouseholdMember" ADD COLUMN "visibility" "MemberVisibility" NOT NULL DEFAULT 'private';
ALTER TABLE "HouseholdMember" ADD COLUMN "visibilityChangedAt" TIMESTAMPTZ(3);

ALTER TABLE "HouseholdInvite" ADD COLUMN "visibility" "MemberVisibility" NOT NULL DEFAULT 'private';

ALTER TABLE "SignupCode" ADD COLUMN "neverExpires" BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE "Household" ADD COLUMN "signupCodeLabel" TEXT;
UPDATE "Household" h SET "signupCodeLabel" = s."label" FROM "SignupCode" s WHERE h."signupCodeId" = s."id";
