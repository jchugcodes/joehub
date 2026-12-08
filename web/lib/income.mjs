/**
 * FG-2 recurring income (a paycheck) for the cashflow forecast. One small JSON list in every store, like account
 * groups: [{ id, name, amountCents, nextDate, recurrence, accountId, createdAt, updatedAt }]. It feeds the
 * forecast only; no total, headline or Overview card reads it.
 *
 * Validation mirrors Bills (readBill in bills.mjs), plus biweekly. Repeating dates come from nextAutopay in
 * bills-view.mjs, so a date saved on the 31st lands on the last day of a shorter month.
 */
import { detroitYmd } from "./bills.mjs";
import { nextAutopay } from "./bills-view.mjs";

export const INCOME_RECURRENCES = ["weekly", "biweekly", "monthly", "yearly"];
const INCOME_ID = /^inc-[A-Za-z0-9._:-]{1,70}$/;
const LIABILITY = new Set(["credit card", "loan", "installment", "student", "owed"]);
const NOT_HERE = { detail: "That income is not here." };

/** A real calendar date as YYYY-MM-DD. Month 13 makes an invalid Date, whose toISOString() throws, so check it first. */
function realDate(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const time = Date.parse(`${value}T00:00:00Z`);
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === value;
}

function fail(detail, field) {
  return { ok: false, detail, field };
}

/** The accounts income may land in: the same list Bills pays from (open, counted, not a debt). */
export function incomeAccounts(accounts) {
  return (Array.isArray(accounts) ? accounts : [])
    .filter((account) => account && !account.hiddenFromNetWorth && !account.closed && !LIABILITY.has(account.type))
    .map((account) => ({ id: account.id, name: account.name }));
}

function readIncome(body, accounts, fallback = {}) {
  const source = body && typeof body === "object" ? body : {};
  const name = String(source.name != null ? source.name : fallback.name || "").trim();
  if (!name || name.length > 80) return fail("Name required.", "name");
  const amount = source.amountCents != null ? source.amountCents : fallback.amountCents;
  if (!Number.isInteger(amount) || amount <= 0 || amount > 100_000_000) return fail("Enter a valid amount.", "amount");
  const nextDate = String(source.nextDate != null ? source.nextDate : fallback.nextDate || "");
  if (!realDate(nextDate)) return fail("Enter a valid date.", "nextDate");
  const recurrence = String(source.recurrence != null ? source.recurrence : fallback.recurrence || "");
  if (!INCOME_RECURRENCES.includes(recurrence)) return fail("Choose how often it repeats.", "recurrence");
  const accountId = String(source.accountId != null ? source.accountId : fallback.accountId || "");
  if (!incomeAccounts(accounts).some((account) => account.id === accountId)) return fail("Choose an account.", "accountId");
  return { ok: true, draft: { name, amountCents: amount, nextDate, recurrence, accountId } };
}

/** One income as the screen reads it: the saved fields, the account's name, and the next date from today. */
export function presentIncome(item, accounts, now = Date.now()) {
  const account = (Array.isArray(accounts) ? accounts : []).find((entry) => entry.id === item.accountId);
  const upcoming = nextAutopay({ dueDate: item.nextDate, recurrence: item.recurrence }, detroitYmd(now));
  return { ...item, accountName: account?.name || "", upcoming: upcoming || item.nextDate };
}

export function incomeSnapshot(list, accounts, now = Date.now()) {
  const items = (Array.isArray(list) ? list : []).slice().sort((a, b) => String(a.nextDate).localeCompare(String(b.nextDate)) || String(a.name).localeCompare(String(b.name)));
  return { income: items.map((item) => presentIncome(item, accounts, now)), accounts: incomeAccounts(accounts) };
}

export function createIncome(list, accounts, body, now = Date.now(), seq = 1) {
  const current = Array.isArray(list) ? list : [];
  const parsed = readIncome(body, accounts);
  if (!parsed.ok) return { status: 400, body: { detail: parsed.detail, field: parsed.field }, income: current };
  const item = { id: `inc-${now}-${seq}`, ...parsed.draft, createdAt: now, updatedAt: now };
  return { status: 201, body: presentIncome(item, accounts, now), income: [...current, item] };
}

export function patchIncome(list, accounts, id, body, now = Date.now()) {
  const current = Array.isArray(list) ? list : [];
  const index = INCOME_ID.test(String(id || "")) ? current.findIndex((item) => item.id === id) : -1;
  if (index < 0) return { status: 404, body: NOT_HERE, income: current };
  const parsed = readIncome(body, accounts, current[index]);
  if (!parsed.ok) return { status: 400, body: { detail: parsed.detail, field: parsed.field }, income: current };
  const next = { ...current[index], ...parsed.draft, updatedAt: now };
  const copy = current.slice();
  copy[index] = next;
  return { status: 200, body: presentIncome(next, accounts, now), income: copy };
}

export function deleteIncome(list, id) {
  const current = Array.isArray(list) ? list : [];
  if (!INCOME_ID.test(String(id || "")) || !current.some((item) => item.id === id)) return { status: 404, body: NOT_HERE, income: current };
  return { status: 200, body: { deleted: true, id }, income: current.filter((item) => item.id !== id) };
}
