/**
 * Transaksi berulang di bot: /berulang (daftar), "berulang kos 1,5jt tiap tgl 5 pakai bca"
 * (buat aturan), tombol Lewati pada draf jatuh tempo, dan hapus aturan.
 */
import { InlineKeyboard } from "grammy";
import { formatDate } from "@/lib/dates";
import { formatRupiah } from "@/lib/money";
import { describeSchedule, parseRecurringText } from "@/lib/recurring";
import { parseTransactionText, type ParserContext } from "@/lib/parsing/transaction-text";
import { toErrorPayload } from "../errors";
import { createRecurringRule, deleteRecurringRule, listRecurringRules, scheduleOf } from "../services/recurring";
import { deleteTransaction, getTransaction } from "../services/transactions";
import { esc } from "./format";
import type { BotContext } from "./handlers";

const HTML = { parse_mode: "HTML" as const };

export const RECURRING_PREFIX = /^(berulang|langganan|rutin)\b/i;

const EXAMPLE = "Contoh: <code>berulang kos 1,5jt tiap tgl 5 pakai bca</code>, <code>langganan spotify 55rb tiap tgl 12 dari bca</code>, <code>berulang arisan 200rb tiap senin pakai cash</code>.";

export async function cmdBerulang(ctx: BotContext) {
  const rules = await listRecurringRules(ctx.state.svc);
  if (rules.length === 0) return ctx.reply(`Belum ada transaksi berulang.\n${EXAMPLE}\nCicilan hutang bisa diatur di dashboard → Berulang.`, HTML);
  const lines = rules.map((r) => {
    const status = r.isActive ? `berikutnya ${esc(formatDate(r.nextDueAt))}` : "<i>nonaktif</i>";
    const left = r.remainingCount !== null && r.isActive ? `, sisa ${r.remainingCount}×` : "";
    return `• <b>${esc(r.name)}</b> ${esc(formatRupiah(Number(r.amount)))}, ${esc(describeSchedule(scheduleOf(r)))} (${status}${left})`;
  });
  return ctx.reply(`<b>Transaksi berulang</b>\n${lines.join("\n")}\n\nAtur/hapus di dashboard → Berulang.`, HTML);
}

/** Buat aturan dari teks. Mengembalikan false bila teks bukan perintah berulang. */
export async function handleRecurringText(ctx: BotContext, text: string, parserCtx: ParserContext): Promise<boolean> {
  if (!RECURRING_PREFIX.test(text)) return false;
  const body = text.replace(RECURRING_PREFIX, "").trim();
  const sched = parseRecurringText(body.toLowerCase().replace(/\s+/g, " "));
  if (!sched) {
    await ctx.reply(`Jadwalnya belum ketemu. Tambahkan misalnya <i>tiap tgl 5</i>, <i>tiap senin</i>, atau <i>tiap tahun 17 agustus</i>.\n${EXAMPLE}`, HTML);
    return true;
  }
  let parsed = parseTransactionText(sched.rest, parserCtx);
  if (!parsed.intent || !["expense", "income", "transfer"].includes(parsed.intent)) parsed = parseTransactionText(`bayar ${sched.rest}`, parserCtx);
  const type = parsed.intent as "expense" | "income" | "transfer";
  const missing: string[] = [];
  if (!parsed.amount) missing.push("nominal");
  if (type !== "income" && !parsed.fromAccountId) missing.push("rekening (mis. <i>pakai bca</i>)");
  if (type !== "expense" && !parsed.toAccountId) missing.push("rekening tujuan");
  if (type !== "transfer" && !parsed.categoryId) missing.push("kategori (tulis lebih jelas, mis. <i>sewa kos</i>)");
  if (missing.length) {
    await ctx.reply(`Masih kurang: ${missing.join(", ")}.\n${EXAMPLE}`, HTML);
    return true;
  }
  const name = (parsed.description || sched.rest).replace(/\s+/g, " ").trim().slice(0, 80) || "Transaksi berulang";
  try {
    const rule = await createRecurringRule(ctx.state.svc, {
      name: name.charAt(0).toUpperCase() + name.slice(1),
      type,
      amount: parsed.amount!,
      categoryId: parsed.categoryId,
      fromAccountId: type === "income" ? null : parsed.fromAccountId,
      toAccountId: type === "expense" ? null : parsed.toAccountId,
      frequency: sched.frequency,
      day: sched.day,
      month: sched.month ?? null,
      count: sched.count,
    });
    const left = rule.remainingCount ? `, ${rule.remainingCount}×` : "";
    await ctx.reply(
      `🔁 Tersimpan: <b>${esc(rule.name)}</b> ${esc(formatRupiah(Number(rule.amount)))}, ${esc(describeSchedule(scheduleOf(rule)))}${left}.\nPertama ${esc(formatDate(rule.nextDueAt))}. Tiap jatuh tempo aku kirim draf untuk kamu konfirmasi.`,
      { ...HTML, reply_markup: new InlineKeyboard().text("🗑 Hapus aturan ini", `rec:delrule:${rule.id}`) },
    );
  } catch (err) {
    await ctx.reply(esc(toErrorPayload(err).message), HTML);
  }
  return true;
}

export async function handleRecurringCallback(ctx: BotContext, action: string, id: string) {
  const svc = ctx.state.svc;
  try {
    if (action === "skip") {
      const t = await getTransaction(svc, id).catch(() => null);
      if (!t) {
        await ctx.answerCallbackQuery({ text: "Sudah dilewati." });
        return;
      }
      if (t.status === "confirmed") {
        await ctx.answerCallbackQuery({ text: "Sudah dicatat, tidak bisa dilewati." });
        return;
      }
      await deleteTransaction(svc, id);
      await ctx.answerCallbackQuery({ text: "Dilewati." });
      await ctx.editMessageText(`⏭ <b>${esc(t.description ?? "Transaksi berulang")}</b> ${esc(formatRupiah(Number(t.amount)))} dilewati untuk jadwal ini.`, HTML).catch(() => undefined);
      return;
    }
    if (action === "delrule") {
      await deleteRecurringRule(svc, id);
      await ctx.answerCallbackQuery({ text: "Aturan dihapus." });
      await ctx.editMessageText("🗑 Aturan transaksi berulang dihapus.", HTML).catch(() => undefined);
      return;
    }
    await ctx.answerCallbackQuery();
  } catch (err) {
    await ctx.answerCallbackQuery({ text: toErrorPayload(err).message.slice(0, 190) });
  }
}
