/**
 * E-statement BCA (PDF "Laporan Mutasi Rekening", mis. Tahapan Xpresi).
 *
 * Dibaca dari posisi teks tiap halaman (bukan OCR): baris transaksi dimulai
 * dengan tanggal dd/mm di kolom paling kiri, nominal MUTASI diakhiri "DB" untuk
 * debit, kolom SALDO hanya terisi di sebagian baris. Baris keterangan lanjutan
 * ada di bawahnya. Ringkasan di halaman terakhir dipakai untuk mengecek total.
 */
import { jakartaMidnight } from "../dates";
import { parseEnAmount, round2, type Statement, type StatementRow } from "./types";

export interface PdfItem {
  str: string;
  x: number;
  y: number;
  w: number;
}

const MONTHS: Record<string, number> = {
  JANUARI: 1, FEBRUARI: 2, MARET: 3, APRIL: 4, MEI: 5, JUNI: 6, JULI: 7, AGUSTUS: 8, SEPTEMBER: 9, OKTOBER: 10, NOVEMBER: 11, DESEMBER: 12,
};
const AMOUNT = /^\d{1,3}(?:,\d{3})*\.\d{2}$/;
const DATE = /^(\d{2})\/(\d{2})$/;

interface Line {
  y: number;
  items: PdfItem[];
}

function linesOf(items: PdfItem[]): Line[] {
  const sorted = items.filter((i) => i.str.trim()).sort((a, b) => b.y - a.y || a.x - b.x);
  const lines: Line[] = [];
  for (const it of sorted) {
    const last = lines[lines.length - 1];
    if (last && Math.abs(last.y - it.y) <= 2) last.items.push(it);
    else lines.push({ y: it.y, items: [it] });
  }
  for (const l of lines) l.items.sort((a, b) => a.x - b.x);
  return lines;
}

const squash = (s: string) => s.replace(/\s+/g, "").toUpperCase();

export function looksLikeBcaStatement(pages: PdfItem[][]) {
  const text = squash((pages[0] ?? []).map((i) => i.str).join(" "));
  return text.includes("TANGGAL") && text.includes("MUTASI") && text.includes("SALDO") && (text.includes("BCA") || text.includes("TAHAPAN") || text.includes("REKENING"));
}

/** Rapikan keterangan: buang nomor referensi, kode, tanda "-". */
function clean(parts: string[]) {
  return parts
    .map((p) => p.replace(/^\d{5,}\.\d{2}(?=\D)/, "").trim())
    .filter((p) => p && p !== "-" && !/^[\d./:-]+$/.test(p) && !/^\d{4}\/[A-Z]{5}\/[A-Z]{2}\d+$/.test(p) && !/^QRC?\s?\d+$/.test(p) && !/^TGL: ?\d{2}\/\d{2}$/.test(p))
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();
}

function classify(kind: string, rest: string[], direction: "debit" | "credit"): Pick<StatementRow, "merchant" | "hint" | "counterpartHint"> {
  const k = kind.toUpperCase();
  const words = rest.map((p) => p.replace(/^\d{5,}\.\d{2}(?=\D)/, "").trim()).filter((p) => /[A-Za-z]{2}/.test(p) && !/^TGL:/.test(p));
  const lastName = words[words.length - 1] ?? null;
  if (k.startsWith("TARIKAN ATM") || k.startsWith("TARIK TUNAI")) return { merchant: null, hint: "cash_withdrawal", counterpartHint: null };
  if (k.startsWith("SETORAN")) return { merchant: null, hint: "cash_deposit", counterpartHint: null };
  if (k.startsWith("BIAYA") || k.startsWith("PAJAK") || words.some((w) => /BIAYA TXN/.test(w))) return { merchant: null, hint: "fee", counterpartHint: null };
  if (k.startsWith("BUNGA")) return { merchant: null, hint: "interest", counterpartHint: null };
  if (k.startsWith("BI-FAST") || k.startsWith("TRSF") || k.startsWith("SWITCHING") || k.startsWith("KR OTOMATIS") || k.startsWith("LLG")) {
    // TRSF E-BANKING ke virtual account (mis. 12608/SHOPEE) = belanja, bukan transfer.
    const va = rest.map((p) => /^\d{4,6}\/([A-Z][A-Z0-9 .&-]+)$/.exec(p)).find(Boolean);
    if (va) return { merchant: va[1]!.trim(), hint: null, counterpartHint: null };
    const bank = rest.find((p) => /^\d{3}$/.test(p));
    const name = words.filter((w) => !/^(BIF|MYBCA|TRANSFER|TANGGAL)/i.test(w)).pop() ?? lastName;
    return { merchant: name, hint: direction === "debit" || k.startsWith("BI-FAST") ? "transfer" : null, counterpartHint: bank ? `kode bank ${bank}` : null };
  }
  return { merchant: lastName, hint: null, counterpartHint: null };
}

