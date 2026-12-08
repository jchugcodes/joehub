/** Upcoming bills. Money is integer cents. Weeks are Monday–Sunday in America/Detroit. */

const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const GROUPS = ["Overdue", "This week", "Later"];
const RECURRENCES = new Set(["monthly", "weekly", "biweekly", "yearly"]);
const LIABILITY = new Set(["credit card", "loan", "installment", "student", "owed"]);
const STOPWORDS = new Set(["example", "the", "pos", "debit", "card", "payment", "purchase", "ach", "visa", "mastercard"]);
const PLANS = new Set(["renew", "cancel"]);
const PLAN_NOTE_MAX = 140;
const BILL_ID = /^bill-[A-Za-z0-9._:-]{1,70}$/;
const CHECKING = "acct-checking";
const SNAPSHOT_AT = Date.parse("2026-11-11T11:42:00.000Z");

export const CATEGORY_NAMES = {
  "dining-out": "Dining Out",
  groceries: "Groceries",
  transport: "Transport",
  subscriptions: "Subscriptions",
  shopping: "Shopping",
  utilities: "Utilities",
  "health-fitness": "Health & Fitness",
  fun: "Fun",
  school: "School",
  other: "Other",
};

function dated(value) {
  return typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value);
}

function isUpcoming(bill) {
  return Boolean(bill) && bill.status !== "planned" && dated(bill.dueDate);
}

/** List and detail amounts. A missing amount is an em dash, not $0.00. */
export function billMoney(cents) {
  if (cents == null || !Number.isFinite(cents)) return "—";
  const abs = Math.abs(cents);
  const sign = cents < 0 ? "−" : "";
  const whole = Math.floor(abs / 100);
  const frac = String(Math.round(abs % 100)).padStart(2, "0");
  return `${sign}$${whole.toLocaleString("en-US")}.${frac}`;
}

function billRecord(fields) {
  return {
    paid: false,
    paidOn: null,
    createdAt: SNAPSHOT_AT,
    updatedAt: SNAPSHOT_AT,
    ...fields,
  };
}

/** Synthetic upcoming bills. Streaming Club is the existing Nov 9 finance payment. */
export const SEED_BILLS = [
  billRecord({ id: "bill-water", name: "City Water (example)", amountCents: 4820, dueDate: "2026-11-09", recurrence: "monthly", category: "utilities", accountId: CHECKING, sort: 1 }),
  billRecord({ id: "bill-stream", name: "Streaming Club (example)", amountCents: 4675, dueDate: "2026-11-12", recurrence: "monthly", category: "subscriptions", accountId: CHECKING, paid: true, paidOn: "2026-11-09", sort: 2 }),
  billRecord({ id: "bill-phone", name: "Phone (example)", amountCents: 5500, dueDate: "2026-11-13", recurrence: "monthly", category: "subscriptions", accountId: CHECKING, sort: 3 }),
  billRecord({ id: "bill-lawn", name: "Lawn service (example)", amountCents: 4000, dueDate: "2026-11-13", recurrence: "weekly", category: null, accountId: CHECKING, sort: 4 }),
  billRecord({ id: "bill-internet", name: "Internet (example)", amountCents: 7999, dueDate: "2026-11-20", recurrence: "monthly", category: "utilities", accountId: CHECKING, sort: 5 }),
  billRecord({ id: "bill-rent", name: "Rent (example)", amountCents: 185000, dueDate: "2026-12-01", recurrence: "monthly", category: null, accountId: CHECKING, sort: 6 }),
  billRecord({ id: "bill-annual", name: "Annual membership (example)", amountCents: 9900, dueDate: "2027-01-15", recurrence: "yearly", category: "subscriptions", accountId: CHECKING, sort: 7 }),
];

export function detroitYmd(ms) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/Detroit", year: "numeric", month: "2-digit", day: "2-digit" }).format(ms);
}

function weekdayIndex(ymd) {
  const [year, month, day] = ymd.split("-").map(Number);
  let ms = Date.UTC(year, month - 1, day, 17, 0, 0);
  if (detroitYmd(ms) !== ymd) ms += detroitYmd(ms) < ymd ? 86_400_000 : -86_400_000;
  const name = new Intl.DateTimeFormat("en-US", { timeZone: "America/Detroit", weekday: "short" }).format(ms);
  return WEEKDAYS.indexOf(name);
}

