/** Map a Categories URL onto Spending. The path slug becomes `cat`. Other params stay. */

export function spendingPath(search, cat) {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(search || {})) {
    const items = Array.isArray(value) ? value : [value];
    for (const item of items) {
      if (typeof item === "string") query.append(key, item);
    }
  }
  if (cat) query.set("cat", cat);
  const text = query.toString();
  return text ? `/finance/spending?${text}` : "/finance/spending";
}

/**
 * The old caps page opens Spending's week view with the caps sheet up (FO, Dec 6). The week and asOf carry
 * over; anything else (the old from=) is dropped.
 */
export function capsPath(search) {
  const query = new URLSearchParams();
  query.set("period", "week");
  for (const key of ["week", "asOf"]) {
    const value = search ? search[key] : undefined;
    const item = Array.isArray(value) ? value[0] : value;
    if (typeof item === "string" && item) query.set(key, item);
  }
  query.set("edit", "caps");
  return `/finance/spending?${query.toString()}`;
}
