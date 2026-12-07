/**
 * Account groups (AE): Joe's own groupings of accounts, kept as one small JSON list in every store:
 * [{ id, name, accountIds, hidden }]. A hidden group's accounts drop out of net worth, cash and debt
 * everywhere, because applyGroups marks them `groupHidden` and accountInRollup (finance.mjs) leaves them out.
 *
 * Nothing is written on deploy. While no list has been saved (stored is not an array) the list is derived on
 * read: the student loans, found by account type (never by name), start as one group. The first save persists
 * whatever Joe made, and an empty saved list means "no groups", so a deleted default stays deleted.
 */
import { accountGroup } from "./finance.mjs";

export const GROUP_ID = /^grp-[a-z0-9-]{1,40}$/;
const MAX_GROUPS = 20;
const NAME_MAX = 40;
const STUDENT_GROUP_ID = "grp-student-loans";

function isDebtAccount(account) {
  const group = accountGroup(account.type);
  return group === "Cards" || group === "Loans";
}

function open(accounts) {
  return (Array.isArray(accounts) ? accounts : []).filter((account) => account && typeof account.id === "string" && !account.closed);
}

/** The default list while nothing is saved: every student-type account in one group, when there are two or more. */
export function defaultGroups(accounts) {
  const students = open(accounts).filter((account) => account.type === "student");
  if (students.length < 2) return [];
  return [{ id: STUDENT_GROUP_ID, name: "Student loans", accountIds: students.map((account) => account.id), hidden: false }];
}

/** The groups in effect: the saved list (or the derived default), minus accounts that no longer exist. */
export function resolveGroups(stored, accounts) {
  const ids = new Set(open(accounts).map((account) => account.id));
  const base = Array.isArray(stored) ? stored : defaultGroups(accounts);
  const seen = new Set();
  const groups = [];
  for (const group of base) {
    if (!group || typeof group !== "object" || typeof group.id !== "string" || typeof group.name !== "string") continue;
    const accountIds = (Array.isArray(group.accountIds) ? group.accountIds : []).filter((id) => ids.has(id) && !seen.has(id));
    accountIds.forEach((id) => seen.add(id));
    if (accountIds.length) groups.push({ id: group.id, name: group.name, accountIds, hidden: group.hidden === true });
  }
  return groups;
}

/** The accounts with each hidden group's members marked `groupHidden` (the group's id). Everything else is returned as is. */
export function applyGroups(accounts, groups) {
  const list = Array.isArray(accounts) ? accounts : [];
  const hiddenBy = new Map();
  for (const group of Array.isArray(groups) ? groups : []) {
    if (group.hidden !== true) continue;
    for (const id of group.accountIds) hiddenBy.set(id, group.id);
  }
  if (!hiddenBy.size) return list;
  return list.map((account) => (account && hiddenBy.has(account.id) ? { ...account, groupHidden: hiddenBy.get(account.id) } : account));
}

/** One step for the stores: the accounts as every total should see them (hidden groups out), and the groups in effect. */
export function groupedAccounts(accounts, stored) {
  const groups = resolveGroups(stored, accounts);
  return { groups, accounts: applyGroups(accounts, groups) };
}

/** Distinct hidden groups that still hold a counted-out account, for the "excluded" note. */
export function excludedGroupCount(accounts) {
  const ids = new Set();
  for (const account of Array.isArray(accounts) ? accounts : []) {
    if (account && account.groupHidden && !account.closed) ids.add(account.groupHidden);
  }
  return ids.size;
}

/**
 * Validate a full list from the client. A group needs a name, two or more open accounts, all assets or all debts
 * (so its combined balance means something), and an account sits in one group at most.
 * Returns { ok: true, groups } or { ok: false, detail, field }.
 */
export function parseGroups(body, accounts, now = Date.now(), stored = undefined) {
  // A group that is unchanged from what is in effect may have shrunk to one member (an account closed); only new or changed groups need two.
  const current = new Map(resolveGroups(stored, accounts).map((group) => [group.id, group.accountIds]));
  const input = body && Array.isArray(body.groups) ? body.groups : null;
  if (!input) return { ok: false, detail: "Send the list of groups.", field: "groups" };
  if (input.length > MAX_GROUPS) return { ok: false, detail: "That is too many groups.", field: "groups" };
  const byId = new Map(open(accounts).map((account) => [account.id, account]));
  const used = new Map();
  const ids = new Set();
  const groups = [];
  for (const [index, raw] of input.entries()) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { ok: false, detail: "Send the list of groups.", field: "groups" };
    const name = typeof raw.name === "string" ? raw.name.trim().replace(/\s+/g, " ") : "";
    if (!name) return { ok: false, detail: "Name the group.", field: "name" };
    if (name.length > NAME_MAX) return { ok: false, detail: `Keep the name under ${NAME_MAX + 1} characters.`, field: "name" };
    if (raw.hidden !== undefined && typeof raw.hidden !== "boolean") return { ok: false, detail: "Choose yes or no.", field: "hidden" };
    let id = raw.id === undefined || raw.id === "" ? `grp-${now.toString(36)}-${index}` : raw.id;
    if (typeof id !== "string" || !GROUP_ID.test(id) || ids.has(id)) return { ok: false, detail: "That group is not valid.", field: "id" };
    ids.add(id);
    const accountIds = Array.isArray(raw.accountIds) ? raw.accountIds : null;
    if (!accountIds || accountIds.some((item) => typeof item !== "string") || new Set(accountIds).size !== accountIds.length) {
      return { ok: false, detail: "Pick the accounts.", field: "accountIds" };
    }
    const unchanged = current.has(id) && current.get(id).length === accountIds.length && current.get(id).every((item) => accountIds.includes(item));
    if (accountIds.length < (unchanged ? 1 : 2)) return { ok: false, detail: "Pick at least two accounts.", field: "accountIds" };
    for (const accountId of accountIds) {
      if (!byId.has(accountId)) return { ok: false, detail: "One of those accounts is not here.", field: "accountIds" };
      if (used.has(accountId)) return { ok: false, detail: `${byId.get(accountId).name} is already in ${used.get(accountId)}.`, field: "accountIds" };
      used.set(accountId, name);
    }
    const debts = accountIds.map((accountId) => isDebtAccount(byId.get(accountId)));
    if (debts.some((value) => value !== debts[0])) return { ok: false, detail: "A group holds assets or debts, not both.", field: "accountIds" };
    groups.push({ id, name, accountIds, hidden: raw.hidden === true });
  }
  return { ok: true, groups };
}
