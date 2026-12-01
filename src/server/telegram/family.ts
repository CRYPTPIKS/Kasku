/**
 * Bot: anggota keluarga & dompet.
 *
 * - Kode undangan: pengguna Telegram baru mengirim "KSK-XXXXXX" (atau /start KSK-XXXXXX)
 *   → akunnya tersambung ke keluarga pemilik.
 * - /undang (pemilik): bikin kode undangan. /akun: tautan atur login dashboard.
 * - "transfer istri 5jt, dapur 4jt jajan 1jt" dan "setor dapur 500rb": pecah ke dompet,
 *   minta konfirmasi dulu (tombol wl:ok / wl:no / wl:src).
 * - Pengeluaran anggota tanpa rekening otomatis masuk Dapur/Pribadi sesuai kategori.
 */
import type { Context } from "grammy";
import { formatDateTime } from "@/lib/dates";
import { formatRupiah } from "@/lib/money";
import { normalizeText } from "@/lib/parsing/transaction-text";
import { parseWalletText } from "@/lib/parsing/wallet-text";
import { prisma } from "../db";
import type { ServiceContext } from "../context";
import { isOwner } from "../access";
import { isRateLimited, recordFailure } from "../auth/rate-limit";
import { toErrorPayload } from "../errors";
import { listAccounts } from "../services/accounts";
import {
  commitWalletTransfer,
  createInvite,
  createSetupLink,
  defaultTransferSource,
  familySummary,
  planWalletTransfer,
  redeemInvite,
  type WalletLeg,
} from "../services/family";

export { walletForExpense } from "../services/family";
import { esc } from "./format";
import type { BotContext } from "./handlers";

const HTML = { parse_mode: "HTML" as const };
const PENDING_TTL_MS = 30 * 60 * 1000;

// ---------------------------------------------------------------------------
// Bergabung lewat kode undangan
// ---------------------------------------------------------------------------

/** Dipanggil middleware untuk pengguna Telegram yang belum tersambung dan mengirim kode. */
export async function joinWithInvite(ctx: Context, code: string) {
  const from = ctx.from!;
  const key = `invite:${from.id}`;
  if (isRateLimited(key)) return ctx.reply("Terlalu banyak percobaan. Coba lagi 15 menit lagi.");
  try {
    const joined = await redeemInvite(code, {
      telegramUserId: BigInt(from.id),
      chatId: ctx.chat ? BigInt(ctx.chat.id) : null,
      username: from.username ?? null,
      firstName: from.first_name ?? null,
    });
    const link = await createSetupLink(joined.user.id);
    return ctx.reply(
      [
        `Selamat datang, ${esc(from.first_name ?? joined.label)}! 🎉 Akunmu sudah tersambung ke keluarga.`,
        "",
        `Dompetmu: <b>${esc(joined.wallets.dapur.name)}</b> (bersama) dan <b>${esc(joined.wallets.personal.name)}</b> (cuma kamu yang lihat rinciannya).`,
        "Catat pengeluaran seperti biasa, mis. <code>sayur 25rb</code> → otomatis dari Dapur, <code>skincare 120rb</code> → dari dompet pribadi.",
        "",
        `Buat login dashboard web, atur email & kata sandi di sini (berlaku 24 jam, sekali pakai):\n${esc(link)}`,
        "",
        "Ketik /bantuan untuk contoh lainnya.",
      ].join("\n"),
      HTML,
    );
  } catch (err) {
    recordFailure(key);
    return ctx.reply(toErrorPayload(err).message);
  }
}

// ---------------------------------------------------------------------------
// Perintah
// ---------------------------------------------------------------------------

export async function cmdUndang(ctx: BotContext) {
  const label = (typeof ctx.match === "string" ? ctx.match : "").trim() || "Istri";
  const inv = await createInvite(ctx.state.svc, { label });
  return ctx.reply(
    [
      `Kode undangan untuk <b>${esc(inv.label)}</b>:`,
      `<code>${esc(inv.code)}</code>`,
      "",
      `Minta ${esc(inv.label.toLowerCase())} buka bot ini di Telegram-nya lalu kirim kode itu. Berlaku sampai ${esc(formatDateTime(inv.expiresAt))}, sekali pakai.`,
      "Dompet <b>Dapur</b> (bersama) dan dompet pribadinya dibuat otomatis.",
    ].join("\n"),
    HTML,
  );
}

