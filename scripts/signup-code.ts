/**
 * Bikin atau cabut kode daftar keluarga baru (versi publik/uji coba) dari server.
 *
 *   npm run signup:code -- --label "Uji coba Desember" --uses 5 --days 14
 *   npm run signup:code -- --label "Komunitas" --uses 20 --no-expiry   (aktif sampai dicabut)
 *   npm run signup:code -- --list
 *   npm run signup:code -- --revoke <id>   (kode dihapus; keluarga yang sudah daftar tetap utuh)
 *
 * Kode cuma tampil sekali (yang disimpan hanya hash-nya). Dari bot, admin server bisa
 * pakai /kodedaftar [jumlah] [catatan].
 */
import { parseArgs } from "node:util";
import { prisma } from "../src/server/db";
import { createSignupCode, revokeSignupCode } from "../src/server/services/signup";

async function main() {
  const { values } = parseArgs({
    options: {
      label: { type: "string" },
      uses: { type: "string", default: "1" },
      days: { type: "string", default: "14" },
      "no-expiry": { type: "boolean", default: false },
      list: { type: "boolean", default: false },
      revoke: { type: "string" },
    },
  });
  if (values.revoke) {
    await revokeSignupCode(null, values.revoke);
    console.log("✓ Kode dicabut.");
    return;
  }
  if (values.list) {
    const rows = await prisma.signupCode.findMany({ where: { revokedAt: null }, orderBy: { createdAt: "desc" }, take: 50 });
    if (!rows.length) console.log("Belum ada kode daftar.");
    for (const r of rows) {
      const state = r.expiresAt < new Date() ? "kedaluwarsa" : r.usedCount >= r.maxUses ? "habis" : "aktif";
      console.log(`${r.id}  ${r.label}  dipakai ${r.usedCount}/${r.maxUses}  ${state}  ${r.neverExpires ? "tanpa batas waktu" : `s.d. ${r.expiresAt.toISOString()}`}`);
    }
    return;
  }
  const c = await createSignupCode(null, { label: values.label, maxUses: Number(values.uses), ttlDays: Number(values.days), noExpiry: values["no-expiry"] });
  console.log(`✓ Kode daftar: ${c.code}`);
  const appUrl = (process.env.APP_URL ?? "").replace(/\/$/, "");
  console.log(`  Untuk ${c.maxUses} keluarga, ${c.expiresAt ? `berlaku sampai ${c.expiresAt.toISOString()}` : "tanpa batas waktu (aktif sampai dicabut)"} (id ${c.id}).`);
  console.log(`  Peserta kirim kode ini ke bot Telegram, atau isi di halaman Masuk dashboard${appUrl ? ` (${appUrl}/login?kode=${c.code})` : ""}. Kode tidak bisa ditampilkan lagi.`);
}

main()
  .catch((e) => {
    console.error("Gagal:", e instanceof Error ? e.message : e);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
