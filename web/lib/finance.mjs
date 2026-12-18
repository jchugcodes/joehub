/** Synthetic Finance read model. Money is integer cents. Weeks are Monday–Sunday in America/Detroit. */

import { SEED_BILLS, billsSnapshot, createBill, deleteBill, importLedgerTransaction, patchBill, projectBills, setBillPaid, unlinkOwed } from "./bills.mjs";
import { productionNav } from "./live-pages.mjs";
import { syntheticSeedEnabled } from "./seed.mjs";
import { investmentsSnapshot } from "./investments.mjs";
import { headlineMetrics, planDailyBalance } from "./headline.mjs";
import { groupedAccounts, parseGroups } from "./account-groups.mjs";
import { dropTerms, mergeDebtTerms, patchDebtTerms } from "./debt-terms.mjs";
import { createIncome, deleteIncome, incomeSnapshot, patchIncome } from "./income.mjs";
import { createSetAside, deleteSetAside, freezeForIncome, patchSetAside, rebaseForIncomeEdit } from "./set-asides.mjs";
import { readOptionalSourceId } from "./source-id.mjs";
import { guessBuckets, nameKey } from "./sort-deck.mjs";

export const PLAN_CENTS = 420_400;
export const NET_WORTH_CENTS = 1_847_236;
export const YTD_DELTA_CENTS = 128_410;
export const ACCOUNTS_UPDATED = "2026-11-10T14:58:00.000Z";

function categoryRecord({ slug, name, weeklyCapCents, monthlyCapCents = null, color, sort }) {
  return { slug, name, weeklyCapCents, monthlyCapCents, sort, color, capCents: weeklyCapCents };
}

// Preview and local seed. Existing slugs stay put. A null weekly cap is outside the envelope.
export const SEED_CATEGORIES = [
  categoryRecord({ slug: "groceries", name: "Groceries", weeklyCapCents: 12000, monthlyCapCents: 26000, color: "#2E8B6A", sort: 1 }),
  categoryRecord({ slug: "dining-out", name: "Dining Out", weeklyCapCents: 8000, color: "#E07A5F", sort: 2 }),
  categoryRecord({ slug: "transport", name: "Gas & Transport", weeklyCapCents: 6000, color: "#5B6B8C", sort: 3 }),
  categoryRecord({ slug: "utilities", name: "Bills & Utilities", weeklyCapCents: 0, color: "#3A86C8", sort: 4 }),
  categoryRecord({ slug: "subscriptions", name: "Subscriptions", weeklyCapCents: 5500, color: "#8E7CC3", sort: 5 }),
  categoryRecord({ slug: "shopping", name: "Shopping", weeklyCapCents: 7500, color: "#E9B949", sort: 6 }),
  categoryRecord({ slug: "health-fitness", name: "Health & Fitness", weeklyCapCents: null, color: "#2A9D8F", sort: 7 }),
  categoryRecord({ slug: "fun", name: "Fun", weeklyCapCents: null, color: "#C2577A", sort: 8 }),
  categoryRecord({ slug: "school", name: "School", weeklyCapCents: null, color: "#3A6EA5", sort: 9 }),
  categoryRecord({ slug: "other", name: "Other", weeklyCapCents: null, color: "#6B746E", sort: 10 }),
];

export const CATEGORIES = SEED_CATEGORIES;

const NAME_ALIASES = new Map([
  ["transport", "transport"],
  ["gas & transport", "transport"],
  ["utilities", "utilities"],
  ["bills & utilities", "utilities"],
]);

const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const MONTH_NAMES = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const CATEGORY_PAGE_ORDER = ["dining-out", "groceries", "transport", "subscriptions", "shopping", "utilities"];

export function hiddenSlugSet(categories) {
  const set = new Set();
  for (const item of Array.isArray(categories) ? categories : []) {
    if (item && item.hidden === true && item.removed !== true && item.slug) set.add(item.slug);
  }
  return set;
}

function removedSlugSet(categories) {
  const set = new Set();
  for (const item of Array.isArray(categories) ? categories : []) {
    if (item && item.removed === true && item.slug) set.add(item.slug);
  }
  return set;
}

export function countsInTotals(row, hidden) {
  return !(row && row.category && hidden.has(row.category));
}

/** Lead with the original screen order, then every other category. Hidden and removed buckets stay out of totals. */
export function pageCategories(categories = CATEGORIES, options = {}) {
  const includeHidden = options.includeHidden === true;
  const source = (Array.isArray(categories) ? categories : CATEGORIES).filter(
    (item) => item && item.slug && item.slug !== "uncategorized" && item.removed !== true && (includeHidden || item.hidden !== true),
  );
  const bySlug = new Map(source.map((item) => [item.slug, item]));
  const ordered = [];
  for (const slug of CATEGORY_PAGE_ORDER) {
    const item = bySlug.get(slug);
    if (!item) continue;
    ordered.push(item);
    bySlug.delete(slug);
  }
  const rest = [...bySlug.values()].sort((left, right) => (left.sort ?? 0) - (right.sort ?? 0) || (left.slug < right.slug ? -1 : 1));
  return [...ordered, ...rest];
}

function txn(id, payee, date, category, type, amountCents, extra = {}) {
  return {
    id,
    payee,
    date,
    category,
    type,
    amountCents,
    source: extra.source || "manual",
    createdAt: extra.createdAt,
    updatedAt: extra.updatedAt || extra.createdAt,
    ...(extra.accountId ? { accountId: extra.accountId } : {}),
    ...(extra.billId ? { billId: extra.billId } : {}),
    ...(extra.periodDue ? { periodDue: extra.periodDue } : {}),
    ...(extra.accountMask ? { accountMask: extra.accountMask } : {}),
    ...(extra.correction ? { correction: extra.correction } : {}),
    ...(extra.ledger ? { ledger: extra.ledger } : {}),
  };
}

const T0 = 1_762_800_000_000;

export const SEED_TRANSACTIONS = [
  txn("fin-payroll", "Payroll (example)", "2026-11-09", null, "income", 235_000, { createdAt: T0 + 1, source: "ledger", accountId: "acct-checking" }),
  txn("fin-pizza", "Joe's Pizza", "2026-11-10", "dining-out", "expense", -3240, { createdAt: T0 + 20, accountId: "acct-checking" }),
  txn("fin-sweetgreen", "Sweetgreen", "2026-11-09", "dining-out", "expense", -2860, { createdAt: T0 + 11 }),
  txn("fin-deli", "Corner Deli", "2026-11-09", "dining-out", "expense", -2450, { createdAt: T0 + 12 }),
  txn("fin-cafe", "Cafe Norte (example)", "2026-11-10", "dining-out", "expense", -2100, { createdAt: T0 + 21 }),
  txn("fin-refund", "Example refund — Joe's Pizza", "2026-11-10", "dining-out", "refund", 1450, { createdAt: T0 + 22, accountId: "acct-checking" }),
  txn("fin-northside", "Northside Market", "2026-11-10", "groceries", "expense", -6188, { createdAt: T0 + 23, accountId: "acct-checking" }),
  txn("fin-trader", "Trader Joe's", "2026-11-09", "groceries", "expense", -4612, { createdAt: T0 + 13, accountId: "acct-checking" }),
  txn("fin-bus", "City Bus pass", "2026-11-09", "transport", "expense", -2500, { createdAt: T0 + 14, accountId: "acct-checking" }),
  txn("fin-shell", "Shell (example)", "2026-11-09", "transport", "expense", -2218, {
    createdAt: T0 + 15,
    source: "ledger",
    correction: { category: "transport", amountCents: -2218, updatedAt: T0 + 16 },
    ledger: {
      original: { payee: "Shell (example)", amountCents: -2218, category: "shopping", importedAt: "2026-11-09T13:14:00.000Z" },
    },
    accountId: "acct-card",
  }),
  txn("fin-stream", "Streaming Club (example)", "2026-11-09", "subscriptions", "expense", -4675, {
    createdAt: T0 + 17,
    source: "bill",
    billId: "bill-stream",
    periodDue: "2026-11-12",
    accountId: "acct-checking",
    accountMask: "3816",
  }),
  txn("fin-harbor", "Harbor Supply Co.", "2026-11-10", "shopping", "expense", -1800, { createdAt: T0 + 24 }),
  txn("fin-power", "City Power (example)", "2026-11-09", "utilities", "expense", -6410, { createdAt: T0 + 18 }),
  txn("fin-water", "City Water (example)", "2026-10-09", "utilities", "expense", -4820, {
    createdAt: T0 - 40,
    source: "bill",
    billId: "bill-water",
    periodDue: "2026-10-09",
    accountId: "acct-checking",
    accountMask: "3816",
  }),
  txn("fin-vendor", "SQ *DEMO VENDOR", "2026-11-10", null, "expense", -940, { createdAt: T0 + 25 }),
  txn("fin-transfer", "Transfer to Savings (example)", "2026-11-09", null, "transfer", -20_000, { createdAt: T0 + 19, accountId: "acct-savings" }),
  txn("fin-sweetgreen-8", "Sweetgreen", "2026-11-08", "dining-out", "expense", -2800, { createdAt: T0 - 80 }),
  txn("fin-pizza-7", "Joe's Pizza", "2026-11-07", "dining-out", "expense", -2200, { createdAt: T0 - 79 }),
  txn("fin-noodles", "Harbor Noodles", "2026-11-06", "dining-out", "expense", -4100, { createdAt: T0 - 78 }),
  txn("fin-kitchen", "Example Kitchen", "2026-11-04", "dining-out", "expense", -2880, { createdAt: T0 - 77 }),
  txn("fin-riverside", "Riverside Cafe", "2026-11-02", "dining-out", "expense", -3620, { createdAt: T0 - 76 }),
  txn("fin-market", "Example market", "2026-11-03", "groceries", "expense", -12_400, { createdAt: T0 - 75 }),
  txn("fin-grocery-run", "Example grocery run", "2026-11-05", "groceries", "expense", -8000, { createdAt: T0 - 74 }),
  txn("fin-ride", "Example ride", "2026-11-04", "transport", "expense", -4200, { createdAt: T0 - 73 }),
  txn("fin-fare", "Example fare", "2026-11-05", "transport", "expense", -5200, { createdAt: T0 - 72 }),
  txn("fin-shop", "Example shop", "2026-11-05", "shopping", "expense", -6000, { createdAt: T0 - 71 }),
  txn("fin-utility", "Example utility", "2026-11-06", "utilities", "expense", -4820, { createdAt: T0 - 70 }),
  txn("fin-hold", "Example hold", "2026-11-07", null, "expense", -17_837, { createdAt: T0 - 69 }),
  txn("fin-old", "Example 2025 shop", "2025-01-06", "shopping", "expense", -1500, { createdAt: T0 - 500 }),
];

const RECENT_IDS = ["fin-payroll", "fin-pizza", "fin-refund", "fin-northside", "fin-trader", "fin-bus", "fin-shell", "fin-stream", "fin-harbor", "fin-power", "fin-vendor", "fin-transfer", "fin-sweetgreen", "fin-deli", "fin-cafe"];

export const ACCOUNTS = {
  netWorthCents: NET_WORTH_CENTS,
  assetsCents: 2_647_236,
  liabilitiesCents: 800_000,
  updatedAt: ACCOUNTS_UPDATED,
  accounts: [
    { name: "Example checking", group: "Cash", amountCents: 247_236 },
    { name: "Example savings", group: "Cash", amountCents: 1_000_000 },
    { name: "Example brokerage", group: "Investments", amountCents: 1_400_000 },
    { name: "Example loan", group: "Liability", amountCents: 760_000 },
    { name: "Example card", group: "Liability", amountCents: 40_000 },
  ],
};

export const ACCOUNT_TYPES = ["checking", "savings", "cash", "credit card", "investment", "retirement", "brokerage", "crypto", "loan", "installment", "student", "owed", "other"];
const LIABILITY_TYPES = new Set(["credit card", "loan", "installment", "student", "owed"]);
const ACCOUNT_GROUPS = ["Banking", "Investments", "Cards", "Loans", "Owed", "Other"];
const SNAPSHOT_AT = Date.parse("2026-11-11T11:42:00.000Z");
const STALE_AT = Date.parse("2026-11-08T14:14:00.000Z");
const SOURCE_ID = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,199}$/;

function seedAccount(fields) {
  return {
    source: "manual",
    institution: "",
    hiddenFromNetWorth: false,
    closed: false,
    balanceAsOf: SNAPSHOT_AT,
    createdAt: SNAPSHOT_AT,
    updatedAt: SNAPSHOT_AT,
    ...fields,
  };
}

const DEBT_AS_OF = Date.parse("2026-11-11T13:30:00.000Z");

/** Synthetic federal loans. Balances sum to $147,184.00. Rates are basis points (4.99% is 499). */
const STUDENT_LOAN_SEED = [
  ["01", "Undergraduate", 499, 412_000],
  ["02", "Undergraduate", 550, 535_000],
  ["03", "Undergraduate", 373, 320_000],
  ["04", "Undergraduate", 654, 418_000],
  ["05", "Undergraduate", 705, 674_000],
  ["06", "Undergraduate", 528, 296_520],
  ["07", "Undergraduate", 499, 511_000],
  ["08", "Undergraduate", 550, 388_000],
  ["09", "Undergraduate", 373, 445_000],
  ["10", "Undergraduate", 654, 562_500],
  ["11", "Undergraduate", 705, 309_000],
  ["12", "Undergraduate", 528, 477_500],
  ["13", "Graduate", 499, 984_000],
  ["14", "Graduate", 550, 821_500],
  ["15", "Graduate", 373, 1_146_000],
  ["16", "Graduate", 654, 733_000],
  ["17", "Graduate", 705, 1_012_500],
  ["18", "Graduate", 528, 899_000],
  ["19", "Consolidation", 499, 1_264_000],
  ["20", "Consolidation", 550, 941_000],
  ["21", "Consolidation", 373, 284_000],
  ["22", "Consolidation", 654, 1_284_880],
];

function studentLoan([number, loanKind, rateBps, balanceCents]) {
  return seedAccount({
    id: `acct-student-${number}`,
    name: `Federal loan ${number}`,
    type: "student",
    source: "ledger",
    institution: "Example Servicer",
    balanceCents,
    balanceAsOf: DEBT_AS_OF,
    loanKind,
    rateBps,
    minimumCents: Math.round((balanceCents * 75) / 10_000),
    nextDue: "2026-12-01",
  });
}

/** Synthetic accounts. Hidden balances stay out of the roll-up. Liabilities include the debts book. */
export const SEED_ACCOUNTS = [
  seedAccount({ id: "acct-checking", name: "Everyday checking", type: "checking", source: "ledger", institution: "Example CU", balanceCents: 247_236, balanceAsOf: STALE_AT, createdAt: STALE_AT, mask: "3816" }),
  seedAccount({ id: "acct-savings", name: "Emergency savings", type: "savings", source: "ledger", institution: "Example CU", balanceCents: 840_000 }),
  seedAccount({ id: "acct-cash", name: "Cash reserve", type: "savings", source: "manual", balanceCents: 160_000 }),
  seedAccount({ id: "acct-card", name: "Everyday card", type: "credit card", source: "ledger", balanceCents: 40_000 }),
  seedAccount({ id: "acct-loan", name: "Auto loan", type: "loan", source: "ledger", institution: "Example Auto", balanceCents: 760_000 }),
  seedAccount({ id: "acct-brokerage", name: "Brokerage", type: "brokerage", source: "ledger", institution: "Example Brokerage", balanceCents: 1_400_000 }),
  seedAccount({ id: "acct-old", name: "Old checking", type: "checking", source: "manual", balanceCents: 25_000, hiddenFromNetWorth: true }),
  ...STUDENT_LOAN_SEED.map(studentLoan),
  seedAccount({
    id: "acct-installment",
    name: "Store installment",
    type: "installment",
    source: "ledger",
    balanceCents: 48_000,
    balanceAsOf: DEBT_AS_OF,
    paymentsLeft: 3,
    paymentsTotal: 4,
    nextDue: "2026-11-18",
  }),
];

/** Seed transactions that gain an accountId. Applied once, and only when the field is missing. */
export const SEED_ACCOUNT_LINKS = [
  { id: "fin-payroll", accountId: "acct-checking" },
  { id: "fin-pizza", accountId: "acct-checking" },
  { id: "fin-refund", accountId: "acct-checking" },
  { id: "fin-northside", accountId: "acct-checking" },
  { id: "fin-trader", accountId: "acct-checking" },
  { id: "fin-bus", accountId: "acct-checking" },
];

const BANKING_TYPES = new Set(["checking", "savings", "cash"]);
const INVESTMENT_TYPES = new Set(["investment", "retirement", "brokerage", "crypto"]);
const CARD_TYPES = new Set(["credit card"]);
const LOAN_TYPES = new Set(["loan", "installment", "student"]);
const OWED_TYPES = new Set(["owed"]);

/** SA: every type that counts as debt, owed items included. */
export function isLiabilityType(type) {
  return LIABILITY_TYPES.has(type);
}

export function accountGroup(type) {
  if (BANKING_TYPES.has(type)) return "Banking";
  if (INVESTMENT_TYPES.has(type)) return "Investments";
  if (CARD_TYPES.has(type)) return "Cards";
  if (LOAN_TYPES.has(type)) return "Loans";
  if (OWED_TYPES.has(type)) return "Owed";
  return "Other";
}

export function accountInRollup(account) {
  return Boolean(account) && !account.hiddenFromNetWorth && !account.groupHidden && !account.closed;
}

/** Credit cards and loans count against net worth. Hidden and closed accounts do not. */
export function rollUpAccounts(accounts) {
  let assetsCents = 0;
  let liabilitiesCents = 0;
  for (const account of accounts) {
    if (!accountInRollup(account)) continue;
    const cents = Number(account.balanceCents) || 0;
    if (LIABILITY_TYPES.has(account.type)) liabilitiesCents += cents;
    else assetsCents += cents;
  }
  return { assetsCents, liabilitiesCents, netWorthCents: assetsCents - liabilitiesCents };
}

export function accountIsStale(account, now = Date.now()) {
  if (!account || account.source !== "ledger" || !Number.isInteger(account.balanceAsOf)) return false;
  return detroitYmd(account.balanceAsOf) < detroitYmd(now);
}

