/**
 * Investments (VA-VD): one snapshot, owned by Archer. The hub only reads it; Archer replaces it whole through
 * POST /api/ingest/investments (parseInvestmentsPayload below). A store holds the snapshot under one key: Upstash
 * joehub:finance:investments, libSQL finance_blobs row `investments`, memory a fictional seed.
 *
 *   { asOf, positions: [{ accountId, accountName?, name, symbol?, valueCents, costCents?, asOf }],
 *     history: [{ date, valueCents, contributedCents }], dividends: [{ date, name, amountCents }],
 *     plan: { name, summary, targets: [{ label, targetPct, currentPct? }], updatedAt } | null }
 *
 * With nothing stored, production gets the empty snapshot. The fictional seed is for memory and preview only.
 */
import { detroitCalendarDate } from "./detroit-date.mjs";

const YMD = /^\d{4}-\d{2}-\d{2}$/;

/** Archer sends monthly data, so "Not live" means a figure is well past its month, not older than today. */
export const STALE_AFTER_DAYS = 7;
export const PLAN_STALE_AFTER_DAYS = 45;

/**
 * Stale only when the as-of is more than `maxDays` Detroit calendar days before today (7 for positions and the
 * snapshot, 45 for Archer's plan). A missing or unreadable as-of is stale. Performance history points are past
 * months by nature and are never judged by this.
 */
export function investmentStale(asOf, now = Date.now(), maxDays = STALE_AFTER_DAYS) {
  if (typeof asOf !== "string" || !asOf) return true;
  const day = YMD.test(asOf) ? asOf : Number.isFinite(Date.parse(asOf)) ? detroitCalendarDate(Date.parse(asOf)) : "";
  if (!day) return true;
  const age = (Date.parse(`${detroitCalendarDate(now)}T00:00:00Z`) - Date.parse(`${day}T00:00:00Z`)) / 86_400_000;
  return age > maxDays;
}

/** `at` is the clock the snapshot was judged against (the asOf pin in tests and previews), so the page measures the same way. */
export function emptyInvestments(now = Date.now()) {
  return { at: new Date(now).toISOString(), asOf: null, stale: true, positions: [], history: [], dividends: [], plan: null, empty: true };
}

const int = (value) => Number.isSafeInteger(value);
const text = (value, max) => (typeof value === "string" && value.trim() && value.trim().length <= max ? value.trim() : "");
const when = (value) => (typeof value === "string" && Number.isFinite(Date.parse(value)) ? value : "");
const ymd = (value) => (typeof value === "string" && YMD.test(value) && new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value ? value : "");

function readPosition(item, names, now) {
  if (!item || typeof item !== "object") return null;
  const accountId = text(item.accountId, 80);
  const name = text(item.name, 80);
  if (!accountId || !name || !int(item.valueCents) || item.valueCents < 0) return null;
  const asOf = when(item.asOf);
  const out = {
    accountId,
    accountName: text(item.accountName, 80) || names.get(accountId) || "Other account",
    name,
    valueCents: item.valueCents,
    asOf: asOf || null,
    stale: investmentStale(asOf, now),
  };
  const symbol = text(item.symbol, 12);
  if (symbol) out.symbol = symbol;
  if (int(item.costCents) && item.costCents >= 0) out.costCents = item.costCents;
  return out;
}

function readPlan(plan, now) {
  if (!plan || typeof plan !== "object") return null;
  const name = text(plan.name, 80);
  if (!name) return null;
  const targets = (Array.isArray(plan.targets) ? plan.targets : [])
    .map((target) => {
      const label = text(target && target.label, 60);
      if (!label || !Number.isFinite(target.targetPct) || target.targetPct < 0 || target.targetPct > 100) return null;
      const out = { label, targetPct: target.targetPct };
      if (Number.isFinite(target.currentPct) && target.currentPct >= 0 && target.currentPct <= 100) out.currentPct = target.currentPct;
      return out;
    })
    .filter(Boolean);
  const updatedAt = when(plan.updatedAt);
  return { name, summary: text(plan.summary, 600), targets, updatedAt: updatedAt || null, stale: investmentStale(updatedAt, now, PLAN_STALE_AFTER_DAYS) };
}

