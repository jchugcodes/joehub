/**
 * Debt terms entered by hand: the rate, minimum payment and due date of a loan, card or owed item.
 *
 * Ledger sync and finance bundle writes rewrite linked accounts, so what Joe types lives apart from them: one small
 * JSON object in every store, keyed by account id (the `debt-terms` blob):
 *   { [accountId]: { rateBps?, minimumCents?, nextDue?, updatedAt } }
 * It is merged over the accounts on read. Joe's value wins over the Ledger value; clearing a field removes the
 * override, so the Ledger value (or Unknown) shows again. Owed items keep their own due date (the account's
 * `nextDue`, edited on the item itself), so for them only the rate and minimum are kept here.
 */

export const TERM_FIELDS = ["rateBps", "minimumCents", "nextDue"];
export const MAX_RATE_BPS = 10_000;
export const MAX_MINIMUM_CENTS = 100_000_000_000;
const ACCOUNT_ID = /^acct-[A-Za-z0-9._:-]{1,70}$/;
const DEBT_TYPES = new Set(["credit card", "loan", "installment", "student", "owed"]);
const NOT_HERE = { detail: "That account is not here." };

function fail(detail, field) {
  return { ok: false, detail, field };
}

function realYmd(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

/** A stored blob is an object keyed by account id; anything else reads as nothing saved. */
export function readTerms(stored) {
  return stored && typeof stored === "object" && !Array.isArray(stored) ? stored : {};
}

/**
 * Validate a PATCH body for one debt. Each of rateBps, minimumCents and nextDue is optional: a value sets it, null (or
 * an empty date) clears it, and a field left out is untouched. Returns { ok: true, patch } or { ok: false, detail, field }.
 */
export function parseTermsPatch(body, account) {
  if (!body || typeof body !== "object" || Array.isArray(body)) return fail("Send the terms to change.", "terms");
  for (const key of Object.keys(body)) {
    if (!TERM_FIELDS.includes(key)) return fail("That is not a field you can set.", key);
  }
  const patch = {};
  if (Object.prototype.hasOwnProperty.call(body, "rateBps")) {
    const value = body.rateBps;
    if (value === null) patch.rateBps = null;
    else if (!Number.isSafeInteger(value) || value < 0 || value > MAX_RATE_BPS) return fail("Enter a rate from 0% to 100%, up to 2 decimals.", "rateBps");
    else patch.rateBps = value;
  }
  if (Object.prototype.hasOwnProperty.call(body, "minimumCents")) {
    const value = body.minimumCents;
    if (value === null) patch.minimumCents = null;
    else if (!Number.isSafeInteger(value) || value < 0 || value > MAX_MINIMUM_CENTS) return fail("Enter a minimum payment of $0 or more.", "minimumCents");
    else patch.minimumCents = value;
  }
  if (Object.prototype.hasOwnProperty.call(body, "nextDue")) {
    const value = body.nextDue;
    if (account && account.type === "owed") return fail("Change the due date of an owed item on the item itself.", "nextDue");
    if (value === null || value === "") patch.nextDue = null;
    else if (!realYmd(value)) return fail("Enter a due date as YYYY-MM-DD.", "nextDue");
    else patch.nextDue = value;
  }
  if (!Object.keys(patch).length) return fail("Send the terms to change.", "terms");
  return { ok: true, patch };
}

/** The terms map with one account's patch applied. An entry with no values left is dropped. */
export function applyTermsPatch(stored, id, patch, now = Date.now()) {
  const terms = { ...readTerms(stored) };
  const entry = { ...(terms[id] || {}) };
  for (const key of TERM_FIELDS) {
    if (!Object.prototype.hasOwnProperty.call(patch, key)) continue;
    if (patch[key] === null) delete entry[key];
    else entry[key] = patch[key];
  }
  delete entry.updatedAt;
  if (!TERM_FIELDS.some((key) => Object.prototype.hasOwnProperty.call(entry, key))) delete terms[id];
  else terms[id] = { ...entry, updatedAt: now };
  return terms;
}

/** The terms map without one account, or the same object when it held nothing for it. */
export function dropTerms(stored, id) {
  const terms = readTerms(stored);
  if (!Object.prototype.hasOwnProperty.call(terms, id)) return stored;
  const { [id]: _gone, ...rest } = terms;
  return rest;
}

/**
 * The accounts with Joe's entered terms laid over them. A merged account carries `termsManual` (which of the three
 * fields came from Joe) and `termsUpdatedAt` (epoch ms). Accounts with nothing entered are returned as they are.
 */
export function mergeDebtTerms(accounts, stored) {
  const terms = readTerms(stored);
  const list = Array.isArray(accounts) ? accounts : [];
  if (!Object.keys(terms).length) return list;
  return list.map((account) => {
    const entry = account && DEBT_TYPES.has(account.type) ? terms[account.id] : null;
    if (!entry || typeof entry !== "object") return account;
    const merged = { ...account };
    const manual = [];
    if (Number.isSafeInteger(entry.rateBps) && entry.rateBps >= 0) {
      merged.rateBps = entry.rateBps;
      manual.push("rateBps");
    }
    if (Number.isSafeInteger(entry.minimumCents) && entry.minimumCents >= 0) {
      merged.minimumCents = entry.minimumCents;
      manual.push("minimumCents");
    }
    if (account.type !== "owed" && realYmd(entry.nextDue)) {
      merged.nextDue = entry.nextDue;
      manual.push("nextDue");
    }
    if (!manual.length) return account;
    merged.termsManual = manual;
    if (Number.isFinite(entry.updatedAt)) merged.termsUpdatedAt = entry.updatedAt;
    return merged;
  });
}

/**
 * Validate and apply a terms PATCH to one account. `accounts` are the stored accounts, `stored` the terms blob.
 * 404 for an unknown account or one that is not a debt, 400 naming the field for bad input. On 200 the result carries
 * the new `terms` map and the account `merged` with them, ready for presentAccount.
 */
export function patchDebtTerms(accounts, stored, id, body, now = Date.now()) {
  if (!ACCOUNT_ID.test(String(id || ""))) return { status: 404, body: NOT_HERE };
  const account = (Array.isArray(accounts) ? accounts : []).find((item) => item && item.id === id);
  if (!account || !DEBT_TYPES.has(account.type)) return { status: 404, body: NOT_HERE };
  const parsed = parseTermsPatch(body, account);
  if (!parsed.ok) return { status: 400, body: { detail: parsed.detail, field: parsed.field } };
  const terms = applyTermsPatch(stored, id, parsed.patch, now);
  const merged = mergeDebtTerms([account], terms)[0];
  return { status: 200, terms, account: merged };
}
