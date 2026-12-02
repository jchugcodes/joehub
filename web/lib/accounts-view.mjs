/**
 * Accounts' calm layout (FO): net worth on top, then Assets and Debt, each made of its groups, each group
 * made of its accounts. Every figure is a sum of the ones under it, so the screen visibly reconciles.
 *
 * The totals come from balanceTotals in headline.mjs, the same function behind Overview's Net worth, Cash
 * and Debt cards, so the two screens always agree. A group sits under Debt exactly when headline.mjs counts
 * its accounts as debt (the Cards and Loans roll-up groups); everything else in the roll-up is an asset.
 * Hidden accounts are listed apart and count nowhere. Closed accounts are not listed at all.
 */
import { accountGroup, accountInRollup } from "./finance.mjs";
import { balanceTotals } from "./headline.mjs";

const LOAN_TYPES = new Set(["loan", "installment", "student"]);
const INVESTED_TYPES = new Set(["brokerage", "investment", "retirement", "crypto"]);

// Display groups, in screen order. Assets first, then debt.
const GROUPS = [
  { name: "Checking", match: (type) => type === "checking" },
  { name: "Savings", match: (type) => type === "savings" || type === "cash" },
  { name: "Brokerage", match: (type) => INVESTED_TYPES.has(type) },
  { name: "Other", match: (type) => accountGroup(type) === "Other" },
  { name: "Credit cards", match: (type) => type === "credit card" },
  { name: "Loans", match: (type) => LOAN_TYPES.has(type) },
];

/** True when headline.mjs counts this account type as debt. */
export function isDebtType(type) {
  const group = accountGroup(type);
  return group === "Cards" || group === "Loans";
}

function sum(rows) {
  return rows.reduce((total, account) => total + (Number(account.balanceCents) || 0), 0);
}

/**
 * The whole screen from one account list:
 * - totals: balanceTotals (assetsCents, cashCents, debtCents, netWorthCents), unchanged.
 * - sides: Assets and Debt, each with its total and its non-empty groups; side totals equal the totals.
 * - hidden: accounts kept out of net worth, with their own sum.
 */
export function accountsView(accounts) {
  const list = Array.isArray(accounts) ? accounts : [];
  const counted = list.filter(accountInRollup);
  const totals = balanceTotals(list);
  const side = (debt) => {
    const rows = counted.filter((account) => isDebtType(account.type) === debt);
    const groups = GROUPS.map(({ name, match }) => {
      const inGroup = rows.filter((account) => match(account.type));
      return { name, totalCents: sum(inGroup), accounts: inGroup };
    }).filter((group) => group.accounts.length);
    return { key: debt ? "debt" : "assets", label: debt ? "Debt" : "Assets", totalCents: sum(rows), groups };
  };
  const hidden = list.filter((account) => account && account.hiddenFromNetWorth && !account.closed);
  return {
    totals,
    sides: [side(false), side(true)],
    hidden: { accounts: hidden, totalCents: sum(hidden) },
  };
}

/**
 * The one warn line under the headline: how many listed balances are stale, and the oldest of their
 * as-of dates (an ISO string, or null when none carries one). Closed accounts are not listed, so not counted.
 */
export function staleSummary(accounts) {
  const stale = (Array.isArray(accounts) ? accounts : []).filter((account) => account && account.stale && !account.closed);
  const dates = stale.map((account) => account.balanceAsOf).filter((value) => typeof value === "string" && value).sort();
  return { count: stale.length, since: dates[0] || null };
}
