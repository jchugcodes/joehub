import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { createClient } from "@libsql/client";
import { mintRoleToken } from "../scripts/ingest-token.mjs";
import { migrateLibsql } from "../scripts/libsql-migrate.mjs";
import { acquireBrowserLock, reservePort, spawnLogged, startChrome, stopProcess, waitForChrome, waitForHttp } from "./support/harness.mjs";
import { pointerClick } from "./support/pointer.mjs";

// JB: the Scout inbox at 390 and 1280 wide, in preview mode. Roles are posted through the real ingest endpoint with a
// role-finder token (a throwaway file database holds the token). The only date is a snooze three days from today,
// computed at run time, so nothing here depends on the fixture month. Fictional companies only.
const ROOT = fileURLToPath(new URL("..", import.meta.url));
const chromeBin = ["google-chrome", "google-chrome-stable"].find((bin) => spawnSync("which", [bin]).status === 0);
const skip = chromeBin ? false : "google-chrome is not installed";

let port = 0;
let cdp = 0;
let child = null;
let chrome = null;
let release = async () => {};
const base = () => `http://127.0.0.1:${port}`;

function cookieValue(response) {
  const rows = typeof response.headers.getSetCookie === "function" ? response.headers.getSetCookie() : [];
  const raw = rows.find((row) => row.startsWith("joehub_session=")) || response.headers.get("set-cookie") || "";
  return raw.split(";", 1)[0].slice("joehub_session=".length);
}