export function presentAccount(account, now = Date.now()) {
  const shown = {
    id: account.id,
    name: account.name,
    type: account.type,
    source: account.source === "ledger" ? "ledger" : "manual",
    balanceCents: account.balanceCents,
    createdAt: new Date(account.createdAt).toISOString(),
    updatedAt: new Date(account.updatedAt).toISOString(),
    balanceAsOf: Number.isInteger(account.balanceAsOf) ? new Date(account.balanceAsOf).toISOString() : null,
    hiddenFromNetWorth: Boolean(account.hiddenFromNetWorth),
    closed: Boolean(account.closed),
    estimate: Boolean(account.estimate),
    stale: accountIsStale(account, now),
    group: account.hiddenFromNetWorth || account.groupHidden ? "Hidden" : accountGroup(account.type),
    amountCents: account.balanceCents,
  };
  // Set only when a hidden account group (AE) keeps this account out of the totals.
  if (account.groupHidden) shown.groupHidden = true;
  if (account.institution) shown.institution = account.institution;
  if (typeof account.mask === "string" && /^\d{4}$/.test(account.mask)) shown.mask = account.mask;
  if (typeof account.sourceId === "string" && account.sourceId) shown.sourceId = account.sourceId;
  if (typeof account.loanKind === "string" && account.loanKind) shown.loanKind = account.loanKind;
  if (Number.isInteger(account.rateBps)) shown.rateBps = account.rateBps;
  if (Number.isInteger(account.minimumCents)) shown.minimumCents = account.minimumCents;
  if (typeof account.nextDue === "string" && /^\d{4}-\d{2}-\d{2}$/.test(account.nextDue)) shown.nextDue = account.nextDue;
  // Set only when Joe entered a rate, minimum or due date by hand (debt-terms.mjs): which of them, and when.
  if (Array.isArray(account.termsManual) && account.termsManual.length) {
    shown.termsManual = account.termsManual.slice();
    if (Number.isFinite(account.termsUpdatedAt)) shown.termsUpdatedAt = new Date(account.termsUpdatedAt).toISOString();
  }
  if (Number.isInteger(account.paymentsLeft)) shown.paymentsLeft = account.paymentsLeft;
  if (Number.isInteger(account.paymentsTotal)) shown.paymentsTotal = account.paymentsTotal;
  return shown;
}

/**
 * Manual accounts replace the snapshot roll-up. With none saved, the previous
 * snapshot (and its net-worth figure) stays in place.
 */
export function accountsSnapshot(accounts, fallback = ACCOUNTS, now = Date.now(), options = {}) {
  const visible = accounts.filter((account) => options.includeClosed || !account.closed);
  if (!accounts.length) {
    return { netWorthCents: null, assetsCents: null, liabilitiesCents: null, updatedAt: null, accounts: [], accountGroups: [], empty: true };
  }
  const rolled = rollUpAccounts(visible);
  const newest = visible.reduce((max, account) => Math.max(max, account.balanceAsOf || account.updatedAt || 0), 0);
  const groups = [];
  for (const name of [...ACCOUNT_GROUPS, "Hidden"]) {
    const rows = visible.filter((account) => (account.hiddenFromNetWorth || account.groupHidden ? "Hidden" : accountGroup(account.type)) === name);
    if (rows.length) groups.push({ name, totalCents: rows.reduce((sum, account) => sum + account.balanceCents, 0) });
  }
  return {
    netWorthCents: rolled.netWorthCents,
    assetsCents: rolled.assetsCents,
    liabilitiesCents: rolled.liabilitiesCents,
    updatedAt: new Date(newest || Date.parse(fallback.updatedAt)).toISOString(),
    empty: visible.length === 0,
    groups,
    accountGroups: Array.isArray(options.accountGroups) ? options.accountGroups : [],
    accounts: visible.map((account) => presentAccount(account, now)),
  };
}

const DEBT_TYPE_ORDER = ["loan", "credit card", "installment", "student", "owed"];

/** Read-only debts view. Student loans collapse into one group. Hidden and closed accounts stay out. */
export function debtsSnapshot(accounts, now = Date.now()) {
  const rows = (accounts || []).filter((account) => accountInRollup(account) && LIABILITY_TYPES.has(account.type));
  const presented = rows
    .map((account) => presentAccount(account, now))
    .sort((a, b) => a.name.localeCompare(b.name));
  if (!presented.length) return { empty: true, totalCents: 0, asOf: null, student: null, debts: [] };
  const students = presented.filter((account) => account.type === "student");
  const rest = presented
    .filter((account) => account.type !== "student")
    .sort((a, b) => DEBT_TYPE_ORDER.indexOf(a.type) - DEBT_TYPE_ORDER.indexOf(b.type) || a.name.localeCompare(b.name));
  const newest = rows.reduce((max, account) => Math.max(max, account.balanceAsOf || account.updatedAt || 0), 0);
  const student = students.length > 1
    ? { name: "Student loans", count: students.length, totalCents: students.reduce((sum, account) => sum + account.balanceCents, 0), debts: students }
    : null;
  return {
    empty: false,
    totalCents: presented.reduce((sum, account) => sum + account.balanceCents, 0),
    asOf: newest ? new Date(newest).toISOString() : null,
    student,
    debts: student ? rest : [...students, ...rest],
  };
}

export function debtById(accounts, id, now = Date.now()) {
  const view = debtsSnapshot(accounts, now);
  const pool = [...(view.student ? view.student.debts : []), ...view.debts];
  return pool.find((debt) => debt.id === id) || null;
}

export const GOAL_COLORS = ["#2E8B6A", "#3A86C8", "#E9B949", "#8E7CC3"];

// Monthly cents are seed bookkeeping so the list heading sums to $740.
// The frame draws $220 only on the emergency fund. Loan payoff keeps the
// earlier synthetic $400 auto-pay. The paused trip contributes $0, and the
// NYC move holds the remaining $120. Lake cabin is a made-up yearly goal
// with no monthly amount, so it does not change that sum.
export const GOALS = [
  { slug: "student-loan-payoff", name: "Loan payoff", value: 62, amount: "$12,400", target: "$20,000", note: "Extra payments", savedCents: 1_240_000, targetCents: 2_000_000, monthlyCents: 40_000, kind: "Debt", account: "", color: "#2E8B6A" },
  { slug: "emergency-fund", name: "Emergency fund", value: 67, amount: "$8,400", target: "$12,600", note: "3 months of expenses", savedCents: 840_000, targetCents: 1_260_000, monthlyCents: 22_000, kind: "Savings", account: "Emergency savings", color: "#3A86C8" },
  { slug: "nyc-move-fund", name: "NYC move", value: 28, amount: "$2,240", target: "$8,000", note: "Aug 2027", savedCents: 224_000, targetCents: 800_000, monthlyCents: 12_000, kind: "Savings", account: "", color: "#E9B949" },
  { slug: "lake-cabin", name: "Lake cabin", value: 20, amount: "$1,200", target: "$6,000", note: "", savedCents: 120_000, targetCents: 600_000, kind: "Savings", account: "", color: "#5B6B8C", period: "yearly" },
  { slug: "travel-japan", name: "Travel — Japan", value: 15, amount: "$450", target: "$3,000", note: "Paused", savedCents: 45_000, targetCents: 300_000, monthlyCents: 0, kind: "Savings", account: "", color: "#8E7CC3" },
];

const GOAL_STATUSES = new Set(["active", "not_started", "paused", "inactive"]);

function statusFromNote(note) {
  const head = String(note || "").split("·")[0].trim().toLowerCase();
  if (head === "not started" || head.startsWith("not started ")) return "not_started";
  if (head === "active" || head.startsWith("active ")) return "active";
  if (head === "paused" || head.startsWith("paused ")) return "paused";
  if (head === "inactive" || head.startsWith("inactive ")) return "inactive";
  if (head === "superseded" || head.startsWith("superseded ")) return "inactive";
  return "active";
}

export function goalStatus(goal) {
  const explicit = goal && typeof goal.status === "string" ? goal.status : "";
  if (GOAL_STATUSES.has(explicit)) return explicit;
  return statusFromNote(goal && goal.note);
}

export function goalIsHidden(goal) {
  const status = goalStatus(goal);
  return status === "paused" || status === "inactive";
}

export function goalMonthlyCents(goals) {
  const rows = (Array.isArray(goals) ? goals : []).filter((goal) => !goalIsHidden(goal));
  if (!rows.some((goal) => Number.isInteger(goal && goal.monthlyCents))) return null;
  return rows.reduce((sum, goal) => sum + (Number.isInteger(goal.monthlyCents) ? goal.monthlyCents : 0), 0);
}

function goalPercent(savedCents, targetCents) {
  if (!Number.isInteger(targetCents) || targetCents <= 0) return 0;
  return Math.max(0, Math.min(100, Math.round((savedCents / targetCents) * 100)));
}

function goalSlug(name, taken) {
  const base = String(name || "")
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 60) || "goal";
  let slug = base;
  let n = 2;
  while (taken.has(slug)) {
    slug = `${base.slice(0, 56)}-${n}`;
    n += 1;
  }
  return slug;
}

function nextGoalColor(goals) {
  const used = new Set((Array.isArray(goals) ? goals : []).map((goal) => String(goal && goal.color ? goal.color : "").toLowerCase()));
  return GOAL_COLORS.find((color) => !used.has(color.toLowerCase())) || GOAL_COLORS[0];
}

export function createGoal(goals, body) {
  const rows = Array.isArray(goals) ? goals : [];
  const name = String(body && body.name ? body.name : "").trim().replace(/\s+/g, " ");
  if (name.length < 1 || name.length > 80) return { status: 400, body: { detail: "Enter a name.", field: "name" } };
  if (rows.some((goal) => String(goal.name || "").trim().toLowerCase() === name.toLowerCase())) {
    return { status: 409, body: { detail: "That name is already a goal.", field: "name" } };
  }
  const kind = String(body && body.kind ? body.kind : "Savings").trim();
  if (kind !== "Savings" && kind !== "Debt") return { status: 400, body: { detail: "Choose a type.", field: "kind" } };
  const savedCents = body && body.savedCents;
  const targetCents = body && body.targetCents;
  if (!Number.isInteger(savedCents) || savedCents < 0 || savedCents > 100_000_000_00) {
    return { status: 400, body: { detail: "Enter an amount.", field: "saved" } };
  }
  if (!Number.isInteger(targetCents) || targetCents <= 0 || targetCents > 100_000_000_00) {
    return { status: 400, body: { detail: "Enter a target.", field: "target" } };
  }
  const monthlyCents = body && body.monthlyCents;
  if (monthlyCents != null && (!Number.isInteger(monthlyCents) || monthlyCents < 0 || monthlyCents > 100_000_000_00)) {
    return { status: 400, body: { detail: "Enter a monthly amount.", field: "monthly" } };
  }
  const note = String(body && body.note ? body.note : "").trim().replace(/\s+/g, " ");
  if (note.length > 80) return { status: 400, body: { detail: "Keep the note short.", field: "note" } };
  const account = String(body && body.account ? body.account : "").trim().replace(/\s+/g, " ");
  if (account.length > 80) return { status: 400, body: { detail: "Keep the account short.", field: "account" } };
  const goal = {
    slug: goalSlug(name, new Set(rows.map((item) => item.slug))),
    name,
    value: goalPercent(savedCents, targetCents),
    amount: money(savedCents),
    target: money(targetCents),
    note,
    savedCents,
    targetCents,
    monthlyCents: monthlyCents == null ? null : monthlyCents,
    kind,
    account,
    color: nextGoalColor(rows),
  };
  return { status: 201, body: goal, goals: [...rows, goal] };
}

function goalCents(value, field, minimum) {
  if (!Number.isInteger(value) || value < minimum || value > 100_000_000_00) {
    return { status: 400, body: { detail: field === "target" ? "Enter a target." : field === "monthly" ? "Enter a monthly amount." : "Enter an amount.", field } };
  }
  return null;
}

function goalDate(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return "";
  const [year, month, day] = value.split("-").map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return "";
  return value;
}

export function patchGoal(goals, slug, body) {
  const rows = Array.isArray(goals) ? goals : [];
  const index = rows.findIndex((goal) => goal && goal.slug === slug);
  if (index < 0) return { status: 404, body: { detail: "That goal is not here." } };
  const source = body && typeof body === "object" ? body : {};
  const next = { ...rows[index] };
  if (Object.prototype.hasOwnProperty.call(source, "name")) {
    const name = String(source.name || "").trim().replace(/\s+/g, " ");
    if (name.length < 1 || name.length > 80) return { status: 400, body: { detail: "Enter a name.", field: "name" } };
    if (rows.some((goal) => goal.slug !== slug && String(goal.name || "").trim().toLowerCase() === name.toLowerCase())) {
      return { status: 409, body: { detail: "That name is already a goal.", field: "name" } };
    }
    next.name = name;
  }
  if (Object.prototype.hasOwnProperty.call(source, "savedCents")) {
    const invalid = goalCents(source.savedCents, "saved", 0);
    if (invalid) return invalid;
    next.savedCents = source.savedCents;
  }
  if (Object.prototype.hasOwnProperty.call(source, "targetCents")) {
    const invalid = goalCents(source.targetCents, "target", 1);
    if (invalid) return invalid;
    next.targetCents = source.targetCents;
  }
  if (Object.prototype.hasOwnProperty.call(source, "savedCents") || Object.prototype.hasOwnProperty.call(source, "targetCents")) {
    next.value = goalPercent(next.savedCents, next.targetCents);
    next.amount = money(next.savedCents);
    next.target = money(next.targetCents);
  }
  if (Object.prototype.hasOwnProperty.call(source, "monthlyCents")) {
    if (source.monthlyCents == null || source.monthlyCents === "") delete next.monthlyCents;
    else {
      const invalid = goalCents(source.monthlyCents, "monthly", 0);
      if (invalid) return invalid;
      next.monthlyCents = source.monthlyCents;
    }
  }
  if (Object.prototype.hasOwnProperty.call(source, "status")) {
    if (source.status == null || source.status === "") delete next.status;
    else if (!GOAL_STATUSES.has(source.status)) return { status: 400, body: { detail: "Choose a status.", field: "status" } };
    else next.status = source.status;
  }
  if (Object.prototype.hasOwnProperty.call(source, "period")) {
    if (source.period == null || source.period === "" || source.period === "none") delete next.period;
    else if (source.period !== "yearly") return { status: 400, body: { detail: "Choose a period.", field: "period" } };
    else next.period = "yearly";
  }
  if (Object.prototype.hasOwnProperty.call(source, "targetDate")) {
    if (source.targetDate == null || source.targetDate === "") delete next.targetDate;
    else {
      const date = goalDate(source.targetDate);
      if (!date) return { status: 400, body: { detail: "Enter a date.", field: "targetDate" } };
      next.targetDate = date;
    }
  }
  const goalsOut = rows.slice();
  goalsOut[index] = next;
  return { status: 200, body: next, goals: goalsOut };
}

export function deleteGoal(goals, slug) {
  const rows = Array.isArray(goals) ? goals : [];
  if (!rows.some((goal) => goal && goal.slug === slug)) return { status: 404, body: { detail: "That goal is not here." } };
  return { status: 200, body: { deleted: true, slug }, goals: rows.filter((goal) => goal.slug !== slug) };
}

export function detroitYmd(ms) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/Detroit", year: "numeric", month: "2-digit", day: "2-digit" }).format(ms);
}

function weekdayIndex(ymd) {
  const [year, month, day] = ymd.split("-").map(Number);
  let ms = Date.UTC(year, month - 1, day, 17, 0, 0);
  if (detroitYmd(ms) !== ymd) ms += detroitYmd(ms) < ymd ? 86_400_000 : -86_400_000;
  const name = new Intl.DateTimeFormat("en-US", { timeZone: "America/Detroit", weekday: "short" }).format(ms);
  const index = WEEKDAYS.indexOf(name);
  if (index < 0) throw new Error(`weekday ${name}`);
  return index;
}

export function addDays(ymd, count) {
  const [year, month, day] = ymd.split("-").map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  date.setUTCDate(date.getUTCDate() + count);
  return date.toISOString().slice(0, 10);
}

