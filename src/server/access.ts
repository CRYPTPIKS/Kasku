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
 * - Mode privasi per anggota (`HouseholdMember.visibility`): bawaan `private` (tertutup,
 *   pasangan cuma lihat total). Kalau PEMILIK dompet sendiri menyalakan `transparent`
 *   (bersama), transaksi terkonfirmasi di rekening pribadinya kelihatan anggota lain —
 *   HANYA-BACA (tetap tidak bisa diubah/dipakai), tanpa rekening usaha, hutang & investasi.
 *   Laporan/analisa/tren/ringkasan tetap menghitung uang sendiri saja.
 * - Konteks sistem tanpa pengguna (`userId` null, mis. worker) tidak dibatasi.
 */
import type { HouseholdRole, MemberVisibility, Prisma } from "@prisma/client";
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

const OWNER_ROLES: HouseholdRole[] = ["owner", "admin"];

/**
 * Rekening pribadi anggota LAIN yang memilih mode bersama (transparent): boleh dilihat
 * transaksinya oleh `ctx` (hanya-baca). Rekening usaha & dompet bersama tidak termasuk.
 * Rekening lama tanpa pemilik ikut pemilik household: kelihatan hanya kalau SEMUA
 * owner/admin household itu bersama (paling aman kalau ada lebih dari satu).
 */
export function transparentAccountWhere(ctx: ServiceContext): Prisma.AccountWhereInput {
  const transparentOwner: Prisma.AccountWhereInput = {
    ownerUserId: { not: ctx.userId ?? undefined },
    owner: { is: { memberships: { some: { householdId: ctx.householdId, visibility: "transparent" } } } },
  };
  const or: Prisma.AccountWhereInput[] = [transparentOwner];
  if (!isAdmin(ctx)) {
    or.push({
      ownerUserId: null,
      household: {
        members: {
          some: { role: { in: OWNER_ROLES }, visibility: "transparent" },
          none: { role: { in: OWNER_ROLES }, visibility: "private" },
        },
      },
    });
  }
  return { businessId: null, shared: false, OR: or };
}

/**
 * Transaksi milik anggota bersama yang boleh dilihat (hanya-baca): sudah terkonfirmasi,
 * belum dihapus, bukan hutang/investasi.
 */
export function transparentTransactionWhere(ctx: ServiceContext): Prisma.TransactionWhereInput {
  const acc = transparentAccountWhere(ctx);
  return {
    status: "confirmed",
    deletedAt: null,
    debtId: null,
    investmentTransaction: { is: null },
    OR: [{ fromAccount: acc }, { toAccount: acc }],
  };
}

/**
 * Filter transaksi yang boleh dilihat `ctx`: salah satu rekeningnya kelihatan, Dapur,
 * atau (dengan `includeShared`, bawaan) transaksi anggota yang memilih mode bersama.
 * Pakai `{ includeShared: false }` untuk hal yang harus ditindaklanjuti sendiri (draf).
 */
export function transactionVisibleWhere(ctx: ServiceContext, opts: { includeShared?: boolean } = {}): Prisma.TransactionWhereInput {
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
  if (opts.includeShared !== false) or.push(transparentTransactionWhere(ctx));
  return { OR: or };
}

/**
 * Siapa saja yang rekening pribadinya sedang mode bersama untuk `ctx` (versi data untuk
 * `canReadAccount`, mis. menentukan nama rekening disamarkan atau tidak).
 */
export interface SharingView {
  transparentUserIds: Set<string>;
  /** Rekening lama tanpa pemilik (milik pemilik household) ikut kelihatan. */
  legacyOwnerTransparent: boolean;
}

export const NO_SHARING: SharingView = { transparentUserIds: new Set(), legacyOwnerTransparent: false };

export function buildSharingView(ctx: ServiceContext, members: { userId: string; role: HouseholdRole; visibility: MemberVisibility }[]): SharingView {
  const others = members.filter((m) => m.userId !== ctx.userId);
  const owners = members.filter((m) => OWNER_ROLES.includes(m.role));
  return {
    transparentUserIds: new Set(others.filter((m) => m.visibility === "transparent").map((m) => m.userId)),
    legacyOwnerTransparent: !isAdmin(ctx) && owners.length > 0 && owners.every((m) => m.visibility === "transparent"),
  };
}

/** Boleh MEMBACA rincian rekening (punya sendiri, atau milik anggota yang mode bersama). Tidak berarti boleh dipakai/diubah. */
export function canReadAccount(
  ctx: ServiceContext,
  view: SharingView,
  a: { shared: boolean; ownerUserId: string | null; businessId?: string | null },
) {
  if (canSeeAccount(ctx, a)) return true;
  if (a.businessId) return false;
  if (a.ownerUserId === null) return view.legacyOwnerTransparent;
  return view.transparentUserIds.has(a.ownerUserId);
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

/**
 * Filter target tabungan: target pribadi cuma kelihatan ke pemiliknya, target bersama
 * (`shared`) kelihatan semua anggota. Target tanpa pemilik = milik pemilik household.
 * Mode bersama (transparent) TIDAK membuka target pribadi pasangan.
 */
export function savingsGoalVisibleWhere(ctx: ServiceContext): Prisma.SavingsGoalWhereInput {
  if (isUnrestricted(ctx)) return {};
  const or: Prisma.SavingsGoalWhereInput[] = [{ shared: true }, { ownerUserId: ctx.userId }];
  if (isAdmin(ctx)) or.push({ ownerUserId: null });
  return { OR: or };
}
