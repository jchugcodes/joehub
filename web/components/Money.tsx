import { moneyParts } from "../lib/design-system.mjs";

/** Whole dollars with a small raised dollar sign, so the digits win. `sign` shows + on money in. */
export function Money({ value, sign = false }: { value: number; sign?: boolean }) {
  const parts = moneyParts(value);
  return (
    <>
      {parts.sign || (sign && parts.digits !== "0" ? "+" : "")}
      <span className="ds-cur">$</span>
      {parts.digits}
    </>
  );
}