/** A real calendar date in YYYY-MM-DD form (2026-02-29 and 2025-02-30 are not). */
export function isRealYmd(value) {
  const text = String(value || "");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return false;
  const [year, month, day] = text.split("-").map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

export function weekStart(ymd) {
  return addDays(ymd, -weekdayIndex(ymd));
}

export function daysLeft(today, start) {
  if (weekStart(today) !== start) return null;
  return 7 - weekdayIndex(today);
}

function monthBounds(ymd) {
  const [year, month] = ymd.split("-").map(Number);
  const start = `${ymd.slice(0, 7)}-01`;
  const end = new Date(Date.UTC(year, month, 0)).toISOString().slice(0, 10);
  return { start, end, days: Number(end.slice(-2)), day: Number(ymd.slice(-2)) };
}

function formatDay(ymd) {
  const month = MONTHS[Number(ymd.slice(5, 7)) - 1];
  return `${month} ${Number(ymd.slice(8))}`;
}

export function weekLabel(start, today) {
  const end = addDays(start, 6);
  const sameMonth = start.slice(5, 7) === end.slice(5, 7);
  const range = sameMonth ? `${formatDay(start)}–${Number(end.slice(8))}` : `${formatDay(start)}–${formatDay(end)}`;
  return weekStart(today) === start ? `This week · ${range}` : range;
}

export function money(cents, digits) {
  const sign = cents < 0 ? "−" : "";
  const abs = Math.abs(cents);
  const show = digits == null ? abs % 100 !== 0 : digits;
  const text = show ? (abs / 100).toFixed(2) : String(Math.round(abs / 100));
  const [whole, frac] = text.split(".");
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return `${sign}$${frac ? `${grouped}.${frac}` : grouped}`;
}

/** Net worth always shows cents. The minus sits in front of the dollar sign. */
export function netWorthText(cents) {
  return money(cents, true);
}

/**
 * Dollar change is end − start. Percent is (end − start) / |start| × 100, to one decimal.
 * The percent is hidden when start is 0, when the signs differ, or when |start| is under 10% of |end|.
 * An improving negative uses the absolute start, so the percent keeps the dollar sign.
 */
export function periodChange(startCents, endCents) {
  const start = Number(startCents);
  const end = Number(endCents);
  const delta = end - start;
  const opposite = (start > 0 && end < 0) || (start < 0 && end > 0);
  const smallStart = end !== 0 && Math.abs(start) < 0.1 * Math.abs(end);
  const hidePercent = start === 0 || opposite || smallStart;
  let text = delta > 0 ? `+${money(delta, true)}` : money(delta, true);
  if (!hidePercent) text += ` (${((delta / Math.abs(start)) * 100).toFixed(1)}%)`;
  const tone = delta > 0 ? "up" : delta < 0 ? "down" : "flat";
  return { text, tone, deltaCents: delta, hidePercent };
}

/** Include zero when the series crosses it, or when the span is at least 25% of the distance to zero. Net-worth charts only. */
export function chartAxis(points) {
  const values = (points || []).filter((value) => Number.isFinite(value));
  if (!values.length) return { min: 0, max: 0, zero: null };
  const low = Math.min(...values);
  const high = Math.max(...values);
  const span = high - low;
  const crosses = low <= 0 && high >= 0;
  const include = crosses || span <= 0 || span >= 0.25 * Math.min(Math.abs(low), Math.abs(high));
  if (!include) return { min: low, max: high, zero: null };
  return { min: Math.min(low, 0), max: Math.max(high, 0), zero: 0 };
}

/** Weekly spend keeps the axis from before the net-worth scale. A positive spend series does not grow a zero line. */
function weeklyChartAxis(points) {
  const values = (points || []).filter((value) => Number.isFinite(value));
  if (!values.length) return { min: 0, max: 0, zero: null };
  const low = Math.min(...values);
  const high = Math.max(...values);
  const span = high - low || 1;
  if (low < 0 && high > 0) return { min: low, max: high, zero: 0 };
  if (low < 0 && high <= 0 && Math.abs(high) <= span * 4) return { min: low, max: 0, zero: 0 };
  return { min: low, max: high, zero: null };
}

export function alignNetWorthSeries(points, netWorthCents) {
  if (!Array.isArray(points) || !points.length || !Number.isInteger(netWorthCents)) return points || [];
  const delta = netWorthCents - points[points.length - 1];
  if (!delta) return points.slice();
  return points.map((value) => value + delta);
}

/** A long Loans list collapses to the group total. Five or fewer stay open. */
export function loanList(rows, { expanded = false, limit = 5 } = {}) {
  const list = rows || [];
  if (expanded || list.length <= limit) return { rows: list, collapsed: false, more: 0 };
  return { rows: [], collapsed: true, more: list.length };
}

export function effective(row) {
  const correction = row.correction || null;
  const latest = !correction && row.ledger && row.ledger.latest ? row.ledger.latest : null;
  const overlay = correction || latest || {};
  return {
    ...row,
    payee: overlay.payee || row.payee,
    amountCents: overlay.amountCents ?? row.amountCents,
    category: Object.prototype.hasOwnProperty.call(overlay, "category") ? overlay.category : row.category,
    type: overlay.type || row.type,
    date: overlay.date || row.date,
    corrected: Boolean(correction),
  };
}

export function countsAsSpend(row) {
  return row.type === "expense" || row.type === "refund";
}

/**
 * What a row adds to spending. An excluded row (FN-8: Joe took it out of variable spending) adds nothing, so
 * every total built on this (Transactions, Spending week and month, buckets, caps, Overview) drops it alike.
 */
export function spendCents(row) {
  if (!countsAsSpend(row) || row.excluded === true) return 0;
  return -row.amountCents;
}

function categoryBySlug(slug) {
  return CATEGORIES.find((item) => item.slug === slug) || null;
}

function categoryByName(name) {
  const needle = String(name || "").trim().toLowerCase();
  const alias = NAME_ALIASES.get(needle);
  if (alias) return categoryBySlug(alias);
  return CATEGORIES.find((item) => item.name.toLowerCase() === needle) || null;
}

export function envelopeTotal(categories = CATEGORIES) {
  return categories.reduce((sum, item) => (Number.isInteger(item.weeklyCapCents) ? sum + item.weeklyCapCents : sum), 0);
}

/** A monthly plan is the sum of per-category monthly budgets. The weekly envelope is not one. */
export function monthlyPlanCents(planCents, categories) {
  if (Array.isArray(categories)) {
    const visible = categories.filter((item) => item && item.removed !== true && item.hidden !== true);
    const sum = visible.reduce((total, item) => {
      const cents = resolvedMonthlyCents(item).cents;
      return total + (Number.isInteger(cents) && cents > 0 ? cents : 0);
    }, 0);
    return sum > 0 ? sum : null;
  }
  if (Number.isInteger(planCents) && planCents > 0 && planCents === ENVELOPE_CENTS) return null;
  return Number.isInteger(planCents) && planCents > 0 ? planCents : null;
}

export function categoriesFromCaps(caps, base = SEED_CATEGORIES) {
  const source = caps && typeof caps === "object" && !Array.isArray(caps) ? caps : {};
  return base.map((category) => {
    if (!Object.prototype.hasOwnProperty.call(source, category.slug) || !Number.isInteger(source[category.slug])) return { ...category };
    return { ...category, weeklyCapCents: source[category.slug], capCents: source[category.slug] };
  });
}

export function normalizeCategories(stored, caps) {
  const rows = Array.isArray(stored) ? stored.map(storedCategory).filter(Boolean) : [];
  const base = rows.length ? rows : SEED_CATEGORIES.map((category) => ({ ...category }));
  const known = new Set(base.map((category) => category.slug));
  const categories = [...base, ...SEED_CATEGORIES.filter((category) => !known.has(category.slug)).map((category) => ({ ...category }))];
  return categoriesFromCaps(caps, categories);
}

function storedCategory(raw) {
  if (!raw || typeof raw.slug !== "string" || typeof raw.name !== "string") return null;
  const weeklyCapCents = raw.weeklyCapCents == null ? null : raw.weeklyCapCents;
  if (weeklyCapCents != null && !Number.isInteger(weeklyCapCents)) return null;
  const monthlyCapCents = raw.monthlyCapCents == null ? null : raw.monthlyCapCents;
  if (monthlyCapCents != null && !Number.isInteger(monthlyCapCents)) return null;
  const category = {
    slug: raw.slug,
    name: raw.name,
    weeklyCapCents,
    monthlyCapCents,
    sort: Number.isInteger(raw.sort) ? raw.sort : 100,
    color: typeof raw.color === "string" ? raw.color : "#6B746E",
    capCents: weeklyCapCents,
  };
  if (typeof raw.group === "string" && raw.group.trim()) category.group = raw.group.trim();
  if (raw.hidden === true) category.hidden = true;
  if (raw.removed === true) category.removed = true;
  return category;
}

export function publicCategories(categories) {
  return categories
    .map((category) => {
      const row = {
        slug: category.slug,
        name: category.name,
        weeklyCapCents: Number.isInteger(category.weeklyCapCents) ? category.weeklyCapCents : null,
        monthlyCapCents: Number.isInteger(category.monthlyCapCents) ? category.monthlyCapCents : null,
        sort: category.sort,
      };
      if (category.group) row.group = category.group;
      if (category.color) row.color = category.color;
      if (category.hidden === true) row.hidden = true;
      if (category.removed === true) row.removed = true;
      return row;
    })
    .sort((left, right) => left.sort - right.sort || (left.slug < right.slug ? -1 : 1));
}

const BUCKET_COLORS = ["#2E8B6A", "#E07A5F", "#5B6B8C", "#3A86C8", "#8E7CC3", "#E9B949", "#2A9D8F", "#C2577A", "#3A6EA5", "#6B746E", "#C47B4A", "#4C6B5A"];

function bucketName(value) {
  const name = String(value || "").trim().replace(/\s+/g, " ");
  return name.length >= 1 && name.length <= 80 ? name : "";
}

function presentBucket(category) {
  return {
    slug: category.slug,
    name: category.name,
    color: category.color || "#6B746E",
    hidden: category.hidden === true,
  };
}

function bucketBase(name) {
  const base = String(name || "")
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 60);
  return !base || base === "uncategorized" ? "bucket" : base;
}

function bucketSlug(name, categories) {
  const base = bucketBase(name);
  const live = new Set((categories || []).filter((item) => item && item.removed !== true).map((item) => item.slug));
  if (!live.has(base)) return base;
  let n = 2;
  let slug = `${base.slice(0, 56)}-${n}`;
  while (live.has(slug) || slug === "uncategorized") {
    n += 1;
    slug = `${base.slice(0, 56)}-${n}`;
  }
  return slug;
}

function nextBucketColor(categories) {
  const used = new Set((categories || []).filter((item) => item && item.removed !== true).map((item) => String(item.color || "").toLowerCase()));
  return BUCKET_COLORS.find((color) => !used.has(color.toLowerCase())) || BUCKET_COLORS[0];
}

function envelopeCap(category, caps) {
  if (caps && typeof caps === "object" && !Array.isArray(caps)) {
    return Object.prototype.hasOwnProperty.call(caps, category.slug) && Number.isInteger(caps[category.slug]) ? caps[category.slug] : null;
  }
  return Number.isInteger(category.weeklyCapCents) ? category.weeklyCapCents : null;
}

export function hiddenBucketsLabel(count) {
  const n = Math.max(0, Math.floor(Number(count) || 0));
  if (n < 1) return "";
  return n === 1 ? "1 bucket hidden" : `${n} buckets hidden`;
}

export function removeBucketDetail(name, spentCents) {
  const label = String(name || "").trim() || "This bucket";
  const cents = Number(spentCents);
  if (Number.isInteger(cents) && cents > 0) return `${money(cents)} in ${label} moves to Uncategorized.`;
  return `${label} moves to Uncategorized.`;
}

/**
 * Every bucket for the Manage and Caps sheets, hidden ones included. weeklyCapCents is the bucket's cap when it
 * is in the weekly envelope (the caps map), else null; pass the store's caps so a hidden bucket keeps its cap.
 */
export function bucketsSnapshot(categories = CATEGORIES, txns, now = Date.now(), caps = null) {
  const spent = new Map();
  const moved = new Map();
  if (Array.isArray(txns)) {
    for (const row of rowsInMonth(txns, detroitYmd(now))) {
      if (!row.category) continue;
      const cents = spendCents(row);
      if (!cents) continue;
      spent.set(row.category, (spent.get(row.category) || 0) + cents);
    }
    // Remove moves every transaction in the bucket, not just this month's.
    for (const row of txns.map(effective)) {
      if (!row || !row.category) continue;
      const cents = spendCents(row);
      if (!cents) continue;
      moved.set(row.category, (moved.get(row.category) || 0) + cents);
    }
  }
  return {
    buckets: pageCategories(categories, { includeHidden: true }).map((item) => ({
      ...presentBucket(item),
      weeklyCapCents: envelopeCap(item, caps),
      spentCents: spent.get(item.slug) || 0,
      movedCents: moved.get(item.slug) || 0,
    })),
  };
}

export function createBucket(categories, body) {
  const rows = Array.isArray(categories) ? categories.map((item) => ({ ...item })) : [];
  const name = bucketName(body && body.name);
  if (!name) return { status: 400, body: { detail: "Enter a name.", field: "name" } };
  if (rows.some((item) => item.removed !== true && String(item.name || "").toLowerCase() === name.toLowerCase())) {
    return { status: 409, body: { detail: "That name is already a bucket.", field: "name" } };
  }
  const slug = bucketSlug(name, rows);
  const sort = rows.reduce((max, item) => (Number.isInteger(item.sort) ? Math.max(max, item.sort) : max), 0) + 1;
  const created = {
    slug,
    name,
    weeklyCapCents: null,
    monthlyCapCents: null,
    sort,
    color: nextBucketColor(rows),
    capCents: null,
  };
  const tomb = rows.findIndex((item) => item.slug === slug && item.removed === true);
  if (tomb >= 0) rows[tomb] = created;
  else rows.push(created);
  return { status: 201, body: { bucket: presentBucket(created) }, categories: rows };
}

export function patchBucket(categories, slug, body) {
  const rows = Array.isArray(categories) ? categories.map((item) => ({ ...item })) : [];
  const index = rows.findIndex((item) => item && item.slug === slug && item.removed !== true);
  if (index < 0 || slug === "uncategorized") return { status: 404, body: { detail: "That bucket is not here." } };
  const source = body && typeof body === "object" ? body : {};
  const hasName = Object.prototype.hasOwnProperty.call(source, "name");
  const hasHidden = Object.prototype.hasOwnProperty.call(source, "hidden");
  if (!hasName && !hasHidden) return { status: 400, body: { detail: "Enter a name.", field: "name" } };
  const next = { ...rows[index] };
  if (hasHidden) {
    if (typeof source.hidden !== "boolean") return { status: 400, body: { detail: "Choose a value.", field: "hidden" } };
    if (source.hidden) next.hidden = true;
    else delete next.hidden;
  }
  if (hasName) {
    const name = bucketName(source.name);
    if (!name) return { status: 400, body: { detail: "Enter a name.", field: "name" } };
    if (rows.some((item) => item.removed !== true && item.slug !== slug && String(item.name || "").toLowerCase() === name.toLowerCase())) {
      return { status: 409, body: { detail: "That name is already a bucket.", field: "name" } };
    }
    next.name = name;
  }
  rows[index] = next;
  return { status: 200, body: { bucket: presentBucket(next) }, categories: rows };
}

function clearBucketCategory(row, slug) {
  const copy = { ...row };
  let changed = false;
  if (copy.category === slug) {
    delete copy.category;
    changed = true;
  }
  if (copy.correction && copy.correction.category === slug) {
    const correction = { ...copy.correction };
    delete correction.category;
    copy.correction = correction;
    changed = true;
  }
  if (copy.ledger && copy.ledger.latest && copy.ledger.latest.category === slug) {
    const latest = { ...copy.ledger.latest };
    delete latest.category;
    copy.ledger = { ...copy.ledger, latest };
    changed = true;
  }
  return changed ? copy : row;
}

export function removeBucket(categories, slug, transactions, caps) {
  const rows = Array.isArray(categories) ? categories.map((item) => ({ ...item })) : [];
  const index = rows.findIndex((item) => item && item.slug === slug && item.removed !== true);
  if (index < 0 || slug === "uncategorized") return { status: 404, body: { detail: "That bucket is not here." } };
  const current = rows[index];
  rows[index] = {
    slug: current.slug,
    name: current.name,
    weeklyCapCents: null,
    monthlyCapCents: null,
    sort: current.sort,
    color: current.color,
    capCents: null,
    removed: true,
  };
  const nextCaps = { ...(caps && typeof caps === "object" && !Array.isArray(caps) ? caps : {}) };
  delete nextCaps[slug];
  const nextTxns = (Array.isArray(transactions) ? transactions : []).map((row) => clearBucketCategory(row, slug));
  return { status: 200, body: { removed: true }, categories: rows, transactions: nextTxns, caps: nextCaps };
}

export function resolveCategory(value) {
  if (!value) return null;
  return categoryBySlug(value) || categoryByName(value);
}

function capState(spent, cap) {
  if (!cap) {
    return { state: "none", percent: null, fill: 0, tone: "muted", status: "No estimate" };
  }
  const ratio = spent / cap;
  const percent = Math.round(ratio * 100);
  const fill = Math.min(100, Math.max(0, percent));
  if (ratio > 1) {
    return { state: "over", percent, fill: 100, tone: "over", status: `${money(spent - cap)} over` };
  }
  if (ratio > 0.85) {
    return { state: "near", percent, fill, tone: "over", status: `${money(cap - spent)} left` };
  }
  return { state: "under", percent, fill, tone: "category", status: `${money(cap - spent)} left` };
}

function rowsInWeek(txns, start) {
  const end = addDays(start, 6);
  return txns.map(effective).filter((row) => row.date >= start && row.date <= end);
}

function rowsInMonth(txns, today) {
  const month = monthBounds(today);
  return txns.map(effective).filter((row) => row.date >= month.start && row.date <= today);
}

function spentFor(rows, slug) {
  return rows.reduce((sum, row) => (row.category === slug ? sum + spendCents(row) : sum), 0);
}

export function parseMonthlyBudgets(input, categories = CATEGORIES) {
  const listed = pageCategories(categories);
  const first = listed[0] || categories[0];
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    return { ok: false, field: first.slug, detail: "Enter an amount." };
  }
  const budgets = {};
  for (const category of listed) {
    if (!Object.prototype.hasOwnProperty.call(input, category.slug)) {
      return { ok: false, field: category.slug, detail: "Enter an amount." };
    }
    const raw = input[category.slug];
    if (raw === "" || raw == null) {
      budgets[category.slug] = null;
      continue;
    }
    if (typeof raw !== "number" || !Number.isInteger(raw)) {
      return { ok: false, field: category.slug, detail: "Enter an amount." };
    }
    if (raw < 0) return { ok: false, field: category.slug, detail: "Can’t be negative." };
    budgets[category.slug] = raw;
  }
  return { ok: true, budgets };
}

export function applyMonthlyBudgets(categories, budgets) {
  return categories.map((category) => (
    Object.prototype.hasOwnProperty.call(budgets, category.slug)
      ? { ...category, monthlyCapCents: budgets[category.slug] }
      : category
  ));
}

/** The most a bucket budget or a goal's monthly amount can be in Edit plan, in cents. */
export const PLAN_MAX_CENTS = 100_000_000_00;

/**
 * FW: the goal monthly amounts Edit plan sends, as { slug: cents }. Every slug must be a goal that is here, and every
 * amount whole cents from $0 up. Leaving goals out changes none.
 */
export function parsePlanGoals(input, goals) {
  if (input == null) return { ok: true, monthly: {} };
  if (typeof input !== "object" || Array.isArray(input)) return { ok: false, field: "goals", detail: "Enter a monthly amount." };
  const known = new Set((Array.isArray(goals) ? goals : []).map((goal) => goal && goal.slug));
  const monthly = {};
  for (const [slug, raw] of Object.entries(input)) {
    if (!known.has(slug)) return { ok: false, field: `goal-${slug}`, detail: "That goal is not here." };
    if (typeof raw !== "number" || !Number.isInteger(raw) || raw > PLAN_MAX_CENTS) return { ok: false, field: `goal-${slug}`, detail: "Enter a monthly amount." };
    if (raw < 0) return { ok: false, field: `goal-${slug}`, detail: "Can’t be negative." };
    monthly[slug] = raw;
  }
  return { ok: true, monthly };
}

/**
 * FW Edit plan: the bucket budgets and the goal monthly amounts in one save. Both are checked before either is
 * applied, so a bad value changes nothing. Saving marks the budgets saved, as the Spending budget sheet does.
 */
export function applyPlanSave(categories, goals, body) {
  const source = body && typeof body === "object" && !Array.isArray(body) ? body : {};
  // Unknown fields are refused by name only; their values are never echoed back.
  const stray = Object.keys(source).filter((key) => key !== "budgets" && key !== "goals");
  if (stray.length) return { status: 400, body: { detail: `Unknown field: ${stray.join(", ")}.`, field: stray[0] } };
  if (source.budgets && typeof source.budgets === "object" && !Array.isArray(source.budgets)) {
    const listed = new Set(pageCategories(categories).map((category) => category.slug));
    const unknown = Object.keys(source.budgets).filter((slug) => !listed.has(slug));
    if (unknown.length) return { status: 400, body: { detail: `Not a bucket: ${unknown.join(", ")}.`, field: unknown[0] } };
    const big = Object.keys(source.budgets).find((slug) => typeof source.budgets[slug] === "number" && source.budgets[slug] > PLAN_MAX_CENTS);
    if (big) return { status: 400, body: { detail: "Enter an amount.", field: big } };
  }
  const budgets = parseMonthlyBudgets(source.budgets, categories);
  if (!budgets.ok) return { status: 400, body: { detail: budgets.detail, field: budgets.field } };
  const parsed = parsePlanGoals(source.goals, goals);
  if (!parsed.ok) return { status: 400, body: { detail: parsed.detail, field: parsed.field } };
  const nextCategories = applyMonthlyBudgets(categories, budgets.budgets);
  const nextGoals = (Array.isArray(goals) ? goals : []).map((goal) =>
    goal && Object.prototype.hasOwnProperty.call(parsed.monthly, goal.slug) ? { ...goal, monthlyCents: parsed.monthly[goal.slug] } : goal,
  );
  return { status: 200, body: { saved: true }, categories: nextCategories, goals: nextGoals };
}

