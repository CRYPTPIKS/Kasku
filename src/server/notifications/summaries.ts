/**
 * Ringkasan otomatis ke Telegram dan peringatan lonjakan kategori.
 *
 * - Harian 08.00 WIB: rekap kemarin. Tidak dikirim bila kemarin tidak ada
 *   transaksi tersimpan.
 * - Mingguan Minggu 19.00 WIB: Senin–Minggu ini dibanding minggu lalu.
 *   Tidak dikirim bila minggu ini kosong.
 * Teksnya dibuat di sini; pengiriman lewat tabel Notification (lihat reminders.ts)
 * dengan dedupeKey per hari/minggu sehingga tidak terkirim dobel.
 */
import { addDays, formatDate, jakartaParts, relativePeriodRange, startOfJakartaWeek } from "@/lib/dates";
import { formatRupiah } from "@/lib/money";
import type { ServiceContext } from "../context";
import { listBudgetStatus } from "../services/budgets";
import { businessOf, loadBusinesses, loadLines, periodTotals, totalsByCategory, type RawLine } from "../services/reports";
import { categoryTrends, type CategoryTrend } from "../services/trends";
import { familySummary } from "../services/family";
import { dapurSummary } from "../services/dapur";
import { countDrafts } from "../services/transactions";
import { dapurLine, esc } from "../telegram/format";

const DAY_NAMES = ["Minggu", "Senin", "Selasa", "Rabu", "Kamis", "Jumat", "Sabtu"];

function dayName(d: Date) {
  const p = jakartaParts(d);
  return DAY_NAMES[new Date(Date.UTC(p.year, p.month - 1, p.day)).getUTCDay()]!;
}

function catLabel(c: { name: string; icon: string | null }) {
  return `${c.icon ? `${c.icon} ` : ""}${c.name}`;
}

function pctChange(cur: number, prev: number): string {
  if (prev <= 0) return "";
  const d = Math.round(((cur - prev) / prev) * 100);
  if (d === 0) return " (sama)";
  return d > 0 ? ` (▲ ${d}%)` : ` (▼ ${-d}%)`;
}

/** Laba per usaha dari baris mentah (rekening usaha atau kategori usaha). */
async function businessLines(ctx: ServiceContext, raw: RawLine[]) {
  const businesses = await loadBusinesses(ctx);
  const out: string[] = [];
  for (const b of businesses) {
    let income = 0;
    let expense = 0;
    for (const l of raw) {
      if (l.type === "transfer" || businessOf(l) !== b.id) continue;
      if (l.type === "expense") expense += l.amount;
      else income += l.amount;
    }
    if (income || expense) {
      out.push(`${esc(catLabel(b))}: masuk ${esc(formatRupiah(income))}, keluar ${esc(formatRupiah(expense))}, laba <b>${esc(formatRupiah(income - expense))}</b>`);
    }
  }
  return out;
}

async function budgetLine(ctx: ServiceContext) {
  const b = await listBudgetStatus(ctx);
  if (b.total <= 0) return null;
  const daily = b.dailyAllowance > 0 ? `, sekitar ${esc(formatRupiah(Math.floor(b.dailyAllowance)))}/hari` : "";
  return `💼 Anggaran bulan ini terpakai ${Math.round(b.ratio * 100)}%. Sisa <b>${esc(formatRupiah(b.remaining))}</b>${daily}.`;
}

/** Sisa dompet pribadi sendiri, null bila belum ada. */
async function walletLine(ctx: ServiceContext) {
  const { wallets } = await familySummary(ctx);
  if (!wallets.length) return null;
  return `👛 Sisa dompet: ${wallets.map((w) => `${esc(w.name)} <b>${esc(formatRupiah(w.balance))}</b>`).join(", ")}.`;
}

/** Belanja Dapur bulan ini (+ sisa anggarannya), null bila belum ada belanja & anggaran. */
async function dapurSummaryLine(ctx: ServiceContext, now: Date) {
  return dapurLine(await dapurSummary(ctx, { now, limit: 0 }));
}

/** Rekap kemarin, atau null bila kemarin tidak ada transaksi tersimpan. */
export async function dailySummaryText(ctx: ServiceContext, now = new Date()): Promise<string | null> {
  const { start, end } = relativePeriodRange("yesterday", now);
  const raw = await loadLines(ctx, start, end);
  if (raw.length === 0) return null;
  const [totals, cats, biz, drafts, budget, dapur] = await Promise.all([
    periodTotals(ctx, start, end),
    totalsByCategory(ctx, "expense", start, end),
    businessLines(ctx, raw),
    countDrafts(ctx),
    budgetLine(ctx),
    dapurSummaryLine(ctx, now),
  ]);
  const count = new Set(raw.map((l) => l.tid)).size;
  const lines = [
    `☀️ <b>Ringkasan kemarin</b> (${esc(dayName(start))}, ${esc(formatDate(start))})`,
    `Pengeluaran: <b>${esc(formatRupiah(totals.expense))}</b>`,
    `Pemasukan: <b>${esc(formatRupiah(totals.income))}</b>`,
    `${count} transaksi tercatat.`,
  ];
  const top = cats.filter((c) => !c.businessId).slice(0, 3);
  if (top.length) lines.push("", "Terbesar:", ...top.map((c) => `• ${esc(catLabel(c))}: ${esc(formatRupiah(c.total))}`));
  if (biz.length) lines.push("", "Usaha:", ...biz.map((b) => `• ${b}`));
  if (budget) lines.push("", budget);
  if (dapur) lines.push(budget ? dapur : `\n${dapur}`);
  if (drafts) lines.push("", `📝 Ada ${drafts} draf belum disimpan. Cek /transaksi.`);
  return lines.join("\n");
}

