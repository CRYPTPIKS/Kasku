/**
 * Melatih & memakai model penebak kategori per rumah tangga.
 * Bahan latihan: bekal awal (seed-examples) + nama/kata kunci kategori +
 * kebiasaan merchant + transaksi tersimpan (bobot terbesar).
 */
import type { Prisma } from "@prisma/client";
import { predict, trainModel, modelSize, type CategoryModelData, type Example } from "@/lib/ml/category-model";
import { SEED_EXAMPLES } from "@/lib/ml/seed-examples";
import { prisma } from "../db";
import { logger } from "../logger";
import { canWrite, type ServiceContext } from "../context";
import { categoryVisibleWhere, requireOwner } from "../access";
import { AppError } from "../errors";

const WEIGHT = { seed: 1, keyword: 2, rule: 4, user: 4 };
const MAX_USER_EXAMPLES = 3000;
const EVAL_MIN_USER = 20;

export interface CategorySuggestion {
  id: string;
  p: number;
}
export type CategoryPredictor = (text: string, kind: "income" | "expense") => CategorySuggestion[];

function norm(s: string) {
  return s.trim().toLowerCase();
}

interface TrainingData {
  base: Example[];
  /** Transaksi pengguna, terbaru dulu. */
  user: Example[];
}

async function collectExamples(householdId: string): Promise<TrainingData> {
  const [categories, rules, txs] = await Promise.all([
    prisma.category.findMany({ where: { householdId }, select: { id: true, name: true, kind: true, keywords: true, isArchived: true } }),
    prisma.categoryMerchantRule.findMany({ where: { householdId }, select: { merchantKey: true, categoryId: true } }),
    prisma.transaction.findMany({
      where: { householdId, status: "confirmed", deletedAt: null, type: { in: ["income", "expense"] } },
      orderBy: { occurredAt: "desc" },
      take: MAX_USER_EXAMPLES,
      select: { description: true, merchant: true, categoryId: true, splits: { select: { categoryId: true, note: true } } },
    }),
  ]);
  const active = categories.filter((c) => !c.isArchived);
  const byName = new Map(active.map((c) => [norm(c.name), c.id]));
  const ids = new Set(active.map((c) => c.id));

  const base: Example[] = [];
  for (const s of SEED_EXAMPLES) {
    const id = byName.get(norm(s.categoryName));
    if (id) base.push({ text: s.text, label: id, weight: WEIGHT.seed });
  }
  for (const c of active) {
    base.push({ text: c.name, label: c.id, weight: WEIGHT.keyword });
    for (const k of c.keywords) base.push({ text: k, label: c.id, weight: WEIGHT.keyword });
  }
  for (const r of rules) if (ids.has(r.categoryId)) base.push({ text: r.merchantKey, label: r.categoryId, weight: WEIGHT.rule });

  const user: Example[] = [];
  for (const t of txs) {
    const text = [t.description, t.merchant].filter(Boolean).join(" ");
    if (t.splits.length) {
      for (const s of t.splits) if (s.categoryId && ids.has(s.categoryId) && (s.note || text)) user.push({ text: s.note || text, label: s.categoryId, weight: WEIGHT.user });
    } else if (t.categoryId && ids.has(t.categoryId) && text) {
      user.push({ text, label: t.categoryId, weight: WEIGHT.user });
    }
  }
  return { base, user };
}

/** Latih ulang model rumah tangga dan simpan. Mengembalikan ringkasan. */
export async function trainCategoryModel(householdId: string) {
  const t0 = Date.now();
  const { base, user } = await collectExamples(householdId);

  // Akurasi jujur: uji pada transaksi terbaru yang TIDAK ikut dilatih.
  let accuracy: number | null = null;
  let evaluated = 0;
  if (user.length >= EVAL_MIN_USER) {
    const holdout = user.slice(0, Math.min(30, Math.floor(user.length * 0.2)));
    const trainPart = user.slice(holdout.length);
    const m = trainModel([...base, ...trainPart]);
    let ok = 0;
    for (const ex of holdout) if (predict(m, ex.text)[0]?.label === ex.label) ok++;
    evaluated = holdout.length;
    accuracy = ok / holdout.length;
  }

  const model = trainModel([...base, ...user]);
  const sizeBytes = modelSize(model);
  const trainMs = Date.now() - t0;
  const row = {
    data: model as unknown as Prisma.InputJsonValue,
    trainedAt: new Date(),
    examples: base.length + user.length,
    userExamples: user.length,
    accuracy,
    evaluated,
    sizeBytes,
    trainMs,
  };
  await prisma.categoryModel.upsert({ where: { householdId }, create: { householdId, ...row }, update: row });
  cache.delete(householdId);
  return { examples: row.examples, userExamples: user.length, accuracy, evaluated, sizeBytes, trainMs };
}

