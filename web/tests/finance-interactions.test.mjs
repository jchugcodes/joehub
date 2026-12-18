import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { acquireBrowserLock, reservePort, spawnLogged, startChrome, stopProcess, waitForChrome, waitForHttp } from "./support/harness.mjs";
import { pointerClick, pressLabel } from "./support/pointer.mjs";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const chromeBin = ["google-chrome", "google-chrome-stable"].find((bin) => spawnSync("which", [bin]).status === 0);
const skip = chromeBin ? false : "google-chrome is not installed";
const AS_OF = "2026-11-10T15:00:00-05:00";
// The caps sheet is up and still: open, no finite animation running, the sheet on screen, and the fields filled.
const capsSettled = `(() => { const panel = document.querySelector("[data-overlay='panel'][data-state='open'][data-sheet]"); if (!panel || !document.querySelector("[data-caps='sheet']") || !document.getElementById('cap-dining-out')?.value) return ""; if (document.getAnimations().some((animation) => animation.playState === "running" && animation.effect && animation.effect.getTiming().iterations !== Infinity)) return ""; const box = panel.getBoundingClientRect(); return box.width > 200 && box.left >= -1 && box.right <= window.innerWidth + 2 && box.top >= -1 && box.top < window.innerHeight - 100 ? "yes" : ""; })()`;
const NOW_READY = "document.querySelector('main[data-ready=\"true\"] [data-reveal=\"now\"] [data-hero=\"safe\"]') && document.querySelector('[data-buckets]') ? 'yes' : ''";
const panelSettled = `(() => { const panel = document.querySelector("[data-overlay='panel'][data-state='open']"); if (!panel) return ""; const box = panel.getBoundingClientRect(); return box.width > 200 && box.right <= window.innerWidth + 2 && Math.abs(new DOMMatrix(getComputedStyle(panel).transform).m41) < 1 ? "yes" : ""; })()`;

// A transaction's panel is up and still: open, no finite animation running, and on screen. With a form sheet
// (Edit), the [data-sheet] box must be on screen too: the panel can report open while it is parked off-screen.
// FX: a row opens one sheet. It rises on a phone and slides in from the right at 1280; settled means still and on screen.
const inSheet = "document.querySelector('[data-txn-sheet]')";
const txnSettled = () => `(() => { const panel = document.querySelector("[data-txn-sheet] [role=dialog]"); if (!panel) return ""; if (document.getAnimations().some((animation) => animation.playState === "running" && animation.effect && animation.effect.getTiming().iterations !== Infinity)) return ""; const box = panel.getBoundingClientRect(); return box.width > 200 && box.left >= -1 && box.right <= window.innerWidth + 2 && box.top >= -1 && box.top < window.innerHeight - 100 ? "yes" : ""; })()`;
const txnClosed = "!document.querySelector('[data-txn-sheet]') && !location.search.includes('txn=') ? 'yes' : ''";
const sheetDock = "(() => { const box = document.querySelector('[data-txn-sheet] [role=dialog]').getBoundingClientRect(); const edge = document.querySelector('[data-txn-sheet]').getBoundingClientRect().right; return box.right >= edge - 1 && box.left > 0 ? 'side' : box.left <= 1 && box.right >= edge - 1 ? 'bottom' : JSON.stringify([box.left, box.right, edge]); })()";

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