export function defaultCaps(categories = CATEGORIES) {
  return Object.fromEntries(categories.filter((item) => Number.isInteger(item.weeklyCapCents)).map((item) => [item.slug, item.weeklyCapCents]));
}

/** Fill a missing monthly budget from the weekly cap × 52/12, rounded to the nearest cent. Zero stays blank. */
export function monthlyBudgetCents(weeklyCapCents) {
  if (!Number.isInteger(weeklyCapCents) || weeklyCapCents <= 0) return null;
  return Math.round((weeklyCapCents * 52) / 12);
}

/** Stored monthlyCapCents wins. A positive weekly cap fills a blank. The fill is an estimate until Joe saves. */
export function resolvedMonthlyCents(category) {
  if (!category) return { cents: null, estimate: false };
  if (Number.isInteger(category.monthlyCapCents)) return { cents: category.monthlyCapCents, estimate: true };
  const filled = monthlyBudgetCents(category.weeklyCapCents);
  return filled == null ? { cents: null, estimate: false } : { cents: filled, estimate: true };
}

export const ENVELOPE_CENTS = envelopeTotal();

function hasCapIn(current, slug) {
  return Boolean(current) && Object.prototype.hasOwnProperty.call(current, slug) && Number.isInteger(current[slug]);
}

/**
 * The weekly caps are one envelope: moving money between buckets keeps the total. The envelope is the listed
 * buckets that hold a cap (hidden ones included, so a hidden bucket keeps its cap); every one must be sent.
 * A shown bucket outside it, such as one added later, may be sent too, and joins it with any cap above $0.
 * Only listed buckets count toward the total, so a stale slug (a removed bucket) never skews it and is dropped.
 */
export function parseCaps(input, current = defaultCaps(), categories = CATEGORIES) {
  const all = pageCategories(categories, { includeHidden: true });
  const listed = all.filter((category) => hasCapIn(current, category.slug));
  const extra = all.filter((category) => !hasCapIn(current, category.slug) && category.hidden !== true);
  const first = listed[0] || extra[0] || categories[0];
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    return { ok: false, field: first.slug, detail: "Enter an amount." };
  }
  const caps = {};
  for (const category of [...listed, ...extra]) {
    const inEnvelope = hasCapIn(current, category.slug);
    if (!Object.prototype.hasOwnProperty.call(input, category.slug)) {
      if (!inEnvelope) continue;
      return { ok: false, field: category.slug, detail: "Enter an amount." };
    }
    const raw = input[category.slug];
    if (raw === "" || raw == null) {
      if (inEnvelope) caps[category.slug] = 0;
      continue;
    }
    if (typeof raw !== "number" || !Number.isInteger(raw)) {
      return { ok: false, field: category.slug, detail: "Enter an amount." };
    }
    if (raw < 0) return { ok: false, field: category.slug, detail: "Can’t be negative." };
    if (inEnvelope || raw > 0) caps[category.slug] = raw;
  }
  const total = Object.values(caps).reduce((sum, value) => sum + value, 0);
  const target = listed.reduce((sum, category) => sum + current[category.slug], 0);
  if (total !== target) {
    const placed = [...listed, ...extra];
    const increased = placed.find((item) => (caps[item.slug] || 0) > (current[item.slug] || 0));
    const changed = placed.find((item) => (caps[item.slug] || 0) !== (current[item.slug] || 0));
    return { ok: false, field: (increased || changed || first).slug, detail: `That total has to stay ${money(target)}.` };
  }
  return { ok: true, caps };
}

export function capsForWeek(txns, start, caps = defaultCaps(), categories = CATEGORIES) {
  const rows = rowsInWeek(txns, start);
  const visible = [...categories].filter((item) => item && item.removed !== true && item.hidden !== true);
  return visible
    .sort((left, right) => left.sort - right.sort)
    .map((category) => {
      const hasCap = Object.prototype.hasOwnProperty.call(caps, category.slug);
      const weeklyCapCents = hasCap ? caps[category.slug] : category.weeklyCapCents;
      const inEnvelope = Number.isInteger(weeklyCapCents);
      const spent = spentFor(rows, category.slug);
      const state = capState(spent, inEnvelope ? weeklyCapCents : 0);
      return {
        slug: category.slug,
        name: category.name,
        color: category.color,
        spentCents: spent,
        capCents: inEnvelope ? weeklyCapCents : null,
        weeklyCapCents: inEnvelope ? weeklyCapCents : null,
        inEnvelope,
        ...state,
      };
    });
}

const YTD_Y = [116, 102.8, 109.4, 89.6, 94.9, 79.1, 76.5, 84.4, 64.6, 56.7, 62, 42.2, 34.3, 39.6, 23.8, 18.5, 4];

/**
 * A fictional daily balance history for the in-memory store (JOEHUB_SEED_HISTORY=1): the 120 days before the clock's
 * day, rising about $24 a day toward today's figures with a gentle wobble. Never written to a real store.
 */
export function seedBalanceHistory(accounts, clock) {
  const counted = (Array.isArray(accounts) ? accounts : []).filter(accountInRollup);
  if (!counted.length) return [];
  let cashCents = 0;
  let debtCents = 0;
  let assetsCents = 0;
  for (const account of counted) {
    const cents = Number(account.balanceCents) || 0;
    if (LIABILITY_TYPES.has(account.type)) debtCents += cents;
    else {
      assetsCents += cents;
      if (accountGroup(account.type) === "Banking") cashCents += cents;
    }
  }
  const today = detroitYmd(clock);
  const rows = [];
  for (let back = 120; back >= 1; back -= 1) {
    const wobble = Math.round(Math.sin(back / 6) * 6_000);
    const debt = debtCents + back * 1_600;
    const assets = assetsCents - back * 800 + wobble;
    rows.push({ date: addDays(today, -back), netWorthCents: assets - debt, cashCents: cashCents + wobble, debtCents: debt });
  }
  return rows;
}

/** The retired +$18,472.36 curve. A stored copy of this shape is still not history. */
function legacyYtdPoints() {
  const start = NET_WORTH_CENTS - YTD_DELTA_CENTS;
  return YTD_Y.map((y, index) => {
    if (index === 0) return start;
    if (index === YTD_Y.length - 1) return NET_WORTH_CENTS;
    const span = YTD_Y[0] - YTD_Y[YTD_Y.length - 1];
    return Math.round(start + ((YTD_Y[0] - y) / span) * (NET_WORTH_CENTS - start));
  });
}

/** Debts-inclusive preview series, in dollars. The last point is −$129,191.64 on every range. */
const NET_WORTH_SERIES_DOLLARS = {
  "1W": [-129410, -129360, -129300, -129240, -129191.64],
  "1M": [-129850, -129780, -129620, -129540, -129410, -129330, -129191.64],
  YTD: [-131600, -131210, -131880, -131040, -130720, -130990, -130410, -130150, -130480, -129940, -129710, -129860, -129430, -129520, -129280, -129240, -129191.64],
  "1Y": [-133400, -133020, -132740, -132910, -132200, -131850, -131600, -131210, -130720, -130410, -130150, -129940, -129710, -129430, -129280, -129240, -129191.64],
  All: [22400, 21800, 23100, 19850, 18600, 17200, 16480, 15120, 12840, 8420, 2100, -6400, -28600, -61200, -98000, -124800, -129191.64],
};

function seedNetWorthSeries() {
  return Object.fromEntries(
    Object.entries(NET_WORTH_SERIES_DOLLARS).map(([range, values]) => [range, values.map((dollars) => Math.round(dollars * 100))]),
  );
}

function sameShape(values, seed) {
  if (!seed || values.length !== seed.length || values.length < 2) return false;
  const shift = values[values.length - 1] - seed[seed.length - 1];
  return values.every((value, index) => value - seed[index] === shift);
}

export function seedSnapshots() {
  const series = seedNetWorthSeries();
  const ytd = series.YTD;
  const change = periodChange(ytd[0], ytd[ytd.length - 1]);
  return {
    netWorthCents: NET_WORTH_CENTS,
    ytdDeltaCents: ytd[ytd.length - 1] - ytd[0],
    caption: change.text,
    points: ytd.slice(),
    series,
  };
}

/** A chart needs two different store points. The seeded curves and a flat line are not history. */
export function hasNetWorthHistory(points) {
  const values = (Array.isArray(points) ? points : []).filter((value) => Number.isFinite(value));
  if (new Set(values).size < 2) return false;
  if (sameShape(values, legacyYtdPoints())) return false;
  const series = seedNetWorthSeries();
  return !Object.values(series).some((seed) => sameShape(values, seed));
}

function weeklySeries(txns, from, to, hidden = new Set()) {
  const weeks = new Map();
  for (const row of txns.map(effective)) {
    if (!countsInTotals(row, hidden)) continue;
    const start = weekStart(row.date);
    if (from && start < from) continue;
    if (to && start > to) continue;
    weeks.set(start, (weeks.get(start) || 0) + spendCents(row));
  }
  return [...weeks.keys()].sort().map((week) => ({ week, cents: weeks.get(week) }));
}

function presentChart(chart, netWorthCents) {
  const next = { ...chart, points: chart.points.slice() };
  if (next.kind === "net-worth" && next.points.length) {
    next.points = alignNetWorthSeries(next.points, netWorthCents);
    const change = periodChange(next.points[0], next.points[next.points.length - 1]);
    next.caption = change.text;
    next.changeTone = change.tone;
    next.startCents = next.points[0];
    next.endCents = next.points[next.points.length - 1];
    next.axis = chartAxis(next.points);
    return next;
  }
  next.axis = weeklyChartAxis(next.points);
  return next;
}

export function chartFor(txns, today, range, snapshot, categories) {
  const current = weekStart(today);
  const seeded = snapshot || seedSnapshots();
  const series = seeded.series && Array.isArray(seeded.series[range]) ? seeded.series[range] : null;
  if (series && series.length) {
    return { range, kind: "net-worth", caption: "", points: series.slice() };
  }
  if (range === "YTD") {
    const points = Array.isArray(seeded.points) && seeded.points.length ? seeded.points : seedNetWorthSeries().YTD;
    return { range, kind: "net-worth", caption: seeded.caption || "", points: points.slice() };
  }
  let from = null;
  if (range === "1W") from = current;
  if (range === "1M") from = weekStart(monthBounds(today).start);
  if (range === "1Y") from = weekStart(addDays(today, -365));
  const points = weeklySeries(txns, from, current, hiddenSlugSet(categories));
  return { range, kind: "weekly", caption: "", points: points.map((point) => point.cents) };
}

export function monthProgress(txns, today, planCents = PLAN_CENTS, categories, env = process.env, saved = false) {
  const month = monthBounds(today);
  const hidden = hiddenSlugSet(categories);
  const spent = txns
    .map(effective)
    .filter((row) => row.date >= month.start && row.date <= today && countsInTotals(row, hidden))
    .reduce((sum, row) => sum + spendCents(row), 0);
  const confirmed = saved === true;
  const budget = productionNav(env) && !confirmed ? null : monthlyPlanCents(planCents, categories);
  return {
    label: `${formatDay(month.start)}–${Number(today.slice(8))}`,
    spentCents: spent,
    planCents: budget,
    percent: budget ? Math.round((spent / budget) * 100) : null,
    saved: confirmed,
    day: month.day,
    days: month.days,
  };
}

function dateLabel(ymd) {
  return `${WEEKDAYS[weekdayIndex(ymd)]} ${formatDay(ymd)}`;
}

function namedCategory(slug, categories) {
  if (!slug) return "";
  const live = (Array.isArray(categories) ? categories : CATEGORIES).find((item) => item && item.slug === slug && item.removed !== true);
  if (live && live.name) return live.name;
  return categoryBySlug(slug)?.name || slug;
}

function recentMeta(row, categories = CATEGORIES) {
  if (row.type === "income") return `${dateLabel(row.date)} · Income`;
  if (row.type === "transfer") return `${dateLabel(row.date)} · Transfer`;
  if (row.type === "refund") return `${dateLabel(row.date)} · ${namedCategory(row.category, categories) || "Refund"}`;
  if (!row.category) return `${dateLabel(row.date)} · Uncategorized`;
  return `${dateLabel(row.date)} · ${namedCategory(row.category, categories)}`;
}

function flowRow(key, label, title, incomeCents, spentCents, current) {
  return { key, label, title, incomeCents, spentCents, over: spentCents > incomeCents, current: Boolean(current) };
}

// Preview tables from the v8 overview frames. November spent matches the seed week.
// Production never uses these; it sums stored transactions instead.
const SEED_FLOW_WEEK = [
  flowRow("2026-09-28", "Sep 28", "Sep 28", 0, 118_000, false),
  flowRow("2026-10-05", "Oct 5", "Oct 5", 235_000, 142_000, false),
  flowRow("2026-10-12", "Oct 12", "Oct 12", 0, 98_000, false),
  flowRow("2026-10-19", "Oct 19", "Oct 19", 235_000, 129_000, false),
  flowRow("2026-10-26", "Oct 26", "Oct 26", 0, 143_000, false),
  flowRow("2026-11-09", "Nov 9", "This week", 235_000, 112_600, true),
];

const SEED_FLOW_MONTH = [
  flowRow("2026-06", "Jun", "Jun", 470_000, 382_000, false),
  flowRow("2026-07", "Jul", "Jul", 470_000, 416_000, false),
  flowRow("2026-08", "Aug", "Aug", 470_000, 354_000, false),
  flowRow("2026-09", "Sep", "Sep", 470_000, 428_000, false),
  flowRow("2026-10", "Oct", "October", 470_000, 512_000, false),
  flowRow("2026-11", "Nov", "November", 235_000, 112_600, true),
];

// Q3 and Q4 2026 are the month table. Q2 adds Apr $4,700/$4,300 and May $4,700/$4,400 to June.
// Earlier quarters are a steady $14,100 income so the pill has six cards.
const SEED_FLOW_QUARTER = [
  flowRow("2025-Q3", "Q3 ’25", "Q3 2025", 1_410_000, 1_200_000, false),
  flowRow("2025-Q4", "Q4 ’25", "Q4 2025", 1_410_000, 1_320_000, false),
  flowRow("2026-Q1", "Q1 ’26", "Q1 2026", 1_410_000, 1_280_000, false),
  flowRow("2026-Q2", "Q2 ’26", "Q2 2026", 1_410_000, 1_252_000, false),
  flowRow("2026-Q3", "Q3 ’26", "Q3 2026", 1_410_000, 1_198_000, false),
  flowRow("2026-Q4", "Q4 ’26", "This quarter", 705_000, 624_600, true),
];

// 2026 is Jan–May at $4,700 / $4,000 plus Jun–Nov from the month table.
// 2025 is the over-income year so the coral bar has a year example.
const SEED_FLOW_YEAR = [
  flowRow("2021", "2021", "2021", 5_640_000, 5_100_000, false),
  flowRow("2022", "2022", "2022", 5_640_000, 5_220_000, false),
  flowRow("2023", "2023", "2023", 5_640_000, 4_980_000, false),
  flowRow("2024", "2024", "2024", 5_640_000, 5_400_000, false),
  flowRow("2025", "2025", "2025", 5_640_000, 5_760_000, false),
  flowRow("2026", "2026", "This year", 4_935_000, 4_204_600, true),
];

function shiftMonth(year, month, delta) {
  const index = year * 12 + (month - 1) + delta;
  return { year: Math.floor(index / 12), month: (index % 12) + 1 };
}

function monthWindows(today, count = 6) {
  const year = Number(today.slice(0, 4));
  const month = Number(today.slice(5, 7));
  const rows = [];
  for (let back = count - 1; back >= 0; back -= 1) {
    const point = shiftMonth(year, month, -back);
    const key = `${point.year}-${String(point.month).padStart(2, "0")}`;
    const current = back === 0;
    const end = current ? today : new Date(Date.UTC(point.year, point.month, 0)).toISOString().slice(0, 10);
    const short = MONTHS[point.month - 1];
    const name = MONTH_NAMES[point.month - 1];
    rows.push({
      key,
      label: point.year === year ? short : `${short} ’${String(point.year).slice(2)}`,
      title: current || point.year === year ? name : `${name} ${point.year}`,
      start: `${key}-01`,
      end,
      current,
    });
  }
  return rows;
}

function weekWindows(today, count = 6) {
  const currentStart = weekStart(today);
  const rows = [];
  for (let back = count - 1; back >= 0; back -= 1) {
    const start = addDays(currentStart, -7 * back);
    const current = back === 0;
    const label = formatDay(start);
    rows.push({ key: start, label, title: current ? "This week" : label, start, end: current ? today : addDays(start, 6), current });
  }
  return rows;
}

function quarterWindows(today, count = 6) {
  const year = Number(today.slice(0, 4));
  const quarter = Math.floor((Number(today.slice(5, 7)) - 1) / 3);
  const rows = [];
  for (let back = count - 1; back >= 0; back -= 1) {
    const index = year * 4 + quarter - back;
    const pointYear = Math.floor(index / 4);
    const pointQuarter = ((index % 4) + 4) % 4;
    const startMonth = pointQuarter * 3 + 1;
    const current = back === 0;
    const start = `${pointYear}-${String(startMonth).padStart(2, "0")}-01`;
    const end = current ? today : new Date(Date.UTC(pointYear, startMonth + 2, 0)).toISOString().slice(0, 10);
    rows.push({
      key: `${pointYear}-Q${pointQuarter + 1}`,
      label: `Q${pointQuarter + 1} ’${String(pointYear).slice(2)}`,
      title: current ? "This quarter" : `Q${pointQuarter + 1} ${pointYear}`,
      start,
      end,
      current,
    });
  }
  return rows;
}

function yearWindows(today, count = 6) {
  const year = Number(today.slice(0, 4));
  const rows = [];
  for (let back = count - 1; back >= 0; back -= 1) {
    const point = year - back;
    const current = back === 0;
    rows.push({
      key: String(point),
      label: String(point),
      title: current ? "This year" : String(point),
      start: `${point}-01-01`,
      end: current ? today : `${point}-12-31`,
      current,
    });
  }
  return rows;
}

