/**
 * TG2 Grocery: the list by store section (app/grocery/page.tsx).
 *
 * - Every item sits in its store section, checked or not, so a row never jumps away from the thumb that ticked it.
 *   A checked item stays in place, struck through, until Clear removes it.
 * - Sections come in the order they were first used (the earliest item made in each), with No section last.
 * - Items inside a section are in the order they were added, ties by id.
 * - The tally drives the hero: how many are left to get, and how many are in the cart.
 */
import { NO_SECTION } from "./grocery.mjs";

function byCreated(left, right) {
  return (left.createdAt || 0) - (right.createdAt || 0) || (left.id < right.id ? -1 : left.id > right.id ? 1 : 0);
}

function sectionOf(item) {
  const section = typeof item.section === "string" ? item.section.trim() : "";
  return section || NO_SECTION;
}

function rows(items) {
  return (Array.isArray(items) ? items : []).filter((item) => item && typeof item.name === "string");
}

/** [{ label, items, left }] by store section; `left` counts the unchecked items in it. */
export function grocerySections(items) {
  const buckets = new Map();
  for (const item of rows(items)) {
    const label = sectionOf(item);
    if (!buckets.has(label)) buckets.set(label, []);
    buckets.get(label).push(item);
  }
  const first = (list) => Math.min(...list.map((item) => item.createdAt || 0));
  const named = [...buckets.entries()]
    .filter(([label]) => label !== NO_SECTION)
    .sort((left, right) => first(left[1]) - first(right[1]) || (left[0] < right[0] ? -1 : left[0] > right[0] ? 1 : 0));
  if (buckets.has(NO_SECTION)) named.push([NO_SECTION, buckets.get(NO_SECTION)]);
  return named.map(([label, list]) => {
    const sorted = list.slice().sort(byCreated);
    return { label, items: sorted, left: sorted.filter((item) => !item.checked).length };
  });
}

/** How many items there are, how many are in the cart (checked), and how many are left to get. */
export function groceryTally(items) {
  const list = rows(items);
  const checked = list.filter((item) => item.checked).length;
  return { total: list.length, checked, left: list.length - checked };
}

/** The checked items in the order they were checked (the clear dialog names them), ties by when they were made. */
export function checkedInOrder(items) {
  return rows(items)
    .filter((item) => item.checked)
    .sort((left, right) => (left.checkedAt || left.updatedAt || 0) - (right.checkedAt || right.updatedAt || 0) || byCreated(left, right));
}

/** "Bread", "Bread and Eggs", "Bread, Eggs, and Milk". */
export function nameList(names) {
  const list = (Array.isArray(names) ? names : []).filter(Boolean);
  if (list.length <= 1) return list.join("");
  if (list.length === 2) return `${list[0]} and ${list[1]}`;
  return `${list.slice(0, -1).join(", ")}, and ${list[list.length - 1]}`;
}
