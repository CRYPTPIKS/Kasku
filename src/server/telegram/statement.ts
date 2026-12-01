/** Mutasi bank dikirim ke bot sebagai file → pratinjau impor di dashboard. */
import { formatRupiah } from "@/lib/money";
import { env } from "../env";
import { toErrorPayload } from "../errors";
import { MAX_STATEMENT_BYTES, readStatement } from "../import/read-statement";
import { batchSummary, createImportBatch, getImportBatch } from "../services/bank-import";
import { downloadTelegramFile } from "./files";
import { esc } from "./format";
import type { BotContext } from "./handlers";

type Doc = { file_id: string; file_name?: string; mime_type?: string; file_size?: number };

export function isStatementDocument(d: Doc) {
  const name = (d.file_name ?? "").toLowerCase();
  return d.mime_type === "application/pdf" || d.mime_type === "text/csv" || d.mime_type === "text/comma-separated-values" || name.endsWith(".pdf") || name.endsWith(".csv");
}

export async function handleStatementDocument(ctx: BotContext, doc: Doc) {
  if ((doc.file_size ?? 0) > MAX_STATEMENT_BYTES) return ctx.reply("File terlalu besar (maks 5 MB).");
  try {
    const data = await downloadTelegramFile(ctx.api, doc.file_id);
    const statement = await readStatement(new Uint8Array(data), doc.file_name ?? "");
    const batch = await createImportBatch(ctx.state.svc, [{ statement, filename: doc.file_name ?? "mutasi" }]);
    const { data: bd } = await getImportBatch(ctx.state.svc, batch.id);
    const s = batchSummary(bd);
    const out = bd.rows.filter((r) => r.direction === "debit").reduce((a, r) => a + r.amount, 0);
    const inc = bd.rows.filter((r) => r.direction === "credit").reduce((a, r) => a + r.amount, 0);
    const url = `${env().APP_URL.replace(/\/$/, "")}/impor/${batch.id}`;
    const warn = bd.files[0]?.warnings.length ? `\n⚠️ ${esc(bd.files[0].warnings.join(" "))}` : "";
    return ctx.reply(
      [
        `📥 <b>Mutasi ${statement.bank.toUpperCase()}</b>: ${s.total} baris`,
        `Masuk ${esc(formatRupiah(inc))}, keluar ${esc(formatRupiah(out))}`,
        `${s.new} baru · ${s.maybe} mungkin sudah dicatat · ${s.duplicate} duplikat`,
        "",
        `Cek kategori lalu simpan di dashboard:\n${esc(url)}${warn}`,
      ].join("\n"),
      { parse_mode: "HTML", link_preview_options: { is_disabled: true } },
    );
  } catch (err) {
    return ctx.reply(toErrorPayload(err).message);
  }
}