async function boot(dbUrl) {
  release = await acquireBrowserLock();
  port = await reservePort();
  cdp = await reservePort();
  const started = spawnLogged(["node_modules/next/dist/bin/next", "dev", "-H", "127.0.0.1", "-p", String(port)], {
    cwd: ROOT,
    env: {
      PATH: process.env.PATH,
      HOME: process.env.HOME || "/tmp",
      TMPDIR: process.env.TMPDIR || "/tmp",
      LANG: "C.UTF-8",
      NODE_ENV: "development",
      JOEHUB_DEV_AUTH: "1",
      JOEHUB_SESSION_SECRET: "scout-inbox-flow-secret",
      JOEHUB_LIBSQL_URL: dbUrl,
    },
  });
  child = started.child;
  await waitForHttp(`${base()}/jobs`, {
    child,
    log: started.log,
    accept: (response) => response.status === 200 && (response.headers.get("content-type") || "").includes("text/html"),
  });
  chrome = startChrome(chromeBin, cdp, `/tmp/chrome-scout-inbox-${process.pid}`);
  await waitForChrome(cdp, chrome);
  const logged = await fetch(`${base()}/api/session/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ username: "synthetic", password: "synthetic", device_label: "scout-inbox-flow" }),
  });
  assert.equal(logged.status, 200);
  return cookieValue(logged);
}

async function evalPage(send, expression) {
  const result = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
  if (result.result?.exceptionDetails) throw new Error(JSON.stringify(result.result.exceptionDetails));
  return result.result?.result?.value;
}

async function waitFor(send, expression, label, budget = 45000) {
  const deadline = Date.now() + budget;
  let last = "";
  while (Date.now() < deadline) {
    try {
      const value = await evalPage(send, expression);
      last = value == null ? "" : String(value);
      if (value) return value;
    } catch (error) {
      last = error instanceof Error ? error.message.slice(0, 120) : "error";
    }
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  let body = "";
  try {
    body = await evalPage(send, "document.body ? document.body.innerText.slice(0, 400) : ''");
  } catch {
    body = last;
  }
  throw new Error(`timed out waiting for ${label}; last=${last}; body=${body}`);
}

// A control holds still for two animation frames before it is tapped.
const steady = (selector) => `new Promise((resolve) => {
  const el = document.querySelector(${JSON.stringify(selector)});
  if (!el) return resolve("");
  el.scrollIntoView({ block: "center" });
  const a = el.getBoundingClientRect();
  requestAnimationFrame(() => requestAnimationFrame(() => {
    const b = el.getBoundingClientRect();
    const still = Math.abs(a.top - b.top) < 0.5 && Math.abs(a.left - b.left) < 0.5 && b.top >= -1 && b.bottom <= window.innerHeight;
    resolve(still && !document.getAnimations().some((x) => x.playState === "running" && x.effect && x.effect.getTiming().iterations !== Infinity) ? "yes" : "");
  }));
})`;

async function tap(send, selector, label) {
  await waitFor(send, steady(selector), `${label} steady`);
  await pointerClick(send, evalPage, `document.querySelector(${JSON.stringify(selector)})`);
}

const fits = "document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1 ? 'fit' : String(document.documentElement.scrollWidth)";
const counts = `JSON.stringify(Object.fromEntries([...document.querySelectorAll("[data-bucket-count]")].map((el) => [el.getAttribute("data-bucket-count"), el.innerText.trim()])))`;
const rowTitles = `JSON.stringify([...document.querySelectorAll("[data-inbox-row] [data-inbox-open]")].map((el) => el.innerText.split("\\n")[0].trim()).sort())`;
const stored = "fetch('/api/jobs', { cache: 'no-store' }).then((r) => r.json()).then((b) => JSON.stringify(Object.fromEntries(b.jobs.map((j) => [j.title, [j.review || '', j.snoozeUntil || '', j.stage, j.outcome]]))))";

async function openPage(send, width, pathname, ready, label) {
  // Size first, then navigate, so nothing lays out at the default width.
  await send("Emulation.setDeviceMetricsOverride", { width, height: width < 600 ? 844 : 900, deviceScaleFactor: 1, mobile: width < 600 });
  await send("Page.navigate", { url: `${base()}${pathname}` });
  await waitFor(send, ready, label);
}

function inThreeDays() {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Detroit", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
  const day = new Date(`${parts}T00:00:00Z`);
  day.setUTCDate(day.getUTCDate() + 3);
  return day.toISOString().slice(0, 10);
}

test("scout inbox: found roles and blocked jobs, decide, snooze, undo and the detail page, at 390 and 1280", { skip, timeout: 420000 }, async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "scout-inbox-"));
  const dbUrl = `file:${path.join(dir, "ingest.db")}`;
  const client = createClient({ url: dbUrl });
  await migrateLibsql({ client, url: dbUrl, test: true });
  const scout = await mintRoleToken(client, "role-finder", "Scout");
  client.close();
  const cookie = await boot(dbUrl);
  try {
    const authed = { "content-type": "application/json", cookie: `joehub_session=${cookie}` };
    const post = await fetch(`${base()}/api/ingest/roles`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${scout}` },
      body: JSON.stringify({
        roles: [
          { company: "Northwind Traders (example)", title: "Operations Analyst", location: "Remote", link: "https://example.com/jobs/101", pay: "$80k (example)" },
          { company: "Contoso Freight (example)", title: "Route Planner", link: "https://example.com/jobs/202" },
        ],
      }),
    });
    assert.deepEqual([post.status, await post.json()], [200, { added: 2, duplicates: 0 }]);
    const again = await fetch(`${base()}/api/ingest/roles`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${scout}` },
      body: JSON.stringify({ roles: [{ company: "Northwind Traders (example)", title: "Operations Analyst", link: "https://example.com/jobs/101/" }] }),
    });
    assert.deepEqual(await again.json(), { added: 0, duplicates: 1 });
    const blocked = await fetch(`${base()}/api/jobs`, { method: "POST", headers: authed, body: JSON.stringify({ company: "Fabrikam (example)", title: "Buyer", stage: "applied", blockers: ["Needs a work visa"] }) });
    assert.equal(blocked.status, 201);
    const plain = await fetch(`${base()}/api/jobs`, { method: "POST", headers: authed, body: JSON.stringify({ company: "Adventure Works (example)", title: "Coordinator" }) });
    assert.equal(plain.status, 201);
    const stranger = await fetch(`${base()}/api/ingest/roles`, { method: "POST", headers: { "content-type": "application/json", authorization: "Bearer jht_wrong" }, body: "{}" });
    assert.equal(stranger.status, 401);

    const created = await fetch(`http://127.0.0.1:${cdp}/json/new?about:blank`, { method: "PUT" }).then((response) => response.json());
    const ws = new WebSocket(created.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => {
      ws.addEventListener("open", resolve);
      ws.addEventListener("error", reject);
    });
    let seq = 0;
    const pending = new Map();
    ws.addEventListener("message", (event) => {
      const message = JSON.parse(event.data);
      if (message.id && pending.has(message.id)) pending.get(message.id)(message);
    });
    const send = (method, params = {}) =>
      new Promise((resolve) => {
        const id = ++seq;
        pending.set(id, resolve);
        ws.send(JSON.stringify({ id, method, params }));
      });
    await send("Page.enable");
    await send("Network.enable");
    await send("Runtime.enable");
    const cooked = await send("Network.setCookie", { name: "joehub_session", value: cookie, url: `${base()}/`, httpOnly: true });
    assert.equal(cooked.result?.success, true);

    const inboxReady = "document.querySelector('[data-inbox-phase=\"ready\"] [data-bucket]') ? 'yes' : ''";
    const rowFor = (title) => `[...document.querySelectorAll("[data-inbox-row]")].find((el) => el.innerText.includes(${JSON.stringify(title)}))`;
    const top = "document.querySelector('[data-deck-card]') ? document.querySelector('[data-deck-card]').getAttribute('data-deck-card') : ''";
    const deckLeft = "document.querySelector('[data-deck-left]') ? document.querySelector('[data-deck-left]').getAttribute('data-deck-left') : ''";
    const ids = await fetch(`${base()}/api/jobs`, { headers: authed }).then((r) => r.json()).then((b) => Object.fromEntries(b.jobs.map((j) => [j.title, j.id])));
    // What waits in To review on the server: found or blocked, no decision, no snooze.
    const deckTitles = async () => {
      return JSON.parse(await evalPage(send, "fetch('/api/jobs', { cache: 'no-store' }).then((r) => r.json()).then((b) => JSON.stringify(b.jobs.filter((j) => (j.source || (j.blockers || []).length) && (!j.review || j.review === 'new') && !j.snoozeUntil).map((j) => j.title).sort()))"));
    };

    // 390: To review is a deck of the two found roles and the blocked job; the plain job is not here.
    await openPage(send, 390, "/jobs/inbox", inboxReady, "inbox at 390");
    await waitFor(send, top, "deck card");
    assert.equal(await evalPage(send, deckLeft), "3");
    assert.deepEqual(await deckTitles(), ["Buyer", "Operations Analyst", "Route Planner"]);
    assert.equal(JSON.parse(await evalPage(send, counts)).new, "3");
    assert.equal(await evalPage(send, fits), "fit");
    // Every control is at least 44px tall.
    assert.equal(await evalPage(send, "[...document.querySelectorAll('[data-inbox-phase] button, [data-inbox-phase] a')].every((b) => b.getBoundingClientRect().height >= 43.5) ? 'ok' : 'small'"), "ok");
    // The newest is on top: the blocked Buyer was added last. It says why it is here.
    assert.equal(await evalPage(send, top), ids.Buyer);
    assert.match(await evalPage(send, "document.querySelector('[data-deck-card]').innerText"), /Blocked: Needs a work visa/);

    // Snooze the blocked job three days: it leaves the deck and shows under Snoozed, with its wake day.
    await tap(send, "[data-deck-action='snooze']", "snooze toggle");
    await waitFor(send, "document.querySelector('[data-snooze-date]') ? 'yes' : ''", "date field");
    const until = inThreeDays();
    await evalPage(send, `(() => {
      const el = document.querySelector('[data-snooze-date]');
      const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
      set.call(el, ${JSON.stringify(until)});
      el.dispatchEvent(new Event("input", { bubbles: true }));
      return "yes";
    })()`);
    await tap(send, "[data-snooze-save]", "snooze save");
    await waitFor(send, `JSON.parse(${counts}).snoozed === "1" && JSON.parse(${counts}).new === "2" ? "yes" : ""`, "snoozed counted");
    assert.notEqual(await evalPage(send, top), ids.Buyer);

    // The next card was found by Scout. Interested on the analyst (bring it to the top first by passing over the planner and undoing).
    const first = await evalPage(send, top);
    assert.ok([ids["Operations Analyst"], ids["Route Planner"]].includes(first));
    assert.match(await evalPage(send, "document.querySelector('[data-deck-card] [data-source]').innerText"), /Found by Scout/);
    if (first === ids["Route Planner"]) {
      // Left passes; Undo puts it back on top as new.
      await tap(send, "[data-deck-action='pass']", "pass");
      await waitFor(send, `JSON.parse(${counts}).pass === "1" && JSON.parse(${counts}).new === "1" ? "yes" : ""`, "pass counted");
      await tap(send, "[data-deck-action='undo']", "undo pass");
      await waitFor(send, `JSON.parse(${counts}).pass === "0" && JSON.parse(${counts}).new === "2" && ${top} === ${JSON.stringify(ids["Route Planner"])} ? "yes" : ""`, "pass undone");
      // Swipe the planner left this time and undo with the keyboard.
      await evalPage(send, "document.activeElement && document.activeElement.blur && document.activeElement.blur(); window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft' })); 'yes'");
      await waitFor(send, `JSON.parse(${counts}).pass === "1" ? "yes" : ""`, "arrow passes");
      await evalPage(send, "document.activeElement && document.activeElement.blur && document.activeElement.blur(); window.dispatchEvent(new KeyboardEvent('keydown', { key: 'u' })); 'yes'");
      await waitFor(send, `JSON.parse(${counts}).pass === "0" && ${top} === ${JSON.stringify(ids["Route Planner"])} ? "yes" : ""`, "U undoes");
      await tap(send, "[data-deck-action='pass']", "pass again");
      await waitFor(send, `${top} === ${JSON.stringify(ids["Operations Analyst"])} ? "yes" : ""`, "analyst on top");
      await tap(send, "[data-deck-action='interested']", "interested");
      await waitFor(send, `JSON.parse(${counts}).interested === "1" && JSON.parse(${counts}).new === "0" ? "yes" : ""`, "interested counted");
    } else {
      await tap(send, "[data-deck-action='interested']", "interested");
      await waitFor(send, `JSON.parse(${counts}).interested === "1" && ${top} === ${JSON.stringify(ids["Route Planner"])} ? "yes" : ""`, "interested counted");
      await tap(send, "[data-deck-action='pass']", "pass");
      await waitFor(send, `JSON.parse(${counts}).pass === "1" && JSON.parse(${counts}).new === "0" ? "yes" : ""`, "pass counted");
      await tap(send, "[data-deck-action='undo']", "undo pass");
      await waitFor(send, `JSON.parse(${counts}).pass === "0" && ${top} === ${JSON.stringify(ids["Route Planner"])} ? "yes" : ""`, "pass undone");
      await tap(send, "[data-deck-action='pass']", "pass again");
    }
    // The deck is done: the finish says what happened, and that nothing was applied or sent.
    await waitFor(send, "document.querySelector('[data-deck=\"done\"]') ? 'yes' : ''", "deck finished");
    assert.match(await evalPage(send, "document.querySelector('[data-deck=\"done\"]').innerText"), /1 saved\.[\s\S]*1 interested, 1 passed, 1 snoozed\. Nothing was applied or sent\./);
    assert.equal(await evalPage(send, fits), "fit");

    // Passed lists the planner with the same decisions as rows; tapping Pass again sends it back to review.
    await tap(send, "[data-bucket='pass']", "Passed filter");
    await waitFor(send, `${rowTitles} === JSON.stringify(["Route Planner"]) ? "yes" : ""`, "passed list");
    await tap(send, `[data-inbox-row="${ids["Route Planner"]}"] [data-review="pass"][aria-pressed="true"]`, "undo pass from the list");
    await waitFor(send, `JSON.parse(${counts}).new === "1" && JSON.parse(${counts}).pass === "0" ? "yes" : ""`, "pass undone from the list");
    await waitFor(send, "document.querySelector('[data-state=\"empty\"]') ? 'yes' : ''", "empty passed list");
    assert.match(await evalPage(send, "document.querySelector('[data-state=\"empty\"]').innerText"), /Nothing passed/);
    await tap(send, "[data-bucket='snoozed']", "Snoozed filter");
    await waitFor(send, `document.querySelector('[data-snoozed-until]') ? "yes" : ""`, "snoozed line");
    assert.match(await evalPage(send, "document.querySelector('[data-snoozed-until]').innerText"), /Snoozed until [A-Z][a-z]{2} \d{1,2}, \d{4}/);
    assert.match(await evalPage(send, `(${rowFor("Buyer")}).innerText`), /Blocked: Needs a work visa/);
    // Back on To review, the planner is the card again.
    await tap(send, "[data-bucket='new']", "To review filter");
    await waitFor(send, `${top} === ${JSON.stringify(ids["Route Planner"])} ? "yes" : ""`, "planner back in the deck");
    // Right saves (here with →): it waits under Saved, stored as JB's save. Undo takes it back.
    await evalPage(send, "document.activeElement && document.activeElement.blur && document.activeElement.blur(); window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight' })); 'yes'");
    await waitFor(send, `JSON.parse(${counts}).save === "1" && JSON.parse(${counts}).new === "0" ? "yes" : ""`, "right saves");
    assert.equal(JSON.parse(await evalPage(send, stored))["Route Planner"][0], "save");
    await tap(send, "[data-deck-action='undo']", "undo save");
    await waitFor(send, `JSON.parse(${counts}).save === "0" && ${top} === ${JSON.stringify(ids["Route Planner"])} ? "yes" : ""`, "save undone");

    // The write is on the server: decisions are notes only, the pipeline fields did not move.
    const saved = JSON.parse(await evalPage(send, stored));
    assert.deepEqual(saved["Operations Analyst"], ["interested", "", "saved", null]);
    assert.deepEqual(saved["Route Planner"], ["new", "", "saved", null]);
    assert.deepEqual(saved.Buyer, ["", until, "applied", null]);
    // Nothing else was created: a decision never applies or sends.
    assert.equal(Object.keys(saved).length, 4);

    // 1280: the same inbox after a reload, no horizontal scroll; the plain job and found roles stay out of the pipeline.
    await openPage(send, 1280, "/jobs/inbox", inboxReady, "inbox at 1280");
    await waitFor(send, top, "deck at 1280");
    assert.equal(await evalPage(send, fits), "fit");
    assert.equal(JSON.parse(await evalPage(send, counts)).interested, "1");
    assert.equal(JSON.parse(await evalPage(send, counts)).snoozed, "1");
    await openPage(send, 1280, "/jobs", "document.querySelector('[data-job-card]') ? 'yes' : ''", "pipeline at 1280");
    assert.deepEqual(JSON.parse(await evalPage(send, "JSON.stringify([...document.querySelectorAll('[data-job-card]')].map((el) => el.innerText.split('\\n')[0].trim()).sort())")), ["Buyer", "Coordinator"]);

    // The detail page of a found role shows who found it and takes the same decisions.
    await openPage(send, 1280, `/jobs/${ids["Route Planner"]}`, "document.querySelector('[data-fact=\"review\"] [data-review]') ? 'yes' : ''", "detail at 1280");
    assert.match(await evalPage(send, "document.querySelector('[data-fact=\"source\"]').innerText"), /Found by\s+Scout/);
    assert.match(await evalPage(send, "document.querySelector('[data-fact=\"review\"]').innerText"), /Nothing is applied or sent/);
    await tap(send, "[data-fact='review'] [data-review='save']", "save on detail");
    await waitFor(send, "document.querySelector('[data-fact=\"review\"] [data-review=\"save\"][aria-pressed=\"true\"]') ? 'yes' : ''", "save pressed");
    assert.equal(JSON.parse(await evalPage(send, stored))["Route Planner"][0], "save");
    assert.equal(await evalPage(send, fits), "fit");

    // 390 detail: decisions fit, and a failed write says so and keeps the old state.
    await openPage(send, 390, `/jobs/${ids["Route Planner"]}`, "document.querySelector('[data-fact=\"review\"] [data-review]') ? 'yes' : ''", "detail at 390");
    assert.equal(await evalPage(send, fits), "fit");
    assert.equal(await evalPage(send, "document.querySelector('[data-fact=\"review\"] [data-review=\"save\"]').getAttribute('aria-pressed')"), "true");
    await evalPage(send, `(() => {
      const real = window.fetch.bind(window);
      window.fetch = (input, init) => (init && init.method === "PATCH"
        ? Promise.resolve(new Response(JSON.stringify({ detail: "unavailable" }), { status: 503, headers: { "content-type": "application/json" } }))
        : real(input, init));
      return "yes";
    })()`);
    await tap(send, "[data-fact='review'] [data-review='interested']", "interested fails");
    await waitFor(send, "document.querySelector('[data-review-error]') ? 'yes' : ''", "error shown");
    assert.equal(await evalPage(send, "document.querySelector('[data-fact=\"review\"] [data-review=\"interested\"]').getAttribute('aria-pressed')"), "false");
    assert.equal(JSON.parse(await evalPage(send, "fetch('/api/jobs', { cache: 'no-store' }).then((r) => r.json()).then((b) => JSON.stringify(Object.fromEntries(b.jobs.map((j) => [j.title, j.review || '']))))"))["Route Planner"], "save");
  } finally {
    if (chrome) await stopProcess(chrome);
    if (child) await stopProcess(child);
    await release();
  }
});

