import { money } from "./finance.mjs";

/** "+$12.50", "−$12.50" or "No change"; "No data" when either side has no recorded data. */
export function changeText(cents) {
  if (cents == null) return "No data";
  if (cents === 0) return "No change";
  return `${cents > 0 ? "+" : "−"}${money(Math.abs(cents))}`;
}

export function figureText(cents) {
  return cents == null ? "No data" : money(cents);
}
