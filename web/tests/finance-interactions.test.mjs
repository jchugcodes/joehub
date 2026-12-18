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
const panelSettled = `(() => { const panel = document.querySelector("[data-overlay='panel'][data-state='open']"); if (!panel) return ""; const box = panel.getBoundingClientRect(); return box.width > 200 && box.right <= window.innerWidth + 2 && Math.abs(new DOMMatrix(getComputedStyle(panel).transform).m41) < 1 ? "yes" : ""; })()`;

// A transaction's panel is up and still: open, no finite animation running, and on screen. With a form sheet
// (Edit), the [data-sheet] box must be on screen too: the panel can report open while it is parked off-screen.
const txnSettled = (form) => `(() => { const panel = document.querySelector("[data-overlay='panel'][data-state='open']${form ? "[data-sheet]" : ""}"); if (!panel) return ""; if (document.getAnimations().some((animation) => animation.playState === "running" && animation.effect && animation.effect.getTiming().iterations !== Infinity)) return ""; const box = panel.getBoundingClientRect(); const form = ${form ? "document.getElementById('txn-form')?.getBoundingClientRect()" : "null"}; if (${form ? "!form || form.left < box.left - 1 || form.right > box.right + 1" : "false"}) return ""; return box.width > 200 && box.left >= -1 && box.right <= window.innerWidth + 2 && box.top >= -1 && box.top < window.innerHeight - 100 ? "yes" : ""; })()`;
const txnClosed = "!document.querySelector(\"[data-overlay='panel']\") && !location.search.includes('txn=') ? 'yes' : ''";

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

/** Tap a transaction row, wait for its panel to settle, then tap Edit and wait for the form sheet. */
async function openTxnEdit(send, finder, payee) {
  await pointerClick(send, evalPage, finder);
  await waitFor(send, txnSettled(false), `panel ${payee}`);
  await waitFor(send, `document.querySelector('[data-txn-detail]') && document.querySelector('[data-txn-action="edit"]') ? 'yes' : ''`, `detail ${payee}`);
  await pressLabel(send, evalPage, "Edit");
  await waitFor(send, `document.getElementById('txn-payee')?.value === ${JSON.stringify(payee)} ? 'yes' : ''`, `edit ${payee}`);
  await waitFor(send, txnSettled(true), `edit sheet ${payee}`);
}

