/**
 * Bot: anggota keluarga & dompet.
 *
 * - Kode undangan: pengguna Telegram baru mengirim "KSK-XXXXXX" (atau /start KSK-XXXXXX)
 *   → akunnya tersambung ke keluarga pemilik.
 * - /undang (pemilik): bikin kode undangan. /akun: tautan atur login dashboard.
 * - "transfer istri 5jt, dapur 4jt jajan 1jt": uang dapur & jajan ke dompet pribadi istri,
 *   minta konfirmasi dulu (tombol wl:ok / wl:no / wl:src).
 * - Pengeluaran anggota tanpa rekening otomatis dari dompet pribadinya; tanda Dapur
 *   ikut kategori atau kata "dapur"/"pribadi" di pesan.
 * - /dapur: total & rincian belanja Dapur bulan ini + sisa anggaran Dapur (buat berdua).
 */
import type { Context } from "grammy";
import { formatDate, formatDateTime } from "@/lib/dates";
import { formatRupiah } from "@/lib/money";
import { parseAmount } from "@/lib/parsing/amount";
import { normalizeText } from "@/lib/parsing/transaction-text";
import { parseWalletText } from "@/lib/parsing/wallet-text";
import { prisma } from "../db";
import type { ServiceContext } from "../context";
import { isOwner } from "../access";
import { isRateLimited, recordFailure } from "../auth/rate-limit";
import { toErrorPayload } from "../errors";
import { listAccounts } from "../services/accounts";
import { dapurSummary, setDapurBudget, type DapurSummary } from "../services/dapur";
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

export { expenseDefaults } from "../services/family";
import { dapurLine, esc } from "./format";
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
        `Dompetmu: <b>${esc(joined.wallets.personal.name)}</b> (cuma kamu yang lihat rinciannya).`,
        "Catat pengeluaran seperti biasa, mis. <code>sayur 25rb</code> → otomatis ditandai 🍳 <b>Dapur</b> (belanja bersama, kelihatan berdua), <code>skincare 120rb</code> → pribadi.",
        "Cek belanja Dapur bulan ini & sisa anggarannya: /dapur",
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
      "Dompet pribadinya dibuat otomatis. Belanja kategori Dapur dari kalian berdua otomatis masuk hitungan /dapur.",
    ].join("\n"),
    HTML,
  );
}

export async function cmdAkun(ctx: BotContext) {
  const link = await createSetupLink(ctx.state.svc.userId!);
  return ctx.reply(`Atur email & kata sandi dashboard di sini (berlaku 24 jam, sekali pakai):\n${esc(link)}`, HTML);
}