async function boot(extra = {}) {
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
      JOEHUB_SESSION_SECRET: "finance-browser-secret-value",
      ...extra,
    },
  });
  child = started.child;
  await waitForHttp(`${base()}/finance`, {
    child,
    log: started.log,
    accept: (response) => response.status === 200 && (response.headers.get("content-type") || "").includes("text/html"),
  });
  chrome = startChrome(chromeBin, cdp, `/tmp/chrome-finance-${process.pid}`);
  await waitForChrome(cdp, chrome);
  const logged = await fetch(`${base()}/api/session/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ username: "synthetic", password: "synthetic", device_label: "finance-browser" }),
  });
  assert.equal(logged.status, 200);
  return cookieValue(logged);
}

async function evalPage(send, expression) {
  const result = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
  if (result.result?.exceptionDetails) throw new Error(JSON.stringify(result.result.exceptionDetails));
  return result.result?.result?.value;
}

// Page.navigate and Page.reload return before the new document is live. Mark the old one, then wait until a fresh,
// fully loaded document replaces it, so later checks never read the page being left.
async function freshDocument(send, start, label) {
  try {
    await evalPage(send, "window.__leaving = true; 'yes'");
  } catch {
    /* about:blank or a page mid-load */
  }
  await start();
  await waitFor(send, "!window.__leaving && document.readyState === 'complete' ? 'yes' : ''", label);
}

function navigateTo(send, url) {
  return freshDocument(send, () => send("Page.navigate", { url }), `load ${url}`);
}

function reloadPage(send) {
  return freshDocument(send, () => send("Page.reload", { ignoreCache: true }), "reload");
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
    body = await evalPage(send, "document.body ? document.body.innerText.slice(0, 500) : ''");
  } catch {
    body = last;
  }
  throw new Error(`timed out waiting for ${label}; last=${last}; body=${body}`);
}

/** Tap a transaction row and wait for its sheet: the fields start from the row as saved. */
async function openTxnEdit(send, finder, payee) {
  await pointerClick(send, evalPage, finder);
  await waitFor(send, `document.getElementById('txn-payee')?.value === ${JSON.stringify(payee)} ? 'yes' : ''`, `edit ${payee}`);
  await waitFor(send, txnSettled(), `edit sheet ${payee}`);
}

/** Saving closes the sheet; Close does when it is still up. */
async function closeTxnPanel(send) {
  if (await evalPage(send, "document.querySelector('[data-txn-sheet]') ? 'open' : ''")) await pressLabel(send, evalPage, "Close", inSheet);
  await waitFor(send, txnClosed, "panel closed");
}

async function replaceCap(send, id, value) {
  await pointerClick(send, evalPage, `document.getElementById(${JSON.stringify(id)})`);
  let stuck = "";
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const written = await evalPage(
      send,
      `(() => {
        const el = document.getElementById(${JSON.stringify(id)});
        const set = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value").set;
        set.call(el, ${JSON.stringify(value)});
        el.dispatchEvent(new Event("input", { bubbles: true }));
        return el.value;
      })()`,
    );
    assert.equal(written, value);
    await new Promise((resolve) => setTimeout(resolve, 40));
    stuck = String(await evalPage(send, `document.getElementById(${JSON.stringify(id)})?.value || ""`));
    if (stuck === value) return;
  }
  throw new Error(`cap ${id} reset to ${stuck}`);
}

test("finance now, goals, caps, and offline at 390 and 1280", { skip }, async () => {
  const cookie = await boot();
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
    const cooked = await send("Network.setCookie", { name: "joehub_session", value: cookie, url: `${base()}/`, httpOnly: true });
    assert.equal(cooked.result?.success, true);

    for (const width of [390, 1280]) {
      await send("Emulation.setDeviceMetricsOverride", { width, height: 900, deviceScaleFactor: 1, mobile: width < 500 });
      await navigateTo(send, `${base()}/finance?asOf=${encodeURIComponent(AS_OF)}`);
      await waitFor(send, NOW_READY, `now ${width}`);
      // FV: Finance Now in its fixed order: number, next move, (sort), days, buckets, forecast.
      const order = String(await evalPage(send, "[...document.querySelectorAll('[data-reveal=\"now\"] > *')].map((node) => node.getAttribute('data-hero') ? 'hero' : node.getAttribute('data-next-move') ? 'move' : node.hasAttribute('data-sort-card') ? 'sort' : node.hasAttribute('data-calendar') ? 'days' : node.hasAttribute('data-buckets') ? 'buckets' : node.hasAttribute('data-runway-card') ? 'forecast' : 'other').join(',')"));
      assert.match(order, /^hero,move,(sort,)?days,buckets,forecast$/);
      // The hero matches the API's Safe to spend: checking plus wallet, less bills before payday and set-asides.
      const api = JSON.parse(String(await evalPage(send, `fetch('/api/finance/overview?now=1&asOf=${encodeURIComponent(AS_OF)}', { cache: 'no-store' }).then((r) => r.json()).then((body) => JSON.stringify(body.now))`)));
      assert.equal(api.safeCents, api.cashCents - api.billsCents - api.setAsideCents);
      assert.equal(Number(await evalPage(send, "document.querySelector('[data-hero=\"safe\"]').getAttribute('data-safe-cents')")), api.safeCents);
      const hero = String(await evalPage(send, "document.querySelector('[data-hero=\"safe\"]').innerText.replace(/\\s+/g, ' ')"));
      assert.ok(hero.includes("Safe to spend") && hero.includes("Bills first") && hero.includes("Set aside"), hero);
      assert.ok(api.payday ? hero.includes("to payday") : hero.includes("no payday"), hero);
      // The next move: Dining Out is over its cap, one tap from Spending's week.
      assert.equal(await evalPage(send, "document.querySelector('[data-next-move]')?.getAttribute('data-next-move')"), "caps");
      assert.match(String(await evalPage(send, "document.querySelector('[data-next-move]').innerText")), /Dining Out is over its cap/);
      assert.match(String(await evalPage(send, "document.querySelector('[data-next-move]').getAttribute('href')")), /^\/finance\/spending\?period=week&asOf=/);
      // The Dining Out tile is over, in warn with the alert icon (its cap moves at 390, below); the others fill with their bucket color.
      assert.match(String(await evalPage(send, "[...document.querySelectorAll('[data-buckets] .fill-tile[data-over=\"true\"]')].map((node) => node.innerText.replace(/\\s+/g, ' ')).join('|')")), width === 390 ? /Dining Out \$12 over \$80/ : /Dining Out \$\d+ over \$\d+/);
      // The calendar strip: tapping a day names what is due.
      await pointerClick(send, evalPage, "document.querySelector('[data-day=\"2026-11-12\"]')");
      await waitFor(send, "document.querySelector('[data-day=\"2026-11-12\"]')?.getAttribute('aria-pressed') === 'true' && document.querySelector('[data-day-events]')?.innerText.includes('Streaming Club (example)') ? 'yes' : ''", `day ${width}`);
      assert.equal(await evalPage(send, "document.querySelectorAll('[data-calendar] [data-day]').length"), 15, "no income in the synthetic data: the strip runs two weeks and a day");
      if (width === 390) {
        // The hero's arrow opens the forecast; it lives in the URL, so history back (the iPhone back swipe) closes it.
        await pressLabel(send, evalPage, "Open forecast", "document.querySelector('[data-hero]')");
        await waitFor(send, panelSettled, "forecast panel open");
        assert.match(String(await evalPage(send, "location.search")), /(^\?|&)panel=forecast(&|$)/);
        await evalPage(send, "history.back(); 'yes'");
        await waitFor(send, "!document.querySelector(\"[data-overlay='panel']\") && location.pathname === '/finance' && !location.search.includes('panel=') ? 'yes' : ''", "forecast closed on back");
        // A tile opens its bucket on Spending's week.
        await pointerClick(send, evalPage, "[...document.querySelectorAll('[data-buckets] .fill-tile')].find((node) => node.innerText.includes('Dining Out'))");
        await waitFor(send, "location.pathname === '/finance/spending' && new URLSearchParams(location.search).get('cat') === 'dining-out' && new URLSearchParams(location.search).get('period') === 'week' ? 'yes' : ''", `tile ${width}`);
        await navigateTo(send, `${base()}/finance?asOf=${encodeURIComponent(AS_OF)}`);
        await waitFor(send, NOW_READY, `back ${width}`);
      }
      // Goals live under Wealth (FV).
      await pointerClick(send, evalPage, "document.querySelector(\"nav[aria-label='Finance sections'] a[href='/finance/accounts']\")");
      await waitFor(send, "document.querySelector(\"nav[aria-label='Wealth screens'] a[href='/finance/goals']\") ? 'yes' : ''", `wealth ${width}`);
      await pressLabel(send, evalPage, "Goals");
      await waitFor(send, "document.body.innerText.includes('Emergency fund') && document.body.innerText.includes('$8,400') ? 'yes' : ''", `goals ${width}`);
      await pointerClick(send, evalPage, "document.querySelector(\"a[href='/finance/goals/emergency-fund']\")");
      await waitFor(send, "document.body.innerText.includes('Emergency savings') && document.body.innerText.includes('$220') ? 'yes' : ''", `goal ${width}`);
      // Caps are a sheet over Spending's week view (FO, Dec 6); the old caps link opens it there, keeping the week.
      await navigateTo(send, `${base()}/finance/caps?asOf=${encodeURIComponent(AS_OF)}&week=2026-11-09`);
      await waitFor(send, capsSettled, `caps sheet ${width}`);
      assert.equal(await evalPage(send, "location.pathname"), "/finance/spending");
      const capsSearch = new URLSearchParams(String(await evalPage(send, "location.search")));
      assert.equal(capsSearch.get("period"), "week");
      assert.equal(capsSearch.get("edit"), "caps");
      assert.equal(capsSearch.get("week"), "2026-11-09");
      const diningNow = Number(await evalPage(send, "document.getElementById('cap-dining-out').value"));
      const groceriesNow = Number(await evalPage(send, "document.getElementById('cap-groceries').value"));
      const movedDining = String(diningNow - 10);
      const movedGroceries = String(groceriesNow + 10);
      await replaceCap(send, "cap-dining-out", movedDining);
      await replaceCap(send, "cap-groceries", movedGroceries);
      await pressLabel(send, evalPage, "Save", inSheet);
      const over = `$${92 - Number(movedDining)} over`;
      // Save closes the sheet on Spending's week, which now shows the new cap; Now's Dining Out tile agrees.
      await waitFor(send, `!document.querySelector('[data-caps]') && !location.search.includes('edit=') && document.querySelector("[data-rows='capped']")?.innerText.includes(${JSON.stringify(over)}) ? 'yes' : ''`, `saved ${width}`);
      await navigateTo(send, `${base()}/finance?asOf=${encodeURIComponent(AS_OF)}`);
      const tileOver = `Dining Out $${92 - Number(movedDining)} over $${movedDining}`;
      await waitFor(send, `[...document.querySelectorAll('[data-buckets] .fill-tile')].some((node) => node.innerText.replace(/\\s+/g, ' ').includes(${JSON.stringify(tileOver)})) ? 'yes' : ''`, `now after save ${width}`);
      await navigateTo(send, `${base()}/finance/caps?asOf=${encodeURIComponent(AS_OF)}&week=2026-11-09`);
      await waitFor(send, capsSettled, `caps again ${width}`);
      await replaceCap(send, "cap-dining-out", String(Number(movedDining) + 20));
      await pressLabel(send, evalPage, "Save", inSheet);
      await waitFor(send, "document.body.innerText.includes('That total has to stay $390.') ? 'yes' : ''", `over move ${width}`);
      await replaceCap(send, "cap-dining-out", "nope");
      await pressLabel(send, evalPage, "Save", inSheet);
      await waitFor(send, "document.body.innerText.includes('Enter an amount.') ? 'yes' : ''", `invalid ${width}`);
      await replaceCap(send, "cap-dining-out", "-5");
      await pressLabel(send, evalPage, "Save", inSheet);
      await waitFor(send, "document.body.innerText.includes('Can’t be negative.') ? 'yes' : ''", `negative ${width}`);
      await pressLabel(send, evalPage, "Cancel");
      await waitFor(send, `!document.querySelector('[data-caps]') && location.pathname === '/finance/spending' && !location.search.includes('edit=') && document.querySelector("[data-rows='capped']")?.innerText.includes(${JSON.stringify(over)}) ? 'yes' : ''`, `cancel ${width}`);
      await navigateTo(send, `${base()}/finance?asOf=${encodeURIComponent(AS_OF)}`);
      await waitFor(send, NOW_READY, `now again ${width}`);
      // Offline keeps the last numbers and says when they are from.
      await send("Network.emulateNetworkConditions", { offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0 });
      await evalPage(send, "window.dispatchEvent(new Event('offline')); 'yes'");
      await waitFor(send, "/^Offline\\. Showing \\d{1,2}:\\d{2}\\s?[AP]M\\.$/.test(document.querySelector(\"[data-offline='offline']\")?.innerText.trim() || '') && document.querySelector('[data-hero=\"safe\"]') ? 'yes' : ''", `offline ${width}`);
      await evalPage(
        send,
        `(() => {
          const orig = window.fetch;
          window.fetch = (input, init) => {
            const url = String(input && input.url ? input.url : input);
            if (url.includes("/api/finance/overview")) return new Promise((resolve) => setTimeout(() => resolve(orig(input, init)), 1200));
            return orig(input, init);
          };
          return "yes";
        })()`,
      );
      await send("Network.emulateNetworkConditions", { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
      await evalPage(send, "window.dispatchEvent(new Event('online')); 'yes'");
      await waitFor(send, "!document.querySelector('[data-offline]') && document.querySelector('[data-hero=\"safe\"]') ? 'yes' : ''", `online ${width}`, 20000);
      assert.equal(await evalPage(send, "document.body.innerText.includes('Dining Out') ? 'yes' : 'no'"), "yes");
    }
    ws.close();
  } finally {
    await stopProcess(chrome);
    await stopProcess(child);
    await release();
  }
});

test("finance add, recategorize, transfer, income, and refund at 390 and 1280", { skip }, async () => {
  const cookie = await boot();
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
    const cooked = await send("Network.setCookie", { name: "joehub_session", value: cookie, url: `${base()}/`, httpOnly: true });
    assert.equal(cooked.result?.success, true);

    for (const width of [390, 1280]) {
      const layout = width === 390 ? "sheet" : "panel";
      const name = width === 390 ? "Corner cafe" : "Desk lunch";
      await send("Emulation.setDeviceMetricsOverride", { width, height: 900, deviceScaleFactor: 1, mobile: width < 500 });
      // Overview is always the current week, so the empty past week is checked on Transactions.
      await navigateTo(send, `${base()}/finance/transactions?week=2026-10-19&asOf=${encodeURIComponent(AS_OF)}`);
      await waitFor(send, `document.body.innerText.includes('Nothing these 7 days') && document.querySelector('[data-layout]')?.getAttribute('data-layout') === '${layout}' ? 'yes' : ''`, `empty list ${width}`);
      await navigateTo(send, `${base()}/finance/transactions?week=2026-11-09&asOf=${encodeURIComponent(AS_OF)}`);
      await waitFor(send, `document.body.innerText.includes("Joe's Pizza") && document.querySelector('[data-layout]')?.getAttribute('data-layout') === '${layout}' ? 'yes' : ''`, `list ${width}`);
      await pressLabel(send, evalPage, "Add expense or income");
      await waitFor(send, "document.getElementById('txn-payee') ? 'yes' : ''", `add ${width}`);
      assert.equal(await evalPage(send, sheetDock), width === 1280 ? "side" : "bottom");
      await pressLabel(send, evalPage, "Save", inSheet);
      await waitFor(send, "document.body.innerText.includes('Enter a name.') ? 'yes' : ''", `invalid ${width}`);
      await replaceCap(send, "txn-payee", "Nope");
      await replaceCap(send, "txn-amount", "4.00");
      await pressLabel(send, evalPage, "Close", inSheet);
      await waitFor(send, "document.getElementById('txn-payee') ? '' : 'closed'", `cancel ${width}`);
      assert.equal(await evalPage(send, "document.body.innerText.includes('Nope') ? 'yes' : 'no'"), "no");
      await pressLabel(send, evalPage, "Add expense or income");
      await waitFor(send, "document.getElementById('txn-payee') ? 'yes' : ''", `add again ${width}`);
      await replaceCap(send, "txn-payee", name);
      await replaceCap(send, "txn-amount", "12.50");
      await pressLabel(send, evalPage, "Uncategorized", inSheet);
      await pressLabel(send, evalPage, "Save", inSheet);
      await waitFor(send, `document.body.innerText.includes(${JSON.stringify(name)}) && document.body.innerText.includes('Uncategorized') && !document.querySelector('[role=dialog]') ? 'yes' : ''`, `saved ${width}`);
      await reloadPage(send);
      await waitFor(send, `document.body.innerText.includes(${JSON.stringify(name)}) ? 'yes' : ''`, `reloaded ${width}`);
      await openTxnEdit(send, `[...document.querySelectorAll('[data-txn]')].find((el) => el.getAttribute('aria-label') === ${JSON.stringify(name)})`, name);
      assert.equal(await evalPage(send, sheetDock), width === 1280 ? "side" : "bottom");
      await pressLabel(send, evalPage, "Groceries", inSheet);
      await pressLabel(send, evalPage, "Save", inSheet);
      await waitFor(send, `!document.getElementById('txn-payee') && [...document.querySelectorAll('[data-txn]')].some((el) => el.getAttribute('aria-label') === ${JSON.stringify(name)} && el.innerText.includes('Groceries')) ? 'yes' : ''`, `groceries ${width}`);
      await closeTxnPanel(send);
      assert.equal(await evalPage(send, "document.querySelector('[role=dialog]') ? 'open' : 'none'"), "none");
      if (width === 390) {
        await openTxnEdit(send, "[...document.querySelectorAll('[data-txn]')].find((el) => el.getAttribute('aria-label') === 'SQ *DEMO VENDOR')", "SQ *DEMO VENDOR");
        await pressLabel(send, evalPage, "Transfer", inSheet);
        await pressLabel(send, evalPage, "Save", inSheet);
        await waitFor(send, "!document.getElementById('txn-payee') && [...document.querySelectorAll('[data-txn]')].some((el) => el.getAttribute('aria-label') === 'SQ *DEMO VENDOR' && el.innerText.includes('Transfer')) ? 'yes' : ''", "transfer");
        await closeTxnPanel(send);
        const before = await evalPage(send, `fetch('/api/finance/overview?asOf=${encodeURIComponent(AS_OF)}&week=2026-11-09').then((response) => response.json()).then((body) => body.month.spentCents)`);
        await pressLabel(send, evalPage, "Add expense or income");
        await waitFor(send, "document.getElementById('txn-payee') ? 'yes' : ''", "income form");
        await replaceCap(send, "txn-payee", "Side gig");
        await replaceCap(send, "txn-amount", "50.00");
        await pressLabel(send, evalPage, "Income", inSheet);
        await pressLabel(send, evalPage, "Save", inSheet);
        await waitFor(send, "document.body.innerText.includes('Side gig') && document.body.innerText.includes('Income') && !document.querySelector('[role=dialog]') ? 'yes' : ''", "income");
        const after = await evalPage(send, `fetch('/api/finance/overview?asOf=${encodeURIComponent(AS_OF)}&week=2026-11-09').then((response) => response.json()).then((body) => body.month.spentCents)`);
        assert.equal(after, before);
        await pressLabel(send, evalPage, "Add expense or income");
        await waitFor(send, "document.getElementById('txn-payee') ? 'yes' : ''", "refund form");
        await replaceCap(send, "txn-payee", "Mug return");
        await replaceCap(send, "txn-amount", "4.00");
        await pressLabel(send, evalPage, "Refund", inSheet);
        await pressLabel(send, evalPage, "Dining Out", inSheet);
        await pressLabel(send, evalPage, "Save", inSheet);
        await waitFor(send, "document.body.innerText.includes('Mug return') && !document.querySelector('[role=dialog]') ? 'yes' : ''", "refund");
        await send("Network.emulateNetworkConditions", { offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0 });
        await evalPage(send, "window.dispatchEvent(new Event('offline')); 'yes'");
        await waitFor(send, "document.body.innerText.includes('Can’t edit offline') ? 'yes' : ''", "txn offline");
        assert.equal(await evalPage(send, "[...document.querySelectorAll('button')].some((el) => el.getAttribute('aria-label') === 'Add expense or income' && el.disabled) ? 'yes' : 'no'"), "yes");
        await send("Network.emulateNetworkConditions", { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
        await evalPage(send, "window.dispatchEvent(new Event('online')); 'yes'");
      }
    }
    ws.close();
  } finally {
    await stopProcess(chrome);
    await stopProcess(child);
    await release();
  }
});

test("finance corrections survive a ledger refresh until reset at 390 and 1280", { skip }, async () => {
  const cookie = await boot();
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
    const cooked = await send("Network.setCookie", { name: "joehub_session", value: cookie, url: `${base()}/`, httpOnly: true });
    assert.equal(cooked.result?.success, true);
    const shellButton = "[...document.querySelectorAll('button')].find((el) => el.getAttribute('aria-label') === 'Shell (example)' || el.getAttribute('aria-label') === 'Edit Shell (example)')";

    for (const width of [390, 1280]) {
      const layout = width === 390 ? "sheet" : "panel";
      await send("Emulation.setDeviceMetricsOverride", { width, height: 900, deviceScaleFactor: 1, mobile: width < 500 });
      await navigateTo(send, `${base()}/finance/transactions?week=2026-11-09&asOf=${encodeURIComponent(AS_OF)}`);
      await waitFor(send, `document.body && document.body.innerText.includes("Joe's Pizza") && document.querySelector('[data-layout]')?.getAttribute('data-layout') === '${layout}' ? 'yes' : ''`, `list ${width}`);
      await openTxnEdit(send, shellButton, "Shell (example)");
      assert.equal(await evalPage(send, sheetDock), width === 1280 ? "side" : "bottom");
      // A real correction: the seed row is already corrected to Gas & Transport at $22.18, and Save waits for a change.
      await replaceCap(send, "txn-amount", "21.18");
      await pressLabel(send, evalPage, "Gas & Transport", inSheet);
      await pressLabel(send, evalPage, "Save correction", inSheet);
      await waitFor(send, "document.body.innerText.includes('Corrected') && !document.getElementById('txn-payee') ? 'yes' : ''", `kept ${width}`);
      await closeTxnPanel(send);
      await pointerClick(send, evalPage, shellButton);
      await waitFor(send, txnSettled(), `shell panel ${width}`);
      await waitFor(send, "document.body.innerText.includes('Original from Ledger') && document.body.innerText.includes('Shopping · −$22.18') ? 'yes' : ''", `original ${width}`);
      await closeTxnPanel(send);
      await waitFor(send, "document.getElementById('txn-payee') ? '' : 'closed'", `closed ${width}`);
      const posted = await evalPage(send, "fetch('/api/finance/ledger/simulate-refresh', { method: 'POST' }).then((response) => response.status)");
      assert.equal(posted, 200);
      await reloadPage(send);
      await waitFor(send, "document.body.innerText.includes('Ledger updated') ? 'yes' : ''", `conflict row ${width}`);
      await pointerClick(send, evalPage, shellButton);
      await waitFor(send, txnSettled(), `conflict panel ${width}`);
      await waitFor(send, "document.body.innerText.includes('Ledger updated') && document.body.innerText.includes('Latest Ledger import') && document.body.innerText.includes('Shopping · −$24.18') && document.body.innerText.includes('Gas & Transport · −$21.18') ? 'yes' : ''", `conflict ${width}`);
      await pressLabel(send, evalPage, "Reset to Ledger…");
      await waitFor(send, "document.body.innerText.includes('Reset to Ledger?') ? 'yes' : ''", `confirm ${width}`);
      await pressLabel(send, evalPage, "Cancel");
      await waitFor(send, "document.body.innerText.includes('Ledger updated') && !document.body.innerText.includes('Reset to Ledger?') ? 'yes' : ''", `canceled ${width}`);
      await pressLabel(send, evalPage, "Reset to Ledger…");
      await pressLabel(send, evalPage, "Reset");
      await waitFor(send, "document.body.innerText.includes('$24.18') && !document.body.innerText.includes('Ledger updated') && !document.body.innerText.includes('Reset to Ledger?') ? 'yes' : ''", `reset ${width}`);
      await reloadPage(send);
      await waitFor(send, "document.body.innerText.includes('Shell (example)') && document.body.innerText.includes('$24.18') && !document.body.innerText.includes('Ledger updated') ? 'yes' : ''", `held ${width}`);
    }
    ws.close();
  } finally {
    await stopProcess(chrome);
    await stopProcess(child);
    await release();
  }
});

test("now ignores a week link, a changed bill shows on a later refresh, and spending steps back a week", { skip }, async () => {
  const cookie = await boot();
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
    const cooked = await send("Network.setCookie", { name: "joehub_session", value: cookie, url: `${base()}/`, httpOnly: true });
    assert.equal(cooked.result?.success, true);
    await send("Emulation.setDeviceMetricsOverride", { width: 390, height: 900, deviceScaleFactor: 1, mobile: true });
    const clock = encodeURIComponent(AS_OF);

    // A stale week in the link (Caps and Spending used to send one) still shows this week on Now.
    await navigateTo(send, `${base()}/finance?week=2026-11-02&asOf=${clock}`);
    await waitFor(send, NOW_READY, "now despite a week link");
    assert.match(String(await evalPage(send, "[...document.querySelectorAll('[data-buckets] .fill-tile[data-over=\"true\"]')].map((node) => node.innerText.replace(/\\s+/g, ' ')).join('|')")), /Dining Out \$12 over \$80/);
    assert.equal(await evalPage(send, "document.body.innerText.includes('Nov 2–8') ? 'yes' : 'no'"), "no");

    // The calendar strip names the bill due on a day; a later refresh picks up a bill changed elsewhere.
    await pointerClick(send, evalPage, "document.querySelector('[data-day=\"2026-11-12\"]')");
    await waitFor(send, "(document.querySelector('[data-day-events]')?.innerText || '').replace(/\\s+/g, ' ').includes('Streaming Club (example) −$47') ? 'yes' : ''", "bill on its day");
    const changed = await evalPage(send, `fetch('/api/finance/bills/bill-stream?asOf=${clock}', { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ amountCents: 5_675 }) }).then((response) => response.status)`);
    assert.equal(changed, 200);
    await evalPage(send, "(() => { const real = Date.now.bind(Date); Date.now = () => real() + 10_000; document.dispatchEvent(new Event('visibilitychange')); return 'yes'; })()");
    await waitFor(send, "(document.querySelector('[data-day-events]')?.innerText || '').replace(/\\s+/g, ' ').includes('Streaming Club (example) −$57') ? 'yes' : ''", "bill refreshed");

    // Spending's week view steps back to a past week and shows that week against the caps.
    await navigateTo(send, `${base()}/finance/spending?period=week&asOf=${clock}`);
    await waitFor(send, "document.querySelector('[data-week=\"2026-11-09\"]') && document.body.innerText.includes('This week') ? 'yes' : ''", "spending this week");
    assert.equal(await evalPage(send, "document.querySelector(\"[aria-label='Next week, unavailable']\")?.disabled ? 'yes' : 'no'"), "yes");
    await pressLabel(send, evalPage, "Previous week");
    await waitFor(send, "document.querySelector('[data-week=\"2026-11-02\"]') && document.body.innerText.includes('Nov 2–8') && document.querySelector('[data-week-capped=\"51400\"][data-week-total=\"74057\"]') && document.body.innerText.includes('$740.57 spent in all') && document.body.innerText.includes('$76 over') ? 'yes' : ''", "previous week");
    assert.match(String(await evalPage(send, "location.search")), /week=2026-11-02/);
    await pressLabel(send, evalPage, "Next week");
    await waitFor(send, "document.querySelector('[data-week=\"2026-11-09\"]') && document.body.innerText.includes('This week') ? 'yes' : ''", "back to this week");

    // Edit caps opens its sheet over the week view, and Cancel leaves the week view as it was.
    await pressLabel(send, evalPage, "Edit caps");
    await waitFor(send, capsSettled, "caps from spending");
    assert.match(String(await evalPage(send, "location.search")), /(^\?|&)edit=caps(&|$)/);
    await pressLabel(send, evalPage, "Cancel");
    await waitFor(send, "!document.querySelector('[data-caps]') && location.pathname === '/finance/spending' && !location.search.includes('edit=') && document.querySelector('[data-week=\"2026-11-09\"]') && document.querySelector('[data-period-option=\"week\"]')?.getAttribute('aria-pressed') === 'true' ? 'yes' : ''", "caps back to spending");
    ws.close();
  } finally {
    await stopProcess(chrome);
    await stopProcess(child);
    await release();
  }
});

test("spending week arrows step back eight weeks in a row, and a failed week shows Retry without killing the arrows", { skip }, async () => {
  const cookie = await boot();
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
    const cooked = await send("Network.setCookie", { name: "joehub_session", value: cookie, url: `${base()}/`, httpOnly: true });
    assert.equal(cooked.result?.success, true);
    await send("Emulation.setDeviceMetricsOverride", { width: 390, height: 900, deviceScaleFactor: 1, mobile: true });
    await navigateTo(send, `${base()}/finance/spending?period=week&asOf=${encodeURIComponent(AS_OF)}`);
    await waitFor(send, "document.querySelector('[data-week=\"2026-11-09\"]') ? 'yes' : ''", "this week");
    // Count API calls from here on: each step should cost one categories read, nothing else.
    await evalPage(
      send,
      `(() => {
        const orig = window.fetch;
        window.__api = [];
        window.__failWeek = 0;
        window.fetch = (input, init) => {
          const url = String(input && input.url ? input.url : input);
          if (url.includes("/api/")) window.__api.push(url.replace(/\\?.*$/, ""));
          if (url.includes("/api/finance/categories?") && window.__failWeek > 0) {
            window.__failWeek -= 1;
            return Promise.resolve(new Response(JSON.stringify({ detail: "unavailable" }), { status: 503, headers: { "content-type": "application/json" } }));
          }
          return orig(input, init);
        };
        return "yes";
      })()`,
    );
    const steps = [
      ["2026-11-02", "Nov 2–8"],
      ["2026-10-26", "Oct 26–Nov 1"],
      ["2026-10-19", "Oct 19–25"],
      ["2026-10-12", "Oct 12–18"],
      ["2026-10-05", "Oct 5–11"],
      ["2026-09-28", "Sep 28–Oct 4"],
      ["2026-09-21", "Sep 21–27"],
      ["2026-09-14", "Sep 14–20"],
    ];
    for (const [week, label] of steps) {
      await pressLabel(send, evalPage, "Previous week");
      await waitFor(
        send,
        `(() => { const box = document.querySelector('[data-week="${week}"]'); return box && !box.hasAttribute('aria-busy') && box.querySelector('h2')?.innerText.trim() === ${JSON.stringify(label)} && location.search.includes('week=${week}') ? 'yes' : ''; })()`,
        `step to ${week}`,
        15000,
      );
    }
    const calls = await evalPage(send, "JSON.stringify(window.__api)");
    assert.deepEqual(JSON.parse(calls), steps.map(() => "/api/finance/categories"));

    // A failed step shows the week's own error with Retry, labelled with the week asked for; Retry recovers.
    await evalPage(send, "window.__failWeek = 1; 'yes'");
    await pressLabel(send, evalPage, "Previous week");
    await waitFor(send, "document.querySelector('[data-state=\"error\"]') && document.querySelector('[data-week-wanted=\"2026-09-07\"] h2')?.innerText.includes('Sep 7–13') ? 'yes' : ''", "week error");
    await pressLabel(send, evalPage, "Retry");
    await waitFor(send, "document.querySelector('[data-week=\"2026-09-07\"]') && !document.querySelector('[data-state=\"error\"]') ? 'yes' : ''", "retry recovers");

    // After another failure the arrows still work: stepping on loads the next week.
    await evalPage(send, "window.__failWeek = 1; 'yes'");
    await pressLabel(send, evalPage, "Previous week");
    await waitFor(send, "document.querySelector('[data-state=\"error\"]') ? 'yes' : ''", "second error");
    await pressLabel(send, evalPage, "Previous week");
    await waitFor(send, "document.querySelector('[data-week=\"2026-08-24\"]') && !document.querySelector('[data-state=\"error\"]') ? 'yes' : ''", "arrows alive after error");
    await pressLabel(send, evalPage, "Next week");
    await waitFor(send, "document.querySelector('[data-week=\"2026-08-31\"]') ? 'yes' : ''", "next after error");
    ws.close();
  } finally {
    await stopProcess(chrome);
    await stopProcess(child);
    await release();
  }
});
