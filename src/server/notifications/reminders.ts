/**
 * Pengingat: cicilan/hutang jatuh tempo, anggaran yang mencapai 80%/100%,
 * lonjakan kategori, serta ringkasan harian/mingguan (lihat summaries.ts).
 *
 * 1. generateReminders() membuat baris Notification (unik per dedupeKey, jadi aman
 *    dijalankan berulang kali).
 * 2. deliverPendingNotifications() mengirimnya ke chat Telegram pemilik, hanya
 *    pukul 07.00–21.00 WIB agar tidak mengganggu malam hari.
 * Dijalankan berkala oleh worker (BullMQ) atau `npm run reminders` lewat cron.
 */
import type { Prisma } from "@prisma/client";
import { formatDate, jakartaDayDiff, jakartaParts } from "@/lib/dates";
import { formatRupiah } from "@/lib/money";
import type { ServiceContext } from "../context";
import { prisma } from "../db";
import { logger } from "../logger";
import { claimBudgetAlerts, type BudgetAlert } from "../services/budgets";
import { claimDapurAlert, type DapurAlert } from "../services/dapur";
import { upcomingDebtDues } from "../services/debts";
import { pruneImportBatches } from "../services/bank-import";
import { debtsWithActiveRecurring, generateRecurringDrafts, recurringKeyboard, staleRecurringDrafts } from "../services/recurring";
import { categoryTrends } from "../services/trends";
import { esc } from "../telegram/format";
import { dailySummaryText, dueSummaries, spikeAlertText, weeklySummaryText } from "./summaries";

export type NotificationSender = (chatId: bigint, html: string, replyMarkup?: unknown) => Promise<void>;

export const QUIET_START_HOUR = 21;
export const QUIET_END_HOUR = 7;

export function isQuietHour(now = new Date()) {
  const h = jakartaParts(now).hour;
  return h >= QUIET_START_HOUR || h < QUIET_END_HOUR;
}

async function ownerContext(householdId: string): Promise<ServiceContext | null> {
  const owner = await prisma.householdMember.findFirst({ where: { householdId, role: "owner" }, orderBy: { createdAt: "asc" } });
  return owner ? { householdId, userId: owner.userId, role: "owner", source: "system" } : null;
}

export function budgetAlertText(a: BudgetAlert) {
  const s = a.status;
  const pct = Math.round(s.ratio * 100);
  if (a.threshold === 100) {
    return `🚨 Anggaran <b>${esc(s.name)}</b> sudah terlampaui: ${esc(formatRupiah(s.spent))} dari ${esc(formatRupiah(s.amount))} (${pct}%).`;
  }
  return `⚠️ Anggaran <b>${esc(s.name)}</b> sudah terpakai ${pct}%: ${esc(formatRupiah(s.spent))} dari ${esc(formatRupiah(s.amount))}. Sisa ${esc(formatRupiah(s.remaining))}.`;
}

export function dapurAlertText(a: DapurAlert) {
  const s = a.summary;
  const pct = Math.round(s.ratio * 100);
  if (a.threshold === 100) {
    return `🚨 Anggaran <b>Dapur</b> bulan ini sudah terlampaui: ${esc(formatRupiah(s.spent))} dari ${esc(formatRupiah(s.budget ?? 0))} (${pct}%). Rincian: /dapur`;
  }
  return `⚠️ Anggaran <b>Dapur</b> sudah terpakai ${pct}%: ${esc(formatRupiah(s.spent))} dari ${esc(formatRupiah(s.budget ?? 0))}. Sisa ${esc(formatRupiah(s.remaining ?? 0))}. Rincian: /dapur`;
}

/** Kabari semua anggota (kecuali `skipUserId`, yang sudah dibalas langsung oleh bot). */
export async function queueDapurAlert(householdId: string, a: DapurAlert, now = new Date(), skipUserId: string | null = null) {
  const members = await prisma.householdMember.findMany({ where: { householdId }, select: { userId: true } });
  for (const m of members) {
    if (m.userId === skipUserId) continue;
    await insertNotification(householdId, m.userId, now, {
      kind: a.threshold === 100 ? "budget_100" : "budget_80",
      title: "Anggaran Dapur",
      body: dapurAlertText(a),
      dedupeKey: `dapur:${a.monthKey}:${a.threshold}:${m.userId}`,
    });
  }
}

async function insertNotification(
  householdId: string,
  userId: string | null,
  now: Date,
  n: { kind: string; title: string; body: string; dedupeKey: string; replyMarkup?: Prisma.InputJsonValue },
) {
  await prisma.notification.createMany({
    data: [{ householdId, userId, channel: "telegram", scheduledAt: now, ...n }],
    skipDuplicates: true,
  });
}