export function addDays(ymd, count) {
  const [year, month, day] = ymd.split("-").map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  date.setUTCDate(date.getUTCDate() + count);
  return date.toISOString().slice(0, 10);
}

export function weekStart(ymd) {
  return addDays(ymd, -weekdayIndex(ymd));
}

function weekEnd(ymd) {
  if (!dated(ymd)) return ymd;
  return addDays(weekStart(ymd), 6);
}

function dayNumber(ymd) {
  const [year, month, day] = ymd.split("-").map(Number);
  return Math.round(Date.UTC(year, month - 1, day) / 86_400_000);
}

export function dayDistance(left, right) {
  return Math.abs(dayNumber(left) - dayNumber(right));
}

function addMonths(ymd, count) {
  const [year, month, day] = ymd.split("-").map(Number);
  const cursor = new Date(Date.UTC(year, month - 1 + count, 1));
  const dim = new Date(Date.UTC(cursor.getUTCFullYear(), cursor.getUTCMonth() + 1, 0)).getUTCDate();
  return new Date(Date.UTC(cursor.getUTCFullYear(), cursor.getUTCMonth(), Math.min(day, dim))).toISOString().slice(0, 10);
}

export function nextDue(ymd, recurrence) {
  if (!dated(ymd)) return null;
  if (recurrence === "weekly") return addDays(ymd, 7);
  if (recurrence === "biweekly") return addDays(ymd, 14);
  if (recurrence === "yearly") return addMonths(ymd, 12);
  return addMonths(ymd, 1);
}

/**
 * A paid bill stays on its due date through that due-week, then the next occurrence becomes the row.
 * An installment whose last payment is made (endsAfter 0) does not roll: it stays put, paid, as Done.
 */
export function rollBill(bill, today) {
  if (!isUpcoming(bill)) return bill;
  let next = { ...bill };
  let guard = 0;
  while (next.paid && next.endsAfter !== 0 && weekEnd(next.dueDate) < today && guard < 240) {
    const { owedApplied: _applied, ...rest } = next;
    next = { ...rest, dueDate: nextDue(next.dueDate, next.recurrence), paid: false, paidOn: null };
    guard += 1;
  }
  return next;
}

export function projectBills(bills, now = Date.now()) {
  const today = detroitYmd(now);
  let changed = false;
  const next = bills.map((bill) => {
    if (!isUpcoming(bill)) return bill;
    const rolled = rollBill(bill, today);
    if (rolled.dueDate !== bill.dueDate || rolled.paid !== bill.paid || rolled.paidOn !== bill.paidOn) changed = true;
    return rolled;
  });
  return { bills: next, changed, today };
}

export function billGroup(bill, today) {
  if (!isUpcoming(bill) || !dated(today)) return "Later";
  const start = weekStart(today);
  const end = weekEnd(today);
  if (!bill.paid && bill.dueDate < today) return "Overdue";
  if (bill.dueDate >= start && bill.dueDate <= end && (bill.dueDate >= today || bill.paid)) return "This week";
  return "Later";
}

function formatDue(ymd, today) {
  if (!dated(ymd) || !dated(today)) return "";
  const [, month, day] = ymd.split("-").map(Number);
  const label = `${MONTHS[month - 1]} ${day}`;
  return ymd.slice(0, 4) === today.slice(0, 4) ? label : `${label}, ${ymd.slice(0, 4)}`;
}

function formatWeekday(ymd) {
  const [, month, day] = ymd.split("-").map(Number);
  const [year] = ymd.split("-").map(Number);
  const ms = Date.UTC(year, month - 1, Number(day), 17, 0, 0);
  const weekday = new Intl.DateTimeFormat("en-US", { timeZone: "America/Detroit", weekday: "short" }).format(ms);
  return `${weekday} ${MONTHS[month - 1]} ${day}`;
}

function recurrenceLabel(recurrence) {
  if (recurrence === "weekly") return "Weekly";
  if (recurrence === "yearly") return "Yearly";
  if (recurrence === "biweekly") return "Every 2 weeks";
  return "Monthly";
}

function dueLabel(bill, today) {
  if (!isUpcoming(bill)) return "";
  const base = `Due ${formatDue(bill.dueDate, today)} · ${recurrenceLabel(bill.recurrence)}`;
  if (billGroup(bill, today) !== "Overdue") return base;
  const days = dayNumber(today) - dayNumber(bill.dueDate);
  return `${base} · ${days === 1 ? "1 day overdue" : `${days} days overdue`}`;
}