/**
 * The stored value, cleaned up: bad rows are dropped, never repaired. A history point may carry a null value or
 * contribution (a recorded gap); it is kept as a gap and never filled in.
 */
export function investmentsSnapshot(stored, accounts = [], now = Date.now(), { seed = false } = {}) {
  const raw = stored && typeof stored === "object" && !Array.isArray(stored) ? stored : seed ? seedInvestments() : null;
  if (!raw) return emptyInvestments(now);
  const names = new Map((Array.isArray(accounts) ? accounts : []).filter((a) => a && a.id).map((a) => [a.id, a.name]));
  const positions = (Array.isArray(raw.positions) ? raw.positions : []).map((item) => readPosition(item, names, now)).filter(Boolean);
  const seen = new Set();
  const history = (Array.isArray(raw.history) ? raw.history : [])
    .map((point) => {
      const date = point && ymd(point.date);
      if (!date || seen.has(date)) return null;
      seen.add(date);
      return { date, valueCents: int(point.valueCents) ? point.valueCents : null, contributedCents: int(point.contributedCents) ? point.contributedCents : null };
    })
    .filter(Boolean)
    .sort((a, b) => (a.date < b.date ? -1 : 1));
  const dividends = (Array.isArray(raw.dividends) ? raw.dividends : [])
    .map((item) => {
      const date = item && ymd(item.date);
      const name = item && text(item.name, 80);
      return date && name && int(item.amountCents) && item.amountCents > 0 ? { date, name, amountCents: item.amountCents } : null;
    })
    .filter(Boolean)
    .sort((a, b) => (a.date < b.date ? 1 : -1));
  const plan = readPlan(raw.plan, now);
  const asOf = when(raw.asOf) || null;
  const empty = !positions.length && !history.length && !dividends.length && !plan;
  return { at: new Date(now).toISOString(), asOf, stale: investmentStale(asOf, now), positions, history, dividends, plan, empty };
}

const PAYLOAD_KEYS = ["asOf", "positions", "history", "dividends", "plan"];
const POSITION_KEYS = ["accountId", "accountName", "name", "symbol", "valueCents", "costCents", "asOf"];
const HISTORY_KEYS = ["date", "valueCents", "contributedCents"];
const DIVIDEND_KEYS = ["date", "name", "amountCents"];
const PLAN_KEYS = ["name", "summary", "targets", "updatedAt"];
const TARGET_KEYS = ["label", "targetPct", "currentPct"];
const STAMP = /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2}))?$/;
const isObject = (value) => value && typeof value === "object" && !Array.isArray(value);
const cleanText = (value, max) => typeof value === "string" && value.trim().length > 0 && value.trim().length <= max;
const cleanStamp = (value) => typeof value === "string" && STAMP.test(value) && Number.isFinite(Date.parse(value));
const pct = (value) => typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 100;

/**
 * Archer's write: check a whole snapshot against exactly the shape the page reads. Returns { ok: true, snapshot }
 * or { ok: false, fields } where each field names the first problem path (positions[2].valueCents). Money is
 * integer cents. Unknown keys are rejected, nothing is repaired, and the caller replaces the stored value whole.
 */
