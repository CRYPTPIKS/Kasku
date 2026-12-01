/**
 * Pembuat CSV sederhana (RFC 4180) dengan pemisah ";" agar langsung terbuka
 * rapi di Excel berlocale Indonesia. Termasuk BOM UTF-8.
 */
export type CsvValue = string | number | boolean | null | undefined | Date;

function escapeCell(v: CsvValue, sep: string): string {
  if (v === null || v === undefined) return "";
  let s = v instanceof Date ? v.toISOString() : String(v);
  // Cegah CSV/formula injection di spreadsheet.
  if (/^[=+\-@\t\r]/.test(s) && typeof v === "string") s = `'${s}`;
  if (s.includes(sep) || s.includes('"') || s.includes("\n") || s.includes("\r")) s = `"${s.replace(/"/g, '""')}"`;
  return s;
}

export function toCsv(headers: string[], rows: CsvValue[][], sep = ";"): string {
  const lines = [headers, ...rows].map((r) => r.map((c) => escapeCell(c, sep)).join(sep));
  return "﻿" + lines.join("\r\n") + "\r\n";
}

/** Angka untuk CSV: format Indonesia tanpa pemisah ribuan (koma desimal). */
export function csvNumber(n: number | string | { toString(): string } | null | undefined): string {
  if (n === null || n === undefined) return "";
  return Number(n.toString()).toFixed(2).replace(".", ",").replace(/,00$/, "");
}

/** Baca CSV (RFC 4180: kutip ganda, koma/titik koma, baris baru di dalam kutip). */
export function parseCsv(text: string, sep?: string): string[][] {
  const firstLine = text.slice(0, text.indexOf("\n") >= 0 ? text.indexOf("\n") : text.length);
  const d = sep ?? ((firstLine.match(/;/g)?.length ?? 0) > (firstLine.match(/,/g)?.length ?? 0) ? ";" : ",");
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i++;
        } else quoted = false;
      } else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === d) {
      row.push(cell);
      cell = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(cell);
      if (row.some((c) => c !== "")) rows.push(row);
      row = [];
      cell = "";
    } else cell += ch;
  }
  row.push(cell);
  if (row.some((c) => c !== "")) rows.push(row);
  return rows;
}