export function paidFromAccounts(accounts) {
  return accounts
    .filter((account) => !account.hiddenFromNetWorth && !account.closed && !LIABILITY.has(account.type))
    .map((account) => ({ id: account.id, name: account.name }));
}

/** Owed debts a bill may pay off: manual accounts of type owed that are still open. */
function owedOptions(accounts) {
  return accounts.filter((account) => account.type === "owed" && !account.closed).map((account) => ({ id: account.id, name: account.name }));
}

function presentBill(bill, rows, accounts, today) {
  const account = accounts.find((item) => item.id === bill.accountId);
  const payments = rows
    .filter((row) => row.source === "bill" && row.billId === bill.id)
    .map((row) => ({
      id: row.id,
      date: row.date,
      amountCents: row.amountCents,
      accountId: row.accountId || null,
      accountName: accounts.find((item) => item.id === row.accountId)?.name || account?.name || "",
      label: formatWeekday(row.date),
    }))
    .sort((left, right) => right.date.localeCompare(left.date) || String(right.id).localeCompare(String(left.id)));
  const group = billGroup(bill, today);
  const upcoming = isUpcoming(bill);
  return {
    id: bill.id,
    name: bill.name,
    amountCents: bill.amountCents == null ? null : bill.amountCents,
    dueDate: bill.dueDate,
    recurrence: bill.recurrence,
    endsAfter: Number.isInteger(bill.endsAfter) ? bill.endsAfter : null,
    endsOn: bill.endsOn || null,
    owedId: bill.owedId || null,
    plan: PLANS.has(bill.plan) ? bill.plan : null,
    planBy: PLANS.has(bill.plan) && realDate(bill.planBy) ? bill.planBy : null,
    planNote: PLANS.has(bill.plan) && typeof bill.planNote === "string" ? bill.planNote : "",
    owedName: bill.owedId ? accounts.find((item) => item.id === bill.owedId)?.name || "" : "",
    category: bill.category,
    categoryName: bill.category ? CATEGORY_NAMES[bill.category] || "Uncategorized" : "Uncategorized",
    accountId: bill.accountId,
    accountName: account?.name || "",
    txnId: bill.txnId || null,
    paid: Boolean(bill.paid),
    paidOn: bill.paidOn || null,
    group,
    overdueDays: group === "Overdue" && upcoming ? dayNumber(today) - dayNumber(bill.dueDate) : 0,
    dueLabel: upcoming ? dueLabel(bill, today) : "",
    nextDue: upcoming ? nextDue(bill.dueDate, bill.recurrence) : null,
    payments,
  };
}

function sortBills(bills, today) {
  const rank = new Map(GROUPS.map((name, index) => [name, index]));
  return bills.slice().sort((left, right) => {
    const grouped = rank.get(billGroup(left, today)) - rank.get(billGroup(right, today));
    if (grouped) return grouped;
    if (left.dueDate !== right.dueDate) return left.dueDate < right.dueDate ? -1 : 1;
    return (left.sort || 0) - (right.sort || 0);
  });
}

export function billsSnapshot(bills, rows, accounts, now = Date.now()) {
  const today = detroitYmd(now);
  const shown = sortBills(bills.filter(isUpcoming), today).map((bill) => presentBill(bill, rows, accounts, today));
  return {
    updatedAt: new Date(now).toISOString(),
    empty: shown.length === 0,
    today,
    bills: shown,
    accounts: paidFromAccounts(accounts),
    owed: owedOptions(accounts),
  };
}

/**
 * The buckets a bill may use: the live bucket list (the same one the transaction picker reads), less removed
 * buckets. Hidden buckets still count, as they do for transactions. Callers without a list (older unit tests)
 * fall back to the seed names.
 */
function liveBuckets(categories) {
  if (!Array.isArray(categories)) return new Map(Object.entries(CATEGORY_NAMES));
  const live = new Map();
  for (const item of categories) {
    if (item && item.slug && item.slug !== "uncategorized" && item.removed !== true) live.set(item.slug, item.name || item.slug);
  }
  return live;
}

