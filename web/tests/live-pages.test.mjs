import assert from "node:assert/strict";
import test from "node:test";
import { decide } from "../lib/gate.mjs";
import { financeTabs, isGatedPath, primaryTabs, productionNav } from "../lib/live-pages.mjs";

const open = { NODE_ENV: "development", JOEHUB_DEV_AUTH: "1", JOEHUB_SESSION_SECRET: "live-pages-test-secret" };

test("preview and dev share the TD bar: Today, Finance, Add, Jobs, Journal", () => {
  assert.equal(productionNav({}), false);
  assert.equal(productionNav({ VERCEL_ENV: "preview" }), false);
  assert.equal(productionNav({ VERCEL_ENV: "development" }), false);
  assert.equal(productionNav({ NODE_ENV: "production" }), false);
  assert.deepEqual(
    primaryTabs({ VERCEL_ENV: "preview" }).map((tab) => tab.label),
    ["Today", "Finance", "Add", "Jobs", "Journal"],
  );
  assert.deepEqual(
    financeTabs({}).map((tab) => tab.label),
    ["Now", "Plan", "Activity", "Wealth"],
  );
});

test("production shows the same five places and the live finance subtabs", () => {
  for (const env of [{ VERCEL_ENV: "production" }, { NEXT_PUBLIC_VERCEL_ENV: "production" }]) {
    assert.equal(productionNav(env), true);
    assert.deepEqual(
      primaryTabs(env).map((tab) => ({ href: tab.href, label: tab.label })),
      [
        { href: "/", label: "Today" },
        { href: "/finance", label: "Finance" },
        { href: "add", label: "Add" },
        { href: "/jobs", label: "Jobs" },
        { href: "/journal", label: "Journal" },
      ],
    );
    assert.deepEqual(
      financeTabs(env).map((tab) => tab.label),
      ["Now", "Plan", "Activity", "Wealth"],
    );
  }
  assert.equal(isGatedPath("/finance/spending"), false);
  assert.equal(isGatedPath("/finance/spending/more"), false);
});

test("production middleware redirects gated pages and leaves auth and api alone", async () => {
  const env = { ...open, NEXT_PUBLIC_VERCEL_ENV: "production" };
  for (const path of ["/more", "/more/database", "/finance/debts", "/not-a-page"]) {
    const decision = await decide(new Request(`http://127.0.0.1${path}`), env, Date.now());
    assert.equal(decision.type, "redirect", path);
    assert.equal(decision.location, "/", path);
    assert.equal(isGatedPath(path), true);
  }
  for (const path of ["/", "/tasks", "/grocery", "/finance", "/finance/categories", "/finance/accounts", "/finance/bills", "/finance/spending", "/finance/transactions", "/finance/caps", "/finance/goals", "/finance/goals/emergency-fund", "/jobs", "/jobs/one", "/journal", "/journal/one", "/more/settings"]) {
    const decision = await decide(new Request(`http://127.0.0.1${path}`), env, Date.now());
    assert.equal(decision.type, "next", path);
    assert.equal(isGatedPath(path), false, path);
  }
  const health = await decide(new Request("http://127.0.0.1/api/health"), env, Date.now());
  assert.equal(health.type, "next");
  const login = await decide(new Request("http://127.0.0.1/api/auth/login"), env, Date.now());
  assert.equal(login.type, "next");
  const session = await decide(new Request("http://127.0.0.1/api/session/login"), env, Date.now());
  assert.equal(session.type, "next");
  const api = await decide(new Request("http://127.0.0.1/api/tasks"), env, Date.now());
  assert.equal(api.type, "json");
  assert.equal(api.status, 401);
  assert.equal(api.location, undefined);
  const ingest = await decide(new Request("http://127.0.0.1/api/ingest/tasks"), env, Date.now());
  assert.equal(ingest.type, "next");
  const ingestSibling = await decide(new Request("http://127.0.0.1/api/ingests"), env, Date.now());
  assert.equal(ingestSibling.type, "json");
  assert.equal(ingestSibling.status, 401);

  const preview = await decide(new Request("http://127.0.0.1/jobs"), open, Date.now());
  assert.equal(preview.type, "next");
  const vercelPreview = await decide(new Request("http://127.0.0.1/journal"), { ...open, VERCEL_ENV: "preview" }, Date.now());
  assert.notEqual(vercelPreview.location, "/");
});

test("production gate list is the live pages plus appearance settings", async () => {
  const env = { ...open, NEXT_PUBLIC_VERCEL_ENV: "production" };
  const live = [
    "/",
    "/tasks",
    "/tasks/one",
    "/grocery",
    "/grocery/one",
    "/finance",
    "/finance/spending",
    "/finance/spending/more",
    "/finance/goals",
    "/finance/goals/emergency-fund",
    "/finance/accounts",
    "/finance/bills",
    "/finance/transactions",
    "/finance/caps",
    "/jobs",
    "/jobs/one",
    "/journal",
    "/journal/one",
    "/more/settings",
    "/more/settings/data",
  ];
  const gated = [
    "/more",
    "/more/database",
    "/more/design",
    "/more/settings/extra",
    "/finance/debts",
    "/finance/debts/one",
    "/not-a-page",
  ];
  for (const path of live) {
    assert.equal(isGatedPath(path), false, path);
    const decision = await decide(new Request(`http://127.0.0.1${path}`), env, Date.now());
    assert.equal(decision.type, "next", path);
  }
  for (const path of gated) {
    assert.equal(isGatedPath(path), true, path);
    const decision = await decide(new Request(`http://127.0.0.1${path}`), env, Date.now());
    assert.equal(decision.type, "redirect", path);
    assert.equal(decision.location, "/", path);
  }
  const preview = await decide(new Request("http://127.0.0.1/more"), open, Date.now());
  assert.equal(preview.type, "next");
});

test("Tasks, Grocery and More keep Today selected; Add is never a selected page", async () => {
  const { primaryTabFor } = await import("../lib/live-pages.mjs");
  for (const path of ["/", "/tasks", "/tasks/one", "/grocery", "/grocery/one", "/more", "/more/settings", "/more/settings/data", "/more/database"]) {
    assert.equal(primaryTabFor(path), "/", path);
  }
  assert.equal(primaryTabFor("/finance/plan"), "/finance");
  assert.equal(primaryTabFor("/jobs/one"), "/jobs");
  assert.equal(primaryTabFor("/journal"), "/journal");
  assert.equal(primaryTabFor("/taskss"), "");
  assert.equal(primaryTabFor("add"), "");
});