export async function cmdAkun(ctx: BotContext) {
  const link = await createSetupLink(ctx.state.svc.userId!);
  return ctx.reply(`Atur email & kata sandi dashboard di sini (berlaku 24 jam, sekali pakai):\n${esc(link)}`, HTML);
}

/** Baris dompet & total pasangan untuk /saldo dan /dompet. */
export async function familyLines(svc: ServiceContext): Promise<string[]> {
  const f = await familySummary(svc);
  const out: string[] = [];
  if (f.wallets.length) {
    out.push("<b>Dompet keluarga</b>");
    for (const w of f.wallets) out.push(`• ${esc(w.name)}${w.walletKind === "dapur" ? " (bersama)" : ""}: <b>${esc(formatRupiah(w.balance))}</b>`);
  }
  if (f.partners.length) {
    if (out.length) out.push("");
    out.push("<b>Pasangan</b> <i>(total saja)</i>");
    for (const p of f.partners) {
      out.push(`• ${esc(p.name)}: saldo ${esc(formatRupiah(p.balance))}, keluar bulan ini ${esc(formatRupiah(p.monthExpense))}`);
    }
  }
  return out;
}

export async function cmdDompet(ctx: BotContext) {
  const lines = await familyLines(ctx.state.svc);
  if (!lines.length) {
    return ctx.reply(
      isOwner(ctx.state.svc) ? "Belum ada dompet keluarga. Undang anggota dulu dengan /undang." : "Belum ada dompet keluarga.",
      HTML,
    );
  }
  return ctx.reply(lines.join("\n"), HTML);
}

// ---------------------------------------------------------------------------
// Pengeluaran anggota → dompet
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// Transfer gajian dipecah & setor Dapur
// ---------------------------------------------------------------------------

interface WalletPayload {
  legs: WalletLeg[];
  fromAccountId: string | null;
}

function legsText(p: WalletPayload, fromName: string | null) {
  const total = p.legs.reduce((a, l) => a + l.amount, 0);
  return [
    "<b>Transfer ke dompet keluarga</b>",
    ...p.legs.map((l) => `• ${esc(l.toName)}: <b>${esc(formatRupiah(l.amount))}</b>`),
    `Total: <b>${esc(formatRupiah(total))}</b>`,
    `Dari: ${fromName ? `<b>${esc(fromName)}</b>` : "<i>belum dipilih</i>"}`,
  ].join("\n");
}

async function showWalletPending(ctx: BotContext, id: string, p: WalletPayload, note?: string, edit = false) {
  const svc = ctx.state.svc;
  const accounts = await listAccounts(svc);
  const from = p.fromAccountId ? accounts.find((a) => a.id === p.fromAccountId) : null;
  const targets = new Set(p.legs.map((l) => l.toAccountId));
  const text = (note ? `${note}\n\n` : "") + legsText(p, from?.name ?? null) + (from ? "" : "\n\n<b>Dari rekening mana?</b>");
  const keyboard = from
    ? [
        [
          { text: "✅ Simpan", callback_data: `wl:ok:${id}` },
          { text: "Ganti rekening", callback_data: `wl:pick:${id}` },
        ],
        [{ text: "Batal", callback_data: `wl:no:${id}` }],
      ]
    : chunk(
        accounts.filter((a) => !targets.has(a.id) && !a.businessId).map((a, i) => ({ text: a.name, callback_data: `wl:src:${id}:${i}` })),
        2,
      ).concat([[{ text: "Batal", callback_data: `wl:no:${id}` }]]);
  const extra = { ...HTML, reply_markup: { inline_keyboard: keyboard } };
  if (edit && ctx.callbackQuery?.message) {
    try {
      await ctx.editMessageText(text, extra);
      return;
    } catch {
      /* kirim baru */
    }
  }
  await ctx.reply(text, extra);
}

function chunk<T>(arr: T[], n: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < arr.length; i += n) out.push(arr.slice(i, i + n));
  return out;
}

function matchAccount(hint: string | null, accounts: { id: string; name: string; aliases: string[] }[]) {
  if (!hint) return null;
  const h = normalizeText(hint);
  const hit = accounts.filter((a) => [a.name, ...a.aliases].map(normalizeText).some((t) => t && (h === t || h.startsWith(`${t} `) || h.split(" ").includes(t))));
  return hit.length === 1 ? hit[0]!.id : null;
}