function realDate(value) {
  const parsed = dated(value) ? new Date(`${value}T00:00:00Z`) : null;
  return Boolean(parsed) && !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

function fail(detail, field) {
  return { ok: false, detail, field };
}

function readBill(body, accounts, fallback = {}, categories = null) {
  const source = body && typeof body === "object" ? body : {};
  const name = String(source.name != null ? source.name : fallback.name || "").trim();
  if (!name) return fail("Name required.", "name");
  if (name.length > 80) return fail("Name required.", "name");
  const amount = source.amountCents != null ? source.amountCents : fallback.amountCents;
  if (!Number.isInteger(amount) || amount <= 0 || amount > 100_000_000) return fail("Enter a valid amount.", "amount");
  const due = String(source.dueDate != null ? source.dueDate : fallback.dueDate || "");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(due)) return fail("Enter a valid date.", "dueDate");
  const recurrence = String(source.recurrence != null ? source.recurrence : fallback.recurrence || "");
  if (!RECURRENCES.has(recurrence)) return fail("Choose how often it repeats.", "recurrence");
  const category = source.category !== undefined ? source.category : fallback.category;
  // A new choice must be a live bucket. Keeping the bill's current one is fine even if that bucket was removed
  // since, so an edit to the amount or date doesn't fail on a category Joe didn't touch.
  if (category != null && category !== "" && category !== fallback.category && !liveBuckets(categories).has(category)) return fail("Choose a category.", "category");
  const accountId = String(source.accountId != null ? source.accountId : fallback.accountId || "");
  const account = accounts.find((item) => item.id === accountId);
  if (!account || account.hiddenFromNetWorth || account.closed || LIABILITY.has(account.type)) return fail("Choose an account.", "accountId");
  // Installments: an optional end (after N more payments, or on a date; never both) and an optional Owed debt
  // each payment lowers. Like the category, a value Joe didn't touch is kept as saved and not re-checked.
  const touched = (key) => source[key] !== undefined;
  const blank = (value) => value == null || value === "";
  let endsAfter = fallback.endsAfter ?? null;
  if (touched("endsAfter")) {
    if (blank(source.endsAfter)) endsAfter = null;
    else if (!Number.isInteger(source.endsAfter) || source.endsAfter < 1 || source.endsAfter > 999) return fail("Enter how many payments are left.", "endsAfter");
    else endsAfter = source.endsAfter;
  }
  let endsOn = fallback.endsOn ?? null;
  if (touched("endsOn")) {
    if (blank(source.endsOn)) endsOn = null;
    else if (!realDate(source.endsOn)) return fail("Enter an end date.", "endsOn");
    else if (source.endsOn < due) return fail("The end date can't be before the due date.", "endsOn");
    else endsOn = source.endsOn;
  }
  if (endsAfter != null && endsOn != null) return fail("Choose one way to end.", "endsAfter");
  let owedId = fallback.owedId ?? null;
  if (touched("owedId")) {
    if (blank(source.owedId)) owedId = null;
    else if (source.owedId !== fallback.owedId && !accounts.some((item) => item.id === source.owedId && item.type === "owed" && !item.closed)) return fail("Choose an owed item.", "owedId");
    else owedId = source.owedId;
  }
  // BC: a renewal or cancellation intention. Tracking only: nothing reads these fields but the Bills screen.
  // Leaving them out keeps what is saved; a blank plan clears all three.
  let plan = PLANS.has(fallback.plan) ? fallback.plan : null;
  let planBy = plan ? fallback.planBy ?? null : null;
  let planNote = plan ? fallback.planNote ?? "" : "";
  if (touched("plan")) {
    if (blank(source.plan)) {
      plan = null;
      planBy = null;
      planNote = "";
    } else if (!PLANS.has(source.plan)) return fail("Choose renew or cancel.", "plan");
    else plan = source.plan;
  }
  if (touched("planBy")) {
    if (blank(source.planBy)) planBy = null;
    else if (!realDate(source.planBy)) return fail("Enter a valid date.", "planBy");
    else planBy = source.planBy;
  }
  if (touched("planNote")) {
    if (blank(source.planNote)) planNote = "";
    else if (typeof source.planNote !== "string" || source.planNote.trim().length > PLAN_NOTE_MAX) return fail("Keep the note to 140 characters.", "planNote");
    else planNote = source.planNote.trim();
  }
  if (!plan && (planBy || planNote)) return fail("Choose renew or cancel first.", "plan");
  return {
    ok: true,
    draft: {
      name,
      amountCents: amount,
      dueDate: due,
      recurrence,
      category: category || null,
      accountId,
      ...(endsAfter != null ? { endsAfter } : {}),
      ...(endsOn != null ? { endsOn } : {}),
      ...(owedId != null ? { owedId } : {}),
      ...(plan ? { plan, ...(planBy ? { planBy } : {}), ...(planNote ? { planNote } : {}) } : {}),
    },
  };
}

