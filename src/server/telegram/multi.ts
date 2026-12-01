/**
 * Satu pesan berisi beberapa transaksi ("beli susu 20rb, terus telur 28rb").
 *
 * Tiap bagian dibuat sebagai draf biasa, lalu daftar idnya disimpan di
 * TelegramPendingAction (kind "multi_tx", 30 menit) supaya tombol bisa
 * memilih rekening / menyimpan semuanya sekaligus.
 * callback_data: mt:<aksi>:<pendingId>[:<arg>] (≤ 64 byte).
 */
import { InlineKeyboard } from "grammy";
import { formatDate } from "@/lib/dates";
import { formatRupiah } from "@/lib/money";
import type { ParsedTransaction } from "@/lib/parsing/transaction-text";
import { prisma } from "../db";
import { AppError, toErrorPayload } from "../errors";
import { logger } from "../logger";
import { listAccounts } from "../services/accounts";
import { createTransaction, deleteTransaction, getTransaction, type TransactionWithRelations } from "../services/transactions";
import { esc } from "./format";
import { notifyBudgetAfterSave } from "./finance-handlers";
import type { BotContext } from "./handlers";
import { askMissing, learnCategory, patchTransaction, showTransaction } from "./handlers";

const HTML = { parse_mode: "HTML" as const };
const PENDING_TTL_MS = 30 * 60 * 1000;

interface MultiPayload {
  ids: string[];
}

function accountOf(t: TransactionWithRelations) {
  return t.type === "expense" ? t.fromAccount : t.toAccount;
}

function summary(items: TransactionWithRelations[], note?: string) {
  const mixed = new Set(items.map((t) => t.type)).size > 1;
  const lines: string[] = [];
  if (note) lines.push(note, "");
  lines.push(`🧾 <b>${items.length} transaksi dari satu pesan</b>`, "");
  items.forEach((t, i) => {
    const kind = mixed ? (t.type === "income" ? "➕ " : "➖ ") : "";
    lines.push(`${i + 1}. ${kind}${esc(t.description || "(tanpa keterangan)")}: <b>${esc(formatRupiah(Number(t.amount)))}</b>`);
    lines.push(`    ${t.category ? esc(`${t.category.icon ?? ""} ${t.category.name}`.trim()) : "<i>kategori belum dipilih</i>"}${t.type === "expense" && t.dapur ? " · 🍳 Dapur" : ""}`);
  });
  lines.push("");
  const sum = (type: string) => items.filter((t) => t.type === type).reduce((a, t) => a + Number(t.amount), 0);
  if (items.some((t) => t.type === "expense")) lines.push(`Total pengeluaran: <b>${esc(formatRupiah(sum("expense")))}</b>`);
  if (items.some((t) => t.type === "income")) lines.push(`Total pemasukan: <b>${esc(formatRupiah(sum("income")))}</b>`);
  const accs = [...new Set(items.map((t) => accountOf(t)?.name ?? null))];
  lines.push(`Rekening: ${accs.length === 1 && accs[0] ? esc(accs[0]) : accs.every((a) => !a) ? "belum dipilih" : esc(accs.map((a) => a ?? "?").join(", "))}`);
  lines.push(`Tanggal: ${esc(formatDate(items[0]!.occurredAt))}`);
  const saved = items.every((t) => t.status === "confirmed");
  lines.push(saved ? "Status: ✅ tersimpan" : "Status: <i>draf, belum disimpan</i>");
  return lines.join("\n");
}

function keyboard(pid: string) {
  return new InlineKeyboard()
    .text("Pilih rekening", `mt:acc:${pid}`)
    .text("✅ Simpan semua", `mt:save:${pid}`)
    .row()
    .text("Ubah satu-satu", `mt:each:${pid}`)
    .text("🗑 Batal", `mt:no:${pid}`);
}

/** Buat draf untuk tiap bagian dan tampilkan ringkasannya. */
export async function startMulti(ctx: BotContext, parts: (ParsedTransaction & { dapur?: boolean | null })[]) {
  const svc = ctx.state.svc;
  const items: TransactionWithRelations[] = [];
  for (const p of parts) {
    items.push(
      await createTransaction(
        svc,
        {
          type: p.intent as "income" | "expense",
          status: "draft",
          amount: p.amount!,
          occurredAt: p.occurredAt,
          description: p.description || null,
          categoryId: p.categoryId,
          fromAccountId: p.intent === "expense" ? p.fromAccountId : null,
          toAccountId: p.intent === "income" ? p.toAccountId : null,
          dapur: p.intent === "expense" ? (p.dapur ?? null) : null,
        },
        { source: "telegram_text" },
      ),
    );
  }
  const pending = await prisma.telegramPendingAction.create({
    data: {
      telegramUserId: ctx.state.telegramUserId,
      householdId: svc.householdId,
      kind: "multi_tx",
      payload: { ids: items.map((t) => t.id) } satisfies MultiPayload,
      expiresAt: new Date(Date.now() + PENDING_TTL_MS),
    },
  });
  await ctx.reply(summary(items), { ...HTML, reply_markup: keyboard(pending.id) });
}

