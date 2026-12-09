/**
 * GF: what to do with an open edit when a fresh copy of the item arrives from the server.
 * base is the copy the draft started from, draft is what is on screen, server is the new copy (or null if gone).
 * Fields are compared as plain values; updatedAt says whether the server copy is newer.
 *   gone      the item is no longer on the server
 *   same      nothing to do (not newer, or the same fields)
 *   rebase    the server copy matches what is on screen already; just take its version
 *   refresh   nothing unsaved, so quietly show the server copy
 *   conflict  unsaved edits and the server copy differs: ask
 */

export function sameFields(a, b) {
  const keys = new Set([...Object.keys(a || {}), ...Object.keys(b || {})]);
  for (const key of keys) if ((a || {})[key] !== (b || {})[key]) return false;
  return true;
}

export function resolveEdit({ base, baseUpdatedAt, draft, server, serverUpdatedAt }) {
  if (!server) return "gone";
  if (!(serverUpdatedAt > baseUpdatedAt)) return "same";
  if (sameFields(server, base)) return "rebase";
  if (sameFields(draft, base)) return "refresh";
  if (sameFields(server, draft)) return "rebase";
  return "conflict";
}

/** The fields the person changed: draft against the copy it started from. */
export function changedFields(base, draft) {
  return Object.keys(draft || {}).filter((key) => (base || {})[key] !== draft[key]);
}
