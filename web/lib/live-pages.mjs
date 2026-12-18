/**
 * Production shows only the live primary tabs (Tasks, Grocery, Finance, Jobs, Journal) and the live Finance tabs.
 * Preview and local dev keep the full nav. Flip a Finance subtab on by setting live: true.
 * The Debts page is retired (SA): debts live on Accounts. The old path stays gated in production.
 * Settings is the one production page outside those tabs: Appearance, About, and the read-only Data viewer (DV).
 */

export const DEV_PRIMARY = [
  { href: "/", label: "Home", icon: "home" },
  { href: "/finance", label: "Finance", icon: "finance" },
  { href: "/jobs", label: "Jobs", icon: "jobs" },
  { href: "/journal", label: "Journal", icon: "journal" },
  { href: "/more", label: "More", icon: "more" },
];

export const TASKS_PATH = "/tasks";

export const LIVE_PRIMARY = [
  { href: TASKS_PATH, label: "Tasks", icon: "check" },
  { href: "/grocery", label: "Grocery", icon: "groceries" },
  { href: "/finance", label: "Finance", icon: "finance" },
  { href: "/jobs", label: "Jobs", icon: "jobs" },
  { href: "/journal", label: "Journal", icon: "journal" },
];

/**
 * FV: Finance is one row of four names, and the names are the page title. Until Plan, Activity and Wealth are
 * rebuilt they open today's screens: Plan is Spending (with Bills beside it), Activity is Transactions, Wealth is
 * Accounts (with Goals beside it). `also` lists the other paths a tab stays selected on; `sub` is the quiet row of
 * links under the tabs on those screens, so Bills and Goals stay one tap away.
 */
export const FINANCE_TABS = [
  { href: "/finance", label: "Now", live: true, shipped: true, also: [] },
  {
    href: "/finance/spending",
    label: "Plan",
    live: true,
    shipped: true,
    also: ["/finance/categories", "/finance/caps", "/finance/bills"],
    sub: [
      { href: "/finance/spending", label: "Spending", also: ["/finance/categories", "/finance/caps"] },
      { href: "/finance/bills", label: "Bills", also: [] },
    ],
  },
  { href: "/finance/transactions", label: "Activity", live: true, shipped: true, also: [] },
  {
    href: "/finance/accounts",
    label: "Wealth",
    live: true,
    shipped: true,
    also: ["/finance/goals", "/finance/investments"],
    sub: [
      { href: "/finance/accounts", label: "Accounts", also: [] },
      { href: "/finance/goals", label: "Goals", also: [] },
    ],
  },
];

const LIVE_PREFIXES = ["/tasks", "/grocery", "/finance", "/jobs", "/journal"];
const LIVE_EXACT = new Set(["/more/settings", "/more/settings/data"]);
const GATED_FINANCE = ["/finance/debts"];

export function productionNav(env = process.env) {
  return env.VERCEL_ENV === "production" || env.NEXT_PUBLIC_VERCEL_ENV === "production";
}

export function primaryTabs(env = process.env) {
  return productionNav(env) ? LIVE_PRIMARY : DEV_PRIMARY;
}

export function financeTabs(env = process.env) {
  return financeTabsFor(productionNav(env));
}

export function financeTabsFor(production) {
  return FINANCE_TABS.filter((tab) => (production ? tab.live : tab.shipped));
}

/** Production Overview keeps the net-worth number unless the series is real history. */
export function showNetWorthChart(production, hasHistory) {
  return !production || hasHistory === true;
}

/** Production shows the month plan only after Joe saves the category budgets. */
export function showMonthBudget(production, month) {
  if (month == null || month.planCents == null || month.percent == null) return false;
  if (production && month.saved !== true) return false;
  return true;
}

function under(pathname, prefix) {
  return pathname === prefix || pathname.startsWith(`${prefix}/`);
}

export function isGatedPath(pathname) {
  if (pathname === "/api" || pathname.startsWith("/api/")) return false;
  if (GATED_FINANCE.some((prefix) => under(pathname, prefix))) return true;
  if (LIVE_EXACT.has(pathname)) return false;
  return !LIVE_PREFIXES.some((prefix) => under(pathname, prefix));
}
