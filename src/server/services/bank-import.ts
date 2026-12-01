/**
 * Impor mutasi bank → transaksi, lewat pratinjau.
 *
 * 1. `createImportBatch`: baca file, cocokkan ke rekening, tandai tiap baris
 *    baru / kemungkinan sudah dicatat / duplikat persis, tebak jenis & kategori,
 *    dan pasangkan transfer antar rekening sendiri (mis. BCA → BRI). Disimpan
 *    sebagai ImportBatch (belum mengubah saldo).
 * 2. Pengguna memeriksa & mengubah di halaman pratinjau.
 * 3. `commitImportBatch`: simpan baris yang dicentang sebagai transaksi
 *    terkonfirmasi, catat kuncinya di ImportedLine (impor ulang = dilewati).
 */
import { Prisma } from "@prisma/client";
import { addDays, startOfJakartaDay } from "@/lib/dates";
import type { Statement, StatementRow } from "@/lib/import/types";
import { MODEL_CONFIDENT, merchantKey, normalizeText, suggestCategory } from "@/lib/parsing/transaction-text";
import { prisma } from "../db";
import type { ServiceContext } from "../context";
import { requireOwner } from "../access";
import { canWrite } from "../context";
import { AppError, notFound } from "../errors";
import { listAccounts, type AccountWithBalance } from "./accounts";
import { getCategoryPredictor } from "./category-model";
import { listCategories } from "./categories";
import { createTransaction } from "./transactions";

export type RowStatus = "new" | "maybe" | "duplicate" | "paired";
export type RowType = "expense" | "income" | "transfer";

export interface PreviewRow {
  i: number;
  file: number;
  key: string;
  /** Kunci baris pasangan (transfer yang digabung) — ikut dicatat saat disimpan. */
  pairKey: string | null;
  accountId: string;
  occurredAt: string;
  amount: number;
  direction: "debit" | "credit";
  description: string;
  merchant: string | null;
  status: RowStatus;
  note: string | null;
  type: RowType;
  categoryId: string | null;
  /** Untuk transfer: rekening lawan. */
  otherAccountId: string | null;
  include: boolean;
}

export interface PreviewFile {
  bank: Statement["bank"];
  filename: string;
  accountId: string;
  accountNumber: string | null;
  opening: number | null;
  closing: number | null;
  warnings: string[];
  count: number;
}

export interface BatchData {
  files: PreviewFile[];
  rows: PreviewRow[];
}

export interface StatementInput {
  statement: Statement;
  filename: string;
  /** Kosong = tebak dari nomor rekening / nama bank. */
  accountId?: string | null;
}

const BANK_WORDS: Record<string, string[]> = {
  bca: ["bca", "central asia", "cenaidja"],
  bri: ["bri", "rakyat indonesia", "braidja", "brimo"],
  bni: ["bni", "negara indonesia", "bninidja"],
  mandiri: ["mandiri", "bmriidja"],
  jago: ["jago", "jagbidja"],
  dana: ["dana"],
  gopay: ["gopay", "gojek"],
  ovo: ["ovo"],
  shopeepay: ["shopeepay"],
};

const termsOf = (a: AccountWithBalance) => [a.name, a.institution ?? "", ...a.aliases].map((s) => normalizeText(s)).filter((s) => s.length >= 3);
const hasTerm = (text: string, term: string) => new RegExp(`(^| )${term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}( |$)`).test(text);

/** Cari rekening sendiri untuk file: nomor rekening (4 digit akhir) lalu nama bank. */
export function guessAccount(st: Statement, accounts: AccountWithBalance[]): string | null {
  const last4 = st.accountNumber?.slice(-4);
  const byNumber = accounts.filter((a) => last4 && a.accountNumberLast4 === last4);
  if (byNumber.length === 1) return byNumber[0]!.id;
  const words = BANK_WORDS[st.bank] ?? [st.bank];
  const byBank = accounts.filter((a) => a.kind === "bank" && termsOf(a).some((t) => words.some((w) => hasTerm(t, w) || t === w)));
  return byBank.length === 1 ? byBank[0]!.id : null;
}

