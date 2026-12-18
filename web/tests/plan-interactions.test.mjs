import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { acquireBrowserLock, reservePort, spawnLogged, startChrome, stopProcess, waitForChrome, waitForHttp } from "./support/harness.mjs";
import { pinAsOfScript, PINNED_AS_OF } from "./support/as-of.mjs";
import { pointerClick } from "./support/pointer.mjs";

// FW: Finance Plan and Edit plan in a real browser at 390 and 1280. Every name and amount is fictional.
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

async function boot() {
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
      JOEHUB_SESSION_SECRET: "plan-interactions-secret-value",
    },
  });
  child = started.child;
  await waitForHttp(`${base()}/finance/plan`, {
    child,
    log: started.log,
    accept: (response) => response.status === 200 && (response.headers.get("content-type") || "").includes("text/html"),
  });
  chrome = startChrome(chromeBin, cdp, `/tmp/chrome-plan-${process.pid}`);
  await waitForChrome(cdp, chrome);
  const logged = await fetch(`${base()}/api/session/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ username: "synthetic", password: "synthetic", device_label: "plan-interactions" }),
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
  const body = await evalPage(send, "document.body ? document.body.innerText.slice(0, 400) : ''").catch(() => last);
  throw new Error(`timed out waiting for ${label}; last=${last}; body=${body}`);
}

/** Tap a control found by selector, after scrolling it into view. */
async function tap(send, selector) {
  await evalPage(send, `document.querySelector(${JSON.stringify(selector)})?.scrollIntoView({ block: "center" }); 'yes'`);
  await new Promise((resolve) => setTimeout(resolve, 120));
  return pointerClick(send, evalPage, `document.querySelector(${JSON.stringify(selector)})`);
}

/** Drag a slider the way React hears it: set the value and fire input. */
function slide(selector, cents) {
  return `(() => {
    const input = document.querySelector(${JSON.stringify(selector)});
    if (!input) return 'missing';
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    set.call(input, String(${cents}));
    input.dispatchEvent(new Event('input', { bubbles: true }));
    return 'yes';
  })()`;
}

const FITS = "document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1 ? 'fit' : String(document.documentElement.scrollWidth)";

test("Plan shows left to spend, buckets, bills and goals; Edit plan drafts, holds over income, cancels, fails safely and saves", { skip }, async () => {
  const cookie = await boot();
  try {
    // A paycheck, so the plan has an income to be judged against.
    const income = await fetch(`${base()}/api/finance/income`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: `joehub_session=${cookie}` },
      body: JSON.stringify({ name: "Sample paycheck", amountCents: 200_000, nextDate: "2026-11-06", recurrence: "biweekly", accountId: "acct-checking" }),
    });
    assert.equal(income.status, 201);

    const created = await fetch(`http://127.0.0.1:${cdp}/json/new?about:blank`, { method: "PUT" }).then((response) => response.json());
    const ws = new WebSocket(created.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => {
      ws.addEventListener("open", resolve);
      ws.addEventListener("error", reject);
    });
    let seq = 0;
    let failSaves = false;
    const pending = new Map();
    const send = (method, params = {}) =>
      new Promise((resolve) => {
        const id = ++seq;
        pending.set(id, resolve);
        ws.send(JSON.stringify({ id, method, params }));
      });
    ws.addEventListener("message", (event) => {
      const message = JSON.parse(event.data);
      if (message.id && pending.has(message.id)) pending.get(message.id)(message);
      if (message.method === "Fetch.requestPaused") {
        const { requestId, request } = message.params;
        if (failSaves && request.method === "PATCH") void send("Fetch.failRequest", { requestId, errorReason: "Failed" });
        else void send("Fetch.continueRequest", { requestId });
      }
    });
    await send("Page.enable");
    await send("Network.enable");
    await send("Runtime.enable");
    await send("Fetch.enable", { patterns: [{ urlPattern: "*/api/finance/plan*", requestStage: "Request" }] });
    await send("Page.addScriptToEvaluateOnNewDocument", { source: pinAsOfScript() });
    const cooked = await send("Network.setCookie", { name: "joehub_session", value: cookie, url: `${base()}/`, httpOnly: true });
    assert.equal(cooked.result?.success, true);

    for (const width of [390, 1280]) {
      await send("Emulation.setDeviceMetricsOverride", { width, height: 844, deviceScaleFactor: 1, mobile: width < 500 });
      await send("Page.navigate", { url: `${base()}/finance/plan` });
      await waitFor(send, "document.querySelector('[data-plan=\"draft\"] [data-hero=\"start\"]') ? 'yes' : ''", `draft plan ${width}`);
      assert.equal(await evalPage(send, "document.querySelector(\"nav[aria-label='Finance sections'] a[aria-current='page']\")?.innerText.trim()"), "Plan");
      assert.ok(Number(await evalPage(send, "document.querySelector('[data-bills]')?.getAttribute('data-bills')")) > 0);
      assert.ok(Number(await evalPage(send, "document.querySelectorAll('[data-goal] [role=img]').length")) >= 3);
      assert.equal(await evalPage(send, "document.querySelector('[data-latest]') ? 'side' : 'none'"), width >= 1024 ? "side" : "none");
      assert.equal(await evalPage(send, FITS), "fit");
    }

    // First plan: the pencil opens Edit plan drafted from three-month averages.
    await send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
    await send("Page.navigate", { url: `${base()}/finance/plan` });
    await waitFor(send, "document.querySelector('[data-hero=\"start\"]') ? 'yes' : ''", "draft again");
    await tap(send, "button[aria-label='Edit plan']");
    await waitFor(send, "document.querySelector('[data-edit-plan=\"setup\"] [data-save-plan=\"ready\"]') ? 'yes' : ''", "setup sheet");
    assert.match(await evalPage(send, "document.querySelector('[data-edit-plan]').innerText"), /Your first plan[\s\S]*Start this plan/);
    assert.ok(Number(await evalPage(send, "document.querySelectorAll('[data-edit-bucket] [data-average]').length")) >= 5);

    // Over income: the open figure warns and Save is held.
    // Every bucket dragged to the top of its slider is more than the month's income.
    const slugs = await evalPage(send, "[...document.querySelectorAll('[data-edit-bucket]')].map((row) => row.getAttribute('data-edit-bucket'))");
    for (const slug of slugs) assert.equal(await evalPage(send, slide(`#plan-${slug}`, 10_000_000)), "yes");
    await waitFor(send, "document.querySelector('[data-save-plan=\"held\"]')?.disabled && document.querySelector('[data-over=\"true\"][data-open-cents]') ? 'yes' : ''", "held");
    assert.match(await evalPage(send, "document.querySelector('[data-edit-plan]').innerText"), /over your income/);

    // Cancel changes nothing.
    await send("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
    await send("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
    await waitFor(send, "!document.querySelector('[data-edit-plan]') && document.querySelector('[data-plan=\"draft\"]') ? 'yes' : ''", "cancelled");

    // A failed save keeps the sheet, says nothing changed, and changes nothing.
    await tap(send, "[data-start-plan]");
    await waitFor(send, "document.querySelector('[data-edit-plan]') ? 'yes' : ''", "reopened");
    assert.equal(await evalPage(send, slide("#plan-groceries", 30_000)), "yes");
    failSaves = true;
    await tap(send, "[data-save-plan]");
    await waitFor(send, "document.querySelector('[data-edit-plan] [role=alert]')?.innerText.includes('Nothing changed') ? 'yes' : ''", "save failed");
    const after = await fetch(`${base()}/api/finance/plan?asOf=${encodeURIComponent(PINNED_AS_OF)}`, { headers: { cookie: `joehub_session=${cookie}` } }).then((response) => response.json());
    assert.equal(after.saved, false);

    // Saving starts the plan: Left to spend with the split, and bars in bucket colors.
    failSaves = false;
    await tap(send, "[data-save-plan]");
    await waitFor(send, "!document.querySelector('[data-edit-plan]') && document.querySelector('[data-plan=\"saved\"] [data-hero=\"left\"] .ds-stackbar') ? 'yes' : ''", "saved");
    assert.equal(await evalPage(send, "document.querySelector('[data-bucket=\"groceries\"] .ds-bar') ? 'bar' : 'none'"), "bar");
    const saved = await fetch(`${base()}/api/finance/plan?asOf=${encodeURIComponent(PINNED_AS_OF)}`, { headers: { cookie: `joehub_session=${cookie}` } }).then((response) => response.json());
    assert.equal(saved.saved, true);
    assert.equal(saved.buckets.find((bucket) => bucket.slug === "groceries").budgetCents, 30_000);
    // Groceries spent more than $300 this month in the sample ledger, so its row warns.
    assert.equal(await evalPage(send, "document.querySelector('[data-bucket=\"groceries\"]')?.getAttribute('data-over')"), saved.buckets.find((bucket) => bucket.slug === "groceries").spentCents > 30_000 ? "true" : "false");

    // Marking a bill paid still works from the plan.
    const toggle = await evalPage(send, "document.querySelector('[data-toggle=\"paid\"]')?.closest('[data-bill]')?.getAttribute('data-bill') || ''");
    assert.ok(toggle, "a bill due later this month");
    await tap(send, `[data-bill="${toggle}"] [data-toggle]`);
    await waitFor(send, `document.querySelector('[data-bill="${toggle}"]')?.getAttribute('data-paid') === 'true' ? 'yes' : ''`, "bill paid");
    await tap(send, `[data-bill="${toggle}"] [data-toggle]`);
    await waitFor(send, `document.querySelector('[data-bill="${toggle}"]')?.getAttribute('data-paid') === 'false' ? 'yes' : ''`, "bill unpaid");

    // Week shows the caps.
    await tap(send, "[data-seg='Week']");
    await waitFor(send, "document.querySelector('[data-hero=\"week\"]') && !document.querySelector('[data-bills]') ? 'yes' : ''", "week");

    // Edit plan at 1280 is a side panel and keeps the saved amounts.
    await send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 844, deviceScaleFactor: 1, mobile: false });
    await send("Page.navigate", { url: `${base()}/finance/plan?edit=plan` });
    await waitFor(send, "document.querySelector('[data-edit-plan=\"edit\"]') && !document.getAnimations().some((animation) => animation.playState === 'running') ? 'yes' : ''", "edit wide");
    const panel = await evalPage(send, "(() => { const r = document.querySelector('[data-edit-plan] [role=dialog]').getBoundingClientRect(); return [Math.round(r.width), Math.round(r.right) === document.documentElement.clientWidth ? 'right' : Math.round(r.right)].join(','); })()");
    assert.equal(panel, "400,right");
    assert.equal(await evalPage(send, "document.querySelector('[data-edit-bucket=\"groceries\"] [data-amount]')?.getAttribute('data-amount')"), "30000");
    assert.equal(await evalPage(send, FITS), "fit");
    ws.close();
  } finally {
    await stopProcess(chrome);
    await stopProcess(child);
    await release();
  }
});
