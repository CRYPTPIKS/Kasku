-- AlterTable
ALTER TABLE "Household" ADD COLUMN     "smartCategoryEnabled" BOOLEAN NOT NULL DEFAULT true;

-- CreateTable
CREATE TABLE "CategoryModel" (
    "householdId" TEXT NOT NULL,
    "data" JSONB NOT NULL,
    "trainedAt" TIMESTAMPTZ(3) NOT NULL,
    "examples" INTEGER NOT NULL,
    "userExamples" INTEGER NOT NULL,
    "accuracy" DOUBLE PRECISION,
    "evaluated" INTEGER NOT NULL DEFAULT 0,
    "sizeBytes" INTEGER NOT NULL DEFAULT 0,
    "trainMs" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "CategoryModel_pkey" PRIMARY KEY ("householdId")
);

-- AddForeignKey
ALTER TABLE "CategoryModel" ADD CONSTRAINT "CategoryModel_householdId_fkey" FOREIGN KEY ("householdId") REFERENCES "Household"("id") ON DELETE CASCADE ON UPDATE CASCADE;

