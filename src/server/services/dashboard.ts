import { receiptStatusCounts } from "../receipts/service";
import { currentMonthRange, previousMonth, monthRange } from "@/lib/dates";
import { prisma } from "../db";
import type { ServiceContext } from "../context";
import { isOwner, transactionVisibleWhere } from "../access";
import { familySummary } from "./family";
import { dapurSummary } from "./dapur";
import { listAccounts, summarizeBalances } from "./accounts";
import { periodTotals, totalsByCategory } from "./reports";
import { listTransactions } from "./transactions";
import { listBudgetStatus } from "./budgets";
import { upcomingDebtDues } from "./debts";
import { netWorth } from "./networth";
import { savingsOverview } from "./savings";

export async function getDashboard(ctx: ServiceContext, now = new Date()) {
  const month = currentMonthRange(now);
  const prev = previousMonth(month.year, month.month);
  const prevRange = monthRange(prev.year, prev.month);

  const [accounts, totals, prevTotals, byCategory, recent, drafts, receipts, budgets, dues, worth, family, dapur, savings] = await Promise.all([
    listAccounts(ctx),
    periodTotals(ctx, month.start, month.end),
    periodTotals(ctx, prevRange.start, prevRange.end),
    totalsByCategory(ctx, "expense", month.start, month.end),
    listTransactions(ctx, { status: "confirmed", pageSize: 8 }),
    prisma.transaction.findMany({
      where: { householdId: ctx.householdId, status: "draft", deletedAt: null, ...transactionVisibleWhere(ctx) },
      orderBy: { createdAt: "desc" },
      take: 5,
      include: { category: { select: { name: true, icon: true } } },
    }),
    receiptStatusCounts(ctx),
    listBudgetStatus(ctx),
    isOwner(ctx) ? upcomingDebtDues(ctx, 14, now) : Promise.resolve([]),
    netWorth(ctx),
    familySummary(ctx, now),
    dapurSummary(ctx, { now, limit: 0 }),
    savingsOverview(ctx, 4, now),
  ]);

  return {
    month,
    accounts,
    balances: summarizeBalances(accounts),
    totals,
    prevTotals,
    byCategory,
    recent: recent.items,
    drafts,
    receipts,
    budgets,
    dues: dues.slice(0, 5),
    worth,
    family,
    dapur,
    savings,
    isOwner: isOwner(ctx),
  };
}
