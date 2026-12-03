/**
 * Bikin atau cabut kode daftar keluarga baru (versi publik/uji coba) dari server.
 *
 *   npm run signup:code -- --label "Uji coba Desember" --uses 5 --days 14
 *   npm run signup:code -- --list
 *   npm run signup:code -- --revoke <id>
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
    const rows = await prisma.signupCode.findMany({ orderBy: { createdAt: "desc" }, take: 50, include: { _count: { select: { households: true } } } });
    if (!rows.length) console.log("Belum ada kode daftar.");
    for (const r of rows) {
      const state = r.revokedAt ? "dicabut" : r.expiresAt < new Date() ? "kedaluwarsa" : r.usedCount >= r.maxUses ? "habis" : "aktif";
      console.log(`${r.id}  ${r.label}  dipakai ${r.usedCount}/${r.maxUses}  ${state}  s.d. ${r.expiresAt.toISOString()}`);
    }
    return;
  }
  const c = await createSignupCode(null, { label: values.label, maxUses: Number(values.uses), ttlDays: Number(values.days) });
  console.log(`✓ Kode daftar: ${c.code}`);
  const appUrl = (process.env.APP_URL ?? "").replace(/\/$/, "");
  console.log(`  Untuk ${c.maxUses} keluarga, berlaku sampai ${c.expiresAt.toISOString()} (id ${c.id}).`);
  console.log(`  Peserta kirim kode ini ke bot Telegram, atau isi di halaman Masuk dashboard${appUrl ? ` (${appUrl}/login?kode=${c.code})` : ""}. Kode tidak bisa ditampilkan lagi.`);
}

main()
  .catch((e) => {
    console.error("Gagal:", e instanceof Error ? e.message : e);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