/** Baris Dapur, dompet pribadi & total pasangan untuk /saldo dan /dompet. */
export async function familyLines(svc: ServiceContext): Promise<string[]> {
  const [f, d] = await Promise.all([familySummary(svc), dapurSummary(svc, { limit: 0 })]);
  const out: string[] = [];
  const dl = f.partners.length || f.wallets.length ? dapurLine(d) : null;
  if (dl) out.push(dl);
  if (f.wallets.length) {
    if (out.length) out.push("");
    out.push("<b>Dompet pribadi</b>");
    for (const w of f.wallets) out.push(`• ${esc(w.name)}: <b>${esc(formatRupiah(w.balance))}</b>`);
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

/** Teks /dapur: total, anggaran, siapa belanja, kategori, rincian terakhir. */
export function dapurText(d: DapurSummary): string {
  const out = [`🍳 <b>Belanja Dapur bulan ini</b>`, `Total: <b>${esc(formatRupiah(d.spent))}</b> (${d.count} transaksi)`];
  if (d.budget !== null && d.remaining !== null) {
    out.push(`Anggaran: ${esc(formatRupiah(d.budget))} · terpakai ${Math.round(d.ratio * 100)}%`);
    out.push(
      d.remaining >= 0
        ? `Sisa: <b>${esc(formatRupiah(d.remaining))}</b>${d.dailyAllowance > 0 ? `, sekitar ${esc(formatRupiah(Math.floor(d.dailyAllowance)))}/hari` : ""}`
        : `⚠️ Sudah lebih <b>${esc(formatRupiah(-d.remaining))}</b> dari anggaran.`,
    );
  } else {
    out.push("<i>Belum ada anggaran Dapur. Atur: <code>/dapur 4jt</code></i>");
  }
  if (d.byPerson.length > 1) out.push("", "Yang belanja:", ...d.byPerson.map((p) => `• ${esc(p.name)}: ${esc(formatRupiah(p.total))}`));
  if (d.byCategory.length) out.push("", "Per kategori:", ...d.byCategory.slice(0, 5).map((c) => `• ${esc(`${c.icon ?? ""} ${c.name}`.trim())}: ${esc(formatRupiah(c.total))}`));
  if (d.items.length) {
    out.push("", "Terakhir:");
    for (const t of d.items) {
      const who = t.createdBy ? ` · ${esc(t.createdBy)}` : "";
      out.push(`• ${esc(formatDate(t.occurredAt))} ${esc(t.description || t.category?.name || "Belanja")}: ${esc(formatRupiah(t.amount))}${who}`);
    }
  }
  return out.join("\n");
}

/** /dapur → ringkasan; /dapur 4jt → atur anggaran total Dapur per bulan; /dapur 0 → hapus. */
export async function cmdDapur(ctx: BotContext) {
  const svc = ctx.state.svc;
  const arg = (typeof ctx.match === "string" ? ctx.match : "").replace(/^\s*anggaran\s*/i, "").trim();
  let note = "";
  if (arg) {
    const amount = /^(?:0|hapus|nol)$/i.test(arg) ? 0 : parseAmount(arg);
    if (amount === null) return ctx.reply("Nominalnya belum kebaca. Contoh: <code>/dapur 4jt</code> (atau <code>/dapur 0</code> buat hapus anggaran).", HTML);
    await setDapurBudget(svc, { amount });
    note = amount > 0 ? `✅ Anggaran Dapur diatur <b>${esc(formatRupiah(amount))}</b>/bulan.\n\n` : "✅ Anggaran Dapur dihapus.\n\n";
  }
  return ctx.reply(note + dapurText(await dapurSummary(svc, { limit: 10 })), HTML);
}

// ---------------------------------------------------------------------------
// Transfer gajian/uang dapur ke dompet pasangan
// ---------------------------------------------------------------------------

interface WalletPayload {
  legs: WalletLeg[];
  fromAccountId: string | null;
}

function legsText(p: WalletPayload, fromName: string | null) {
  const total = p.legs.reduce((a, l) => a + l.amount, 0);
  return [
    `<b>Transfer ke ${esc(p.legs[0]?.toName ?? "dompet pasangan")}</b>`,
    ...p.legs.map((l) => `• ${esc(l.description)}: <b>${esc(formatRupiah(l.amount))}</b>`),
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
  if (cmd.kind === "deposit") {
    await ctx.reply(
      "Dapur sekarang bukan dompet lagi, jadi nggak perlu diisi 🙂 Catat aja belanjanya (mis. <code>sayur 25rb</code>), uangnya kepotong dari rekening/dompet yang kamu pakai dan otomatis masuk hitungan /dapur.",
      HTML,
    );
    return true;
  }
  const svc = ctx.state.svc;
  const accounts = await listAccounts(svc);
  const legs = await planWalletTransfer(svc, cmd.parts);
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
  const note = cmd.defaultedToDapur ? "Nggak ada pecahan, jadi semuanya dicatat uang dapur. Mau dipecah? Kirim ulang mis. <code>transfer istri 5jt, dapur 4jt jajan 1jt</code>" : undefined;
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
        return ctx.editMessageText("Transfer dibatalkan, tidak ada yang dicatat.");
      }
      default:
        return ctx.answerCallbackQuery();
    }
  } catch (err) {
    await ctx.answerCallbackQuery({ text: toErrorPayload(err).message.slice(0, 190), show_alert: true }).catch(() => undefined);
  }
}