export function parseInvestmentsPayload(body) {
  if (!isObject(body)) return { ok: false, fields: ["body"] };
  const fields = [];
  const bad = (path) => fields.push(path);
  const extra = (item, keys, path) => {
    for (const key of Object.keys(item)) if (!keys.includes(key)) bad(path ? `${path}.${key}` : key);
  };
  extra(body, PAYLOAD_KEYS, "");
  if (!cleanStamp(body.asOf)) bad("asOf");
  const list = (key, max, each) => {
    const items = body[key];
    if (!Array.isArray(items) || items.length > max) return bad(key);
    items.forEach((item, index) => {
      const path = `${key}[${index}]`;
      if (!isObject(item)) return bad(path);
      each(item, path);
    });
  };
  list("positions", 200, (item, path) => {
    extra(item, POSITION_KEYS, path);
    if (!cleanText(item.accountId, 80)) bad(`${path}.accountId`);
    if (!cleanText(item.name, 80)) bad(`${path}.name`);
    if (item.accountName !== undefined && !cleanText(item.accountName, 80)) bad(`${path}.accountName`);
    if (item.symbol !== undefined && !cleanText(item.symbol, 12)) bad(`${path}.symbol`);
    if (!int(item.valueCents) || item.valueCents < 0) bad(`${path}.valueCents`);
    if (item.costCents !== undefined && (!int(item.costCents) || item.costCents < 0)) bad(`${path}.costCents`);
    if (!cleanStamp(item.asOf)) bad(`${path}.asOf`);
  });
  const dates = new Set();
  list("history", 600, (item, path) => {
    extra(item, HISTORY_KEYS, path);
    if (!ymd(item.date) || dates.has(item.date)) bad(`${path}.date`);
    dates.add(item.date);
    for (const key of ["valueCents", "contributedCents"]) {
      if (item[key] !== null && !(int(item[key]) && item[key] >= 0)) bad(`${path}.${key}`);
    }
  });
  list("dividends", 1000, (item, path) => {
    extra(item, DIVIDEND_KEYS, path);
    if (!ymd(item.date)) bad(`${path}.date`);
    if (!cleanText(item.name, 80)) bad(`${path}.name`);
    if (!int(item.amountCents) || item.amountCents <= 0) bad(`${path}.amountCents`);
  });
  if (body.plan !== null) {
    const plan = body.plan;
    if (!isObject(plan)) bad("plan");
    else {
      extra(plan, PLAN_KEYS, "plan");
      if (!cleanText(plan.name, 80)) bad("plan.name");
      if (plan.summary !== undefined && (typeof plan.summary !== "string" || plan.summary.length > 600)) bad("plan.summary");
      if (!cleanStamp(plan.updatedAt)) bad("plan.updatedAt");
      if (!Array.isArray(plan.targets) || plan.targets.length > 20) bad("plan.targets");
      else {
        plan.targets.forEach((target, index) => {
          const path = `plan.targets[${index}]`;
          if (!isObject(target)) return bad(path);
          extra(target, TARGET_KEYS, path);
          if (!cleanText(target.label, 60)) bad(`${path}.label`);
          if (!pct(target.targetPct)) bad(`${path}.targetPct`);
          if (target.currentPct !== undefined && !pct(target.currentPct)) bad(`${path}.currentPct`);
        });
      }
    }
  }
  if (fields.length) return { ok: false, fields: [...new Set(fields)].slice(0, 20) };
  const trim = (item, keys) => Object.fromEntries(keys.filter((key) => item[key] !== undefined).map((key) => [key, typeof item[key] === "string" ? item[key].trim() : item[key]]));
  return {
    ok: true,
    snapshot: {
      asOf: body.asOf,
      positions: body.positions.map((item) => trim(item, POSITION_KEYS)),
      history: body.history.map((item) => trim(item, HISTORY_KEYS)),
      dividends: body.dividends.map((item) => trim(item, DIVIDEND_KEYS)),
      plan: body.plan && { ...trim(body.plan, PLAN_KEYS), targets: body.plan.targets.map((item) => trim(item, TARGET_KEYS)) },
    },
  };
}

