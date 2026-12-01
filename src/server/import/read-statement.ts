/** Baca file mutasi (PDF BCA / CSV BRI) menjadi baris mutasi. Tanpa AI, tanpa OCR. */
import { looksLikeBcaStatement, parseBcaItems, type PdfItem } from "@/lib/import/bca-pdf";
import { looksLikeBriCsv, parseBriCsv } from "@/lib/import/bri-csv";
import type { Statement } from "@/lib/import/types";
import { AppError } from "../errors";

export const MAX_STATEMENT_BYTES = 5 * 1024 * 1024;

export async function pdfItems(data: Uint8Array): Promise<PdfItem[][]> {
  const { getDocumentProxy } = await import("unpdf");
  const pdf = await getDocumentProxy(data);
  const pages: PdfItem[][] = [];
  for (let p = 1; p <= Math.min(pdf.numPages, 60); p++) {
    const page = await pdf.getPage(p);
    const tc = await page.getTextContent();
    pages.push(
      tc.items
        .filter((i): i is typeof i & { str: string; transform: number[]; width: number } => "str" in i)
        .map((i) => ({ str: i.str, x: i.transform[4]!, y: i.transform[5]!, w: i.width })),
    );
  }
  await pdf.cleanup?.();
  return pages;
}

export async function readStatement(data: Uint8Array, filename = ""): Promise<Statement> {
  if (data.byteLength > MAX_STATEMENT_BYTES) throw new AppError("File terlalu besar (maks 5 MB).");
  const isPdf = data[0] === 0x25 && data[1] === 0x50 && data[2] === 0x44 && data[3] === 0x46; // %PDF
  try {
    if (isPdf) {
      const pages = await pdfItems(data);
      if (!looksLikeBcaStatement(pages)) throw new AppError("PDF ini bukan e-statement BCA yang dikenali.");
      return parseBcaItems(pages);
    }
    const text = new TextDecoder("utf-8").decode(data);
    if (looksLikeBriCsv(text)) return parseBriCsv(text);
  } catch (err) {
    if (err instanceof AppError) throw err;
    throw new AppError(err instanceof Error ? err.message : "File tidak bisa dibaca.");
  }
  throw new AppError(`Format file ${filename ? `"${filename}" ` : ""}belum didukung. Saat ini: e-statement PDF BCA dan CSV mutasi BRI.`);
}
