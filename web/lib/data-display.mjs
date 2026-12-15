// DV: display helpers for the data viewer, shared by the page and the server. No server imports here.

// The NR bot tables come first, in this order, with friendly titles. Every other table shows its raw name.
export const DATA_TITLES = {
  open_loops: "Open Loops",
  sell_items: "Sell Inventory",
  dream_items: "Dream List",
  ideas: "Ideas",
  budget_limits: "Budget limits",
};
export const BOT_TABLES = Object.keys(DATA_TITLES);

export function tableTitle(name) {
  return Object.prototype.hasOwnProperty.call(DATA_TITLES, name) ? DATA_TITLES[name] : name;
}

export function isBotTable(name) {
  return BOT_TABLES.includes(name);
}

/** Bot tables first in their set order, then the rest alphabetically. */
export function sortTables(tables) {
  return [...tables].sort((a, b) => {
    const ai = BOT_TABLES.indexOf(a.name);
    const bi = BOT_TABLES.indexOf(b.name);
    if (ai !== -1 || bi !== -1) return (ai === -1 ? BOT_TABLES.length : ai) - (bi === -1 ? BOT_TABLES.length : bi);
    return a.name < b.name ? -1 : a.name > b.name ? 1 : 0;
  });
}

/** One cell as text. Empty is "", objects are JSON. */
export function cellText(value) {
  if (value == null) return "";
  if (typeof value === "object") return JSON.stringify(value);
  return String(value);
}

export function countLabel(rows) {
  return `${rows.toLocaleString("en-US")} ${rows === 1 ? "row" : "rows"}`;
}

/** "1–50 of 120", or "" when there is nothing to page. */
export function rangeLabel(offset, shown, total) {
  if (!total || !shown) return "";
  return `${(offset + 1).toLocaleString("en-US")}–${(offset + shown).toLocaleString("en-US")} of ${total.toLocaleString("en-US")}`;
}

/** The columns a phone card previews: the first few that are not ids, timestamps or hidden. */
export function previewColumns(columns, count = 3) {
  const plain = columns.filter((column) => !column.hidden && !/^(id|.*_id|created_at|updated_at|updated_by|migrated_on|last_modified_.*)$/.test(column.name));
  const chosen = plain.length ? plain : columns.filter((column) => !column.hidden);
  return chosen.slice(0, count).map((column) => column.name);
}