/** Parts of 1000 (tenths of a percent) that add to exactly 1000, by largest remainder. All zeros when the total is zero. */
export function allocateTenths(values) {
  const total = values.reduce((sum, value) => sum + value, 0);
  if (!(total > 0)) return values.map(() => 0);
  const exact = values.map((value) => (value * 1000) / total);
  const floors = exact.map(Math.floor);
  let left = 1000 - floors.reduce((sum, value) => sum + value, 0);
  const order = exact.map((value, index) => ({ index, rest: value - Math.floor(value) })).sort((a, b) => b.rest - a.rest || a.index - b.index);
  for (const { index } of order) {
    if (left <= 0) break;
    floors[index] += 1;
    left -= 1;
  }
  return floors;
}

/** VA: holdings by account with each share of the whole. Accounts keep first-seen order. Account shares are the sum of their rows, so everything adds to 100. */
export function holdingsByAccount(positions) {
  const tenths = allocateTenths(positions.map((position) => position.valueCents));
  const groups = new Map();
  positions.forEach((position, index) => {
    const group = groups.get(position.accountId) || { accountId: position.accountId, name: position.accountName, valueCents: 0, tenths: 0, stale: false, positions: [] };
    group.valueCents += position.valueCents;
    group.tenths += tenths[index];
    group.stale = group.stale || position.stale;
    group.positions.push({ ...position, tenths: tenths[index] });
    groups.set(position.accountId, group);
  });
  return { totalCents: positions.reduce((sum, position) => sum + position.valueCents, 0), groups: [...groups.values()] };
}

const DAY = 86_400_000;
const dayNumber = (date) => Date.parse(`${date}T00:00:00Z`) / DAY;

/**
 * VB: the line, split into runs. A run breaks at a recorded gap (no value) and wherever the time between two
 * points is much longer than usual (over 1.5 times the median spacing, and over 4 days). Nothing is interpolated.
 */
export function performanceRuns(history) {
  const days = history.map((point) => dayNumber(point.date));
  const spans = days.slice(1).map((day, index) => day - days[index]).sort((a, b) => a - b);
  const median = spans.length ? spans[Math.floor(spans.length / 2)] : 0;
  const limit = Math.max(median * 1.5, 4);
  const runs = [];
  let run = [];
  let previous = null;
  for (const point of history) {
    if (point.valueCents == null) {
      if (run.length) runs.push(run);
      run = [];
      previous = null;
      continue;
    }
    if (previous && dayNumber(point.date) - dayNumber(previous.date) > limit) {
      runs.push(run);
      run = [];
    }
    run.push(point);
    previous = point;
  }
  if (run.length) runs.push(run);
  const recorded = history.filter((point) => point.valueCents != null).length;
  return { runs, recorded, gaps: history.length - recorded + Math.max(0, runs.length - 1) };
}

/** VB: contributions against gains at the latest point that has both, and the change since the first such point. */
export function contributionsVsGains(history) {
  const full = history.filter((point) => point.valueCents != null && point.contributedCents != null);
  if (!full.length) return null;
  const last = full[full.length - 1];
  const first = full[0];
  const gains = last.valueCents - last.contributedCents;
  return {
    date: last.date,
    valueCents: last.valueCents,
    contributedCents: last.contributedCents,
    gainsCents: gains,
    since: full.length > 1 ? { date: first.date, contributedCents: last.contributedCents - first.contributedCents, gainsCents: gains - (first.valueCents - first.contributedCents) } : null,
  };
}

function addMonths(date, months) {
  const [year, month, day] = date.split("-").map(Number);
  const index = year * 12 + (month - 1) + months;
  const y = Math.floor(index / 12);
  const m = (index % 12) + 1;
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return `${y}-${String(m).padStart(2, "0")}-${String(Math.min(day, last)).padStart(2, "0")}`;
}

