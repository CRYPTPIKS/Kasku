/**
 * Mutasi BRI format CSV (internet banking / e-statement BRImo):
 * "ID","NOREK","TGL_TRAN",...,"DESK_TRAN","SALDO_AWAL_MUTASI","MUTASI_DEBET","MUTASI_KREDIT","SALDO_AKHIR_MUTASI",...,"REMARK_CUSTOM"
 */
import { jakartaMidnight } from "../dates";
import { parseCsv } from "../csv";
import { round2, type Statement, type StatementRow } from "./types";

export function looksLikeBriCsv(text: string) {
  const head = text.slice(0, 600).toUpperCase();
  return head.includes("NOREK") && head.includes("MUTASI_DEBET") && head.includes("MUTASI_KREDIT");
}

function describe(remark: string, desk: string, direction: "debit" | "credit"): Pick<StatementRow, "description" | "merchant" | "hint" | "counterpartHint"> {
  const r = remark.trim() || desk.trim();
  let m: RegExpExecArray | null;
  if ((m = /^Pembayaran BRIVA ke (.+?)(?: - |$)/i.exec(r))) return { description: r, merchant: m[1]!.trim(), hint: null, counterpartHint: null };
  if ((m = /^Top Up (\S+)/i.exec(r))) return { description: r, merchant: m[1]!, hint: "topup", counterpartHint: m[1]! };
  if ((m = /^Transfer (?:BI-Fast )?(?:Dari|ke) (.+?)(?: via BRImo)?$/i.exec(r))) {
    const bif = /^Transfer BI-Fast (?:dari|ke) (.+?) - (\d+) - (.+)$/i.exec(r);
    if (bif) return { description: r, merchant: bif[3]!.trim(), hint: "transfer", counterpartHint: `${bif[1]} ${bif[2]}` };
    return { description: r, merchant: m[1]!.trim(), hint: "transfer", counterpartHint: null };
  }
  if (/^QRIS/i.test(r)) return { description: "Pembayaran QRIS", merchant: null, hint: null, counterpartHint: null };
  if (/ESB:ATM/i.test(desk) && /^\d+$/.test(r)) {
    return direction === "credit"
      ? { description: "Setor tunai ATM/CRM", merchant: null, hint: "cash_deposit", counterpartHint: null }
      : { description: "Tarik tunai ATM", merchant: null, hint: "cash_withdrawal", counterpartHint: null };
  }
  if (/fee|biaya|admin/i.test(r)) return { description: r, merchant: null, hint: "fee", counterpartHint: null };
  if (/bunga|interest/i.test(r)) return { description: r, merchant: null, hint: "interest", counterpartHint: null };
  return { description: r, merchant: null, hint: null, counterpartHint: null };
}

export function parseBriCsv(text: string): Statement {
  const rows = parseCsv(text.replace(/^﻿/, ""));
  const header = (rows.shift() ?? []).map((h) => h.trim().toUpperCase());
  const col = (name: string) => header.indexOf(name);
  const need = ["NOREK", "TGL_TRAN", "MUTASI_DEBET", "MUTASI_KREDIT"];
  for (const n of need) if (col(n) < 0) throw new Error(`Kolom ${n} tidak ada. Pastikan file CSV mutasi BRI.`);
  const get = (r: string[], name: string) => (col(name) >= 0 ? (r[col(name)] ?? "").trim() : "");
  const out: StatementRow[] = [];
  let opening: number | null = null;
  let closing: number | null = null;
  let accountNumber: string | null = null;
  for (const r of rows) {
    if (r.length < header.length / 2) continue;
    const m = /^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2}))?)?/.exec(get(r, "TGL_TRAN"));
    if (!m) continue;
    const debit = Number(get(r, "MUTASI_DEBET") || 0);
    const credit = Number(get(r, "MUTASI_KREDIT") || 0);
    if (!(debit > 0 || credit > 0)) continue;
    const direction = debit > 0 ? "debit" : "credit";
    const amount = round2(debit > 0 ? debit : credit);
    const occurredAt = new Date(jakartaMidnight(Number(m[1]), Number(m[2]), Number(m[3])).getTime() + ((Number(m[4] ?? 0) * 60 + Number(m[5] ?? 0)) * 60 + Number(m[6] ?? 0)) * 1000);
    accountNumber ??= get(r, "NOREK") || null;
    const before = get(r, "SALDO_AWAL_MUTASI");
    const after = get(r, "SALDO_AKHIR_MUTASI");
    if (opening === null && before) opening = round2(Number(before));
    if (after) closing = round2(Number(after));
    const seq = get(r, "SEQ") || get(r, "ID");
    out.push({
      key: `bri:${get(r, "NOREK")}:${get(r, "TGL_TRAN")}:${seq}:${direction}:${amount}`,
      occurredAt,
      amount,
      direction,
      ...describe(get(r, "REMARK_CUSTOM"), get(r, "DESK_TRAN"), direction),
    });
  }
  const warnings: string[] = [];
  if (opening !== null && closing !== null) {
    const net = out.reduce((a, x) => a + (x.direction === "credit" ? x.amount : -x.amount), 0);
    if (Math.abs(round2(opening + net) - closing) > 0.01) warnings.push("Saldo awal + mutasi tidak sama dengan saldo akhir di file. Mungkin ada baris yang terlewat.");
  }
  return { bank: "bri", accountNumber, rows: out, opening, closing, warnings };
}