async function closeTxnPanel(send) {
  await pressLabel(send, evalPage, "Close");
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

test("finance week, chart, goals, caps, and offline reconnect at 390 and 1280", { skip }, async () => {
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
      await waitFor(send, "document.body && document.body.innerText.includes('Dining Out $') && document.body.innerText.includes('This week') ? 'yes' : ''", `overview ${width}`);
      if (width === 390) assert.equal(await evalPage(send, "document.querySelector('[data-row=\"week\"]')?.innerText.includes('Dining Out $12 over') ? 'yes' : 'no'"), "yes");
      // The calm Overview: one swipeable headline of five cards and six rows (the quiet Next 30 days row is the sixth), no caps grid on the surface.
      // FR: Available to spend shows only once it is live; the synthetic checking balance is stale, so it stays hidden.
      await waitFor(send, "document.querySelector('[data-setaside-state=\"stale\"]') ? 'yes' : ''", `set-aside read ${width}`);
      assert.equal(await evalPage(send, "document.querySelectorAll('[data-row]').length"), 6);
      assert.equal(await evalPage(send, "document.querySelector('[data-row=\"flow\"]')?.innerText.includes('Left over this month') ? 'yes' : 'no'"), "yes");
      assert.equal(await evalPage(send, "[...document.querySelectorAll('[data-carousel=\"headline\"] [data-card]')].map((node) => node.getAttribute('data-card')).join(',')"), "netWorth,cash,debt,spent,income");
      assert.equal(await evalPage(send, "document.querySelector('[data-flow]') ? 'yes' : 'no'"), "no");
      await waitFor(send, "document.querySelector('[data-row=\"bills\"]')?.innerText.includes('next Streaming Club (example), Nov 12') ? 'yes' : ''", `bills row ${width}`);
      if (width === 390) {
        await pointerClick(send, evalPage, "document.querySelector('[data-row=\"flow\"] button')");
        await waitFor(send, panelSettled, "flow panel open");
        await waitFor(send, "document.querySelector('[data-flow]')?.getAttribute('data-period') === 'Month' && document.querySelector('[data-flow-net]')?.getAttribute('data-income') === '235000' && document.querySelector('[data-flow-net]')?.textContent.includes('+$1,224') ? 'yes' : ''", "november totals");
        await pointerClick(send, evalPage, "document.querySelector('[data-flow-card=\"2026-10\"]')");
        await waitFor(send, "document.querySelector('[data-flow-net]')?.textContent.includes('$420 over') && document.querySelector('[data-flow-net]')?.getAttribute('data-spent') === '512000' ? 'yes' : ''", "october totals");
        assert.equal(await evalPage(send, "document.querySelector('[data-flow-card=\"2026-10\"]')?.getAttribute('data-over')"), "true");
        assert.equal(await evalPage(send, "document.querySelector('[data-flow-card=\"2026-10\"]')?.getAttribute('aria-pressed')"), "true");
        await pressLabel(send, evalPage, "Week");
        await waitFor(send, "document.querySelector('[data-flow]')?.getAttribute('data-period') === 'Week' && document.querySelector('[data-flow-card=\"2026-10-26\"]')?.getAttribute('data-over') === 'true' && document.querySelector('[data-flow-net]')?.textContent.includes('+$1,224') ? 'yes' : ''", "week totals");
        assert.equal(await evalPage(send, "document.querySelector('[data-flow-card=\"2026-11-09\"]')?.getAttribute('aria-pressed')"), "true");
        await pressLabel(send, evalPage, "Quarter");
        await waitFor(send, "document.querySelector('[data-flow]')?.getAttribute('data-period') === 'Quarter' && document.querySelector('[data-flow-net]')?.textContent.includes('+$804') ? 'yes' : ''", "quarter totals");
        await pressLabel(send, evalPage, "Year");
        await waitFor(send, "document.querySelector('[data-flow]')?.getAttribute('data-period') === 'Year' && document.querySelector('[data-flow-card=\"2025\"]')?.getAttribute('data-over') === 'true' ? 'yes' : ''", "year totals");
        await pressLabel(send, evalPage, "Month");
        await pointerClick(send, evalPage, "document.querySelector('[data-flow-card=\"2026-11\"]')");
        await pressLabel(send, evalPage, "Close");
        await waitFor(send, "!document.querySelector('[data-flow]') ? 'yes' : ''", `flow closed ${width}`);
        // The open panel lives in the URL, so history back (the iPhone back swipe) closes it and stays on Overview.
        await pointerClick(send, evalPage, "document.querySelector('[data-row=\"flow\"] button')");
        await waitFor(send, panelSettled, "flow panel reopened");
        assert.match(String(await evalPage(send, "location.search")), /(^\?|&)panel=flow(&|$)/);
        await evalPage(send, "history.back(); 'yes'");
        await waitFor(send, "!document.querySelector('[data-flow]') && !document.querySelector(\"[data-overlay='panel']\") && location.pathname === '/finance' && !location.search.includes('panel=') && document.querySelector('[data-row=\"flow\"]') ? 'yes' : ''", "flow closed on back");
      }
      const weekHref = String(await evalPage(send, "document.querySelector('[data-row=\"week\"] a')?.getAttribute('href') || ''"));
      assert.match(weekHref, /^\/finance\/spending\?period=week&asOf=/);
      // The API allows 60 calls a minute, so the heavier page hops run once, at phone width.
      if (width === 390) {
        await pointerClick(send, evalPage, "document.querySelector('[data-row=\"week\"] a')");
        await waitFor(send, "document.querySelector('[data-period-option=\"week\"]')?.getAttribute('aria-pressed') === 'true' && document.body.innerText.includes('Dining Out') && document.body.innerText.includes('Edit caps') ? 'yes' : ''", `week row ${width}`);
        await navigateTo(send, `${base()}/finance?asOf=${encodeURIComponent(AS_OF)}`);
      }
      // The net worth card: the shared pills move its chart, and its change line follows the period.
      await waitFor(send, "document.querySelector('[data-dot=\"netWorth\"]') ? 'yes' : ''", `back ${width}`);
      await pointerClick(send, evalPage, "document.querySelector('[data-dot=\"netWorth\"]')");
      await waitFor(send, "document.querySelector(\"[data-headline='netWorth'] [data-card='netWorth'] [data-chart='YTD']\") ? 'yes' : ''", `net worth card ${width}`);
      const NW = "[data-card='netWorth']";
      await pressLabel(send, evalPage, "1W");
      // The chart animates for 300ms between periods; read it only once it has settled on the new points.
      await waitFor(send, `document.querySelector("${NW} [data-chart='1W'][data-settled='true']") ? 'yes' : ''`, `pill ${width}`);
      const weekPoints = String(await evalPage(send, `document.querySelector("${NW} [data-chart]")?.getAttribute('data-points') || ''`));
      assert.equal(weekPoints, "-12941000,-12936000,-12930000,-12924000,-12919164");
      await waitFor(send, `document.querySelector("${NW} [data-change]")?.innerText.includes('+$218.36 (+0.2%)') ? 'yes' : ''`, `week change ${width}`);
      assert.equal(await evalPage(send, `document.querySelector("${NW} [data-change]")?.getAttribute('data-tone') || ''`), "good");
      assert.equal(await evalPage(send, `document.querySelector("${NW} [data-chart]")?.getAttribute('data-baseline') || ''`), "false");
      await pressLabel(send, evalPage, "All");
      await waitFor(send, `document.querySelector("${NW} [data-chart='All'][data-settled='true']") ? 'yes' : ''`, `all ${width}`);
      const allPoints = String(await evalPage(send, `document.querySelector("${NW} [data-chart]")?.getAttribute('data-points') || ''`)).split(",");
      assert.equal(allPoints[0], "2240000");
      assert.equal(allPoints.at(-1), "-12919164");
      assert.equal(allPoints.includes("0"), false);
      await waitFor(send, `(() => { const node = document.querySelector("${NW} [data-change]"); return node && node.innerText.includes('\\u2212$151,591.64') && !node.innerText.includes('%') && node.getAttribute('data-tone') === 'bad' ? 'yes' : ''; })()`, `all change ${width}`);
      assert.equal(await evalPage(send, `document.querySelector("${NW} [data-chart]")?.getAttribute('data-baseline') || ''`), "true");
      assert.equal(await evalPage(send, `document.querySelector("${NW} [data-chart] [data-zero]")?.textContent || ''`), "0");
      // The number opens Accounts; there is no separate net worth panel any more.
      assert.match(String(await evalPage(send, "document.querySelector('[data-open=\"netWorth\"]')?.getAttribute('href') || ''")), /^\/finance\/accounts\?asOf=/);
      assert.equal(await evalPage(send, "document.querySelector('[data-panel=\"net-worth\"]') ? 'yes' : 'no'"), "no");
      await pressLabel(send, evalPage, "YTD");
      await waitFor(send, `document.querySelector("${NW} [data-chart='YTD'][data-settled='true']") ? 'yes' : ''`, `ytd again ${width}`);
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
      await pressLabel(send, evalPage, "Save");
      const over = `$${92 - Number(movedDining)} over`;
      // Save closes the sheet on Spending's week, which now shows the new cap; Overview's This week row agrees.
      await waitFor(send, `!document.querySelector('[data-caps]') && !location.search.includes('edit=') && document.querySelector("[data-rows='capped']")?.innerText.includes(${JSON.stringify(over)}) ? 'yes' : ''`, `saved ${width}`);
      await navigateTo(send, `${base()}/finance?asOf=${encodeURIComponent(AS_OF)}`);
      await waitFor(send, `document.querySelector('[data-row="week"]')?.innerText.includes(${JSON.stringify(over)}) ? 'yes' : ''`, `overview after save ${width}`);
      await navigateTo(send, `${base()}/finance/caps?asOf=${encodeURIComponent(AS_OF)}&week=2026-11-09`);
      await waitFor(send, capsSettled, `caps again ${width}`);
      await replaceCap(send, "cap-dining-out", String(Number(movedDining) + 20));
      await pressLabel(send, evalPage, "Save");
      await waitFor(send, "document.body.innerText.includes('That total has to stay $390.') ? 'yes' : ''", `over move ${width}`);
      await replaceCap(send, "cap-dining-out", "nope");
      await pressLabel(send, evalPage, "Save");
      await waitFor(send, "document.body.innerText.includes('Enter an amount.') ? 'yes' : ''", `invalid ${width}`);
      await replaceCap(send, "cap-dining-out", "-5");
      await pressLabel(send, evalPage, "Save");
      await waitFor(send, "document.body.innerText.includes('Can’t be negative.') ? 'yes' : ''", `negative ${width}`);
      await pressLabel(send, evalPage, "Cancel");
      await waitFor(send, `!document.querySelector('[data-caps]') && location.pathname === '/finance/spending' && !location.search.includes('edit=') && document.querySelector("[data-rows='capped']")?.innerText.includes(${JSON.stringify(over)}) ? 'yes' : ''`, `cancel ${width}`);
      await navigateTo(send, `${base()}/finance?asOf=${encodeURIComponent(AS_OF)}`);
      await waitFor(send, "document.querySelector('[data-ready=\"true\"]') && document.body.innerText.includes('Dining Out') ? 'yes' : ''", `overview again ${width}`);
      await send("Network.emulateNetworkConditions", { offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0 });
      await evalPage(send, "window.dispatchEvent(new Event('offline')); 'yes'");
      await waitFor(send, "document.querySelector(\"[data-link='offline']\")?.textContent.includes('Offline') ? 'yes' : ''", `offline ${width}`);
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
      await waitFor(send, "document.querySelector(\"[data-link='reconnecting']\") ? 'yes' : ''", `reconnecting ${width}`, 20000);
      await waitFor(send, "document.querySelector(\"[data-link='back']\")?.innerText.includes('Back online') ? 'yes' : ''", `online ${width}`, 20000);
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
      await waitFor(send, `document.body.innerText.includes('No transactions this week') && document.querySelector('[data-layout]')?.getAttribute('data-layout') === '${layout}' ? 'yes' : ''`, `empty list ${width}`);
      await navigateTo(send, `${base()}/finance/transactions?week=2026-11-09&asOf=${encodeURIComponent(AS_OF)}`);
      await waitFor(send, `document.body.innerText.includes("Joe's Pizza") && document.querySelector('[data-layout]')?.getAttribute('data-layout') === '${layout}' ? 'yes' : ''`, `list ${width}`);
      await pressLabel(send, evalPage, "Add expense or income");
      await waitFor(send, "document.getElementById('txn-payee') ? 'yes' : ''", `add ${width}`);
      assert.equal(await evalPage(send, "document.querySelector('[role=dialog]')?.tagName"), width === 1280 ? "ASIDE" : "DIV");
      await pressLabel(send, evalPage, "Save");
      await waitFor(send, "document.body.innerText.includes('Enter a name.') ? 'yes' : ''", `invalid ${width}`);
      await replaceCap(send, "txn-payee", "Nope");
      await replaceCap(send, "txn-amount", "4.00");
      await pressLabel(send, evalPage, "Cancel");
      await waitFor(send, "document.getElementById('txn-payee') ? '' : 'closed'", `cancel ${width}`);
      assert.equal(await evalPage(send, "document.body.innerText.includes('Nope') ? 'yes' : 'no'"), "no");
      await pressLabel(send, evalPage, "Add expense or income");
      await waitFor(send, "document.getElementById('txn-payee') ? 'yes' : ''", `add again ${width}`);
      await replaceCap(send, "txn-payee", name);
      await replaceCap(send, "txn-amount", "12.50");
      await pressLabel(send, evalPage, "Uncategorized");
      await pressLabel(send, evalPage, "Save");
      await waitFor(send, `document.body.innerText.includes(${JSON.stringify(name)}) && document.body.innerText.includes('Uncategorized') && !document.querySelector('[role=dialog]') ? 'yes' : ''`, `saved ${width}`);
      await reloadPage(send);
      await waitFor(send, `document.body.innerText.includes(${JSON.stringify(name)}) ? 'yes' : ''`, `reloaded ${width}`);
      await openTxnEdit(send, `[...document.querySelectorAll('[data-txn]')].find((el) => el.getAttribute('aria-label') === ${JSON.stringify(name)})`, name);
      assert.equal(await evalPage(send, "document.querySelector('[role=dialog]')?.parentElement?.closest('[data-overlay]')?.getAttribute('data-overlay')"), width === 1280 ? "desktop" : "phone");
      await pressLabel(send, evalPage, "Groceries");
      await pressLabel(send, evalPage, "Save");
      await waitFor(send, `!document.getElementById('txn-payee') && [...document.querySelectorAll('[data-txn]')].some((el) => el.getAttribute('aria-label') === ${JSON.stringify(name)} && el.querySelector('[data-txn-line]')?.innerText.includes('Groceries')) ? 'yes' : ''`, `groceries ${width}`);
      await closeTxnPanel(send);
      assert.equal(await evalPage(send, "document.querySelector('[role=dialog]') ? 'open' : 'none'"), "none");
      if (width === 390) {
        await openTxnEdit(send, "[...document.querySelectorAll('[data-txn]')].find((el) => el.getAttribute('aria-label') === 'SQ *DEMO VENDOR')", "SQ *DEMO VENDOR");
        await pressLabel(send, evalPage, "Transfer");
        await pressLabel(send, evalPage, "Save");
        await waitFor(send, "!document.getElementById('txn-payee') && [...document.querySelectorAll('[data-txn]')].some((el) => el.getAttribute('aria-label') === 'SQ *DEMO VENDOR' && el.querySelector('[data-txn-line]')?.innerText.includes('Transfer')) ? 'yes' : ''", "transfer");
        await closeTxnPanel(send);
        const before = await evalPage(send, `fetch('/api/finance/overview?asOf=${encodeURIComponent(AS_OF)}&week=2026-11-09').then((response) => response.json()).then((body) => body.month.spentCents)`);
        await pressLabel(send, evalPage, "Add expense or income");
        await waitFor(send, "document.getElementById('txn-payee') ? 'yes' : ''", "income form");
        await replaceCap(send, "txn-payee", "Side gig");
        await replaceCap(send, "txn-amount", "50.00");
        await pressLabel(send, evalPage, "Income");
        await pressLabel(send, evalPage, "Save");
        await waitFor(send, "document.body.innerText.includes('Side gig') && document.body.innerText.includes('Income') && !document.querySelector('[role=dialog]') ? 'yes' : ''", "income");
        const after = await evalPage(send, `fetch('/api/finance/overview?asOf=${encodeURIComponent(AS_OF)}&week=2026-11-09').then((response) => response.json()).then((body) => body.month.spentCents)`);
        assert.equal(after, before);
        await pressLabel(send, evalPage, "Add expense or income");
        await waitFor(send, "document.getElementById('txn-payee') ? 'yes' : ''", "refund form");
        await replaceCap(send, "txn-payee", "Mug return");
        await replaceCap(send, "txn-amount", "4.00");
        await pressLabel(send, evalPage, "Refund");
        await pressLabel(send, evalPage, "Dining Out");
        await pressLabel(send, evalPage, "Save");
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
      assert.equal(await evalPage(send, "document.querySelector('[role=dialog]')?.parentElement?.closest('[data-overlay]')?.getAttribute('data-overlay')"), width === 1280 ? "desktop" : "phone");
      // A real correction: the seed row is already corrected to Gas & Transport at $22.18, and Save waits for a change.
      await replaceCap(send, "txn-amount", "21.18");
      await pressLabel(send, evalPage, "Gas & Transport");
      await pressLabel(send, evalPage, "Save correction");
      await waitFor(send, "document.body.innerText.includes('Corrected') && !document.getElementById('txn-payee') ? 'yes' : ''", `kept ${width}`);
      await closeTxnPanel(send);
      await pointerClick(send, evalPage, shellButton);
      await waitFor(send, txnSettled(false), `shell panel ${width}`);
      await waitFor(send, "document.body.innerText.includes('Original from Ledger') && document.body.innerText.includes('Shopping · −$22.18') ? 'yes' : ''", `original ${width}`);
      await closeTxnPanel(send);
      await waitFor(send, "document.getElementById('txn-payee') ? '' : 'closed'", `closed ${width}`);
      const posted = await evalPage(send, "fetch('/api/finance/ledger/simulate-refresh', { method: 'POST' }).then((response) => response.status)");
      assert.equal(posted, 200);
      await reloadPage(send);
      await waitFor(send, "document.body.innerText.includes('Ledger updated') ? 'yes' : ''", `conflict row ${width}`);
      await pointerClick(send, evalPage, shellButton);
      await waitFor(send, txnSettled(false), `conflict panel ${width}`);
      await waitFor(send, "document.body.innerText.includes('Ledger updated') && document.body.innerText.includes('Latest Ledger import') && document.body.innerText.includes('Shopping · −$24.18') && document.body.innerText.includes('Gas & Transport · −$21.18') ? 'yes' : ''", `conflict ${width}`);
      await pressLabel(send, evalPage, "Reset to Ledger…");
      await waitFor(send, "document.body.innerText.includes('Reset to Ledger?') ? 'yes' : ''", `confirm ${width}`);
      await pressLabel(send, evalPage, "Cancel");
      await waitFor(send, "document.body.innerText.includes('Ledger updated') && !document.body.innerText.includes('Reset to Ledger?') ? 'yes' : ''", `canceled ${width}`);
      await pressLabel(send, evalPage, "Reset to Ledger…");
      await pressLabel(send, evalPage, "Reset");
      await waitFor(send, "document.body.innerText.includes('−$24.18') && !document.body.innerText.includes('Ledger updated') ? 'yes' : ''", `reset ${width}`);
      await reloadPage(send);
      await waitFor(send, "document.body.innerText.includes('Shell (example)') && document.body.innerText.includes('−$24.18') && !document.body.innerText.includes('Ledger updated') ? 'yes' : ''", `held ${width}`);
    }
    ws.close();
  } finally {
    await stopProcess(chrome);
    await stopProcess(child);
    await release();
  }
});

