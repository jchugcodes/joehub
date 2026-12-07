/**
 * SB payoff plans. Pure: it reads debts that are already loaded and writes nothing.
 *
 * A debt is { id, name, type, balanceCents, rateBps, minimumCents }, the figures Accounts shows for a loan, card or
 * owed item. Missing figures are never guessed: a debt without a rate or a minimum goes to `unknown` with the reason.
 * The one exception is an owed item (a payment or a person) with no rate but a minimum, which counts at 0%.
 *
 * Monthly simulation, integer cents:
 * 1. interest = balance x APR / 12, rounded to the cent, added to the balance;
 * 2. each debt gets its minimum (never more than it owes);
 * 3. the pool left (extra, plus the minimums of debts already paid off) goes to one debt at a time:
 *    avalanche = highest APR first, snowball = smallest balance first. Minimums only passes no extra and no rollover.
 * Month 1 is the month after the start month. Past MAX_MONTHS the plan is "never".
 */

export const MAX_MONTHS = 600;
export const STRATEGIES = ["minimums", "avalanche", "snowball"];
export const STRATEGY_LABEL = { minimums: "Minimums only", avalanche: "Avalanche", snowball: "Snowball" };
export const NEVER = "Never at this payment";

export const ASSUMPTIONS = [
  "Rates stay fixed at the APR entered.",
  "Minimum payments stay fixed at the amount entered.",
  "No new charges or borrowing.",
  "Interest is APR ÷ 12, added to the balance each month.",
  "Month 1 is next month. Every payment is made in full and on time.",
  "A paid-off debt's minimum rolls into the next debt (avalanche and snowball).",
  "Owed items with no rate count at 0% when they have a minimum.",
  "Plans stop at 600 months and then read Never.",
];

const isCents = (value) => Number.isInteger(value) && value > 0;

/** Split debts into the ones the simulation can run and the ones it cannot, each unknown with its reason. */
export function splitDebts(debts) {
  const included = [];
  const unknown = [];
  for (const debt of Array.isArray(debts) ? debts : []) {
    if (!debt || !isCents(debt.balanceCents)) continue;
    const hasRate = Number.isInteger(debt.rateBps) && debt.rateBps >= 0;
    const hasMin = isCents(debt.minimumCents);
    const owedFree = debt.type === "owed" && !hasRate && hasMin;
    if ((hasRate || owedFree) && hasMin) {
      included.push({ id: debt.id, name: debt.name, balanceCents: debt.balanceCents, rateBps: hasRate ? debt.rateBps : 0, minimumCents: debt.minimumCents, zeroRate: owedFree });
    } else {
      const reason = !hasRate && !hasMin ? "No rate or minimum payment" : !hasRate ? "No rate" : "No minimum payment";
      unknown.push({ id: debt.id, name: debt.name, balanceCents: debt.balanceCents, reason });
    }
  }
  return { included, unknown };
}

function simulate(debts, strategy, extraCents) {
  const rows = debts.map((debt) => ({ ...debt, left: debt.balanceCents, month: null, interest: 0 }));
  const rollover = strategy !== "minimums";
  const budget = rows.reduce((sum, row) => sum + row.minimumCents, 0) + (rollover ? extraCents : 0);
  const byAvalanche = (a, b) => b.rateBps - a.rateBps || a.left - b.left || a.id.localeCompare(b.id);
  const bySnowball = (a, b) => a.left - b.left || b.rateBps - a.rateBps || a.id.localeCompare(b.id);
  const order = strategy === "avalanche" ? byAvalanche : bySnowball;
  let totalInterest = 0;
  let month = 0;
  while (month < MAX_MONTHS && rows.some((row) => row.left > 0)) {
    month += 1;
    let paid = 0;
    for (const row of rows) {
      if (row.left <= 0) continue;
      const interest = Math.round((row.left * row.rateBps) / 120_000);
      row.left += interest;
      row.interest += interest;
      totalInterest += interest;
      const pay = Math.min(row.minimumCents, row.left);
      row.left -= pay;
      paid += pay;
      if (row.left <= 0) row.month = month;
    }
    if (rollover) {
      // Whatever the minimums did not use (paid-off debts, a minimum above the balance, the extra) goes to the next debt in order.
      let pool = budget - paid;
      for (const row of rows.filter((item) => item.left > 0).sort(order)) {
        if (pool <= 0) break;
        const pay = Math.min(pool, row.left);
        row.left -= pay;
        pool -= pay;
        if (row.left <= 0 && row.month == null) row.month = month;
      }
    }
  }
  const never = rows.some((row) => row.left > 0);
  return {
    strategy,
    label: STRATEGY_LABEL[strategy],
    never,
    months: never ? null : month,
    totalInterestCents: never ? null : totalInterest,
    payoffs: rows
      .map((row) => ({ id: row.id, name: row.name, month: row.left > 0 ? null : row.month, never: row.left > 0 }))
      .sort((a, b) => (a.month ?? Infinity) - (b.month ?? Infinity) || a.name.localeCompare(b.name)),
  };
}

/** The month a plan ends: the start month ("YYYY-MM") plus `months`. */
export function addMonths(startYm, months) {
  const [year, month] = startYm.split("-").map(Number);
  const index = year * 12 + (month - 1) + months;
  return `${Math.floor(index / 12)}-${String((index % 12) + 1).padStart(2, "0")}`;
}

/**
 * Compare payoff plans. `strategy` picks one plan; leave it out for all three. `today` ("YYYY-MM-DD") dates each
 * plan's debt-free month; without it only month counts are returned.
 * @param {any[]} debts
 * @param {{ extraCents?: number, strategy?: string, today?: string }} [options]
 */
export function payoffPlans(debts, { extraCents = 0, strategy, today } = {}) {
  const extra = Number.isInteger(extraCents) && extraCents > 0 ? extraCents : 0;
  const { included, unknown } = splitDebts(debts);
  const start = typeof today === "string" && /^\d{4}-\d{2}/.test(today) ? today.slice(0, 7) : null;
  const picked = STRATEGIES.includes(strategy) ? [strategy] : STRATEGIES;
  const plans = included.length
    ? picked.map((name) => {
        const plan = simulate(included, name, extra);
        return { ...plan, debtFree: start && plan.months != null ? addMonths(start, plan.months) : null };
      })
    : [];
  return {
    extraCents: extra,
    empty: included.length === 0 && unknown.length === 0,
    debts: included.map(({ id, name, balanceCents, rateBps, minimumCents, zeroRate }) => ({ id, name, balanceCents, rateBps, minimumCents, zeroRate })),
    plans,
    unknown,
    assumptions: ASSUMPTIONS,
  };
}
