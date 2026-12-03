/**
 * Bot: daftar keluarga baru (versi publik/uji coba).
 *
 * - Pengguna Telegram yang belum dikenal mengirim "KSD-XXXXXX" (atau /start KSD-XXXXXX,
 *   /daftar KSD-XXXXXX) → dapat keluarga baru sendiri, terpisah dari keluarga lain.
 * - Akun yang daftar dari web mengirim "KST-XXXXXX" (kode sambung dari Pengaturan) →
 *   akun Telegram ini tersambung ke akun web itu.
 * - /kodedaftar [jumlah] [selamanya] [catatan] (khusus admin server): bikin kode daftar.
 */
import type { Context } from "grammy";
import { formatDateTime } from "@/lib/dates";
import { privacySections } from "@/lib/privacy";
import { env } from "../env";
import { isRateLimited, recordFailure } from "../auth/rate-limit";
import { toErrorPayload } from "../errors";
import { createSetupLink } from "../services/family";
import { createSignupCode, redeemSignupCode } from "../services/signup";
import { redeemTelegramLinkCode } from "../services/telegram-link";
import { esc } from "./format";
import type { BotContext } from "./handlers";

const HTML = { parse_mode: "HTML" as const };

/** Dipanggil middleware untuk pengguna Telegram yang belum tersambung dan mengirim kode daftar. */
export async function joinWithSignup(ctx: Context, code: string) {
  const from = ctx.from!;
  // Kunci rate limit sama dengan kode undangan: tebak-tebakan kode dihitung bareng.
  const key = `invite:${from.id}`;
  if (isRateLimited(key)) return ctx.reply("Terlalu banyak percobaan. Coba lagi 15 menit lagi.");
  try {
    const joined = await redeemSignupCode(code, {
      telegramUserId: BigInt(from.id),
      chatId: ctx.chat ? BigInt(ctx.chat.id) : null,
      username: from.username ?? null,
      firstName: from.first_name ?? null,
    });
    const link = await createSetupLink(joined.user.id);
    return ctx.reply(
      [
        `Selamat datang di Kasku, ${esc(from.first_name ?? "")}! 🎉`,
        `Ruang keuangan <b>${esc(joined.household.name)}</b> sudah dibuat khusus buat kamu. Datanya terpisah dari keluarga lain.`,
        "",
        "Langsung coba catat, mis. <code>makan siang 25rb</code> atau <code>gaji 8jt</code>.",
        "Rekening contoh (Tunai, BCA, GoPay, dll.) bisa kamu ubah atau hapus di dashboard.",
        "Mau ajak pasangan? Ketik /undang.",
        "",
        `Buat login dashboard web, atur email & kata sandi di sini (berlaku 24 jam, sekali pakai):\n${esc(link)}`,
        "",
        "Ketik /bantuan untuk contoh lainnya. Soal keamanan datamu: /privasi",
      ].join("\n"),
      HTML,
    );
  } catch (err) {
    recordFailure(key);
    return ctx.reply(toErrorPayload(err).message);
  }
}

/** Dipanggil middleware untuk pengguna Telegram yang belum tersambung dan mengirim kode sambung KST-. */
export async function linkWithCode(ctx: Context, code: string) {
  const from = ctx.from!;
  // Kunci rate limit sama dengan kode undangan & daftar: semua tebakan kode dihitung bareng.
  const key = `invite:${from.id}`;
  if (isRateLimited(key)) return ctx.reply("Terlalu banyak percobaan. Coba lagi 15 menit lagi.");
  try {
    const linked = await redeemTelegramLinkCode(code, {
      telegramUserId: BigInt(from.id),
      chatId: ctx.chat ? BigInt(ctx.chat.id) : null,
      username: from.username ?? null,
      firstName: from.first_name ?? null,
    });
    return ctx.reply(
      [
        `Sip, Telegram kamu sudah tersambung ke akun <b>${esc(linked.userName)}</b> (${esc(linked.householdName)}). ✅`,
        "",
        "Sekarang tinggal catat dari sini, mis. <code>makan siang 25rb</code> atau <code>gaji 8jt</code>.",
        "Ketik /bantuan untuk contoh lainnya.",
      ].join("\n"),
      HTML,
    );
  } catch (err) {
    recordFailure(key);
    return ctx.reply(toErrorPayload(err).message);
  }
}

/**
 * Urai argumen /kodedaftar: angka pertama = jumlah keluarga, kata "selamanya" (atau
 * "tanpabatas") = tanpa batas waktu, sisanya catatan.
 */
export function parseSignupArgs(raw: string): { maxUses: number; label: string | null; noExpiry: boolean } {
  let noExpiry = false;
  const rest = (raw ?? "").replace(/(^|\s)(selamanya|tanpa-?batas)(?=\s|$)/gi, () => {
    noExpiry = true;
    return " ";
  });
  const m = /^\s*(\d{1,3})?\s*(.*)$/s.exec(rest)!;
  return { maxUses: m[1] ? Number(m[1]) : 1, label: m[2]!.replace(/\s+/g, " ").trim() || null, noExpiry };
}

export async function cmdKodeDaftar(ctx: BotContext) {
  const args = parseSignupArgs(typeof ctx.match === "string" ? ctx.match : "");
  const c = await createSignupCode(ctx.state.svc, { maxUses: args.maxUses, label: args.label, noExpiry: args.noExpiry });
  return ctx.reply(
    [
      `Kode daftar keluarga baru (<b>${esc(c.label)}</b>):`,
      `<code>${esc(c.code)}</code>`,
      "",
      c.expiresAt
        ? `Bisa dipakai ${c.maxUses} keluarga, berlaku sampai ${esc(formatDateTime(c.expiresAt))}.`
        : `Bisa dipakai ${c.maxUses} keluarga, tanpa batas waktu (aktif sampai dicabut dari menu Admin server).`,
      `Peserta buka bot ini lalu kirim kodenya, atau isi di halaman Masuk dashboard: ${esc(env().APP_URL.replace(/\/$/, ""))}/login?kode=${esc(c.code)}`,
      "Mereka dapat ruang keuangan sendiri, nggak bisa lihat data kamu, dan ID Telegram-nya nggak perlu dimasukkan ke TELEGRAM_ALLOWED_USER_IDS.",
    ].join("\n"),
    HTML,
  );
}

/** Teks /privasi (sama isinya dengan halaman /privasi). Boleh dibaca siapa pun, termasuk calon peserta. */
export function privacyText(): string {
  const out = ["🔒 <b>Privasi di Kasku</b>"];
  for (const s of privacySections(process.env.KASKU_ADMIN_CONTACT)) {
    out.push("", `<b>${esc(s.title)}</b>`, ...s.points.map((p) => `• ${esc(p)}`));
  }
  out.push("", `Versi lengkap: ${esc(env().APP_URL.replace(/\/$/, ""))}/privasi`);
  return out.join("\n");
}

export async function cmdPrivasi(ctx: Context) {
  return ctx.reply(privacyText(), { ...HTML, link_preview_options: { is_disabled: true } });
}
