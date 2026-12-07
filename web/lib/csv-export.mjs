/**
 * CSV export (FH). Pure helpers: no storage, no clock. Amounts and names are what the app shows
 * (corrections applied, buckets by their current names), and every text cell is guarded against
 * spreadsheet formulas.
 */
import { isRealYmd, presentTransaction } from "./finance.mjs";

export const TRANSACTION_COLUMNS = ["date", "name", "amount", "kind", "bucket", "account", "note", "tags", "excluded", "reviewed", "corrected"];

/** A cell written as-is (a plain number such as -12.50), never prefixed by the formula guard. */
export function raw(text) {
  return { raw: String(text) };
}

function cell(value) {
  if (value == null) return "";
  const plain = typeof value === "object" && "raw" in value;
  let text = plain ? value.raw : String(value);
  if (!plain && /^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/** Rows of cells to CSV text: CRLF after every row. */
export function toCsv(rows) {
  return (Array.isArray(rows) ? rows : []).map((row) => row.map(cell).join(",") + "\r\n").join("");
}

function amountText(cents) {
  const abs = Math.abs(cents);
  return `${cents < 0 ? "-" : ""}${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, "0")}`;
}

/**
 * Transactions as CSV, newest first. `txns` are stored rows, `accounts` the account list (for names),
 * `categories` the bucket list. `from` / `to` (YYYY-MM-DD, inclusive) bound the shown date; neither means all.
 */
export function transactionsCsv(txns, accounts = [], { from = "", to = "", categories } = {}) {
  const names = new Map((Array.isArray(accounts) ? accounts : []).map((account) => [account.id, account.name]));
  const shown = (Array.isArray(txns) ? txns : [])
    .map((row) => presentTransaction(row, categories))
    .filter((row) => (!from || row.date >= from) && (!to || row.date <= to))
    .sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
  const body = shown.map((row) => {
    const bucket = row.type === "income" || row.type === "transfer" ? "" : row.uncategorized || !row.category ? "Uncategorized" : String(row.meta || "").split(" · ").slice(1).join(" · ");
    return [
      row.date,
      row.payee,
      raw(amountText(row.amountCents)),
      row.type,
      bucket,
      names.get(row.accountId) || "",
      row.note || "",
      (row.tags || []).join("; "),
      row.excluded ? "yes" : "no",
      row.reviewed ? "yes" : "no",
      row.corrected ? "yes" : "no",
    ];
  });
  return toCsv([TRANSACTION_COLUMNS, ...body]);
}

/** Query params to a range, or an error sentence. */
export function exportRange(params) {
  const from = params.get("from") || "";
  const to = params.get("to") || "";
  if (from && !isRealYmd(from)) return { error: "Use a real from date (YYYY-MM-DD).", field: "from" };
  if (to && !isRealYmd(to)) return { error: "Use a real to date (YYYY-MM-DD).", field: "to" };
  if (from && to && from > to) return { error: "The from date comes after the to date.", field: "from" };
  return { from, to };
}
