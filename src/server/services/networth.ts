import type { ServiceContext } from "../context";
import { isOwner } from "../access";
import { listAccounts, summarizeBalances } from "./accounts";
import { debtSummary } from "./debts";
import { getPortfolio } from "./investments";

/**
 * Kekayaan bersih = saldo rekening positif + nilai investasi + sisa piutang
 *                   − saldo negatif (kartu kredit) − sisa hutang.
 * Saldo rekening usaha tidak ikut (dipisah dari total pribadi, lihat `summarizeBalances`).
 */
export async function netWorth(ctx: ServiceContext) {
  // Investasi & hutang khusus pemilik; anggota lain cuma rekening/dompet yang kelihatan olehnya.
  const owner = isOwner(ctx);
  const [accounts, portfolio, debts] = await Promise.all([
    listAccounts(ctx),
    owner ? getPortfolio(ctx) : Promise.resolve({ totals: { marketValue: 0 } }),
    owner ? debtSummary(ctx) : Promise.resolve({ receivable: 0, payable: 0 }),
  ]);
  const balances = summarizeBalances(accounts);
  const assets = balances.assets + portfolio.totals.marketValue + debts.receivable;
  const liabilities = balances.liabilities + debts.payable;
  return {
    cash: balances.assets,
    investments: portfolio.totals.marketValue,
    receivables: debts.receivable,
    creditCards: balances.liabilities,
    payables: debts.payable,
    assets,
    liabilities,
    net: assets - liabilities,
  };
}