/** Tangani perintah dompet; true bila pesan sudah ditangani. */
export async function handleWalletText(ctx: BotContext, text: string): Promise<boolean> {
  const cmd = parseWalletText(text);
  if (!cmd) return false;
  if (cmd.kind === "error") {
    await ctx.reply(cmd.message, HTML);
    return true;
  }
  const svc = ctx.state.svc;
  const accounts = await listAccounts(svc);
  const parts = cmd.kind === "deposit" ? [{ target: "dapur" as const, amount: cmd.amount }] : cmd.parts;
  const legs = await planWalletTransfer(svc, parts);
  const targets = new Set(legs.map((l) => l.toAccountId));
  const candidates = accounts.filter((a) => !targets.has(a.id));
  const fromAccountId = matchAccount(cmd.fromHint, candidates) ?? (await defaultTransferSource(svc));
  const payload: WalletPayload = { legs, fromAccountId: fromAccountId && !targets.has(fromAccountId) ? fromAccountId : null };
  const row = await prisma.telegramPendingAction.create({
    data: {
      telegramUserId: ctx.state.telegramUserId,
      householdId: svc.householdId,
      kind: "wallet_transfer",
      payload: payload as never,
      expiresAt: new Date(Date.now() + PENDING_TTL_MS),
    },
  });
  const note = cmd.kind === "split" && cmd.defaultedToDapur ? "Nggak ada pecahan, jadi semuanya ke Dapur. Mau dipecah? Kirim ulang mis. <code>transfer istri 5jt, dapur 4jt jajan 1jt</code>" : undefined;
  await showWalletPending(ctx, row.id, payload, note);
  return true;
}

export async function handleWalletCallback(ctx: BotContext, action: string, id: string, arg: string | undefined) {
  const svc = ctx.state.svc;
  const row = await prisma.telegramPendingAction.findFirst({
    where: { id, kind: "wallet_transfer", telegramUserId: ctx.state.telegramUserId, householdId: svc.householdId, expiresAt: { gt: new Date() } },
  });
  if (!row) {
    await ctx.answerCallbackQuery({ text: "Sudah kedaluwarsa. Kirim ulang pesannya ya.", show_alert: true });
    return;
  }
  const p = row.payload as unknown as WalletPayload;
  try {
    switch (action) {
      case "src": {
        const accounts = await listAccounts(svc);
        const targets = new Set(p.legs.map((l) => l.toAccountId));
        const acc = accounts.filter((a) => !targets.has(a.id) && !a.businessId)[Number(arg)];
        if (!acc) return ctx.answerCallbackQuery();
        p.fromAccountId = acc.id;
        await prisma.telegramPendingAction.update({ where: { id }, data: { payload: p as never } });
        await ctx.answerCallbackQuery({ text: "Rekening dipilih." });
        return showWalletPending(ctx, id, p, undefined, true);
      }
      case "pick": {
        p.fromAccountId = null;
        await ctx.answerCallbackQuery();
        return showWalletPending(ctx, id, p, undefined, true);
      }
      case "ok": {
        if (!p.fromAccountId) return ctx.answerCallbackQuery({ text: "Pilih rekening dulu ya." });
        const accounts = await listAccounts(svc);
        const fromName = accounts.find((a) => a.id === p.fromAccountId)?.name ?? null;
        await commitWalletTransfer(svc, p.fromAccountId, p.legs);
        await prisma.telegramPendingAction.delete({ where: { id } });
        await ctx.answerCallbackQuery({ text: "Tersimpan ✅" });
        const lines = await familyLines(svc);
        return ctx.editMessageText(`${legsText(p, fromName)}\nStatus: ✅ tersimpan${lines.length ? `\n\n${lines.join("\n")}` : ""}`, HTML);
      }
      case "no": {
        await prisma.telegramPendingAction.delete({ where: { id } });
        await ctx.answerCallbackQuery({ text: "Dibatalkan." });
        return ctx.editMessageText("Transfer ke dompet dibatalkan, tidak ada yang dicatat.");
      }
      default:
        return ctx.answerCallbackQuery();
    }
  } catch (err) {
    await ctx.answerCallbackQuery({ text: toErrorPayload(err).message.slice(0, 190), show_alert: true }).catch(() => undefined);
  }
}