export function parseBcaItems(pages: PdfItem[][]): Statement {
  const warnings: string[] = [];
  let year: number | null = null;
  let periodMonth: number | null = null;
  let accountNumber: string | null = null;
  let opening: number | null = null;
  let closing: number | null = null;
  const summary: Record<string, number> = {};

  type Draft = { day: number; month: number; kind: string; rest: string[]; amount: number; direction: "debit" | "credit"; realDate?: { day: number; month: number }; lastY: number };
  const drafts: Draft[] = [];

  for (const page of pages) {
    const lines = linesOf(page);
    const header = lines.find((l) => l.items.some((i) => squash(i.str) === "MUTASI") && l.items.some((i) => squash(i.str) === "SALDO"));
    const mutasiHead = header?.items.find((i) => squash(i.str) === "MUTASI");
    const saldoHead = header?.items.find((i) => squash(i.str) === "SALDO");
    // Kolom nominal rata kanan: batas antara MUTASI dan SALDO.
    const saldoEdge = mutasiHead && saldoHead ? (mutasiHead.x + mutasiHead.w + saldoHead.x) / 2 : 480;
    let current: Draft | null = null;

    for (const line of lines) {
      const text = line.items.map((i) => i.str).join(" ");
      const sq = squash(text);
      if (year === null) {
        const pm = /PERIODE:?([A-Z]+)(\d{4})/.exec(sq);
        if (pm && MONTHS[pm[1]!]) {
          periodMonth = MONTHS[pm[1]!]!;
          year = Number(pm[2]);
        }
      }
      if (!accountNumber) {
        const an = /NO\.?REKENING:?(\d{6,})/.exec(sq);
        if (an) accountNumber = an[1]!;
      }
      const sm = /^(SALDOAWAL|MUTASICR|MUTASIDB|SALDOAKHIR):([\d,]+\.\d{2})/.exec(sq);
      if (sm && !DATE.test(line.items[0]!.str.trim())) {
        summary[sm[1]!] = parseEnAmount(sm[2]!);
        current = null;
        continue;
      }
      if (/BERSAMBUNG/.test(sq)) {
        current = null;
        continue;
      }

      const first = line.items[0]!;
      const dm = DATE.exec(first.str.trim());
      if (dm && header && first.x < (header.items[0]?.x ?? 40) + 40) {
        const rest = line.items.slice(1);
        const amounts = rest.filter((i) => AMOUNT.test(i.str.trim()));
        const mutasi = amounts.find((i) => i.x + i.w < saldoEdge);
        const saldo = amounts.find((i) => i.x + i.w >= saldoEdge);
        const descItems = rest.filter((i) => !AMOUNT.test(i.str.trim()) && i.str.trim() !== "DB");
        const kind = descItems[0]?.str.trim() ?? "";
        if (/^SALDO AWAL$/i.test(kind)) {
          if (saldo) opening = parseEnAmount(saldo.str);
          current = null;
          continue;
        }
        if (saldo) closing = parseEnAmount(saldo.str);
        if (!mutasi) {
          current = null;
          continue;
        }
        const isDebit = rest.some((i) => i.str.trim() === "DB" && i.x > mutasi.x);
        current = {
          day: Number(dm[1]),
          month: Number(dm[2]),
          kind,
          rest: descItems.slice(1).map((i) => i.str.trim()),
          amount: parseEnAmount(mutasi.str),
          direction: isDebit ? "debit" : "credit",
          lastY: line.y,
        };
        drafts.push(current);
        continue;
      }
      // Baris lanjutan keterangan: tepat di bawah baris transaksi (jarak ≤ 16pt).
      if (current && current.lastY - line.y <= 16) {
        for (const it of line.items) {
          const s = it.str.trim();
          const real = /^TANGGAL ?:? ?(\d{2})\/(\d{2})$/.exec(s);
          if (real) current.realDate = { day: Number(real[1]), month: Number(real[2]) };
          else current.rest.push(s);
        }
        current.lastY = line.y;
      } else current = null;
    }
  }

  if (!year || !periodMonth) throw new Error("Periode laporan tidak terbaca. Pastikan ini e-statement BCA (PDF asli, bukan hasil scan).");
  const seen = new Map<string, number>();
  const rows: StatementRow[] = drafts.map((d) => {
    const when = d.realDate ?? { day: d.day, month: d.month };
    // Januari di laporan Desember (atau sebaliknya) → sesuaikan tahun.
    const y = when.month > periodMonth! + 6 ? year! - 1 : when.month < periodMonth! - 6 ? year! + 1 : year!;
    const description = clean([d.kind, ...d.rest]);
    const base = `bca:${accountNumber ?? ""}:${year}-${d.month}-${d.day}:${d.direction}:${d.amount}:${description}`;
    const n = (seen.get(base) ?? 0) + 1;
    seen.set(base, n);
    return {
      key: `${base}:${n}`,
      occurredAt: new Date(jakartaMidnight(y, when.month, when.day).getTime() + 12 * 3600_000),
      amount: d.amount,
      direction: d.direction,
      description,
      ...classify(d.kind, d.rest, d.direction),
    };
  });

  const cr = round2(rows.filter((r) => r.direction === "credit").reduce((a, r) => a + r.amount, 0));
  const db = round2(rows.filter((r) => r.direction === "debit").reduce((a, r) => a + r.amount, 0));
  if (summary.MUTASICR !== undefined && Math.abs(summary.MUTASICR - cr) > 0.01) warnings.push(`Total kredit terbaca ${cr.toLocaleString("id-ID")}, di laporan ${summary.MUTASICR.toLocaleString("id-ID")}.`);
  if (summary.MUTASIDB !== undefined && Math.abs(summary.MUTASIDB - db) > 0.01) warnings.push(`Total debit terbaca ${db.toLocaleString("id-ID")}, di laporan ${summary.MUTASIDB.toLocaleString("id-ID")}.`);
  return {
    bank: "bca",
    accountNumber,
    rows,
    opening: summary.SALDOAWAL ?? opening,
    closing: summary.SALDOAKHIR ?? closing,
    warnings,
  };
}