test("scout inbox: empty and error states at 390", { skip, timeout: 240000 }, async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "scout-inbox-empty-"));
  const dbUrl = `file:${path.join(dir, "ingest.db")}`;
  const cookie = await boot(dbUrl);
  try {
    const created = await fetch(`http://127.0.0.1:${cdp}/json/new?about:blank`, { method: "PUT" }).then((response) => response.json());
    const ws = new WebSocket(created.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => {
      ws.addEventListener("open", resolve);
      ws.addEventListener("error", reject);
    });
    let seq = 0;
    const pending = new Map();
    ws.addEventListener("message", (event) => {
      const message = JSON.parse(event.data);
      if (message.id && pending.has(message.id)) pending.get(message.id)(message);
    });
    const send = (method, params = {}) =>
      new Promise((resolve) => {
        const id = ++seq;
        pending.set(id, resolve);
        ws.send(JSON.stringify({ id, method, params }));
      });
    await send("Page.enable");
    await send("Network.enable");
    await send("Runtime.enable");
    await send("Network.setCookie", { name: "joehub_session", value: cookie, url: `${base()}/`, httpOnly: true });

    await openPage(send, 390, "/jobs/inbox", "document.querySelector('[data-inbox-phase=\"ready\"] [data-state=\"empty\"]') ? 'yes' : ''", "empty inbox");
    assert.match(await evalPage(send, "document.querySelector('[data-state=\"empty\"]').innerText"), /All caught up/);
    assert.equal(await evalPage(send, fits), "fit");

    // A failed load shows the error and Retry brings it back.
    await send("Page.addScriptToEvaluateOnNewDocument", {
      source: `(() => { const real = window.fetch.bind(window); window.__fail = true; window.fetch = (input, init) => (window.__fail && String(input).includes("/api/jobs") ? Promise.resolve(new Response("{}", { status: 503 })) : real(input, init)); })();`,
    });
    await openPage(send, 390, "/jobs/inbox", "document.querySelector('[data-state=\"error\"]') ? 'yes' : ''", "error state");
    await evalPage(send, "window.__fail = false; 'yes'");
    await tap(send, "[data-state='error'] button", "Retry");
    await waitFor(send, "document.querySelector('[data-inbox-phase=\"ready\"] [data-state=\"empty\"]') ? 'yes' : ''", "recovered");
  } finally {
    if (chrome) await stopProcess(chrome);
    if (child) await stopProcess(child);
    await release();
  }
});