/** Rekening sendiri yang disebut di keterangan (DANA, "BANK CENTRAL ASIA - 1234567890", dst.). */
function ownAccountIn(row: StatementRow, accounts: AccountWithBalance[], selfId: string): string | null {
  const text = normalizeText([row.counterpartHint, row.merchant, row.hint === "topup" ? row.description : null].filter(Boolean).join(" "));
  if (!text) return null;
  const others = accounts.filter((a) => a.id !== selfId);
  const digits = text.match(/\d{6,}/g) ?? [];
  const byNumber = others.filter((a) => a.accountNumberLast4 && digits.some((d) => d.endsWith(a.accountNumberLast4!)));
  if (byNumber.length === 1) return byNumber[0]!.id;
  // Nama bank/e-wallet saja hanya dipakai untuk top up / VA e-wallet (bukan transfer ke orang lain).
  if (row.hint !== "topup" && !(row.merchant && !row.hint)) return null;
  const hits = others.filter((a) => {
    const terms = termsOf(a);
    return Object.values(BANK_WORDS).some((ws) => ws.some((w) => hasTerm(text, w) && terms.some((t) => t === w || hasTerm(t, w))));
  });
  return hits.length === 1 ? hits[0]!.id : null;
}

const DAY = 86_400_000;

export async function createImportBatch(ctx: ServiceContext, inputs: StatementInput[]) {
  requireOwner(ctx);
  if (!canWrite(ctx)) throw new AppError("Tidak punya izin mengubah data.", "forbidden");
  if (!inputs.length) throw new AppError("Pilih minimal satu file.");
  const [accounts, categories, predictor, merchantRules] = await Promise.all([
    listAccounts(ctx),
    listCategories(ctx),
    getCategoryPredictor(ctx),
    prisma.categoryMerchantRule.findMany({ where: { householdId: ctx.householdId }, select: { merchantKey: true, categoryId: true } }),
  ]);
  const parserCats = categories.map((c) => ({ id: c.id, name: c.name, kind: c.kind, keywords: c.keywords }));
  const cashAccounts = accounts.filter((a) => a.kind === "cash");

  const files: PreviewFile[] = [];
  const rows: PreviewRow[] = [];
  for (const [fi, inp] of inputs.entries()) {
    const accountId = inp.accountId || guessAccount(inp.statement, accounts);
    if (!accountId) throw new AppError(`Rekening untuk "${inp.filename}" belum dipilih (nggak ketemu otomatis).`, "validation", { accountId: "Pilih rekening" });
    if (!accounts.some((a) => a.id === accountId)) throw notFound("Rekening");
    files.push({ bank: inp.statement.bank, filename: inp.filename, accountId, accountNumber: inp.statement.accountNumber, opening: inp.statement.opening, closing: inp.statement.closing, warnings: inp.statement.warnings, count: inp.statement.rows.length });
    for (const r of inp.statement.rows) {
      const own = ownAccountIn(r, accounts, accountId);
      let type: RowType = r.direction === "debit" ? "expense" : "income";
      let otherAccountId: string | null = null;
      if (own) {
        type = "transfer";
        otherAccountId = own;
      } else if (r.hint === "cash_withdrawal" && cashAccounts.length === 1) {
        type = "transfer";
        otherAccountId = cashAccounts[0]!.id;
      }
      rows.push({
        i: rows.length, file: fi, key: r.key, pairKey: null, accountId,
        occurredAt: r.occurredAt.toISOString(), amount: r.amount, direction: r.direction,
        description: r.description, merchant: r.merchant, status: "new", note: null,
        type, categoryId: null, otherAccountId, include: true,
      });
    }
  }

  // Pasangkan transfer antar file: debit di A = kredit di B, nominal sama, selisih ≤ 2 hari.
  const raw = new Map(inputs.flatMap((inp) => inp.statement.rows.map((r) => [r.key, r] as const)));
  for (const d of rows) {
    if (d.direction !== "debit" || d.status !== "new") continue;
    const dh = raw.get(d.key)!.hint;
    const c = rows.find(
      (x) =>
        x.direction === "credit" && x.status === "new" && x.accountId !== d.accountId && x.amount === d.amount &&
        Math.abs(new Date(x.occurredAt).getTime() - new Date(d.occurredAt).getTime()) <= 2 * DAY &&
        (["transfer", "topup"].includes(dh ?? "") || ["transfer", "topup"].includes(raw.get(x.key)!.hint ?? "")),
    );
    if (!c) continue;
    d.type = "transfer";
    d.otherAccountId = c.accountId;
    d.pairKey = c.key;
    c.status = "paired";
    c.include = false;
    c.note = "Digabung dengan baris transfer pasangannya";
    c.type = "transfer";
    c.otherAccountId = d.accountId;
  }

  // Duplikat persis (sudah pernah diimpor).
  const keys = rows.map((r) => r.key);
  const done = new Set((await prisma.importedLine.findMany({ where: { householdId: ctx.householdId, key: { in: keys } }, select: { key: true } })).map((x) => x.key));
  // Kemungkinan sudah dicatat manual: rekening sama, nominal sama, tanggal ±1 hari.
  const times = rows.map((r) => new Date(r.occurredAt).getTime());
  const from = addDays(startOfJakartaDay(new Date(Math.min(...times))), -1);
  const to = addDays(startOfJakartaDay(new Date(Math.max(...times))), 2);
  const accountIds = [...new Set(rows.map((r) => r.accountId))];
  const existing = await prisma.transaction.findMany({
    where: {
      householdId: ctx.householdId, deletedAt: null, occurredAt: { gte: from, lt: to },
      OR: [{ fromAccountId: { in: accountIds } }, { toAccountId: { in: accountIds } }],
    },
    select: { id: true, amount: true, occurredAt: true, fromAccountId: true, toAccountId: true, description: true, merchant: true },
  });
  const claimed = new Set<string>();
  for (const r of rows) {
    if (r.status === "paired") continue;
    if (done.has(r.key)) {
      r.status = "duplicate";
      r.include = false;
      r.note = "Sudah pernah diimpor";
      continue;
    }
    const t = new Date(r.occurredAt);
    const match = existing.find(
      (e) =>
        !claimed.has(e.id) && Number(e.amount) === r.amount &&
        (r.direction === "debit" ? e.fromAccountId === r.accountId : e.toAccountId === r.accountId) &&
        Math.abs(startOfJakartaDay(e.occurredAt).getTime() - startOfJakartaDay(t).getTime()) <= DAY,
    );
    if (match) {
      claimed.add(match.id);
      r.status = "maybe";
      r.include = false;
      r.note = `Mirip yang sudah ada: ${match.merchant || match.description || "transaksi"} ${match.occurredAt.toLocaleDateString("id-ID", { timeZone: "Asia/Jakarta" })}`;
    }
  }

  // Tebak kategori (kebiasaan merchant → kata kunci → model).
  for (const r of rows) {
    if (r.type === "transfer") continue;
    const kind = r.type;
    const text = r.merchant || r.description;
    let cat = suggestCategory(text, kind, parserCats, merchantRules);
    if (!cat && predictor) {
      const top = predictor(text, kind)[0];
      if (top && top.p >= MODEL_CONFIDENT) cat = top.id;
    }
    r.categoryId = cat;
  }

  return prisma.importBatch.create({
    data: { householdId: ctx.householdId, createdById: ctx.userId, data: { files, rows } as unknown as Prisma.InputJsonValue },
  });
}