/** A saved bill's category label from the live bucket list, so a new or renamed bucket reads right. */
function named(view, categories) {
  if (!view || !view.category || !Array.isArray(categories)) return view;
  const name = liveBuckets(categories).get(view.category);
  return name ? { ...view, categoryName: name } : view;
}

const TXN_ID = /^[A-Za-z0-9._:-]{1,100}$/;

/**
 * FN-8: marking a transaction recurring creates a bill seeded from it, with txnId pointing back. The bill is the
 * one record of "recurring": the transaction shows Recurring while a bill names it, and deleting that bill (from
 * the transaction's Stop recurring, or from Bills) unmarks it. One transaction makes at most one bill.
 */
function readTxnId(body, bills) {
  const value = body && typeof body === "object" ? body.txnId : undefined;
  if (value == null || value === "") return { ok: true, txnId: null };
  if (typeof value !== "string" || !TXN_ID.test(value)) return fail("That transaction is not here.", "txnId");
  if (bills.some((bill) => bill.txnId === value)) return fail("That transaction is already recurring.", "txnId");
  return { ok: true, txnId: value };
}

export function createBill(bills, accounts, body, now = Date.now(), seq = 1, categories = null) {
  const parsed = readBill(body, accounts, {}, categories);
  if (!parsed.ok) return { status: 400, body: { detail: parsed.detail, field: parsed.field }, bills };
  const link = readTxnId(body, bills);
  if (!link.ok) return { status: 400, body: { detail: link.detail, field: link.field }, bills };
  const bill = {
    id: `bill-${now}-${seq}`,
    ...parsed.draft,
    ...(link.txnId ? { txnId: link.txnId } : {}),
    paid: false,
    paidOn: null,
    sort: now + seq,
    createdAt: now,
    updatedAt: now,
  };
  return { status: 201, body: named(presentBill(bill, [], accounts, detroitYmd(now)), categories), bills: [...bills, bill] };
}

export function patchBill(bills, rows, accounts, id, body, now = Date.now(), categories = null) {
  if (!BILL_ID.test(String(id || ""))) return { status: 404, body: { detail: "That bill is not here." }, bills, rows };
  const index = bills.findIndex((bill) => bill.id === id);
  if (index < 0) return { status: 404, body: { detail: "That bill is not here." }, bills, rows };
  const current = bills[index];
  const parsed = readBill(body, accounts, current, categories);
  if (!parsed.ok) return { status: 400, body: { detail: parsed.detail, field: parsed.field }, bills, rows };
  let nextRows = rows;
  if (current.paid && parsed.draft.dueDate !== current.dueDate) {
    nextRows = rows.map((row) => {
      if (row.source === "bill" && row.billId === current.id && row.periodDue === current.dueDate && !row.edited && !row.sourceId && !row.ledger) {
        return { ...row, periodDue: parsed.draft.dueDate, updatedAt: now };
      }
      return row;
    });
  }
  const { endsAfter: _a, endsOn: _o, owedId: _w, plan: _p, planBy: _pb, planNote: _pn, ...kept } = current;
  const next = { ...kept, ...parsed.draft, updatedAt: now };
  if (next.owedId !== current.owedId) delete next.owedApplied;
  const copy = bills.slice();
  copy[index] = next;
  return { status: 200, body: named(presentBill(next, nextRows, accounts, detroitYmd(now)), categories), bills: copy, rows: nextRows };
}

export function deleteBill(bills, id) {
  if (!BILL_ID.test(String(id || ""))) return { status: 404, body: { detail: "That bill is not here." }, bills };
  if (!bills.some((bill) => bill.id === id)) return { status: 404, body: { detail: "That bill is not here." }, bills };
  return { status: 200, body: { deleted: true, id }, bills: bills.filter((bill) => bill.id !== id) };
}

function paymentFor(rows, bill) {
  return rows.find((row) => row.source === "bill" && row.billId === bill.id && row.periodDue === bill.dueDate) || null;
}