test("weekly ranges on a snapshot without series do not invent a net-worth change", { skip }, async () => {
  const cookie = await boot({ JOEHUB_NET_WORTH_SERIES: "0" });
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
    await navigateTo(send, `${base()}/finance?asOf=${encodeURIComponent(AS_OF)}`);
    await waitFor(send, "document.querySelector('[data-ready=\"true\"]') ? 'yes' : ''", "weekly ready");
    const NW = "[data-card='netWorth']";
    await waitFor(send, `document.querySelector("${NW}") ? 'yes' : ''`, "net worth card");
    for (const label of ["1W", "1M"]) {
      await pressLabel(send, evalPage, label);
      // Spent and income ignore the pills (FP): they always draw this month against last month.
      await waitFor(send, `document.querySelector("${NW} [data-history-note]") && document.querySelector("[aria-pressed='true']")?.textContent === '${label}' ? 'yes' : ''`, label);
      assert.ok(await evalPage(send, "document.querySelector(\"[data-card='spent'] [data-chart='month']\") ? 'yes' : ''"));
      // Weekly spending is not net worth: with no recorded history the card shows the number and a quiet note, never a line.
      assert.equal(await evalPage(send, `document.querySelector("${NW} [data-chart]") ? 'yes' : 'no'`), "no");
      assert.equal(await evalPage(send, `document.querySelector("${NW} [data-change]") ? 'yes' : 'no'`), "no");
      assert.match(String(await evalPage(send, `document.querySelector("${NW} [data-history-note]")?.textContent || ''`)), /^History starts [A-Z][a-z]{2} \d{1,2}$/);
      assert.equal(await evalPage(send, "document.body.innerText.includes('−$129,577.07') || document.body.innerText.includes('−$129,932.21') ? 'yes' : 'no'"), "no");
    }
    ws.close();
  } finally {
    await stopProcess(chrome);
    await stopProcess(child);
    await release();
  }
});