export async function getImportBatch(ctx: ServiceContext, id: string) {
  requireOwner(ctx);
  const b = await prisma.importBatch.findFirst({ where: { id, householdId: ctx.householdId } });
  if (!b) throw notFound("Pratinjau impor");
  return { ...b, data: b.data as unknown as BatchData };
}

export function batchSummary(data: BatchData) {
  const count = (s: RowStatus) => data.rows.filter((r) => r.status === s).length;
  return { total: data.rows.length, new: count("new"), maybe: count("maybe"), duplicate: count("duplicate"), paired: count("paired"), transfers: data.rows.filter((r) => r.type === "transfer" && r.status === "new").length };
}

export interface RowEdit {
  include: boolean;
  type?: RowType;
  categoryId?: string | null;
  otherAccountId?: string | null;
  description?: string;
}

/** Simpan baris yang dicentang. Mengembalikan jumlah transaksi yang dibuat & dilewati. */
export async function commitImportBatch(ctx: ServiceContext, id: string, edits: Map<number, RowEdit>) {
  requireOwner(ctx);
  if (!canWrite(ctx)) throw new AppError("Tidak punya izin mengubah data.", "forbidden");
  const batch = await getImportBatch(ctx, id);
  let created = 0;
  let skipped = 0;
  const errors: string[] = [];
  for (const r of batch.data.rows) {
    const e = edits.get(r.i);
    if (!(e ? e.include : r.include) || r.status === "paired") continue;
    const type = e?.type ?? r.type;
    const otherAccountId = e?.otherAccountId ?? r.otherAccountId;
    const categoryId = e?.categoryId === undefined ? r.categoryId : e.categoryId;
    const description = (e?.description ?? r.description).slice(0, 200);
    if (type === "transfer" && (!otherAccountId || otherAccountId === r.accountId)) {
      errors.push(`${description}: pilih rekening lawan transfer`);
      continue;
    }
    const isOut = r.direction === "debit";
    try {
      await prisma.$transaction(async (tx) => {
        await tx.importedLine.create({ data: { householdId: ctx.householdId, key: r.key } });
        if (r.pairKey) await tx.importedLine.create({ data: { householdId: ctx.householdId, key: r.pairKey } });
        const t = await createTransaction(
          ctx,
          {
            type,
            status: "confirmed",
            occurredAt: new Date(r.occurredAt),
            amount: r.amount,
            description,
            merchant: r.merchant,
            categoryId: type === "transfer" ? null : categoryId,
            fromAccountId: type === "transfer" ? (isOut ? r.accountId : otherAccountId) : isOut ? r.accountId : null,
            toAccountId: type === "transfer" ? (isOut ? otherAccountId : r.accountId) : isOut ? null : r.accountId,
          },
          { source: "import", tx },
        );
        await tx.importedLine.update({ where: { householdId_key: { householdId: ctx.householdId, key: r.key } }, data: { transactionId: t.id } });
        // Pelajari kebiasaan: merchant → kategori, supaya impor bulan depan langsung benar.
        const mk = merchantKey(r.merchant ?? "");
        if (type !== "transfer" && categoryId && mk.length >= 3) {
          await tx.categoryMerchantRule.upsert({
            where: { householdId_merchantKey: { householdId: ctx.householdId, merchantKey: mk } },
            create: { householdId: ctx.householdId, merchantKey: mk, categoryId },
            update: { categoryId, hits: { increment: 1 } },
          });
        }
      });
      created++;
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") skipped++;
      else errors.push(`${description}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  if (!errors.length) await prisma.importBatch.delete({ where: { id } });
  return { created, skipped, errors };
}

export async function deleteImportBatch(ctx: ServiceContext, id: string) {
  requireOwner(ctx);
  await getImportBatch(ctx, id);
  await prisma.importBatch.delete({ where: { id } });
}

/** Buang pratinjau yang ditinggal lebih dari 7 hari. */
export async function pruneImportBatches(now = new Date()) {
  await prisma.importBatch.deleteMany({ where: { createdAt: { lt: addDays(now, -7) } } });
}