/** The linked Owed account moved by `change` cents (never below 0). Returns { accounts, moved } or null when it is not there. */
function moveOwed(accounts, bill, change, now) {
  const current = bill.owedId ? accounts.find((item) => item.id === bill.owedId && item.type === "owed") : null;
  if (!current) return null;
  const balance = Number.isInteger(current.balanceCents) ? current.balanceCents : 0;
  const after = Math.max(0, balance + change);
  const next = { ...current, balanceCents: after, balanceAsOf: now, updatedAt: now };
  return { accounts: accounts.map((item) => (item === current ? next : item)), moved: Math.abs(after - balance), owed: next };
}

/** Deleting an Owed account: bills that paid it off just drop the link. Returns the same array when none did. */
export function unlinkOwed(bills, accountId) {
  if (!bills.some((bill) => bill.owedId === accountId)) return bills;
  return bills.map((bill) => {
    if (bill.owedId !== accountId) return bill;
    const { owedId: _owed, owedApplied: _applied, ...rest } = bill;
    return rest;
  });
}

/**
 * Marking paid records one payment for the current due date. For an installment it also counts endsAfter down and
 * lowers the linked Owed balance by the payment (floored at 0); the result then carries `accounts` (and `owed`, the
 * changed account) for the store to save in the same write. Marking unpaid undoes all of it, and removes the payment
 * unless Finance edited it or a ledger import linked it.
 */
export function setBillPaid(bills, rows, accounts, id, paid, now = Date.now()) {
  if (!BILL_ID.test(String(id || ""))) return { status: 404, body: { detail: "That bill is not here." }, bills, rows };
  const projected = projectBills(bills, now);
  const working = projected.bills;
  const index = working.findIndex((bill) => bill.id === id);
  if (index < 0) return { status: 404, body: { detail: "That bill is not here." }, bills, rows };
  const bill = working[index];
  const today = projected.today;
  if (paid) {
    if (bill.paid) {
      return { status: 200, body: presentBill(bill, rows, accounts, today), bills: working, rows };
    }
    if (!Number.isInteger(bill.amountCents) || !isUpcoming(bill)) {
      return { status: 200, body: presentBill(bill, rows, accounts, today), bills, rows };
    }
    const account = accounts.find((item) => item.id === bill.accountId);
    const existing = paymentFor(rows, bill);
    const payment = existing || {
      id: `fin-bill-${bill.id}-${bill.dueDate}`,
      payee: bill.name,
      date: today,
      category: bill.category,
      type: "expense",
      amountCents: -Math.abs(bill.amountCents),
      source: "bill",
      billId: bill.id,
      periodDue: bill.dueDate,
      accountId: bill.accountId,
      ...(account && typeof account.mask === "string" ? { accountMask: account.mask } : {}),
      createdAt: now,
      updatedAt: now,
    };
    const nextRows = existing ? rows : [payment, ...rows];
    const moved = moveOwed(accounts, bill, -Math.abs(bill.amountCents), now);
    const next = {
      ...bill,
      paid: true,
      paidOn: today,
      updatedAt: now,
      ...(moved && moved.moved ? { owedApplied: moved.moved } : {}),
      ...(Number.isInteger(bill.endsAfter) ? { endsAfter: Math.max(0, bill.endsAfter - 1) } : {}),
    };
    const copy = working.slice();
    copy[index] = next;
    const nextAccounts = moved ? moved.accounts : accounts;
    return { status: 200, body: presentBill(next, nextRows, nextAccounts, today), bills: copy, rows: nextRows, ...(moved ? { accounts: moved.accounts, owed: moved.owed } : {}) };
  }
  if (!bill.paid) {
    return { status: 200, body: presentBill(bill, rows, accounts, today), bills: working, rows };
  }
  const payment = paymentFor(rows, bill);
  if (payment && (payment.edited || payment.sourceId || payment.ledger)) {
    return { status: 409, body: { detail: "That payment was edited in Finance." }, bills: working, rows };
  }
  const nextRows = payment ? rows.filter((row) => row.id !== payment.id) : rows;
  const moved = bill.owedApplied > 0 ? moveOwed(accounts, bill, bill.owedApplied, now) : null;
  const { owedApplied: _applied, ...rest } = bill;
  const next = { ...rest, paid: false, paidOn: null, updatedAt: now, ...(Number.isInteger(bill.endsAfter) ? { endsAfter: bill.endsAfter + 1 } : {}) };
  const copy = working.slice();
  copy[index] = next;
  const nextAccounts = moved ? moved.accounts : accounts;
  return { status: 200, body: presentBill(next, nextRows, nextAccounts, today), bills: copy, rows: nextRows, ...(moved ? { accounts: moved.accounts, owed: moved.owed } : {}) };
}

