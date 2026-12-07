/**
 * Accounts' calm layout (FO): net worth on top, then Assets and Debt, each made of its groups, each group
 * made of its accounts. Every figure is a sum of the ones under it, so the screen visibly reconciles.
 *
 * The totals come from balanceTotals in headline.mjs, the same function behind Overview's Net worth, Cash
 * and Debt cards, so the two screens always agree. A group sits under Debt exactly when headline.mjs counts
 * its accounts as debt (the Loans, Cards and Owed groups); everything else in the roll-up is an asset.
 * Hidden accounts are listed apart and count nowhere. Closed accounts are not listed at all.
 *
 * Joe's own groups (AE) sit on top of that: a group with counted accounts is one parent row on its side, with
 * the combined balance of its counted accounts. A hidden group is one row under Hidden, and its accounts count
 * nowhere (accountInRollup leaves out anything marked groupHidden, so balanceTotals needs no special case).
 */
import { accountGroup, accountInRollup, isLiabilityType } from "./finance.mjs";
import { balanceTotals } from "./headline.mjs";

const LOAN_TYPES = new Set(["loan", "installment", "student"]);
const INVESTED_TYPES = new Set(["brokerage", "investment", "retirement", "crypto"]);

// Display groups, in screen order. Assets first, then debt.
const GROUPS = [
  { name: "Checking", match: (type) => type === "checking" },
  { name: "Savings", match: (type) => type === "savings" || type === "cash" },
  { name: "Brokerage", match: (type) => INVESTED_TYPES.has(type) },
  { name: "Other", match: (type) => accountGroup(type) === "Other" },
  { name: "Loans", match: (type) => LOAN_TYPES.has(type) },
  { name: "Cards", match: (type) => type === "credit card" },
  { name: "Owed", match: (type) => type === "owed" },
];

/** True when headline.mjs counts this account type as debt. */
export function isDebtType(type) {
  return isLiabilityType(type);
}

function sum(rows) {
  return rows.reduce((total, account) => total + (Number(account.balanceCents) || 0), 0);
}

/**
 * The whole screen from one account list and the saved groups:
 * - totals: balanceTotals (assetsCents, cashCents, debtCents, netWorthCents), unchanged.
 * - sides: Assets and Debt, each with its total, its user groups (parent rows) and its non-empty type groups;
 *   side totals equal the totals.
 * - hidden: accounts kept out of net worth (alone, or through a hidden group), with their own sum.
 * - userGroups: every group with its open accounts, for the panel.
 */
export function accountsView(accounts, groups = []) {
  const list = Array.isArray(accounts) ? accounts : [];
  const byId = new Map(list.map((account) => [account.id, account]));
  const userGroups = (Array.isArray(groups) ? groups : [])
    .map((group) => ({
      id: group.id,
      name: group.name,
      hidden: group.hidden === true,
      accounts: (group.accountIds || []).map((id) => byId.get(id)).filter((account) => account && !account.closed),
    }))
    .filter((group) => group.accounts.length)
    .map((group) => ({ ...group, totalCents: sum(group.accounts) }));
  const counted = list.filter(accountInRollup);
  const totals = balanceTotals(list);
  const side = (debt) => {
    const rows = counted.filter((account) => isDebtType(account.type) === debt);
    const parents = userGroups
      .filter((group) => !group.hidden)
      .map((group) => {
        const inRollup = group.accounts.filter(accountInRollup);
        return { ...group, accounts: inRollup, allAccounts: group.accounts, totalCents: sum(inRollup) };
      })
      .filter((group) => group.accounts.length && isDebtType(group.accounts[0].type) === debt);
    const grouped = new Set(parents.flatMap((group) => group.accounts.map((account) => account.id)));
    const loose = rows.filter((account) => !grouped.has(account.id));
    const groupsByType = GROUPS.map(({ name, match }) => {
      const inGroup = loose.filter((account) => match(account.type));
      return { name, totalCents: sum(inGroup), accounts: inGroup };
    }).filter((group) => group.accounts.length);
    return { key: debt ? "debt" : "assets", label: debt ? "Debt" : "Assets", totalCents: sum(rows), parents, groups: groupsByType };
  };
  const hiddenGroups = userGroups.filter((group) => group.hidden);
  const inHiddenGroup = new Set(hiddenGroups.flatMap((group) => group.accounts.map((account) => account.id)));
  const alone = list.filter((account) => account && account.hiddenFromNetWorth && !account.closed && !inHiddenGroup.has(account.id));
  return {
    totals,
    sides: [side(false), side(true)],
    hidden: { accounts: alone, groups: hiddenGroups, totalCents: sum(alone) + hiddenGroups.reduce((total, group) => total + group.totalCents, 0) },
    userGroups,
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