function flowSums(txns, start, end, hidden = new Set()) {
  let incomeCents = 0;
  let spentCents = 0;
  for (const row of (txns || []).map(effective)) {
    if (!row.date || row.date < start || row.date > end) continue;
    if (!countsInTotals(row, hidden) && row.type !== "income") continue;
    if (row.type === "income") incomeCents += Math.abs(row.amountCents || 0);
    else spentCents += spendCents(row);
  }
  return { incomeCents, spentCents };
}

function presentFlow(windows, txns, hidden = new Set()) {
  return windows.map((window) => {
    const sums = flowSums(txns, window.start, window.end, hidden);
    return flowRow(window.key, window.label, window.title, sums.incomeCents, sums.spentCents, window.current);
  });
}

function hiddenSpendBetween(txns, hidden, start, end) {
  if (!hidden.size) return 0;
  let drop = 0;
  for (const row of (txns || []).map(effective)) {
    if (countsInTotals(row, hidden)) continue;
    if (!row.date || row.date < start || row.date > end) continue;
    drop += spendCents(row);
  }
  return drop;
}

function adjustSeedFlow(rows, txns, hidden, bounds) {
  if (!hidden.size) return rows;
  return rows.map((row) => {
    if (!row.current) return row;
    const window = bounds(row);
    const spentCents = Math.max(0, row.spentCents - hiddenSpendBetween(txns, hidden, window.start, window.end));
    return { ...row, spentCents, over: spentCents > row.incomeCents };
  });
}

function monthKeyEnd(key) {
  const [year, month] = key.split("-").map(Number);
  const last = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return `${key}-${String(last).padStart(2, "0")}`;
}

function quarterBounds(key) {
  const match = /^(\d{4})-Q([1-4])$/.exec(key || "");
  if (!match) return { start: "1970-01-01", end: "1970-01-01" };
  const year = Number(match[1]);
  const startMonth = (Number(match[2]) - 1) * 3 + 1;
  const endMonth = startMonth + 2;
  const last = new Date(Date.UTC(year, endMonth, 0)).getUTCDate();
  return {
    start: `${year}-${String(startMonth).padStart(2, "0")}-01`,
    end: `${year}-${String(endMonth).padStart(2, "0")}-${String(last).padStart(2, "0")}`,
  };
}

export function incomeSpent(txns, today, seeded, categories) {
  const hidden = hiddenSlugSet(categories);
  if (seeded) {
    return {
      Week: adjustSeedFlow(SEED_FLOW_WEEK, txns, hidden, (row) => ({ start: row.key, end: addDays(row.key, 6) })),
      Month: adjustSeedFlow(SEED_FLOW_MONTH, txns, hidden, (row) => ({ start: `${row.key}-01`, end: monthKeyEnd(row.key) })),
      Quarter: adjustSeedFlow(SEED_FLOW_QUARTER, txns, hidden, (row) => quarterBounds(row.key)),
      Year: adjustSeedFlow(SEED_FLOW_YEAR, txns, hidden, (row) => ({ start: `${row.key}-01-01`, end: `${row.key}-12-31` })),
    };
  }
  const rows = Array.isArray(txns) ? txns : [];
  return {
    Week: presentFlow(weekWindows(today), rows, hidden),
    Month: presentFlow(monthWindows(today), rows, hidden),
    Quarter: presentFlow(quarterWindows(today), rows, hidden),
    Year: presentFlow(yearWindows(today), rows, hidden),
  };
}

export function overview(txns, now, week, range, caps = defaultCaps(), context = {}) {
  const today = detroitYmd(now);
  const start = week && /^\d{4}-\d{2}-\d{2}$/.test(week) ? weekStart(week) : weekStart(today);
  if (start > weekStart(today)) {
    return { status: 400, body: { detail: "That week has not started.", field: "week" } };
  }
  const chosen = ["1W", "1M", "YTD", "1Y", "All"].includes(range) ? range : "YTD";
  const categories = context.categories || CATEGORIES;
  const planCents = context.planCents ?? PLAN_CENTS;
  const env = context.env || process.env;
  const snapshot = context.snapshot || seedSnapshots();
  const netWorthCents = Number.isInteger(context.netWorthCents) ? context.netWorthCents : snapshot.netWorthCents;
  const rows = rowsInWeek(txns, start);
  const order = new Map(RECENT_IDS.map((id, index) => [id, index]));
  const recent = [...rows].sort((a, b) => (order.get(a.id) ?? 99) - (order.get(b.id) ?? 99) || (a.date < b.date ? 1 : -1));
  return {
    status: 200,
    body: {
      asOf: today,
      weekStart: start,
      weekEnd: addDays(start, 6),
      label: weekLabel(start, today),
      current: start === weekStart(today),
      daysLeft: daysLeft(today, start),
      previousWeek: addDays(start, -7),
      nextWeek: start === weekStart(today) ? null : addDays(start, 7),
      netWorthCents,
      chart: presentChart(chartFor(txns, today, chosen, snapshot, categories), netWorthCents),
      month: monthProgress(txns, today, planCents, categories, env, context.budgetsSaved === true),
      flow: incomeSpent(txns, today, syntheticSeedEnabled(env), categories),
      caps: capsForWeek(txns, start, caps, categories),
      recent: recent.map((row) => ({
        id: row.id,
        payee: row.payee,
        amountCents: row.amountCents,
        meta: recentMeta(row),
        corrected: row.corrected,
        excluded: row.excluded === true,
        category: row.category,
        type: row.type,
      })),
      empty: rows.length === 0,
    },
  };
}

function resolveIn(categories, value) {
  if (!value) return null;
  const list = categories && categories.length ? categories : CATEGORIES;
  const bySlug = list.find((item) => item.slug === value);
  if (bySlug) return bySlug;
  const needle = String(value).trim().toLowerCase();
  return list.find((item) => item.name.toLowerCase() === needle) || resolveCategory(value);
}

function periodCap(category, caps, monthMode) {
  const hasCap = caps && Object.prototype.hasOwnProperty.call(caps, category.slug);
  const weeklyCapCents = hasCap ? caps[category.slug] : category.weeklyCapCents;
  if (!monthMode) return Number.isInteger(weeklyCapCents) ? weeklyCapCents : null;
  return resolvedMonthlyCents({ ...category, weeklyCapCents }).cents;
}

function presentCategoryRow(row, name) {
  return {
    id: row.id,
    payee: row.payee,
    amountCents: row.amountCents,
    date: row.date,
    week: weekStart(row.date),
    type: row.type,
    source: row.source || "manual",
    meta: `${dateLabel(row.date)} · ${name}`,
    corrected: row.corrected,
    excluded: row.excluded === true,
  };
}

function orderPeriodRows(rows, today) {
  const current = weekStart(today);
  const recent = new Map(RECENT_IDS.map((id, index) => [id, index]));
  return rows.slice().sort((left, right) => {
    const leftCurrent = weekStart(left.date) === current;
    const rightCurrent = weekStart(right.date) === current;
    if (leftCurrent !== rightCurrent) return leftCurrent ? -1 : 1;
    if (leftCurrent) {
      const delta = (recent.get(left.id) ?? 99) - (recent.get(right.id) ?? 99);
      if (delta) return delta;
    }
    if (left.date !== right.date) return left.date < right.date ? 1 : -1;
    return (right.createdAt || 0) - (left.createdAt || 0);
  });
}

export function categoryView(txns, now, week, categoryValue, caps = defaultCaps(), categories = CATEGORIES, period = "week") {
  const monthMode = period === "month";
  const today = detroitYmd(now);
  const start = week && /^\d{4}-\d{2}-\d{2}$/.test(week) ? weekStart(week) : weekStart(today);
  if (!monthMode && start > weekStart(today)) return { status: 400, body: { detail: "That week has not started.", field: "week" } };
  const uncategorized = categoryValue === "uncategorized";
  const category = uncategorized ? { slug: "uncategorized", name: "Uncategorized", color: "#6B746E", weeklyCapCents: null } : resolveIn(categories, categoryValue);
  if (!category) return { status: 404, body: { detail: "That category is not here." } };
  const pool = monthMode ? rowsInMonth(txns, today) : rowsInWeek(txns, start);
  const rows = pool.filter((row) => (uncategorized ? countsAsSpend(row) && !row.category : row.category === category.slug));
  const ordered = monthMode ? orderPeriodRows(rows, today) : rows;
  const spent = ordered.reduce((sum, row) => sum + spendCents(row), 0);
  const capCents = uncategorized ? null : periodCap(category, caps, monthMode);
  const state = capState(spent, capCents || 0);
  const month = monthBounds(today);
  return {
    status: 200,
    body: {
      ...category,
      capCents,
      spentCents: spent,
      ...state,
      period: monthMode ? "month" : "week",
      weekStart: start,
      label: monthMode ? MONTH_NAMES[Number(today.slice(5, 7)) - 1] : weekLabel(start, today),
      daysLeft: monthMode ? null : daysLeft(today, start),
      rows: ordered.map((row) => presentCategoryRow(row, category.name)),
    },
  };
}

export function categoriesSnapshot(txns, now, period = "month", caps = defaultCaps(), categories = CATEGORIES, saved = false, week = "") {
  const monthMode = period !== "week";
  const today = detroitYmd(now);
  const month = monthBounds(today);
  const current = weekStart(today);
  // Week mode can look back at an earlier Monday–Sunday week; a future or malformed week falls back to this one.
  const asked = !monthMode && isRealYmd(week) ? weekStart(week) : current;
  const start = asked && asked < current ? asked : current;
  const pool = monthMode ? rowsInMonth(txns, today) : rowsInWeek(txns, start);
  const listed = pageCategories(categories || CATEGORIES);
  const items = listed.map((category) => {
    const spent = spentFor(pool, category.slug);
    const hasCap = caps && Object.prototype.hasOwnProperty.call(caps, category.slug);
    const weeklyCapCents = hasCap ? caps[category.slug] : category.weeklyCapCents;
    const resolved = monthMode ? resolvedMonthlyCents({ ...category, weeklyCapCents }) : { cents: Number.isInteger(weeklyCapCents) ? weeklyCapCents : null, estimate: false };
    const capCents = resolved.cents;
    return {
      slug: category.slug,
      name: category.name,
      color: category.color,
      spentCents: spent,
      capCents,
      estimate: monthMode && saved !== true && resolved.estimate && capCents != null,
      ...capState(spent, capCents || 0),
    };
  });
  const uncategorized = pool.filter((row) => countsAsSpend(row) && !row.category).reduce((sum, row) => sum + spendCents(row), 0);
  // Uncategorized spending is a row in both periods, so the rows add up to the total.
  if (uncategorized) {
    items.push({
      slug: "uncategorized",
      name: "Uncategorized",
      color: "#6B746E",
      spentCents: uncategorized,
      capCents: null,
      state: "none",
      percent: null,
      fill: 0,
      tone: "muted",
      status: "",
    });
  }
  const budgetCents = items.reduce((sum, item) => sum + (Number.isInteger(item.capCents) ? item.capCents : 0), 0);
  const hidden = hiddenSlugSet(categories);
  // Everything spent this period (uncapped buckets and uncategorized included; hidden buckets stay out of every total).
  const spentCents = pool.filter((row) => countsInTotals(row, hidden)).reduce((sum, row) => sum + spendCents(row), 0);
  // Only spending in buckets that have a cap or estimate is compared against the caps total.
  const cappedSpentCents = items.reduce((sum, item) => sum + (Number.isInteger(item.capCents) && item.capCents > 0 ? item.spentCents : 0), 0);
  const estimates = monthMode && saved !== true && items.some((item) => item.estimate);
  return {
    period: monthMode ? "month" : "week",
    weekStart: start,
    label: monthMode ? MONTH_NAMES[Number(today.slice(5, 7)) - 1] : start === weekStart(today) ? "This week" : weekLabel(start, today),
    aside: monthMode ? `Day ${month.day} of ${month.days}` : daysLeft(today, start) != null ? `${daysLeft(today, start)} days left` : "",
    spentCents,
    cappedSpentCents,
    budgetCents,
    estimates,
    budgetLabel: monthMode
      ? budgetCents ? `of ${money(budgetCents)} budgeted${estimates ? " · estimates" : ""}` : ""
      : `spent · ${money(cappedSpentCents)} of ${money(budgetCents)} caps`,
    ...(monthMode ? {} : { thisWeek: current, previousWeek: addDays(start, -7), nextWeek: start === current ? null : addDays(start, 7) }),
    categories: items,
  };
}

function noonOf(ymd) {
  return Date.parse(`${ymd}T12:00:00-05:00`);
}

function rangeText(start, end) {
  return start.slice(5, 7) === end.slice(5, 7) ? `${formatDay(start)}–${Number(end.slice(8))}` : `${formatDay(start)}–${formatDay(end)}`;
}

/**
 * Compare periods (FF). A week is Monday–Sunday and a month a calendar month, both in America/Detroit.
 * Every figure comes from categoriesSnapshot, so a period's total and buckets are exactly Spending's own for that
 * period (excluded rows, hidden buckets, refunds, transfers and income all as there). A period with no recorded
 * transaction at all is null ("No data"), never $0. A month still in progress is set against the earlier months
 * through the same day, so the days compared match; weeks are whole Monday–Sunday weeks.
 */
export function comparePeriods(txns, now = Date.now(), period = "week", anchor = "", caps = defaultCaps(), categories = CATEGORIES, saved = false) {
  const today = detroitYmd(now);
  const monthMode = period === "month";
  if (period !== "week" && period !== "month") return { status: 400, body: { detail: "Choose week or month.", field: "period" } };
  const dated = (Array.isArray(txns) ? txns : []).map(effective);
  const earliest = dated.reduce((min, row) => (!min || row.date < min ? row.date : min), "");
  const has = (start, end) => dated.some((row) => row.date >= start && row.date <= end);
  const windows = [];
  let stepBack = "";
  let stepForward = "";
  let inProgress = false;
  if (!monthMode) {
    const current = weekStart(today);
    if (anchor && !isRealYmd(anchor)) return { status: 400, body: { detail: "Enter a week.", field: "anchor" } };
    const start = anchor ? weekStart(anchor) : current;
    if (start > current) return { status: 400, body: { detail: "That week has not started.", field: "anchor" } };
    const defs = [["current", start], ["previous", addDays(start, -7)]];
    for (const [key, from] of defs) {
      const end = addDays(from, 6);
      const label = key === "current" ? (start === current ? "This week" : rangeText(from, end)) : key === "previous" ? (start === current ? "Last week" : rangeText(from, end)) : "";
      windows.push({ key, label, range: rangeText(from, end), from, end, snapshotNow: now, week: from });
    }
    inProgress = start === current;
    stepBack = earliest && start > weekStart(earliest) ? addDays(start, -7) : "";
    stepForward = start < current ? addDays(start, 7) : "";
  } else {
    const thisMonth = today.slice(0, 7);
    if (anchor && !/^\d{4}-(0[1-9]|1[0-2])$/.test(anchor)) return { status: 400, body: { detail: "Enter a month.", field: "anchor" } };
    const key = anchor || thisMonth;
    if (key > thisMonth) return { status: 400, body: { detail: "That month has not started.", field: "anchor" } };
    const year = Number(key.slice(0, 4));
    const month = Number(key.slice(5, 7));
    const isCurrent = key === thisMonth;
    inProgress = isCurrent;
    const lastDay = monthBounds(`${key}-01`).days;
    const through = isCurrent ? Number(today.slice(8)) : lastDay;
    const defs = [["current", { year, month }], ["previous", shiftMonth(year, month, -1)], ["yearAgo", { year: year - 1, month }]];
    for (const [id, target] of defs) {
      const prefix = `${String(target.year).padStart(4, "0")}-${String(target.month).padStart(2, "0")}`;
      const days = monthBounds(`${prefix}-01`).days;
      const day = Math.min(through, days);
      const from = `${prefix}-01`;
      const end = `${prefix}-${String(day).padStart(2, "0")}`;
      const name = `${MONTHS[target.month - 1]} ${target.year}`;
      windows.push({ key: id, label: id === "current" && isCurrent ? "This month" : name, range: day < days ? rangeText(from, end) : name, from, end, snapshotNow: id === "current" && isCurrent ? now : noonOf(end), week: "" });
    }
    const prevKey = (({ year: y, month: m }) => `${String(y).padStart(4, "0")}-${String(m).padStart(2, "0")}`)(shiftMonth(year, month, -1));
    stepBack = earliest && key > earliest.slice(0, 7) ? prevKey : "";
    const nextKey = (({ year: y, month: m }) => `${String(y).padStart(4, "0")}-${String(m).padStart(2, "0")}`)(shiftMonth(year, month, 1));
    stepForward = key < thisMonth ? nextKey : "";
  }
  const shown = windows.map((window) => {
    const data = has(window.from, window.end);
    const snapshot = categoriesSnapshot(txns, window.snapshotNow, monthMode ? "month" : "week", caps, categories, saved, window.week);
    return { window, data, snapshot };
  });
  // The same month a year back is offered only when that month has data.
  const kept = shown.filter((item) => item.window.key !== "yearAgo" || item.data);
  const periods = kept.map(({ window, data, snapshot }) => ({
    key: window.key,
    label: window.label,
    range: window.range,
    hasData: data,
    spentCents: data ? snapshot.spentCents : null,
  }));
  const slugs = new Map();
  for (const { data, snapshot } of kept) {
    if (!data) continue;
    for (const item of snapshot.categories) if (item.spentCents !== 0 && !slugs.has(item.slug)) slugs.set(item.slug, item.name);
  }
  const rows = [...slugs].map(([slug, name]) => {
    const values = kept.map(({ data, snapshot }) => {
      if (!data) return null;
      const match = snapshot.categories.find((item) => item.slug === slug);
      return match ? match.spentCents : 0;
    });
    return { slug, name, values, changeCents: values[0] != null && values[1] != null ? values[0] - values[1] : null };
  });
  rows.sort((a, b) => (b.values[0] ?? 0) - (a.values[0] ?? 0) || (b.values[1] ?? 0) - (a.values[1] ?? 0) || (a.name < b.name ? -1 : 1));
  const first = periods[0];
  const second = periods[1];
  return {
    status: 200,
    body: {
      period: monthMode ? "month" : "week",
      anchor: monthMode ? `${windows[0].from.slice(0, 7)}` : windows[0].from,
      previousAnchor: stepBack || null,
      nextAnchor: stepForward || null,
      inProgress,
      periods,
      totalChangeCents: first.spentCents != null && second.spentCents != null ? first.spentCents - second.spentCents : null,
      rows,
    },
  };
}

const TXN_TYPES = new Set(["expense", "income", "transfer", "refund"]);

function cleanPayee(value) {
  const payee = String(value || "").trim().replace(/\s+/g, " ");
  return payee.length >= 1 && payee.length <= 80 ? payee : "";
}