function spikeText(t: CategoryTrend) {
  return `${esc(catLabel(t))} ${esc(formatRupiah(t.current))}, biasanya ${esc(formatRupiah(t.average))} (+${Math.round((t.change ?? 0) * 100)}%)`;
}

/** Rekap Senin–sekarang dibanding minggu lalu, atau null bila minggu ini kosong. */
export async function weeklySummaryText(ctx: ServiceContext, now = new Date()): Promise<string | null> {
  const start = startOfJakartaWeek(now);
  const end = addDays(start, 7);
  const prevStart = addDays(start, -7);
  const raw = await loadLines(ctx, start, end);
  if (raw.length === 0) return null;
  const [cur, prev, cats, biz, trends, budget] = await Promise.all([
    periodTotals(ctx, start, end),
    periodTotals(ctx, prevStart, start),
    totalsByCategory(ctx, "expense", start, end),
    businessLines(ctx, raw),
    categoryTrends(ctx, { now }),
    budgetLine(ctx),
  ]);
  const lines = [
    `📅 <b>Ringkasan minggu ini</b> (${esc(formatDate(start))} – ${esc(formatDate(addDays(end, -1)))})`,
    `Pengeluaran: <b>${esc(formatRupiah(cur.expense))}</b>${pctChange(cur.expense, prev.expense)}`,
    `Pemasukan: <b>${esc(formatRupiah(cur.income))}</b>${pctChange(cur.income, prev.income)}`,
    `Selisih: <b>${esc(formatRupiah(cur.net))}</b>`,
    `<i>Dibanding minggu lalu: keluar ${esc(formatRupiah(prev.expense))}, masuk ${esc(formatRupiah(prev.income))}.</i>`,
  ];
  const top = cats.filter((c) => !c.businessId).slice(0, 5);
  if (top.length) lines.push("", "Pengeluaran terbesar:", ...top.map((c) => `• ${esc(catLabel(c))}: ${esc(formatRupiah(c.total))}`));
  const spikes = trends.items.filter((t) => t.spike);
  if (spikes.length) lines.push("", "🔺 Di atas biasanya (bulan ini):", ...spikes.map((t) => `• ${spikeText(t)}`));
  if (biz.length) lines.push("", "Usaha minggu ini:", ...biz.map((b) => `• ${b}`));
  if (budget) lines.push("", budget);
  const dapur = await dapurSummaryLine(ctx, now);
  if (dapur) lines.push(budget ? dapur : `\n${dapur}`);
  const wallets = await walletLine(ctx);
  if (wallets) lines.push("", wallets);
  return lines.join("\n");
}

export function spikeAlertText(t: CategoryTrend) {
  return `🔺 Pengeluaran <b>${esc(catLabel(t))}</b> bulan ini sudah ${esc(formatRupiah(t.current))}, biasanya ${esc(formatRupiah(t.average))} sebulan (+${Math.round((t.change ?? 0) * 100)}%).\nLihat tren: /tren`;
}

// ---------------------------------------------------------------------------
// Jadwal
// ---------------------------------------------------------------------------

export const DAILY_HOUR = 8;
export const WEEKLY_HOUR = 19;
/** Jendela kirim: bila worker sempat mati tepat di jamnya, masih dikirim dalam jendela ini. */
const DAILY_WINDOW_HOURS = 4;
const WEEKLY_WINDOW_HOURS = 2;

/** Kunci ringkasan yang jatuh waktu sekarang (null bila tidak ada). */
export function dueSummaries(now = new Date()): { daily: string | null; weekly: string | null } {
  const p = jakartaParts(now);
  const today = `${p.year}-${String(p.month).padStart(2, "0")}-${String(p.day).padStart(2, "0")}`;
  const weekday = new Date(Date.UTC(p.year, p.month - 1, p.day)).getUTCDay();
  const daily = p.hour >= DAILY_HOUR && p.hour < DAILY_HOUR + DAILY_WINDOW_HOURS ? `daily:${today}` : null;
  const weekly = weekday === 0 && p.hour >= WEEKLY_HOUR && p.hour < WEEKLY_HOUR + WEEKLY_WINDOW_HOURS ? `weekly:${today}` : null;
  return { daily, weekly };
}
