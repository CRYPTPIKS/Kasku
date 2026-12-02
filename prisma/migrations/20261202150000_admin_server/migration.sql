-- Panel admin server: keluarga bisa dinonaktifkan (data tetap ada). Cuma menambah kolom nullable.
ALTER TABLE "Household" ADD COLUMN "disabledAt" TIMESTAMPTZ(3);