function cleanDate(value) {
  const date = String(value || "");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return "";
  const parsed = new Date(`${date}T12:00:00-05:00`);
  return Number.isNaN(parsed.getTime()) || detroitYmd(parsed.getTime()) !== date ? "" : date;
}

function signedAmount(type, cents) {
  if (!Number.isInteger(cents) || cents === 0 || Math.abs(cents) > 100_000_000) return null;
  return type === "income" || type === "refund" ? Math.abs(cents) : -Math.abs(cents);
}

export function presentTransaction(row, categories = CATEGORIES) {
  const shown = effective(row);
  return {
    id: shown.id,
    payee: shown.payee,
    amountCents: shown.amountCents,
    date: shown.date,
    category: shown.category,
    type: shown.type,
    source: row.source || "manual",
    meta: recentMeta(shown, categories),
    corrected: shown.corrected,
    accountId: shown.accountId || null,
    uncategorized: shown.type === "expense" && !shown.category,
    original: row.ledger && row.ledger.original ? row.ledger.original : null,
    latest: row.ledger && row.ledger.latest ? row.ledger.latest : null,
    correction: row.correction ? { amountCents: row.correction.amountCents, category: row.correction.category ?? null, payee: row.correction.payee || row.payee } : null,
    ...(shown.sourceId ? { sourceId: shown.sourceId } : {}),
    ...(shown.accountMask ? { accountMask: shown.accountMask } : {}),
    ...(typeof shown.impulse === "boolean" ? { impulse: shown.impulse } : {}),
    note: typeof row.note === "string" && row.note ? row.note : null,
    tags: Array.isArray(row.tags) ? row.tags : [],
    excluded: row.excluded === true,
    reviewed: row.reviewed === true,
  };
}

/** History by name: the name as the screens match it (renames applied, trimmed, spaces collapsed, case ignored). */
export { nameKey };

/** Every transaction under one name, newest first. Excluded rows are listed; the screen leaves them out of its figures. */
export function transactionsByName(rows, now = Date.now(), name = "", categories = CATEGORIES) {
  const key = nameKey(name);
  if (!key) return { status: 400, body: { detail: "Choose a name.", field: "name" } };
  const found = (Array.isArray(rows) ? rows : []).filter((row) => nameKey(effective(row).payee) === key);
  found.sort((left, right) => {
    const a = effective(left);
    const b = effective(right);
    return a.date < b.date ? 1 : a.date > b.date ? -1 : (right.createdAt || 0) - (left.createdAt || 0);
  });
  return {
    status: 200,
    body: { name: found.length ? effective(found[0]).payee : cleanPayee(name), today: detroitYmd(now), hidden: [...hiddenSlugSet(categories)], rows: found.map((row) => presentTransaction(row, categories)) },
  };
}

export const SEARCH_LIMIT = 200;
export const SEARCH_KINDS = ["expense", "income", "transfer", "refund"];

/** Search text as typed: lower case, "$" and thousands commas dropped, spaces collapsed. */
export function searchKey(value) {
  return String(value || "").toLowerCase().replace(/[$,]/g, "").replace(/\s+/g, " ").trim();
}

/** Does the text (name after renames, note, tags, amount as 12.50) hold every word typed? */
export function matchesSearch(presented, query) {
  const key = searchKey(query);
  if (!key) return true;
  const hay = searchKey([presented.payee, presented.note || "", ...(presented.tags || []), (Math.abs(presented.amountCents) / 100).toFixed(2)].join(" "));
  return key.split(" ").every((word) => hay.includes(word));
}

/**
 * Search across all time (FE): q matches the name (renames applied), note, tags and amount, case ignored;
 * bucket (a slug, or "uncategorized"; spending rows only) and kind narrow it. Newest first, capped at SEARCH_LIMIT.
 * Excluded rows are listed, as everywhere; the screen leaves them out of its figures.
 */
export function searchTransactions(rows, now = Date.now(), filters = {}, categories = CATEGORIES) {
  const q = String(filters.q || "").slice(0, 80);
  const bucket = String(filters.bucket || "");
  const kind = String(filters.kind || "");
  if (kind && !SEARCH_KINDS.includes(kind)) return { status: 400, body: { detail: "Choose a kind.", field: "kind" } };
  const found = [];
  for (const row of Array.isArray(rows) ? rows : []) {
    const shown = presentTransaction(row, categories);
    if (kind && shown.type !== kind) continue;
    // A bucket is spending only, the same rule as Activity's chips: "uncategorized" is an expense or refund with no bucket.
    if (bucket && (!(shown.type === "expense" || shown.type === "refund") || (bucket === "uncategorized" ? shown.category : shown.category !== bucket))) continue;
    if (!matchesSearch(shown, q)) continue;
    found.push({ shown, createdAt: row.createdAt || 0 });
  }
  found.sort((a, b) => (a.shown.date < b.shown.date ? 1 : a.shown.date > b.shown.date ? -1 : b.createdAt - a.createdAt));
  return {
    status: 200,
    body: { q, bucket, kind, today: detroitYmd(now), hidden: [...hiddenSlugSet(categories)], total: found.length, rows: found.slice(0, SEARCH_LIMIT).map((item) => item.shown) },
  };
}

export const REVIEW_DAYS = 30;
export const REVIEW_LIMIT = 100;

/**
 * FI: the swipe-review queue. Ledger transactions of the last REVIEW_DAYS days that Joe has not marked
 * reviewed, newest first. Rows he entered himself are not in it. Fixing one marks it reviewed too.
 */
export function reviewQueue(rows, now = Date.now(), categories = CATEGORIES) {
  const today = detroitYmd(now);
  const from = addDays(today, -REVIEW_DAYS);
  const found = [];
  for (const row of Array.isArray(rows) ? rows : []) {
    if (row.source !== "ledger" || row.reviewed === true) continue;
    const shown = presentTransaction(row, categories);
    if (shown.date > today || shown.date < from) continue;
    found.push({ shown, createdAt: row.createdAt || 0 });
  }
  found.sort((a, b) => (a.shown.date < b.shown.date ? 1 : a.shown.date > b.shown.date ? -1 : b.createdAt - a.createdAt));
  const listed = found.slice(0, REVIEW_LIMIT).map((item) => item.shown);
  // SD2: each card guesses the bucket used last time for its name, among buckets Joe can still pick.
  const hidden = hiddenSlugSet(categories);
  const removed = removedSlugSet(categories);
  const allowed = new Set((Array.isArray(categories) ? categories : []).map((item) => item && item.slug).filter((slug) => slug && !hidden.has(slug) && !removed.has(slug)));
  const history = (Array.isArray(rows) ? rows : []).map((row) => {
    const shown = effective(row);
    return { id: row.id, payee: shown.payee, category: shown.category, type: shown.type, date: shown.date, createdAt: row.createdAt || 0, settled: row.reviewed === true || row.source !== "ledger" || Boolean(row.correction) };
  });
  const guesses = guessBuckets(history, listed, { allowed, today });
  return {
    status: 200,
    body: { today, hidden: [...hidden], count: found.length, rows: listed.map((row) => ({ ...row, guess: guesses[row.id] ?? null })) },
  };
}

export function transactionsForWeek(rows, now = Date.now(), week = "", accountId = "", categories = CATEGORIES, name = "", filters = null) {
  if (filters && filters.review) return reviewQueue(rows, now, categories);
  if (filters && (filters.q || filters.bucket || filters.kind)) return searchTransactions(rows, now, filters, categories);
  if (name) return transactionsByName(rows, now, name, categories);
  const today = detroitYmd(now);
  const start = week && week.length === 10 ? weekStart(week) : weekStart(today);
  if (start > weekStart(today)) return { status: 400, body: { detail: "That week has not started.", field: "week" } };
  const linked = accountId ? rowsInWeek(rows, start).filter((row) => (row.accountId || null) === accountId) : rowsInWeek(rows, start);
  if (accountId) {
    const order = new Map(RECENT_IDS.map((id, index) => [id, index]));
    linked.sort((a, b) => (order.get(a.id) ?? 99) - (order.get(b.id) ?? 99));
  }
  return {
    status: 200,
    body: {
      weekStart: start,
      label: weekLabel(start, today),
      daysLeft: daysLeft(today, start),
      today,
      previousWeek: addDays(start, -7),
      nextWeek: addDays(start, 7) <= weekStart(today) ? addDays(start, 7) : null,
      accountId: accountId || null,
      // Hidden buckets stay out of every total; the screen leaves their spending out of the week's figure.
      hidden: [...hiddenSlugSet(categories)],
      rows: linked.map((row) => presentTransaction(rows.find((item) => item.id === row.id) || row, categories)),
    },
  };
}

/** The month transaction walk the Spending page used to do in the browser. */
export function collectMonthTransactions(pages) {
  const collected = [];
  const seen = new Set();
  for (const page of pages) {
    const monthStart = `${String(page.today || "").slice(0, 7)}-01`;
    for (const row of page.rows || []) {
      if (seen.has(row.id) || row.date < monthStart || row.date > page.today || !countsAsSpend(row)) continue;
      seen.add(row.id);
      collected.push(row);
    }
  }
  collected.sort((left, right) => (left.date < right.date ? 1 : left.date > right.date ? -1 : 0));
  return collected;
}

export function monthTransactionPages(txns, now = Date.now(), categories = CATEGORIES) {
  const today = detroitYmd(now);
  const monthStart = `${today.slice(0, 7)}-01`;
  const pages = [];
  let week = "";
  for (let step = 0; step < 8; step += 1) {
    const page = transactionsForWeek(txns, now, week, "", categories);
    if (page.status !== 200) break;
    pages.push(page.body);
    if (!page.body.previousWeek || page.body.weekStart <= monthStart) break;
    week = page.body.previousWeek;
  }
  return pages;
}

export function spendingMonth(txns, now = Date.now(), caps = defaultCaps(), categories = CATEGORIES, saved = false, planCents = PLAN_CENTS, month = "", env = process.env) {
  const today = detroitYmd(now);
  const current = today.slice(0, 7);
  if (month && !/^\d{4}-\d{2}$/.test(month)) return { status: 400, body: { detail: "Enter a month.", field: "month" } };
  if (month && month !== current) return { status: 400, body: { detail: "That month is not open.", field: "month" } };
  const listed = categories || CATEGORIES;
  const snapshot = categoriesSnapshot(txns, now, "month", caps, listed, saved);
  const card = monthProgress(txns, today, planCents ?? PLAN_CENTS, listed, env, saved === true);
  const hidden = hiddenSlugSet(listed);
  return {
    status: 200,
    body: {
      month: card,
      ...snapshot,
      transactions: collectMonthTransactions(monthTransactionPages(txns, now, listed)).filter((row) => countsInTotals(row, hidden)),
    },
  };
}

function readDraft(body, shown = {}, categories = CATEGORIES) {
  const type = String((body && body.type) || shown.type || "");
  if (!TXN_TYPES.has(type)) return { ok: false, detail: "Choose a type.", field: "type" };
  const payee = cleanPayee(body && "payee" in body ? body.payee : shown.payee);
  if (!payee) return { ok: false, detail: "Enter a name.", field: "payee" };
  const date = cleanDate(body && "date" in body ? body.date : shown.date);
  if (!date) return { ok: false, detail: "Enter a date.", field: "date" };
  const rawAmount = body && "amountCents" in body ? body.amountCents : shown.amountCents;
  const amountCents = signedAmount(type, rawAmount);
  if (amountCents == null) return { ok: false, detail: "Enter an amount.", field: "amount" };
  let category = type === "transfer" || type === "income" ? null : body && "category" in body ? body.category : shown.category;
  if (category === "" || category == null) category = null;
  else {
    const resolved = resolveIn(categories, category);
    if (!resolved || removedSlugSet(categories).has(resolved.slug)) return { ok: false, detail: "Choose a category.", field: "category" };
    category = resolved.slug;
  }
  const account = readAccountId(body, shown);
  if (!account.ok) return account;
  const source = readOptionalSourceId(body, shown);
  if (!source.ok) return source;
  const mask = readAccountMask(body, shown);
  if (!mask.ok) return mask;
  const impulse = readImpulse(body, shown);
  if (!impulse.ok) return impulse;
  const note = readNote(body, shown);
  if (!note.ok) return note;
  const tags = readTags(body, shown);
  if (!tags.ok) return tags;
  const excluded = readExcluded(body, shown);
  if (!excluded.ok) return excluded;
  const reviewed = readReviewed(body, shown);
  if (!reviewed.ok) return reviewed;
  return {
    ok: true,
    draft: {
      payee,
      date,
      type,
      amountCents,
      category,
      accountId: account.accountId,
      sourceId: source.sourceId,
      accountMask: mask.accountMask,
      impulse: impulse.impulse,
      note: note.note,
      tags: tags.tags,
      excluded: excluded.excluded,
      reviewed: reviewed.reviewed,
    },
  };
}

function readAccountId(body, shown) {
  if (!(body && Object.prototype.hasOwnProperty.call(body, "accountId"))) {
    return { ok: true, accountId: shown.accountId || null };
  }
  if (body.accountId == null || body.accountId === "") return { ok: true, accountId: null };
  const accountId = String(body.accountId);
  if (!/^[A-Za-z0-9._:-]{1,80}$/.test(accountId)) return { ok: false, detail: "Choose an account.", field: "accountId" };
  return { ok: true, accountId };
}

function knownAccount(accountId, knownAccountIds) {
  if (!accountId || knownAccountIds == null) return { ok: true };
  if (knownAccountIds.has(accountId)) return { ok: true };
  return { ok: false, detail: "Choose an account.", field: "accountId" };
}

function readAccountMask(body, shown) {
  if (!(body && Object.prototype.hasOwnProperty.call(body, "accountMask"))) {
    return { ok: true, accountMask: shown.accountMask || "" };
  }
  if (body.accountMask == null || body.accountMask === "") return { ok: true, accountMask: "" };
  const accountMask = String(body.accountMask);
  if (!/^\d{4}$/.test(accountMask)) return { ok: false, field: "accountMask", detail: "Use the last 4 digits." };
  return { ok: true, accountMask };
}

function readImpulse(body, shown) {
  if (!(body && Object.prototype.hasOwnProperty.call(body, "impulse"))) {
    return { ok: true, impulse: typeof shown.impulse === "boolean" ? shown.impulse : null };
  }
  if (body.impulse == null || body.impulse === "") return { ok: true, impulse: null };
  if (typeof body.impulse !== "boolean") return { ok: false, field: "impulse", detail: "Choose yes or no." };
  return { ok: true, impulse: body.impulse };
}

export const NOTE_MAX = 500;
export const TAG_MAX = 30;
export const TAGS_MAX = 10;

// A note is Joe's own text on a transaction. Empty clears it.
function readNote(body, shown) {
  if (!(body && Object.prototype.hasOwnProperty.call(body, "note"))) {
    return { ok: true, note: typeof shown.note === "string" && shown.note ? shown.note : null };
  }
  if (body.note == null) return { ok: true, note: null };
  if (typeof body.note !== "string") return { ok: false, field: "note", detail: "Enter a note." };
  const note = body.note.replace(/\r\n?/g, "\n").trim();
  if (note.length > NOTE_MAX) return { ok: false, field: "note", detail: `Keep the note under ${NOTE_MAX} characters.` };
  return { ok: true, note: note || null };
}

