import assert from "node:assert/strict";
import test from "node:test";
import { checkedInOrder, grocerySections, groceryTally, nameList } from "../lib/grocery-view.mjs";

// TG2 Grocery. Fictional items only.
const ITEMS = [
  { id: "1", name: "Bananas", quantity: "6", section: "Produce", checked: false, createdAt: 10, updatedAt: 10 },
  { id: "2", name: "Paper towels", quantity: "2", checked: true, checkedAt: 90, createdAt: 20, updatedAt: 90 },
  { id: "3", name: "Oat milk", quantity: "1 carton", section: "Dairy", checked: false, createdAt: 30, updatedAt: 30 },
  { id: "4", name: "Spinach", section: " Produce ", checked: true, checkedAt: 80, createdAt: 40, updatedAt: 80 },
  { id: "5", name: "Eggs", quantity: "1 dozen", section: "Dairy", checked: false, createdAt: 50, updatedAt: 50 },
  { id: "6", name: "Sourdough", section: "Bakery", checked: false, createdAt: 60, updatedAt: 60 },
];

test("items group by store section in first-used order, with No section last", () => {
  const sections = grocerySections(ITEMS);
  assert.deepEqual(
    sections.map((section) => [section.label, section.items.map((item) => item.name), section.left]),
    [
      ["Produce", ["Bananas", "Spinach"], 1],
      ["Dairy", ["Oat milk", "Eggs"], 2],
      ["Bakery", ["Sourdough"], 1],
      ["No section", ["Paper towels"], 0],
    ],
  );
});

test("a checked item stays in its section and its place", () => {
  const before = grocerySections(ITEMS).find((section) => section.label === "Produce").items.map((item) => item.id);
  const ticked = ITEMS.map((item) => (item.id === "1" ? { ...item, checked: true, checkedAt: 99 } : item));
  const after = grocerySections(ticked).find((section) => section.label === "Produce");
  assert.deepEqual(after.items.map((item) => item.id), before);
  assert.equal(after.left, 0);
});

test("ties in added-order fall back to id; bad rows are skipped", () => {
  const sections = grocerySections([
    { id: "b", name: "Lemons", section: "Produce", createdAt: 5 },
    { id: "a", name: "Limes", section: "Produce", createdAt: 5 },
    null,
    { id: "c" },
  ]);
  assert.deepEqual(sections[0].items.map((item) => item.id), ["a", "b"]);
  assert.deepEqual(grocerySections(undefined), []);
});

test("the tally counts what is left and what is in the cart", () => {
  assert.deepEqual(groceryTally(ITEMS), { total: 6, checked: 2, left: 4 });
  assert.deepEqual(groceryTally([]), { total: 0, checked: 0, left: 0 });
});

test("checked items are named in the order they were checked", () => {
  assert.deepEqual(checkedInOrder(ITEMS).map((item) => item.name), ["Spinach", "Paper towels"]);
  assert.equal(nameList(["Sourdough"]), "Sourdough");
  assert.equal(nameList(["Sourdough", "Sparkling water"]), "Sourdough and Sparkling water");
  assert.equal(nameList(["Bananas", "Eggs", "Oat milk"]), "Bananas, Eggs, and Oat milk");
  assert.equal(nameList([]), "");
});