async function loadMulti(ctx: BotContext, pid: string) {
  const row = await prisma.telegramPendingAction.findFirst({
    where: { id: pid, kind: "multi_tx", telegramUserId: ctx.state.telegramUserId, householdId: ctx.state.svc.householdId, expiresAt: { gt: new Date() } },
  });
  if (!row) return null;
  const ids = (row.payload as unknown as MultiPayload).ids ?? [];
  const items = (await Promise.all(ids.map((id) => getTransaction(ctx.state.svc, id).catch(() => null)))).filter(
    (t): t is TransactionWithRelations => Boolean(t && !t.deletedAt),
  );
  return { row, items };
}

async function edit(ctx: BotContext, text: string, reply_markup?: InlineKeyboard) {
  try {
    await ctx.editMessageText(text, { ...HTML, reply_markup });
  } catch {
    await ctx.reply(text, { ...HTML, reply_markup });
  }
}

export async function handleMultiCallback(ctx: BotContext, action: string, pid: string, arg: string | undefined) {
  const svc = ctx.state.svc;
  try {
    const m = await loadMulti(ctx, pid);
    if (!m || m.items.length === 0) {
      await ctx.answerCallbackQuery({ text: "Sudah kedaluwarsa. Drafnya tetap ada di dashboard, atau kirim ulang pesannya.", show_alert: true });
      return;
    }
    let { items } = m;
    switch (action) {
      case "acc": {
        const kb = new InlineKeyboard();
        (await listAccounts(svc)).forEach((a, i) => {
          kb.text(a.name.slice(0, 30), `mt:seta:${pid}:${a.id}`);
          if ((i + 1) % 3 === 0) kb.row();
        });
        kb.row().text("« Kembali", `mt:back:${pid}`);
        await ctx.answerCallbackQuery();
        return edit(ctx, `${summary(items)}\n\n<b>Pilih rekening untuk semua:</b>`, kb);
      }
      case "seta": {
        if (!arg) return ctx.answerCallbackQuery();
        const acc = await prisma.account.findFirst({ where: { id: arg, householdId: svc.householdId, isArchived: false } });
        if (!acc) throw new AppError("Rekening tidak ditemukan.");
        items = await Promise.all(
          items.map((t) =>
            t.status !== "draft" ? t : patchTransaction(svc, t.id, t.type === "expense" ? { fromAccountId: acc.id } : { toAccountId: acc.id }),
          ),
        );
        await ctx.answerCallbackQuery({ text: "Rekening dipilih." });
        return edit(ctx, summary(items), keyboard(pid));
      }
      case "save": {
        const drafts = items.filter((t) => t.status === "draft");
        if (drafts.some((t) => !accountOf(t))) {
          await ctx.answerCallbackQuery({ text: "Pilih rekening dulu ya." });
          return handleMultiCallback(ctx, "acc", pid, undefined);
        }
        const ready = drafts.filter((t) => t.categoryId || t.splits.length);
        const needCat = drafts.filter((t) => !t.categoryId && !t.splits.length);
        const saved = new Map<string, TransactionWithRelations>();
        for (const t of ready) {
          const s = await patchTransaction(svc, t.id, { status: "confirmed" });
          await learnCategory(svc, s).catch(() => undefined);
          saved.set(s.id, s);
        }
        items = items.map((t) => saved.get(t.id) ?? t);
        await prisma.telegramPendingAction.delete({ where: { id: pid } }).catch(() => undefined);
        await ctx.answerCallbackQuery({ text: ready.length ? "Tersimpan ✅" : "Lengkapi kategori dulu ya." });
        const note = needCat.length ? `${ready.length} tersimpan. ${needCat.length} lagi perlu kategori, pilih di bawah:` : undefined;
        await edit(ctx, summary(items, note));
        for (const t of needCat) await askMissing(ctx, t);
        if (ready.some((t) => t.type === "expense")) await notifyBudgetAfterSave(ctx);
        return;
      }
      case "each": {
        await prisma.telegramPendingAction.delete({ where: { id: pid } }).catch(() => undefined);
        await ctx.answerCallbackQuery();
        await edit(ctx, `Dipecah jadi ${items.length} draf terpisah, ubah dan simpan satu per satu di bawah.`);
        for (const t of items) if (!(t.status === "draft" && (await askMissing(ctx, t)))) await showTransaction(ctx, t);
        return;
      }
      case "no": {
        for (const t of items) if (t.status === "draft") await deleteTransaction(svc, t.id);
        await prisma.telegramPendingAction.delete({ where: { id: pid } }).catch(() => undefined);
        await ctx.answerCallbackQuery({ text: "Dibatalkan." });
        return edit(ctx, "Dibatalkan, tidak ada yang dicatat.");
      }
      case "back": {
        await ctx.answerCallbackQuery();
        return edit(ctx, summary(items), keyboard(pid));
      }
      default:
        return ctx.answerCallbackQuery();
    }
  } catch (err) {
    const payload = toErrorPayload(err);
    if (payload.code === "internal") logger.error("Callback multi transaksi gagal", { err, action });
    await ctx.answerCallbackQuery({ text: payload.message.slice(0, 190), show_alert: true }).catch(() => undefined);
  }
}
