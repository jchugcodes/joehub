/**
 * TD: one tab bar everywhere, production included: Today, Finance, Add, Jobs, Journal. Add is not a page: it is the
 * mark with a plus in the middle of the bar, and it opens the Add sheet (components/AddSheet.tsx). Tasks, Grocery
 * and Settings (More) are one tap in from Today and keep Today selected (`also`).
 * Production shows only the live pages and the live Finance tabs. Today (/) is live; /more and its preview pages
 * stay gated, except Settings: Appearance, About, and the read-only Data viewer (DV).
 * The Debts page is retired (SA): debts live on Accounts. The old path stays gated in production.
 */

export const HOME_PATH = "/";
export const ADD_TAB = "add";

export const PRIMARY = [
  { href: HOME_PATH, label: "Today", icon: "home", also: ["/tasks", "/grocery", "/more"] },
  { href: "/finance", label: "Finance", icon: "finance", also: [] },
  { href: ADD_TAB, label: "Add", icon: "plus", also: [] },
  { href: "/jobs", label: "Jobs", icon: "jobs", also: [] },
  { href: "/journal", label: "Journal", icon: "journal", also: [] },
];

/**
 * FV: Finance is one row of four names, and the names are the page title. `also` lists the other paths a tab stays
 * selected on; `sub` is the quiet row of links under the tabs on those screens.
 * FW: Plan is its own screen (/finance/plan). Spending (buckets, caps and history) and Bills (adding and editing
 * bills) stay one tap in from Plan, and keep Plan selected.
 * FY: Wealth is its own screen (/finance/wealth). Accounts (Have and Owe) and Goals sit one tap in from it, and keep
 * Wealth selected.
 */
export const FINANCE_TABS = [
  { href: "/finance", label: "Now", live: true, shipped: true, also: [] },
  {
    href: "/finance/plan",
    label: "Plan",
    live: true,
    shipped: true,
    also: ["/finance/spending", "/finance/categories", "/finance/caps", "/finance/bills"],
  },
  { href: "/finance/transactions", label: "Activity", live: true, shipped: true, also: [] },
  {
    href: "/finance/wealth",
    label: "Wealth",
    live: true,
    shipped: true,
    also: ["/finance/accounts", "/finance/goals", "/finance/investments"],
  },
];

const LIVE_PREFIXES = ["/tasks", "/grocery", "/finance", "/jobs", "/journal"];
const LIVE_EXACT = new Set([HOME_PATH, "/more/settings", "/more/settings/data"]);
const GATED_FINANCE = ["/finance/debts"];

export function productionNav(env = process.env) {
  return env.VERCEL_ENV === "production" || env.NEXT_PUBLIC_VERCEL_ENV === "production";
}

/** Production and preview share one bar (TD); `env` stays so callers need not change. */
export function primaryTabs(env = process.env) {
  void env;
  return PRIMARY;
}

function under(pathname, prefix) {
  return pathname === prefix || pathname.startsWith(`${prefix}/`);
}

/** The primary tab a page keeps selected: its own, or Today for Tasks, Grocery and More/Settings. Add never is. */
export function primaryTabFor(pathname) {
  const path = String(pathname || "");
  for (const tab of PRIMARY) {
    if (tab.href === ADD_TAB) continue;
    if (tab.href === HOME_PATH ? path === HOME_PATH : under(path, tab.href)) return tab.href;
    if (tab.also.some((prefix) => under(path, prefix))) return tab.href;
  }
  return "";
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

export function isGatedPath(pathname) {
  if (pathname === "/api" || pathname.startsWith("/api/")) return false;
  if (GATED_FINANCE.some((prefix) => under(pathname, prefix))) return true;
  if (LIVE_EXACT.has(pathname)) return false;
  return !LIVE_PREFIXES.some((prefix) => under(pathname, prefix));
}
