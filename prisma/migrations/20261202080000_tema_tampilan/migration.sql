-- Tema dashboard per akun (mode malam). Default ikut setting sistem perangkat.
CREATE TYPE "ThemePreference" AS ENUM ('system', 'light', 'dark');

ALTER TABLE "User" ADD COLUMN "themePreference" "ThemePreference" NOT NULL DEFAULT 'system';