/** Tags come in as a list or as one comma-separated string. Case-insensitive duplicates collapse to the first. */
export function cleanTags(value) {
  const parts = Array.isArray(value) ? value : typeof value === "string" ? value.split(",") : null;
  if (!parts) return { ok: false, field: "tags", detail: "Enter tags." };
  const tags = [];
  const seen = new Set();
  for (const part of parts) {
    if (typeof part !== "string") return { ok: false, field: "tags", detail: "Enter tags." };
    const tag = part.trim().replace(/\s+/g, " ").replace(/^#+/, "");
    if (!tag) continue;
    if (tag.length > TAG_MAX) return { ok: false, field: "tags", detail: `Keep each tag under ${TAG_MAX} characters.` };
    const key = tag.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    tags.push(tag);
  }
  if (tags.length > TAGS_MAX) return { ok: false, field: "tags", detail: `Use up to ${TAGS_MAX} tags.` };
  return { ok: true, tags };
}

function readTags(body, shown) {
  if (!(body && Object.prototype.hasOwnProperty.call(body, "tags"))) {
    return { ok: true, tags: Array.isArray(shown.tags) ? shown.tags : [] };
  }
  if (body.tags == null) return { ok: true, tags: [] };
  return cleanTags(body.tags);
}

// Excluded from variable spending is Joe's annotation, like a note: it never corrects Ledger's figures.
function readExcluded(body, shown) {
  if (!(body && Object.prototype.hasOwnProperty.call(body, "excluded"))) return { ok: true, excluded: shown.excluded === true };
  if (typeof body.excluded !== "boolean") return { ok: false, field: "excluded", detail: "Choose whether it counts as spending." };
  return { ok: true, excluded: body.excluded };
}

// Reviewed (FI) is Joe's mark that he has looked at a transaction. Like a note, it never corrects Ledger's figures.
function readReviewed(body, shown) {
  if (!(body && Object.prototype.hasOwnProperty.call(body, "reviewed"))) return { ok: true, reviewed: shown.reviewed === true };
  if (typeof body.reviewed !== "boolean") return { ok: false, field: "reviewed", detail: "Choose reviewed or not." };
  return { ok: true, reviewed: body.reviewed };
}

function withRowMeta(row, { sourceId, accountMask, impulse, note, tags, excluded, reviewed }) {
  const next = { ...row };
  if (reviewed === true) next.reviewed = true;
  else delete next.reviewed;
  if (excluded === true) next.excluded = true;
  else delete next.excluded;
  if (note) next.note = note;
  else delete next.note;
  if (Array.isArray(tags) && tags.length) next.tags = tags;
  else delete next.tags;
  if (sourceId) next.sourceId = sourceId;
  else delete next.sourceId;
  if (accountMask) next.accountMask = accountMask;
  else delete next.accountMask;
  if (typeof impulse === "boolean") next.impulse = impulse;
  else delete next.impulse;
  return next;
}

export function createTransaction(rows, body, now = Date.now(), seq = 1, categories = CATEGORIES, knownAccountIds = null) {
  const parsed = readDraft(body, { type: "expense", category: null, amountCents: 0 }, categories);
  if (!parsed.ok) return { status: 400, body: { detail: parsed.detail, field: parsed.field }, rows };
  const linked = knownAccount(parsed.draft.accountId, knownAccountIds);
  if (!linked.ok) return { status: 400, body: { detail: linked.detail, field: linked.field }, rows };
  const { sourceId, accountMask, impulse, note, tags, excluded, reviewed, ...fields } = parsed.draft;
  const row = withRowMeta(
    {
      id: `fin-manual-${now}-${seq}`,
      source: "manual",
      createdAt: now,
      ...fields,
    },
    { sourceId, accountMask, impulse, note, tags, excluded, reviewed },
  );
  return { status: 201, body: presentTransaction(row), rows: [row, ...rows] };
}

const CORE_TXN_FIELDS = ["payee", "amountCents", "date", "type", "category", "accountId"];

export function patchTransaction(rows, id, body, now = Date.now(), categories = CATEGORIES, knownAccountIds = null) {
  const index = rows.findIndex((row) => row.id === id);
  if (index < 0) return { status: 404, body: { detail: "That transaction is not here." }, rows };
  const current = rows[index];
  const parsed = readDraft(body, effective(current), categories);
  if (!parsed.ok) return { status: 400, body: { detail: parsed.detail, field: parsed.field }, rows };
  const linked = knownAccount(parsed.draft.accountId, knownAccountIds);
  if (!linked.ok) return { status: 400, body: { detail: linked.detail, field: linked.field }, rows };
  const { sourceId, accountMask, impulse, note, tags, excluded, reviewed, accountId, ...fields } = parsed.draft;
  // A note, tags or exclude edit alone is Joe's annotation, not a correction of Ledger's figures.
  const annotationOnly = !CORE_TXN_FIELDS.some((key) => body && Object.prototype.hasOwnProperty.call(body, key));
  const edited = annotationOnly
    ? { ...current, updatedAt: now }
    : current.source === "ledger"
      ? { ...current, accountId, correction: { ...fields, updatedAt: now } }
      : { ...current, ...fields, accountId, updatedAt: now, ...(current.source === "bill" ? { edited: true } : {}) };
  const next = withRowMeta(edited, { sourceId, accountMask, impulse, note, tags, excluded, reviewed });
  const copy = rows.slice();
  copy[index] = next;
  return { status: 200, body: presentTransaction(next), rows: copy };
}

const ACCOUNT_ID = /^acct-[A-Za-z0-9._:-]{1,70}$/;

function cleanAccountName(value) {
  const name = String(value || "").trim().replace(/\s+/g, " ");
  return name.length >= 1 && name.length <= 80 ? name : "";
}

function cleanInstitution(value) {
  if (value == null || value === "") return "";
  if (typeof value !== "string") return null;
  const text = value.trim().replace(/\s+/g, " ");
  return text.length <= 80 ? text : null;
}

export function parseAccount(body, current = {}) {
  const source = body && typeof body === "object" ? body : null;
  if (!source) return { ok: false, detail: "Enter a name.", field: "name" };
  const name = cleanAccountName(Object.prototype.hasOwnProperty.call(source, "name") ? source.name : current.name);
  if (!name) return { ok: false, detail: "Enter a name.", field: "name" };
  const type = String(Object.prototype.hasOwnProperty.call(source, "type") ? source.type : current.type || "");
  if (!ACCOUNT_TYPES.includes(type)) return { ok: false, detail: "Choose a type.", field: "type" };
  const rawBalance = Object.prototype.hasOwnProperty.call(source, "balanceCents") ? source.balanceCents : current.balanceCents;
  if (!Number.isInteger(rawBalance) || Math.abs(rawBalance) > 100_000_000) {
    return { ok: false, detail: "Enter a balance.", field: "balance" };
  }
  const institution = cleanInstitution(Object.prototype.hasOwnProperty.call(source, "institution") ? source.institution : current.institution);
  if (institution == null) return { ok: false, detail: "Institution is too long.", field: "institution" };
  let hiddenFromNetWorth = Boolean(current.hiddenFromNetWorth);
  if (Object.prototype.hasOwnProperty.call(source, "hiddenFromNetWorth")) {
    if (typeof source.hiddenFromNetWorth !== "boolean") return { ok: false, detail: "Choose yes or no.", field: "hiddenFromNetWorth" };
    hiddenFromNetWorth = source.hiddenFromNetWorth;
  }
  let closed = Boolean(current.closed);
  if (Object.prototype.hasOwnProperty.call(source, "closed")) {
    if (typeof source.closed !== "boolean") return { ok: false, detail: "Choose yes or no.", field: "closed" };
    closed = source.closed;
  }
  let mask = typeof current.mask === "string" ? current.mask : "";
  if (Object.prototype.hasOwnProperty.call(source, "mask")) {
    if (source.mask == null || source.mask === "") mask = "";
    else if (typeof source.mask !== "string" || !/^\d{4}$/.test(source.mask)) return { ok: false, detail: "Use the last 4 digits.", field: "mask" };
    else mask = source.mask;
  }
  let sourceId = typeof current.sourceId === "string" ? current.sourceId : "";
  if (Object.prototype.hasOwnProperty.call(source, "sourceId")) {
    if (source.sourceId == null || source.sourceId === "") sourceId = "";
    else if (typeof source.sourceId !== "string" || !SOURCE_ID.test(source.sourceId.trim())) {
      return { ok: false, detail: "Use a source id like notion:page-id.", field: "sourceId" };
    } else sourceId = source.sourceId.trim();
  }
  let estimate = Boolean(current.estimate);
  if (Object.prototype.hasOwnProperty.call(source, "estimate")) {
    if (typeof source.estimate !== "boolean") return { ok: false, detail: "Choose yes or no.", field: "estimate" };
    estimate = source.estimate;
  }
  let balanceAsOf = Number.isInteger(current.balanceAsOf) ? current.balanceAsOf : null;
  if (Object.prototype.hasOwnProperty.call(source, "balanceAsOf")) {
    const parsed = readBalanceAsOf(source.balanceAsOf);
    if (parsed == null) return { ok: false, detail: "Enter a date.", field: "balanceAsOf" };
    balanceAsOf = parsed;
  }
  const draft = { name, type, balanceCents: rawBalance, institution, hiddenFromNetWorth, closed, mask, sourceId, estimate, balanceAsOf };
  // SA: an owed item is money still owed on a payment or to a person: an amount left above zero and an optional
  // due date, kept as nextDue like the next payment on a loan.
  const hasDue = Object.prototype.hasOwnProperty.call(source, "dueDate");
  if (type === "owed") {
    if (rawBalance <= 0) return { ok: false, detail: "Enter the amount left.", field: "balance" };
    let nextDue = typeof current.nextDue === "string" ? current.nextDue : "";
    if (hasDue) {
      if (source.dueDate == null || source.dueDate === "") nextDue = "";
      else if (!realYmd(source.dueDate)) return { ok: false, detail: "Enter a due date.", field: "dueDate" };
      else nextDue = source.dueDate;
    }
    draft.nextDue = nextDue;
  } else if (hasDue && source.dueDate != null && source.dueDate !== "") {
    return { ok: false, detail: "Only owed items have a due date.", field: "dueDate" };
  }
  return { ok: true, draft };
}

function realYmd(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

function readBalanceAsOf(value) {
  if (Number.isInteger(value)) return value;
  if (typeof value !== "string" || !value.trim()) return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function applyAccountDraft(account, draft, now) {
  const next = { ...account, ...draft, updatedAt: now };
  if (!next.institution) delete next.institution;
  if (!next.mask) delete next.mask;
  if (!next.sourceId) delete next.sourceId;
  if (!next.nextDue) delete next.nextDue;
  if (!next.estimate) delete next.estimate;
  if (!Number.isInteger(next.balanceAsOf)) delete next.balanceAsOf;
  if (draft.balanceCents !== account.balanceCents && !Number.isInteger(draft.balanceAsOf)) next.balanceAsOf = now;
  return next;
}

export function createAccount(accounts, body, now = Date.now(), seq = 1) {
  const parsed = parseAccount(body);
  if (!parsed.ok) return { status: 400, body: { detail: parsed.detail, field: parsed.field }, accounts };
  const account = applyAccountDraft(
    { id: `acct-${now}-${seq}`, source: "manual", createdAt: now, updatedAt: now, balanceAsOf: now, hiddenFromNetWorth: false, closed: false },
    parsed.draft,
    now,
  );
  if (!Number.isInteger(account.balanceAsOf)) account.balanceAsOf = now;
  return { status: 201, body: presentAccount(account, now), accounts: [...accounts, account], account };
}

export function patchAccount(accounts, id, body, now = Date.now()) {
  if (!ACCOUNT_ID.test(String(id || ""))) return { status: 404, body: { detail: "That account is not here." }, accounts };
  const index = accounts.findIndex((account) => account.id === id);
  if (index < 0) return { status: 404, body: { detail: "That account is not here." }, accounts };
  const current = accounts[index];
  if (current.source === "ledger") {
    const keys = Object.keys(body || {});
    if (keys.some((key) => key !== "hiddenFromNetWorth")) {
      return { status: 403, body: { detail: "This account is updated by Ledger." }, accounts };
    }
  }
  const parsed = parseAccount(body, current);
  if (!parsed.ok) return { status: 400, body: { detail: parsed.detail, field: parsed.field }, accounts };
  const next = applyAccountDraft(current, parsed.draft, now);
  if (current.source === "ledger") {
    next.name = current.name;
    next.type = current.type;
    next.balanceCents = current.balanceCents;
    next.institution = current.institution;
    next.balanceAsOf = current.balanceAsOf;
    next.source = "ledger";
  }
  const copy = accounts.slice();
  copy[index] = next;
  return { status: 200, body: presentAccount(next, now), accounts: copy, account: next };
}

/**
 * Deletes an account, Joe's or Ledger's (a Plaid re-link can leave two copies of one account). One that still has
 * transactions needs `moveTo`, another account that takes them. `accounts` must hold the account and the moveTo account.
 * The result carries `ledger` (the account came from Ledger, so its id goes on the gone list) and `target`.
 */
export function removeAccount(accounts, id, rows = [], moveTo = "") {
  if (!ACCOUNT_ID.test(String(id || ""))) return { status: 404, body: { detail: "That account is not here." }, accounts };
  const current = accounts.find((account) => account.id === id);
  if (!current) return { status: 404, body: { detail: "That account is not here." }, accounts };
  const count = rows.filter((row) => row.accountId === id).length;
  const wanted = String(moveTo || "");
  const target = wanted && wanted !== id && ACCOUNT_ID.test(wanted) ? accounts.find((account) => account.id === wanted) : null;
  if (wanted && !target) return { status: 400, body: { detail: "Choose another account to move them to.", field: "moveTo" }, accounts };
  if (count && !target) {
    const noun = count === 1 ? "1 transaction" : `${count} transactions`;
    return { status: 409, body: { detail: `This account still has ${noun}. Choose an account to move them to.`, field: "moveTo", transactions: count }, accounts };
  }
  return {
    status: 200,
    body: { deleted: true, id, moved: target ? count : 0, ...(target ? { moveTo: target.id } : {}) },
    accounts: accounts.filter((account) => account.id !== id),
    ledger: current.source === "ledger",
    target: target ? target.id : "",
  };
}

/** Points transactions, bills and income from one account at another. Returns new lists (the same list when untouched). */
export function moveAccountRefs({ rows = [], bills = [], income = [] }, from, to, now = Date.now()) {
  if (!to) return { rows, bills, income };
  const move = (list) => (list.some((item) => item && item.accountId === from) ? list.map((item) => (item && item.accountId === from ? { ...item, accountId: to, updatedAt: now } : item)) : list);
  return { rows: move(rows), bills: move(bills), income: Array.isArray(income) ? move(income) : income };
}

/**
 * The gone list: Ledger account ids Joe deleted, each mapped to the account that took its transactions ("" for none).
 * Ledger keeps sending a Plaid account until the link is removed, so the next pull must not add it back.
 */
export function readGone(stored) {
  if (!stored || typeof stored !== "object" || Array.isArray(stored)) return {};
  const gone = {};
  for (const [key, value] of Object.entries(stored)) if (ACCOUNT_ID.test(key)) gone[key] = typeof value === "string" ? value : "";
  return gone;
}

/** Adds a deleted account to the gone list. Entries that pointed at it follow it to its new home. */
export function forgetAccount(stored, id, to = "", isLedger = false) {
  const gone = readGone(stored);
  let changed = false;
  for (const key of Object.keys(gone)) {
    if (gone[key] === id) {
      gone[key] = to;
      changed = true;
    }
  }
  if (isLedger) {
    gone[id] = to;
    changed = true;
  }
  return changed ? gone : stored;
}

/** Ledger balances minus accounts Joe deleted. */
export function skipGoneBalances(items, stored) {
  const gone = readGone(stored);
  return items.filter((item) => !Object.prototype.hasOwnProperty.call(gone, ledgerAccountId(item.plaidId)));
}

/** Ledger transactions for a deleted account go to the account that took its rows, or are dropped when there is none. */
export function routeGoneTransactions(items, stored) {
  const gone = readGone(stored);
  const out = [];
  for (const item of items) {
    if (!Object.prototype.hasOwnProperty.call(gone, item.accountId)) out.push(item);
    else if (gone[item.accountId]) out.push({ ...item, accountId: gone[item.accountId] });
  }
  return out;
}

export function simulateLedgerRefresh(rows, now = Date.now()) {
  return rows.map((row) => {
    if (row.id !== "fin-shell" || row.source !== "ledger") return row;
    return {
      ...row,
      ledger: {
        ...(row.ledger || {}),
        latest: { payee: row.payee, amountCents: -2418, category: "shopping", importedAt: new Date(now).toISOString() },
      },
    };
  });
}

export function resetLedger(rows, id) {
  const index = rows.findIndex((row) => row.id === id);
  if (index < 0) return { status: 404, body: { detail: "That transaction is not here." }, rows };
  const current = rows[index];
  if (current.source !== "ledger") return { status: 400, body: { detail: "That row was entered here." }, rows };
  if (!current.correction) return { status: 400, body: { detail: "There is no correction to reset." }, rows };
  const next = { ...current };
  delete next.correction;
  const copy = rows.slice();
  copy[index] = next;
  return { status: 200, body: presentTransaction(next), rows: copy };
}

// MB: Ledger's Plaid feed through the connector. Ids are derived, so no lookup table is needed:
// Plaid account_id X is the account acct-plaid-X, and Plaid transaction_id Y is the row fin-plaid-Y with sourceId plaid:Y.
export function ledgerAccountId(plaidId) {
  return `acct-plaid-${plaidId}`;
}

export function ledgerSourceId(plaidId) {
  return `plaid:${plaidId}`;
}

/** The category slug a Ledger category names, or null when it names none (or one Joe removed). */
export function ledgerCategory(categories, value) {
  if (typeof value !== "string" || !value.trim()) return null;
  const found = resolveIn(categories, value.trim());
  if (!found || removedSlugSet(categories).has(found.slug)) return null;
  return found.slug;
}

function ledgerFigures(row) {
  const latest = row.ledger && row.ledger.latest ? row.ledger.latest : null;
  const shown = latest || row;
  return JSON.stringify([shown.payee, shown.amountCents, shown.type, shown.date, shown.category ?? null, row.accountId || null, row.pending === true]);
}

/**
 * Upserts Ledger rows by Plaid id. `items` are already checked: { plaidId, replaces, payee, date, cents (whole cents,
 * above zero), moneyIn, category (Ledger's text or null), accountId (acct-plaid-...), pending }.
 * Money out is an expense (negative cents). Money in is a refund when its category is one of Joe's, else income. A new id is imported (it may link to a bill payment). A known Ledger row
 * keeps its first values and takes the new ones as ledger.latest, so Joe's correction still wins (FD). Manual rows are
 * never changed. Returns { ok: false, fields } and changes nothing when an account is not known yet.
 */
export function saveLedgerTransactions(rows, items, accounts, categories, now = Date.now()) {
  const masks = new Map(accounts.map((account) => [account.id, typeof account.mask === "string" ? account.mask : ""]));
  const fields = [];
  items.forEach((item, index) => {
    if (!masks.has(item.accountId)) fields.push(`transactions[${index}].accountId`);
  });
  if (fields.length) return { ok: false, fields, rows };
  const importedAt = new Date(now).toISOString();
  let list = rows.slice();
  const counts = { added: 0, updated: 0, unchanged: 0 };
  for (const item of items) {
    const sourceId = ledgerSourceId(item.plaidId);
    const slug = ledgerCategory(categories, item.category);
    // A transfer (between Joe's own accounts, or a card or loan payment) is never spending or income.
    const type = item.transfer ? "transfer" : item.moneyIn ? (slug ? "refund" : "income") : "expense";
    const amountCents = item.moneyIn ? item.cents : -item.cents;
    const figures = { payee: item.payee, amountCents, type, date: item.date, category: type === "income" || type === "transfer" ? null : slug };
    let index = list.findIndex((row) => row.sourceId === sourceId);
    // A posted transaction that replaces a pending one takes over the pending row, whether Ledger added it or it was
    // linked to a bill payment Joe recorded.
    if (index < 0 && item.replaces) {
      index = list.findIndex((row) => row.sourceId === ledgerSourceId(item.replaces) && (row.source === "ledger" || row.source === "bill"));
    }
    // A late resend of a pending id that a posted transaction already replaced: the row is still there under its first id.
    if (index < 0 && list.some((row) => row.id === `fin-plaid-${item.plaidId}` && row.source === "ledger")) {
      counts.unchanged += 1;
      continue;
    }
    if (index < 0) {
      const accountMask = masks.get(item.accountId) || undefined;
      const result = importLedgerTransaction(list, { id: `fin-plaid-${item.plaidId}`, sourceId, ...figures, accountId: item.accountId, accountMask, createdAt: now, importedAt });
      if (result.linked) {
        counts.updated += 1;
        list = result.rows;
        continue;
      }
      const added = { ...result.transaction, ledger: { original: { ...figures, importedAt } } };
      if (item.pending) added.pending = true;
      list = result.rows.map((row) => (row === result.transaction ? added : row));
      counts.added += 1;
      continue;
    }
    const current = list[index];
    if (current.source === "ledger") {
      const next = { ...current, sourceId, accountId: item.accountId };
      if (item.pending) next.pending = true;
      else delete next.pending;
      next.ledger = { ...(current.ledger || {}), latest: { ...figures, importedAt } };
      if (ledgerFigures(next) === ledgerFigures(current) && current.sourceId === sourceId) {
        counts.unchanged += 1;
        continue;
      }
      next.updatedAt = now;
      list[index] = next;
      counts.updated += 1;
    } else if (current.source === "bill") {
      // A bill payment Joe recorded keeps its figures. Ledger's view of it is kept alongside, as on import.
      const seen = current.ledger || {};
      if (seen.payee === item.payee && seen.amountCents === amountCents && seen.date === item.date && current.sourceId === sourceId) {
        counts.unchanged += 1;
        continue;
      }
      list[index] = { ...current, sourceId, ledger: { ...seen, payee: item.payee, amountCents, date: item.date, sourceId, importedAt }, updatedAt: now };
      counts.updated += 1;
    } else {
      counts.unchanged += 1;
    }
  }
  return { ok: true, rows: list, counts };
}

/**
 * Upserts Ledger accounts by Plaid account id. `items` are already checked: { plaidId, name, type, institution, mask,
 * balanceCents, balanceAsOf }. Manual accounts are never changed, and debt terms live apart from the account, so a
 * refresh never overwrites them. Same figures with a newer as-of time count as unchanged but still refresh the time.
 */
export function saveLedgerAccounts(accounts, items, now = Date.now()) {
  const list = accounts.slice();
  const counts = { added: 0, updated: 0, unchanged: 0 };
  for (const item of items) {
    const id = ledgerAccountId(item.plaidId);
    const figures = { name: item.name, type: item.type, balanceCents: item.balanceCents };
    if (item.institution) figures.institution = item.institution;
    if (item.mask) figures.mask = item.mask;
    const index = list.findIndex((account) => account.id === id);
    if (index < 0) {
      list.push({ id, source: "ledger", hiddenFromNetWorth: false, closed: false, createdAt: now, updatedAt: now, ...figures, balanceAsOf: item.balanceAsOf });
      counts.added += 1;
      continue;
    }
    const current = list[index];
    if (current.source !== "ledger") {
      counts.unchanged += 1;
      continue;
    }
    // An older reading than the one already shown never rolls the balance back.
    if (Number.isInteger(current.balanceAsOf) && Number.isInteger(item.balanceAsOf) && item.balanceAsOf < current.balanceAsOf) {
      counts.unchanged += 1;
      continue;
    }
    const same = Object.keys(figures).every((key) => current[key] === figures[key]);
    if (same && current.balanceAsOf === item.balanceAsOf) {
      counts.unchanged += 1;
      continue;
    }
    list[index] = { ...current, ...figures, balanceAsOf: item.balanceAsOf, updatedAt: now };
    if (same) counts.unchanged += 1;
    else counts.updated += 1;
  }
  return { accounts: list, counts };
}

export function publicTransactions(txns) {
  return txns.map((row) => {
    const shown = effective(row);
    return {
      id: shown.id,
      payee: shown.payee,
      amountCents: shown.amountCents,
      date: shown.date,
      category: shown.category,
      type: shown.type,
      corrected: shown.corrected,
    };
  });
}

export function installMemoryFinance(store, txns = SEED_TRANSACTIONS) {
  let rows = txns.map((row) => {
    const copy = structuredClone(row);
    const link = SEED_ACCOUNT_LINKS.find((item) => item.id === copy.id);
    if (link && !copy.accountId) copy.accountId = link.accountId;
    return copy;
  });
  let seq = 0;
  let bills = structuredClone(SEED_BILLS);
  let billSeq = 0;
  let caps = defaultCaps();
  let categoryRows = SEED_CATEGORIES.map((category) => ({ ...category }));
  let budgetsSaved = false;
  const idem = new Map();
  const planCents = process.env.JOEHUB_MONTHLY_PLAN === "weekly-envelope" ? ENVELOPE_CENTS : PLAN_CENTS;
  const snapshot = seedSnapshots();
  if (process.env.JOEHUB_NET_WORTH_SERIES === "0") delete snapshot.series;
  const legacyAccounts = structuredClone(ACCOUNTS);
  let manualAccounts = structuredClone(SEED_ACCOUNTS);
  let accountSeq = 0;
  // Account groups (AE): undefined until Joe saves, so the student-loan default is derived on read and never written.
  let savedGroups;
  // Debt terms Joe entered by hand, laid over the accounts on every read so Ledger values never overwrite them.
  let debtTerms = {};
  const withTerms = () => mergeDebtTerms(manualAccounts, debtTerms);
  const grouped = () => groupedAccounts(withTerms(), savedGroups);
  // FG-2 recurring income for the forecast: a small list, empty until Joe adds one.
  let income = [];
  let incomeSeq = 0;
  // Ledger accounts Joe deleted, so Ledger's next pull doesn't add them back.
  let goneAccounts = {};
  store.financeIncome = async (now = Date.now()) => incomeSnapshot(income, manualAccounts, now);
  // Investments (VA-VD) is Archer's: until he saves one, the memory store only has the fictional preview seed.
  let investments = null;
  store.financeInvestments = async (now = Date.now()) => investmentsSnapshot(investments, manualAccounts, now, { seed: syntheticSeedEnabled(process.env) });
  store.financeSaveInvestments = async (snapshot) => {
    investments = structuredClone(snapshot);
    return { status: 200, body: { saved: true } };
  };
  store.financeCreateIncome = async (body, now = Date.now()) => {
    incomeSeq += 1;
    const result = createIncome(income, manualAccounts, body, now, incomeSeq);
    income = result.income;
    return { status: result.status, body: result.body };
  };
  store.financePatchIncome = async (id, body, now = Date.now()) => {
    const before = income.find((item) => item.id === id);
    const result = patchIncome(income, manualAccounts, id, body, now);
    income = result.income;
    if (result.status === 200) setAsides = rebaseForIncomeEdit(setAsides, before, income.find((item) => item.id === id), now);
    return { status: result.status, body: result.body };
  };
  store.financeDeleteIncome = async (id, now = Date.now()) => {
    const gone = income.find((item) => item.id === id);
    const result = deleteIncome(income, id);
    income = result.income;
    // AC/SD: a set-aside that followed it keeps what it held and stops growing.
    if (result.status === 200) setAsides = freezeForIncome(setAsides, gone, now);
    return { status: result.status, body: result.body };
  };
  // AC/SD set-asides: a small list, empty until Joe adds one.
  let setAsides = [];
  let setAsideSeq = 0;
  store.financeSetAsideRows = async () => ({ setAsides, income });
  store.financeCreateSetAside = async (body, now = Date.now()) => {
    setAsideSeq += 1;
    const result = createSetAside(setAsides, income, body, now, setAsideSeq);
    setAsides = result.setAsides;
    return { status: result.status, body: result.body };
  };
  store.financePatchSetAside = async (id, body, now = Date.now()) => {
    const result = patchSetAside(setAsides, income, id, body, now);
    setAsides = result.setAsides;
    return { status: result.status, body: result.body };
  };
  store.financeDeleteSetAside = async (id) => {
    const result = deleteSetAside(setAsides, id);
    setAsides = result.setAsides;
    return { status: result.status, body: result.body };
  };
  let goals = process.env.JOEHUB_SEED_GOALS === "0" ? [] : structuredClone(GOALS);
  const knownIds = () => new Set(manualAccounts.map((account) => account.id));
  const context = () => ({
    planCents,
    snapshot,
    categories: categoryRows,
    budgetsSaved,
    netWorthCents: manualAccounts.length ? rollUpAccounts(grouped().accounts).netWorthCents : snapshot.netWorthCents,
  });
  // The daily balance snapshot (FM). In memory it lasts as long as the process, like everything else here.
  let balanceHistory = [];
  let historySeeded = process.env.JOEHUB_SEED_HISTORY !== "1";
  store.financeOverview = (now, week, range, clock = Date.now()) => {
    const shared = context();
    const result = overview(rows, now, week, range, caps, shared);
    if (result.status !== 200) return result;
    // Dev and browser tests only (JOEHUB_SEED_HISTORY=1): 120 fictional days of history behind today's figures.
    if (!historySeeded) {
      historySeeded = true;
      balanceHistory = seedBalanceHistory(grouped().accounts, clock);
    }
    const plan = planDailyBalance(balanceHistory, grouped().accounts, clock);
    if (plan.write) balanceHistory = plan.history;
    result.body.metrics = headlineMetrics({
      txns: rows,
      now,
      range,
      categories: categoryRows,
      accounts: grouped().accounts,
      history: plan.history,
      live: plan.live,
      netWorthCents: shared.netWorthCents,
      chart: result.body.chart,
    });
    return result;
  };
  store.financeCategory = (now, week, category, period) => categoryView(rows, now, week, category, caps, categoryRows, period);
  store.financeCategories = (now, period, week = "") => categoriesSnapshot(rows, now, period, caps, categoryRows, budgetsSaved, week);
  store.financeSpendingMonth = (now, month = "") => spendingMonth(rows, now, caps, categoryRows, budgetsSaved, planCents, month);
  store.financeCompare = (now, period, anchor = "") => comparePeriods(rows, now, period, anchor, caps, categoryRows, budgetsSaved);
  store.financeSaveBudgets = async (body, key) => {
    if (key && idem.has(`budgets:${key}`)) return idem.get(`budgets:${key}`);
    const parsed = parseMonthlyBudgets(body && body.budgets, categoryRows);
    if (!parsed.ok) return { status: 400, body: { detail: parsed.detail, field: parsed.field } };
    categoryRows = applyMonthlyBudgets(categoryRows, parsed.budgets);
    budgetsSaved = true;
    const result = { status: 200, body: { saved: true, categories: publicCategories(categoryRows) } };
    if (key) idem.set(`budgets:${key}`, result);
    return result;
  };
  store.financeSavePlan = async (body, key) => {
    if (key && idem.has(`plan:${key}`)) return idem.get(`plan:${key}`);
    const result = applyPlanSave(categoryRows, goals, body);
    if (result.status !== 200) return { status: result.status, body: result.body };
    categoryRows = result.categories;
    goals = result.goals;
    budgetsSaved = true;
    const stored = { status: 200, body: result.body };
    if (key) idem.set(`plan:${key}`, stored);
    return stored;
  };
  store.financeBuckets = async (now = Date.now()) => bucketsSnapshot(categoryRows, rows, now, caps);
  store.financeCreateCategory = async (body, key = "") => {
    if (key && idem.has(`category:${key}`)) return idem.get(`category:${key}`);
    const result = createBucket(categoryRows, body);
    if (result.status === 201) categoryRows = result.categories;
    const stored = { status: result.status, body: result.body };
    if (key && result.status === 201) idem.set(`category:${key}`, stored);
    return stored;
  };
  store.financePatchCategory = async (slug, body) => {
    const result = patchBucket(categoryRows, slug, body);
    if (result.status === 200) categoryRows = result.categories;
    return { status: result.status, body: result.body };
  };
  store.financeDeleteCategory = async (slug) => {
    const result = removeBucket(categoryRows, slug, rows, caps);
    if (result.status === 200) {
      categoryRows = result.categories;
      rows = result.transactions;
      caps = result.caps;
    }
    return { status: result.status, body: result.body };
  };
  store.financeAccounts = async (now = Date.now(), options = {}) => {
    const view = grouped();
    return accountsSnapshot(view.accounts, legacyAccounts, now, { ...options, accountGroups: view.groups });
  };
  store.financeSaveAccountGroups = async (body, now = Date.now()) => {
    const parsed = parseGroups(body, manualAccounts, now, savedGroups);
    if (!parsed.ok) return { status: 400, body: { detail: parsed.detail, field: parsed.field } };
    savedGroups = parsed.groups;
    return { status: 200, body: { accountGroups: grouped().groups } };
  };
  store.financeAccount = async (id, now = Date.now()) => {
    const account = withTerms().find((item) => item.id === id);
    return account ? { status: 200, body: presentAccount(account, now) } : { status: 404, body: { detail: "That account is not here." } };
  };
  store.financeCreateAccount = async (body, now = Date.now(), key = "") => {
    if (key && idem.has(`account:${key}`)) return idem.get(`account:${key}`);
    accountSeq += 1;
    const result = createAccount(manualAccounts, body, now, accountSeq);
    if (result.status === 201) manualAccounts = result.accounts;
    const stored = { status: result.status, body: result.body };
    if (key && result.status === 201) idem.set(`account:${key}`, stored);
    return stored;
  };
  store.financePatchAccount = async (id, body, now = Date.now()) => {
    const result = patchAccount(manualAccounts, id, body, now);
    if (result.status === 200) manualAccounts = result.accounts;
    return { status: result.status, body: result.body };
  };
  store.financePatchDebtTerms = async (id, body, now = Date.now()) => {
    const result = patchDebtTerms(manualAccounts, debtTerms, id, body, now);
    if (result.status !== 200) return result;
    debtTerms = result.terms;
    return { status: 200, body: presentAccount(result.account, now) };
  };
  store.financeRows = async () => structuredClone(rows);
  store.financeDeleteAccount = async (id, moveTo = "", now = Date.now()) => {
    const result = removeAccount(manualAccounts, id, rows, moveTo);
    if (result.status === 200) {
      manualAccounts = result.accounts;
      debtTerms = dropTerms(debtTerms, id);
      const moved = moveAccountRefs({ rows, bills, income }, id, result.target, now);
      rows = moved.rows;
      income = moved.income;
      bills = unlinkOwed(moved.bills, id);
      goneAccounts = forgetAccount(goneAccounts, id, result.target, result.ledger);
    }
    return { status: result.status, body: result.body };
  };
  store.financeDebts = async (now = Date.now()) => debtsSnapshot(grouped().accounts, now);
  store.financeDebt = async (id, now = Date.now()) => {
    const debt = debtById(withTerms(), id, now);
    return debt ? { status: 200, body: debt } : { status: 404, body: { detail: "That debt is not here." } };
  };
  const billView = (now) => {
    const projected = projectBills(bills, now);
    if (projected.changed) bills = projected.bills;
    return billsSnapshot(bills, rows, manualAccounts, now);
  };
  store.financeBills = async (now = Date.now()) => billView(now);
  store.financeBill = async (id, now = Date.now()) => {
    const view = billView(now);
    const bill = view.bills.find((item) => item.id === id);
    return bill ? { status: 200, body: bill } : { status: 404, body: { detail: "That bill is not here." } };
  };
  store.financeCreateBill = async (body, now = Date.now(), key = "") => {
    if (key && idem.has(`bill:${key}`)) return idem.get(`bill:${key}`);
    billSeq += 1;
    const result = createBill(bills, manualAccounts, body, now, billSeq, categoryRows);
    if (result.status === 201) bills = result.bills;
    const stored = { status: result.status, body: result.body };
    if (key && result.status === 201) idem.set(`bill:${key}`, stored);
    return stored;
  };
  store.financePatchBill = async (id, body, now = Date.now()) => {
    const toggling = body && typeof body.paid === "boolean" && body.name == null && body.amountCents == null && body.dueDate == null;
    const result = toggling ? setBillPaid(bills, rows, manualAccounts, id, body.paid, now) : patchBill(bills, rows, manualAccounts, id, body, now, categoryRows);
    if (result.bills) bills = result.bills;
    if (result.rows) rows = result.rows;
    if (result.accounts) manualAccounts = result.accounts;
    return { status: result.status, body: result.body };
  };
  store.financeDeleteBill = async (id) => {
    const result = deleteBill(bills, id);
    if (result.status === 200) bills = result.bills;
    return { status: result.status, body: result.body };
  };
  store.financeLedgerTransactions = async (items, now = Date.now()) => {
    const result = saveLedgerTransactions(rows, routeGoneTransactions(items, goneAccounts), manualAccounts, categoryRows, now);
    if (!result.ok) return { status: 400, body: { fields: result.fields } };
    rows = result.rows;
    return { status: 200, body: result.counts };
  };
  store.financeLedgerBalances = async (items, now = Date.now()) => {
    const result = saveLedgerAccounts(manualAccounts, skipGoneBalances(items, goneAccounts), now);
    manualAccounts = result.accounts;
    return { status: 200, body: result.counts };
  };
  store.financeImportTransaction = async (body) => {
    const result = importLedgerTransaction(rows, body);
    rows = result.rows;
    return { status: 200, body: { linked: result.linked, id: result.transaction.id, sourceId: result.transaction.sourceId || null, billId: result.transaction.billId || null } };
  };
  store.financeGoals = async () => structuredClone(goals);
  store.financeCreateGoal = async (body, key = "") => {
    if (key && idem.has(`goal:${key}`)) return idem.get(`goal:${key}`);
    const result = createGoal(goals, body);
    if (result.status === 201) goals = result.goals;
    const stored = { status: result.status, body: result.body };
    if (key && result.status === 201) idem.set(`goal:${key}`, stored);
    return stored;
  };
  store.financePatchGoal = async (slug, body) => {
    const result = patchGoal(goals, slug, body);
    if (result.status === 200) goals = result.goals;
    return { status: result.status, body: result.body };
  };
  store.financeDeleteGoal = async (slug) => {
    const result = deleteGoal(goals, slug);
    if (result.status === 200) goals = result.goals;
    return { status: result.status, body: result.body };
  };
  store.financeTransactions = async (now = Date.now(), week = "", accountId = "", name = "", filters = null) => {
    if (accountId && !knownIds().has(accountId)) return { status: 400, body: { detail: "Choose an account.", field: "accountId" } };
    return transactionsForWeek(rows, now, week, accountId, categoryRows, name, filters);
  };
  store.financeBundle = async () => ({ transactions: rows, categories: categoryRows, manualAccounts, caps, budgetsSaved, goals });
  store.financeTransaction = async (id) => {
    const row = rows.find((item) => item.id === id);
    return row ? { status: 200, body: presentTransaction(row, categoryRows) } : { status: 404, body: { detail: "That transaction is not here." } };
  };
  store.financeCreateTransaction = async (body, now = Date.now(), key = "") => {
    if (key && idem.has(`create:${key}`)) return idem.get(`create:${key}`);
    seq += 1;
    const result = createTransaction(rows, body, now, seq, categoryRows, knownIds());
    if (result.status === 201) rows = result.rows;
    const stored = { status: result.status, body: result.body };
    if (key && result.status === 201) idem.set(`create:${key}`, stored);
    return stored;
  };
  store.financePatchTransaction = async (id, body, now = Date.now()) => {
    const result = patchTransaction(rows, id, body, now, categoryRows, knownIds());
    if (result.status === 200) rows = result.rows;
    return { status: result.status, body: result.body };
  };
  store.financeSimulateRefresh = async (now = Date.now()) => {
    rows = simulateLedgerRefresh(rows, now);
    const shell = rows.find((row) => row.id === "fin-shell");
    return { status: 200, body: shell ? presentTransaction(shell) : { ok: true } };
  };
  store.financeResetLedger = async (id) => {
    const result = resetLedger(rows, id);
    if (result.status === 200) rows = result.rows;
    return { status: result.status, body: result.body };
  };
  store.financeCaps = async () => ({ caps: { ...caps }, envelopeCents: ENVELOPE_CENTS });
  store.financeSaveCaps = async (body, key) => {
    if (key && idem.has(key)) return idem.get(key);
    const parsed = parseCaps(body && body.caps, caps, categoryRows);
    if (!parsed.ok) return { status: 400, body: { detail: parsed.detail, field: parsed.field } };
    caps = parsed.caps;
    const result = { status: 200, body: { caps: { ...caps }, envelopeCents: ENVELOPE_CENTS } };
    if (key) idem.set(key, result);
    return result;
  };
  return store;
}