export function merchantTokens(value) {
  return String(value || "")
    .toLowerCase()
    .replace(/\(example\)/g, " ")
    .replace(/[^a-z0-9]+/g, " ")
    .split(/\s+/)
    .filter((token) => token && !STOPWORDS.has(token));
}

/** Every bill-name token has to appear in the merchant. Extra merchant words are fine. */
export function merchantsMatch(billName, merchant) {
  const bill = merchantTokens(billName);
  const incoming = merchantTokens(merchant);
  if (!bill.length || !incoming.length) return false;
  return bill.every((token) => incoming.includes(token));
}

function sameMask(left, right) {
  return typeof left === "string" && typeof right === "string" && /^\d{4}$/.test(left) && left === right;
}

function importCandidate(row, incoming) {
  if (!row || row.source !== "bill" || row.sourceId) return false;
  if (!sameMask(row.accountMask, incoming.accountMask)) return false;
  if (row.amountCents !== incoming.amountCents) return false;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(row.date || "")) || !/^\d{4}-\d{2}-\d{2}$/.test(String(incoming.date || ""))) return false;
  if (dayDistance(row.date, incoming.date) > 5) return false;
  return merchantsMatch(row.payee, incoming.payee);
}

function importId(incoming, rows) {
  const raw = String(incoming.id || `fin-import-${incoming.sourceId || "row"}`).replace(/[^A-Za-z0-9._:-]/g, "").slice(0, 80);
  const base = raw || "fin-import-row";
  if (!rows.some((row) => row.id === base)) return base;
  return `${base}-${rows.length + 1}`.slice(0, 80);
}

/**
 * Link a ledger import to an existing bill payment, or append it when nothing matches.
 * A match needs the same account mask, the exact amount, a date within five days, and a fuzzy merchant.
 * Two matches keep the payment whose date is closest. The payment gains sourceId and ledger; no second spend is inserted.
 */
export function linkOrInsertImportedTxn(rows, incoming) {
  const list = Array.isArray(rows) ? rows : [];
  const sourceId = typeof incoming?.sourceId === "string" && incoming.sourceId ? incoming.sourceId : null;
  if (sourceId) {
    const prior = list.find((row) => row.sourceId === sourceId);
    if (prior) return { linked: prior.source === "bill", rows: list, transaction: prior };
  }
  const candidates = list.filter((row) => importCandidate(row, incoming || {}));
  if (!candidates.length) {
    const transaction = {
      id: importId(incoming || {}, list),
      payee: String(incoming?.payee || "Imported"),
      date: incoming?.date,
      category: incoming?.category ?? null,
      type: incoming?.type || "expense",
      amountCents: incoming?.amountCents,
      source: "ledger",
      ...(sourceId ? { sourceId } : {}),
      ...(incoming?.accountMask ? { accountMask: incoming.accountMask } : {}),
      ...(incoming?.accountId ? { accountId: incoming.accountId } : {}),
      createdAt: incoming?.createdAt || Date.now(),
      updatedAt: incoming?.createdAt || Date.now(),
    };
    return { linked: false, rows: [transaction, ...list], transaction };
  }
  const best = candidates.slice().sort((left, right) => {
    const distance = dayDistance(left.date, incoming.date) - dayDistance(right.date, incoming.date);
    if (distance) return distance;
    return String(left.id).localeCompare(String(right.id));
  })[0];
  const transaction = {
    ...best,
    ...(sourceId ? { sourceId } : {}),
    ledger: {
      ...(best.ledger && typeof best.ledger === "object" ? best.ledger : {}),
      payee: incoming.payee,
      amountCents: incoming.amountCents,
      date: incoming.date,
      accountMask: incoming.accountMask,
      ...(sourceId ? { sourceId } : {}),
      importedAt: incoming.importedAt || `${incoming.date}T12:00:00.000Z`,
    },
    updatedAt: incoming.createdAt || best.updatedAt || Date.now(),
  };
  return {
    linked: true,
    rows: list.map((row) => (row.id === best.id ? transaction : row)),
    transaction,
  };
}

/** Import path. Callers persist `rows` and must not insert again when `linked` is true. */
export function importLedgerTransaction(rows, incoming) {
  return linkOrInsertImportedTxn(rows, incoming);
}