/** Buat notifikasi yang jatuh waktu untuk semua household. Mengembalikan jumlah baris baru (perkiraan). */
export async function generateReminders(now = new Date()) {
  const households = await prisma.household.findMany({
    where: { disabledAt: null },
    select: { id: true, dailySummaryEnabled: true, weeklySummaryEnabled: true, spikeAlertEnabled: true, spikeThresholdPct: true, spikeMinAmount: true },
  });
  const due = dueSummaries(now);
  let created = 0;
  for (const h of households) {
    const ctx = await ownerContext(h.id);
    if (!ctx) continue;
    const before = await prisma.notification.count({ where: { householdId: h.id } });

    // Transaksi berulang: draf baru yang jatuh tempo, lalu pengingat sekali untuk draf kemarin dst.
    for (const d of await generateRecurringDrafts(ctx, now)) {
      await insertNotification(h.id, ctx.userId, now, {
        kind: "recurring_due",
        title: "Transaksi berulang",
        body: `🔁 <b>${esc(d.name)}</b> jatuh tempo ${esc(formatDate(d.dueAt))}: <b>${esc(formatRupiah(d.amount))}</b>.\nCatat sekarang? Belum masuk saldo sampai kamu tekan <b>Catat</b>.`,
        dedupeKey: `rec:${d.transactionId}`,
        replyMarkup: recurringKeyboard(d.transactionId),
      });
    }
    for (const t of await staleRecurringDrafts(ctx, now)) {
      await insertNotification(h.id, ctx.userId, now, {
        kind: "recurring_reminder",
        title: "Transaksi berulang belum dicatat",
        body: `⏰ <b>${esc(t.description ?? "Transaksi berulang")}</b> ${esc(formatRupiah(Number(t.amount)))} (${esc(formatDate(t.recurringDueAt!))}) belum dikonfirmasi.`,
        dedupeKey: `rec-remind:${t.id}`,
        replyMarkup: recurringKeyboard(t.id),
      });
    }

    // Cicilan & jatuh tempo hutang/piutang (yang sudah punya transaksi berulang tidak diingatkan dobel).
    const withRecurring = await debtsWithActiveRecurring(h.id);
    const dues = (await upcomingDebtDues(ctx, 30, now)).filter((d) => !withRecurring.has(d.debt.id));
    for (const d of dues) {
      const days = jakartaDayDiff(now, d.dueDate);
      if (!d.overdue && days > d.debt.reminderDaysBefore) continue;
      const payable = d.debt.direction === "payable";
      const what = d.sequence ? `cicilan ke-${d.sequence}` : payable ? "hutang" : "piutang";
      const when = d.overdue ? `sudah lewat jatuh tempo (${formatDate(d.dueDate)})` : days === 0 ? "jatuh tempo hari ini" : days === 1 ? "jatuh tempo besok" : `jatuh tempo ${days} hari lagi (${formatDate(d.dueDate)})`;
      const body = payable
        ? `📅 ${esc(what.charAt(0).toUpperCase() + what.slice(1))} ke <b>${esc(d.debt.counterparty)}</b> ${esc(when)}: <b>${esc(formatRupiah(d.amount))}</b>.`
        : `📅 ${esc(what.charAt(0).toUpperCase() + what.slice(1))} dari <b>${esc(d.debt.counterparty)}</b> ${esc(when)}: <b>${esc(formatRupiah(d.amount))}</b>.`;
      const target = d.sequence ? `inst:${d.debt.installments.find((i) => i.sequence === d.sequence)!.id}` : `debt:${d.debt.id}`;
      await insertNotification(h.id, ctx.userId, now, {
        kind: d.overdue ? "debt_overdue" : "debt_due",
        title: payable ? "Pengingat hutang" : "Pengingat piutang",
        body: `${body}\nCatat pembayaran: <code>${payable ? "bayar hutang" : "terima cicilan"} ${esc(formatRupiah(d.amount).replace("Rp", ""))} ${payable ? "ke" : "dari"} ${esc(d.debt.counterparty)}</code>`,
        dedupeKey: `${target}:${d.overdue ? "overdue" : "soon"}`,
      });
    }

    // Anggaran 80% / 100%.
    for (const a of await claimBudgetAlerts(ctx)) {
      await insertNotification(h.id, ctx.userId, now, {
        kind: a.threshold === 100 ? "budget_100" : "budget_80",
        title: "Anggaran",
        body: budgetAlertText(a),
        dedupeKey: `budget:${a.status.budgetId}:${a.monthKey}:${a.threshold}`,
      });
    }
    // Anggaran total Dapur (bersama): kabari semua anggota.
    const dapurAlert = await claimDapurAlert(ctx, now);
    if (dapurAlert) await queueDapurAlert(h.id, dapurAlert, now);
    // Lonjakan kategori: sekali per kategori per bulan.
    if (h.spikeAlertEnabled) {
      const trends = await categoryTrends(ctx, { now, settings: { pct: h.spikeThresholdPct, minAmount: h.spikeMinAmount } });
      const month = trends.months[trends.months.length - 1]!;
      for (const t of trends.items.filter((x) => x.spike)) {
        await insertNotification(h.id, ctx.userId, now, {
          kind: "category_spike",
          title: "Lonjakan pengeluaran",
          body: spikeAlertText(t),
          dedupeKey: `spike:${t.categoryId}:${month}`,
        });
      }
    }

    // Ringkasan harian/mingguan (sekali per hari/minggu; kosong = tidak dikirim).
    const summaries = [
      { key: h.dailySummaryEnabled ? due.daily : null, kind: "daily_summary", title: "Ringkasan harian", text: dailySummaryText },
      { key: h.weeklySummaryEnabled ? due.weekly : null, kind: "weekly_summary", title: "Ringkasan mingguan", text: weeklySummaryText },
    ];
    for (const s of summaries) {
      if (!s.key) continue;
      const exists = await prisma.notification.findUnique({ where: { householdId_dedupeKey: { householdId: h.id, dedupeKey: s.key } }, select: { id: true } });
      if (exists) continue;
      const body = await s.text(ctx, now);
      if (body) await insertNotification(h.id, ctx.userId, now, { kind: s.kind, title: s.title, body, dedupeKey: s.key });
    }
    // Anggota keluarga lain (mis. istri): ringkasan & anggaran miliknya sendiri, dengan konteks miliknya.
    const others = await prisma.householdMember.findMany({ where: { householdId: h.id, NOT: { userId: ctx.userId! } } });
    for (const m of others) {
      const mctx: ServiceContext = { householdId: h.id, userId: m.userId, role: m.role, source: "system" };
      for (const a of await claimBudgetAlerts(mctx)) {
        await insertNotification(h.id, m.userId, now, {
          kind: a.threshold === 100 ? "budget_100" : "budget_80",
          title: "Anggaran",
          body: budgetAlertText(a),
          dedupeKey: `budget:${a.status.budgetId}:${a.monthKey}:${a.threshold}`,
        });
      }
      for (const s of summaries) {
        if (!s.key) continue;
        const key = `${s.key}:${m.userId}`;
        const exists = await prisma.notification.findUnique({ where: { householdId_dedupeKey: { householdId: h.id, dedupeKey: key } }, select: { id: true } });
        if (exists) continue;
        const body = await s.text(mctx, now);
        if (body) await insertNotification(h.id, m.userId, now, { kind: s.kind, title: s.title, body, dedupeKey: key });
      }
    }
    created += (await prisma.notification.count({ where: { householdId: h.id } })) - before;
  }
  return created;
}

