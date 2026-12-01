/**
 * Aturan privasi antar-anggota keluarga — ditegakkan di query, bukan cuma di UI.
 *
 * - Rekening/dompet milik seseorang hanya kelihatan rinci ke pemiliknya.
 *   Dompet bersama (`shared`, mis. Dapur) kelihatan rinci ke semua anggota.
 *   Rekening lama tanpa pemilik (`ownerUserId` null) = milik pemilik/admin household.
 * - Transaksi kelihatan bila salah satu rekeningnya kelihatan (transfer Rafa → dompet
 *   istri kelihatan istri, tapi nama rekening asal Rafa disamarkan, lihat `maskTransaction`).
 * - Pengeluaran bertanda Dapur (pos belanja bersama) kelihatan rinci ke semua anggota,
 *   walau dibayar dari rekening pribadi (nama rekeningnya tetap disamarkan).
 * - Fitur "khusus pemilik" (usaha, hutang, investasi, impor mutasi, pengaturan bot,
 *   anggota, backup) hanya untuk peran owner/admin.
 * - Konteks sistem tanpa pengguna (`userId` null, mis. worker) tidak dibatasi.
 */
import type { Prisma } from "@prisma/client";
import { AppError } from "./errors";
import { isAdmin, type ServiceContext } from "./context";

/** Konteks tanpa batasan privasi (worker/skrip tanpa pengguna). */
export function isUnrestricted(ctx: ServiceContext) {
  return ctx.userId === null;
}

/** Pemilik household (Rafa) atau admin. */
export function isOwner(ctx: ServiceContext) {
  return isUnrestricted(ctx) || isAdmin(ctx);
}

export function requireOwner(ctx: ServiceContext) {
  if (!isOwner(ctx)) throw new AppError("Fitur ini khusus pemilik.", "forbidden");
}

/** Filter rekening yang rinciannya boleh dilihat `ctx`. */
export function accountVisibleWhere(ctx: ServiceContext): Prisma.AccountWhereInput {
  if (isUnrestricted(ctx)) return {};
  const or: Prisma.AccountWhereInput[] = [{ shared: true }, { ownerUserId: ctx.userId }];
  if (isAdmin(ctx)) or.push({ ownerUserId: null });
  return { OR: or };
}

/** Versi murni dari `accountVisibleWhere` untuk data yang sudah dimuat. */
export function canSeeAccount(ctx: ServiceContext, a: { shared: boolean; ownerUserId: string | null }) {
  if (isUnrestricted(ctx)) return true;
  if (a.shared || a.ownerUserId === ctx.userId) return true;
  return a.ownerUserId === null && isAdmin(ctx);
}

/** Filter transaksi yang boleh dilihat `ctx`: salah satu rekeningnya kelihatan. */
export function transactionVisibleWhere(ctx: ServiceContext): Prisma.TransactionWhereInput {
  if (isUnrestricted(ctx)) return {};
  const acc = accountVisibleWhere(ctx);
  const or: Prisma.TransactionWhereInput[] = [
    { fromAccount: acc },
    { toAccount: acc },
    // Pengeluaran Dapur yang sudah tersimpan (bukan dari rekening usaha): rinciannya buat berdua.
    { dapur: true, type: "expense", status: "confirmed", fromAccount: { businessId: null } },
    // Draf yang rekeningnya belum dipilih: milik pembuatnya.
    { fromAccountId: null, toAccountId: null, createdById: ctx.userId },
  ];
  if (isAdmin(ctx)) or.push({ fromAccountId: null, toAccountId: null, createdById: null });
  return { OR: or };
}

/** Filter kategori yang boleh dilihat: anggota biasa tidak melihat kategori usaha & kategori pribadi pemilik. */
export function categoryVisibleWhere(ctx: ServiceContext): Prisma.CategoryWhereInput {
  if (isOwner(ctx)) return {};
  return { ownerOnly: false, businessId: null, OR: [{ parentId: null }, { parent: { ownerOnly: false, businessId: null } }] };
}

/** Filter anggaran: tiap anggota hanya melihat anggarannya sendiri. */
export function budgetVisibleWhere(ctx: ServiceContext): Prisma.BudgetWhereInput {
  if (isUnrestricted(ctx)) return {};
  return isAdmin(ctx) ? { OR: [{ ownerUserId: ctx.userId }, { ownerUserId: null }] } : { ownerUserId: ctx.userId };
}

/** Filter struk: hanya pengirimnya (struk lama tanpa pengirim = milik pemilik/admin). */
export function receiptVisibleWhere(ctx: ServiceContext): Prisma.ReceiptWhereInput {
  if (isUnrestricted(ctx)) return {};
  return isAdmin(ctx) ? { OR: [{ uploadedById: ctx.userId }, { uploadedById: null }] } : { uploadedById: ctx.userId };
}

/** Nama pengganti untuk rekening pribadi orang lain yang muncul di transaksi bersama. */
export const HIDDEN_ACCOUNT_NAME = "Rekening pribadi pasangan";
