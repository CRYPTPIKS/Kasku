/**
 * Perintah bot target tabungan:
 *   /tabungan                       — progres semua target
 *   /nabung dana darurat 500rb      — catat setoran
 *   /ambil liburan 1jt buat tiket   — catat ambil
 *   /target Liburan 10jt            — bikin target pribadi (/target bersama ... = target bersama)
 * Cuma catatan progres: saldo rekening tidak berubah (uangnya tetap di rekening asli).
 */
import { formatDate } from "@/lib/dates";
import { formatRupiah } from "@/lib/money";
import { parseSavingsCommand } from "@/lib/parsing/savings-text";
import { addSavingsEntry, createSavingsGoal, findGoalByName, listSavingsGoals, type SavingsGoalStatus } from "../services/savings";
import { esc } from "./format";
import type { BotContext } from "./handlers";

const HTML = { parse_mode: "HTML" as const };

function bar(ratio: number, width = 10): string {
  const filled = Math.max(0, Math.min(width, Math.round(ratio * width)));
  return "▓".repeat(filled) + "░".repeat(width - filled);
}

export function goalLine(g: SavingsGoalStatus): string {
  const head = `${g.icon ? `${esc(g.icon)} ` : ""}<b>${esc(g.name)}</b>${g.shared ? " 👨‍👩‍👧" : ""}${g.achieved ? " 🎉" : ""}`;
  const pct = Math.round(g.ratio * 100);
  const lines = [head, `${bar(g.ratio)} ${pct}%`, `${esc(formatRupiah(g.saved))} dari ${esc(formatRupiah(g.target))}${g.achieved ? "" : `, kurang ${esc(formatRupiah(g.remaining))}`}`];
  if (g.targetDate && !g.achieved) {
    lines.push(g.overdue ? `⏰ Tenggat ${esc(formatDate(g.targetDate))} sudah lewat` : `Tenggat ${esc(formatDate(g.targetDate))}${g.perMonth ? ` · ±${esc(formatRupiah(g.perMonth))}/bulan` : ""}`);
  }
  return lines.join("\n");
}

const USAGE = [
  "Contoh:",
  "• <code>/nabung dana darurat 500rb</code>",
  "• <code>/ambil liburan 1jt buat tiket</code>",
  "• <code>/target Dana darurat 20jt</code> (pribadi)",
  "• <code>/target bersama Liburan 10jt</code> (kelihatan berdua)",
  "Ini cuma catatan progres, saldo rekening nggak berubah.",
].join("\n");

const arg = (ctx: BotContext) => (typeof ctx.match === "string" ? ctx.match : "").trim();

export async function cmdTabungan(ctx: BotContext) {
  const goals = await listSavingsGoals(ctx.state.svc);
  if (!goals.length) return ctx.reply(`🐷 Belum ada target tabungan.\n\n${USAGE}`, HTML);
  const saved = goals.reduce((s, g) => s + g.saved, 0);
  const target = goals.reduce((s, g) => s + g.target, 0);
  const text = [
    `🐷 <b>Target tabungan</b> (${goals.length})`,
    `Terkumpul ${esc(formatRupiah(saved))} dari ${esc(formatRupiah(target))}`,
    "",
    goals.map(goalLine).join("\n\n"),
    "",
    USAGE,
  ].join("\n");
  return ctx.reply(text, HTML);
}

function entryHandler(kind: "deposit" | "withdraw") {
  const verb = kind === "deposit" ? "nabung" : "ambil";
  return async (ctx: BotContext) => {
    const svc = ctx.state.svc;
    const parsed = parseSavingsCommand(arg(ctx));
    if (parsed.amount === null) return ctx.reply(`Nominalnya belum kebaca. Contoh: <code>/${verb} dana darurat 500rb</code>`, HTML);
    const { goal, candidates, all } = await findGoalByName(svc, parsed.name);
    if (!all.length) return ctx.reply(`Belum ada target tabungan. Bikin dulu, mis. <code>/target Dana darurat 20jt</code>`, HTML);
    if (!goal) {
      const list = (candidates.length ? candidates : all).map((g) => `• ${esc(g.name)}`).join("\n");
      const hint = parsed.name ? `Target "${esc(parsed.name)}" ${candidates.length ? "cocok ke beberapa" : "nggak ketemu"}.` : "Mau ke target yang mana?";
      return ctx.reply(`${hint} Sebutin namanya, mis. <code>/${verb} ${esc((candidates[0] ?? all[0])!.name.toLowerCase())} ${esc(formatRupiah(parsed.amount))}</code>\n\n${list}`, HTML);
    }
    const res = await addSavingsEntry(svc, goal.id, { kind, amount: parsed.amount, note: parsed.note });
    const fresh = (await listSavingsGoals(svc)).find((g) => g.id === goal.id) ?? goal;
    const head =
      kind === "deposit"
        ? `✅ Nabung <b>${esc(formatRupiah(parsed.amount))}</b> ke ${esc(goal.name)} tercatat.`
        : `✅ Ambil <b>${esc(formatRupiah(parsed.amount))}</b> dari ${esc(goal.name)} tercatat.`;
    const cheer = res.justAchieved ? "\n\n🎉 <b>Target tercapai!</b> Mantap, konsisten banget." : "";
    return ctx.reply(`${head}${cheer}\n\n${goalLine(fresh)}\n\n<i>Saldo rekening nggak berubah, ini catatan progres aja.</i>`, HTML);
  };
}

export const cmdNabung = entryHandler("deposit");
export const cmdAmbil = entryHandler("withdraw");

export async function cmdTarget(ctx: BotContext) {
  const parsed = parseSavingsCommand(arg(ctx));
  if (!parsed.name || parsed.amount === null) return ctx.reply(`Tulis nama & nominal targetnya.\n\n${USAGE}`, HTML);
  const g = await createSavingsGoal(ctx.state.svc, { name: parsed.name, targetAmount: parsed.amount, shared: parsed.shared });
  return ctx.reply(
    `🎯 Target <b>${esc(g.name)}</b> ${esc(formatRupiah(Number(g.targetAmount)))} dibuat${parsed.shared ? " (bersama, kelihatan semua anggota)" : " (pribadi)"}.\nMulai nabung: <code>/nabung ${esc(g.name.toLowerCase())} 500rb</code>\nTenggat bisa diatur di dashboard menu Tabungan.`,
    HTML,
  );
}