/** Kirim notifikasi yang tertunda ke Telegram. Di luar jam tenang saja. */
export async function deliverPendingNotifications(send: NotificationSender, now = new Date()) {
  if (isQuietHour(now)) return { sent: 0, failed: 0, skipped: "quiet_hours" as const };
  const pending = await prisma.notification.findMany({
    where: { status: "pending", channel: "telegram", scheduledAt: { lte: now }, household: { disabledAt: null } },
    orderBy: { createdAt: "asc" },
    take: 50,
  });
  let sent = 0;
  let failed = 0;
  for (const n of pending) {
    // Notifikasi tanpa penerima khusus hanya ke pemilik/admin (bukan ke semua anggota keluarga).
    const members = await prisma.householdMember.findMany({ where: { householdId: n.householdId, role: { in: ["owner", "admin"] } }, select: { userId: true } });
    const identities = await prisma.telegramIdentity.findMany({
      where: { userId: { in: n.userId ? [n.userId] : members.map((m) => m.userId) }, chatId: { not: null } },
    });
    if (identities.length === 0) {
      // Belum ada chat Telegram tertaut: tandai agar tidak dicoba terus.
      await prisma.notification.update({ where: { id: n.id }, data: { status: "failed", error: "Belum ada chat Telegram tertaut" } });
      failed++;
      continue;
    }
    try {
      for (const i of identities) await send(i.chatId!, n.body, n.replyMarkup ?? undefined);
      await prisma.notification.update({ where: { id: n.id }, data: { status: "sent", sentAt: new Date() } });
      sent++;
    } catch (err) {
      failed++;
      logger.warn("Gagal mengirim pengingat", { notificationId: n.id, reason: err instanceof Error ? err.message : String(err) });
      await prisma.notification.update({ where: { id: n.id }, data: { status: "failed", error: String(err).slice(0, 300) } });
    }
  }
  return { sent, failed, skipped: null };
}

export async function runReminders(send: NotificationSender | null, now = new Date()) {
  await pruneImportBatches(now).catch(() => undefined);
  const created = await generateReminders(now);
  const delivery = send ? await deliverPendingNotifications(send, now) : null;
  return { created, delivery };
}