/** VC: payments from the 12 months up to and including today's Detroit date, newest first, with month subtotals. */
export function dividendsLast12(dividends, now = Date.now()) {
  const today = detroitCalendarDate(now);
  const start = addMonths(today, -12);
  const rows = dividends.filter((item) => item.date > start && item.date <= today).sort((a, b) => (a.date < b.date ? 1 : -1));
  const months = [];
  for (const row of rows) {
    const key = row.date.slice(0, 7);
    let month = months.find((item) => item.key === key);
    if (!month) months.push((month = { key, totalCents: 0, rows: [] }));
    month.totalCents += row.amountCents;
    month.rows.push(row);
  }
  return { from: start, to: today, totalCents: rows.reduce((sum, row) => sum + row.amountCents, 0), months };
}

/** VD: each target beside the current share. A missing current share stays missing. */
export function planProgress(plan) {
  if (!plan) return [];
  return plan.targets.map((target) => ({
    ...target,
    diffPct: target.currentPct == null ? null : Math.round((target.currentPct - target.targetPct) * 10) / 10,
  }));
}

/** Fictional preview data, all November 2026 like the other fixtures. Never returned in production. */
export function seedInvestments() {
  const at = "2026-11-20T09:00:00-05:00";
  const pos = (accountId, accountName, name, symbol, valueCents, costCents, asOf = at) => ({ accountId, accountName, name, ...(symbol ? { symbol } : {}), valueCents, costCents, asOf });
  const hist = (date, valueCents, contributedCents) => ({ date, valueCents, contributedCents });
  return {
    asOf: at,
    positions: [
      pos("acct-retirement", "Retirement account (example)", "Total Market Index (example)", "", 1_820_000, 1_500_000),
      pos("acct-retirement", "Retirement account (example)", "International Index (example)", "", 640_000, 600_000),
      pos("acct-retirement", "Retirement account (example)", "Bond Index (example)", "", 380_000, 390_000),
      pos("acct-brokerage", "Brokerage", "Example Growth Fund", "XGRO", 520_000, 400_000),
      pos("acct-brokerage", "Brokerage", "Example Dividend ETF", "XDIV", 310_000, 280_000, "2026-11-05T09:00:00-05:00"),
    ],
    // June is missing on purpose: the line breaks there.
    history: [
      hist("2026-01-31", 2_820_000, 2_700_000),
      hist("2026-02-28", 2_850_000, 2_780_000),
      hist("2026-03-31", 2_800_000, 2_860_000),
      hist("2026-04-30", 2_990_000, 2_940_000),
      hist("2026-05-31", 3_100_000, 3_020_000),
      hist("2026-07-31", 3_260_000, 3_180_000),
      hist("2026-08-31", 3_400_000, 3_260_000),
      hist("2026-09-30", 3_330_000, 3_340_000),
      hist("2026-10-31", 3_560_000, 3_420_000),
      hist("2026-11-20", 3_670_000, 3_500_000),
    ],
    dividends: [
      { date: "2025-09-18", name: "Example Dividend ETF", amountCents: 3_900 },
      { date: "2025-12-18", name: "Example Dividend ETF", amountCents: 4_050 },
      { date: "2026-03-19", name: "Example Dividend ETF", amountCents: 4_210 },
      { date: "2026-03-27", name: "Bond Index (example)", amountCents: 6_480 },
      { date: "2026-06-18", name: "Example Dividend ETF", amountCents: 4_330 },
      { date: "2026-06-26", name: "Bond Index (example)", amountCents: 6_520 },
      { date: "2026-09-17", name: "Example Dividend ETF", amountCents: 4_400 },
      { date: "2026-09-25", name: "Bond Index (example)", amountCents: 6_610 },
    ],
    plan: {
      name: "Steady growth plan (example)",
      summary: "Keep most of the money in broad index funds, add to bonds slowly, and rebalance only when a share drifts more than 5 points.",
      targets: [
        { label: "US stocks", targetPct: 60, currentPct: 63.8 },
        { label: "International stocks", targetPct: 20, currentPct: 17.4 },
        { label: "Bonds", targetPct: 10, currentPct: 10.4 },
        { label: "Dividend income", targetPct: 10, currentPct: 8.4 },
      ],
      updatedAt: at,
    },
  };
}