/** Latih ulang semua rumah tangga (dipakai job malam). */
export async function trainAllCategoryModels() {
  const households = await prisma.household.findMany({ where: { smartCategoryEnabled: true, disabledAt: null }, select: { id: true } });
  const results = [];
  for (const h of households) {
    try {
      results.push({ householdId: h.id, ...(await trainCategoryModel(h.id)) });
    } catch (err) {
      logger.error("Latih model kategori gagal", { householdId: h.id, err });
    }
  }
  return results;
}

// ---------------------------------------------------------------------------
// Pemakaian
// ---------------------------------------------------------------------------

const cache = new Map<string, { trainedAt: number; model: CategoryModelData }>();

async function loadModel(householdId: string): Promise<CategoryModelData | null> {
  const meta = await prisma.categoryModel.findUnique({ where: { householdId }, select: { trainedAt: true } });
  if (!meta) {
    // Belum pernah dilatih (mis. baru dipasang): latih sekarang, cuma beberapa detik.
    await trainCategoryModel(householdId);
    return loadModel(householdId);
  }
  const hit = cache.get(householdId);
  if (hit && hit.trainedAt === meta.trainedAt.getTime()) return hit.model;
  const row = await prisma.categoryModel.findUniqueOrThrow({ where: { householdId } });
  const model = row.data as unknown as CategoryModelData;
  cache.set(householdId, { trainedAt: row.trainedAt.getTime(), model });
  return model;
}

/**
 * Penebak kategori untuk parser. null bila fitur dimatikan atau model gagal
 * dimuat — parser lalu memakai kata kunci saja seperti sebelumnya.
 */
export async function getCategoryPredictor(ctx: ServiceContext): Promise<CategoryPredictor | null> {
  try {
    const household = await prisma.household.findUnique({ where: { id: ctx.householdId }, select: { smartCategoryEnabled: true } });
    if (!household?.smartCategoryEnabled) return null;
    const [model, categories] = await Promise.all([
      loadModel(ctx.householdId),
      // Hanya kategori yang kelihatan oleh pengguna ini (anggota tidak dapat tebakan kategori usaha/pribadi pemilik).
      prisma.category.findMany({ where: { householdId: ctx.householdId, isArchived: false, ...categoryVisibleWhere(ctx) }, select: { id: true, kind: true } }),
    ]);
    if (!model) return null;
    const allowed = {
      income: new Set(categories.filter((c) => c.kind === "income").map((c) => c.id)),
      expense: new Set(categories.filter((c) => c.kind === "expense").map((c) => c.id)),
    };
    return (text, kind) => predict(model, text, allowed[kind]).map((x) => ({ id: x.label, p: x.p }));
  } catch (err) {
    logger.error("Model kategori tidak bisa dipakai", { err });
    return null;
  }
}

export async function categoryModelStatus(ctx: ServiceContext) {
  requireOwner(ctx);
  const [household, row] = await Promise.all([
    prisma.household.findUniqueOrThrow({ where: { id: ctx.householdId }, select: { smartCategoryEnabled: true } }),
    prisma.categoryModel.findUnique({
      where: { householdId: ctx.householdId },
      select: { trainedAt: true, examples: true, userExamples: true, accuracy: true, evaluated: true, sizeBytes: true, trainMs: true },
    }),
  ]);
  return { enabled: household.smartCategoryEnabled, model: row };
}

export async function setSmartCategoryEnabled(ctx: ServiceContext, enabled: boolean) {
  requireOwner(ctx);
  if (!canWrite(ctx)) throw new AppError("Anda tidak punya akses mengubah pengaturan.", "forbidden");
  await prisma.household.update({ where: { id: ctx.householdId }, data: { smartCategoryEnabled: enabled } });
}

/** Latih ulang sekarang dari halaman Pengaturan. */
export async function retrainCategoryModel(ctx: ServiceContext) {
  requireOwner(ctx);
  if (!canWrite(ctx)) throw new AppError("Anda tidak punya akses mengubah pengaturan.", "forbidden");
  return trainCategoryModel(ctx.householdId);
}
