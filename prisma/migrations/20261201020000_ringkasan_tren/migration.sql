-- AlterTable
ALTER TABLE "Household" ADD COLUMN     "dailySummaryEnabled" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "spikeAlertEnabled" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "spikeMinAmount" INTEGER NOT NULL DEFAULT 100000,
ADD COLUMN     "spikeThresholdPct" INTEGER NOT NULL DEFAULT 20,
ADD COLUMN     "weeklySummaryEnabled" BOOLEAN NOT NULL DEFAULT true;