test("overview ignores a week link, bills refresh on a later refresh, and spending steps back a week", { skip }, async () => {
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

    // A stale week in the link (Caps and Spending used to send one) still shows this week.
    await navigateTo(send, `${base()}/finance?week=2026-11-02&asOf=${clock}`);
    await waitFor(send, "document.querySelector('[data-row=\"week\"]')?.innerText.includes('This week · Nov 9–15') ? 'yes' : ''", "current week despite link");
    assert.equal(await evalPage(send, "document.querySelector('[data-row=\"transactions\"]')?.innerText.includes('15 this week') ? 'yes' : 'no'"), "yes");
    assert.equal(await evalPage(send, "document.body.innerText.includes('Nov 2–8') ? 'yes' : 'no'"), "no");
    assert.doesNotMatch(String(await evalPage(send, "document.querySelector('[data-row=\"week\"] a')?.getAttribute('href') || ''")), /week=/);
    assert.match(String(await evalPage(send, "document.querySelector('[data-row=\"transactions\"] a')?.getAttribute('href') || ''")), /week=2026-11-09/);

    // Bills: the monthly cost of the recurring bills and the next autopay, as on Bills; nothing overdue or red.
    // A later refresh picks up a bill changed elsewhere.
    await waitFor(send, "(() => { const row = document.querySelector('[data-row=\"bills\"]')?.innerText || ''; return row.includes('$2,261.52') && row.includes('a month · next Streaming Club (example), Nov 12') ? 'yes' : ''; })()", "bills row");
    assert.equal(await evalPage(send, "document.querySelector('[data-row=\"bills\"] [data-row-note]')?.getAttribute('data-row-note')"), "plain");
    assert.doesNotMatch(String(await evalPage(send, "document.querySelector('[data-row=\"bills\"]').innerText")), /overdue/i);
    const changed = await evalPage(send, `fetch('/api/finance/bills/bill-stream?asOf=${clock}', { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ amountCents: 5_675 }) }).then((response) => response.status)`);
    assert.equal(changed, 200);
    // Ten seconds on: Overview refreshes, but Bills was read under a minute ago, so it waits.
    await evalPage(send, "(() => { const real = Date.now.bind(Date); window.__skew = 10_000; Date.now = () => real() + window.__skew; window.dispatchEvent(new Event('focus')); return 'yes'; })()");
    await new Promise((resolve) => setTimeout(resolve, 1500));
    assert.equal(await evalPage(send, "document.querySelector('[data-row=\"bills\"]')?.innerText.includes('$2,261.52') ? 'yes' : 'no'"), "yes");
    // Past a minute, the next refresh reads Bills again: $10 more a month.
    await evalPage(send, "(() => { window.__skew = 70_000; window.dispatchEvent(new Event('focus')); return 'yes'; })()");
    await waitFor(send, "document.querySelector('[data-row=\"bills\"]')?.innerText.includes('$2,271.52') ? 'yes' : ''", "bills refreshed");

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
