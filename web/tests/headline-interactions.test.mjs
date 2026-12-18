import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { acquireBrowserLock, reservePort, spawnLogged, startChrome, stopProcess, waitForChrome, waitForHttp } from "./support/harness.mjs";
import { pointerClick } from "./support/pointer.mjs";
import { pinAsOfScript } from "./support/as-of.mjs";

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
  chrome = startChrome(chromeBin, cdp, `/tmp/chrome-headline-${process.pid}`);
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

const CARD = (key) => `document.querySelector("[data-card='${key}']")`;
const SCROLLER = "document.querySelector(\"[data-carousel='headline']\")";

async function touch(send, type, x, y) {
  await send("Input.dispatchTouchEvent", { type, touchPoints: type === "touchEnd" ? [] : [{ x, y }] });
}

async function chartBox(send, key) {
  return evalPage(send, `(() => { const box = document.querySelector("[data-card='${key}'] [data-chart] svg").getBoundingClientRect(); return { left: box.left, top: box.top, width: box.width, height: box.height }; })()`);
}

test("the Overview headline swipes, remembers its card, and scrubs without swiping", { skip }, async () => {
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
    await send("Runtime.enable");
    // The synthetic ledger is November 2026: pin every Finance read to it.
    await send("Page.addScriptToEvaluateOnNewDocument", { source: pinAsOfScript() });
    const cooked = await send("Network.setCookie", { name: "joehub_session", value: cookie, url: `${base()}/`, httpOnly: true });
    assert.equal(cooked.result?.success, true);
    await send("Emulation.setDeviceMetricsOverride", { width: 390, height: 900, deviceScaleFactor: 1, mobile: true });
    await send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 1 });
    await navigateTo(send, `${base()}/finance`);
    await evalPage(send, "localStorage.removeItem('joehub.finance.headline'); 'yes'");
    await reloadPage(send);
    await waitFor(send, "document.querySelector(\"[data-headline='netWorth']\") && document.querySelector('[data-ready=\"true\"]') ? 'yes' : ''", "first card");

    // Five cards, one dot each, the first one current; the carousel and its slides are labeled.
    assert.equal(await evalPage(send, "document.querySelectorAll('[data-dot]').length"), 5);
    assert.equal(await evalPage(send, "document.querySelector('[data-dot=\"netWorth\"]').getAttribute('aria-current')"), "true");
    assert.equal(await evalPage(send, "document.querySelector('[data-carousel=\"headline\"]').closest('[aria-roledescription=\"carousel\"]') ? 'yes' : 'no'"), "yes");
    assert.equal(await evalPage(send, `${CARD("cash")}.getAttribute('aria-label')`), "Cash, 2 of 5");

    // A swipe on the number moves one card. Measure only once the check-in above it has its rows (FQ), so it can't shift.
    await waitFor(send, "document.querySelector('[data-skeleton-checkin]') ? '' : 'yes'", "check-in settled");
    const numberY = Number(await evalPage(send, `(() => { const box = ${CARD("netWorth")}.querySelector('[data-value]').getBoundingClientRect(); return box.top + box.height / 2; })()`));
    await touch(send, "touchStart", 320, numberY);
    for (const x of [280, 220, 160, 100, 60]) await touch(send, "touchMove", x, numberY);
    await touch(send, "touchEnd", 60, numberY);
    await waitFor(send, "document.querySelector(\"[data-headline='cash']\") ? 'yes' : ''", "swiped to cash");
    // Let the swipe's snap finish on Cash before the next tap, so a still-moving snap can't carry the dot tap back.
    await waitFor(send, `(() => { const s = ${SCROLLER}; if (!s || Math.abs(s.scrollLeft - s.clientWidth) >= 2) { window.__snapAt = null; return ''; } const at = s.scrollLeft; if (window.__snapAt !== at) { window.__snapAt = at; return ''; } return 'yes'; })()`, "settled on cash");

    // A dot goes straight to its card.
    await pointerClick(send, evalPage, "document.querySelector('[data-dot=\"spent\"]')");
    await waitFor(send, `document.querySelector("[data-headline='spent']") && Math.abs(${SCROLLER}.scrollLeft - 3 * ${SCROLLER}.clientWidth) < 2 ? 'yes' : ''`, "dot to spent");
    assert.equal(await evalPage(send, "localStorage.getItem('joehub.finance.headline')"), "spent");

    // Reload: Overview reopens on the last card viewed.
    await reloadPage(send);
    await waitFor(send, `document.querySelector("[data-headline='spent']") && ${SCROLLER} && Math.abs(${SCROLLER}.scrollLeft - 3 * ${SCROLLER}.clientWidth) < 2 ? 'yes' : ''`, "remembered spent");

    // Spent and income have no period pills: they always draw this month against last month, with a key instead.
    await waitFor(send, "document.querySelector(\"[data-card='spent'] [data-chart='month'][data-settled='true']\") ? 'yes' : ''", "spent chart");
    assert.equal(await evalPage(send, "document.querySelector('[data-under-chart]').getAttribute('data-under-chart')"), "legend");
    assert.equal(await evalPage(send, "document.querySelector('[aria-label=\"Chart period\"]') ? 'yes' : 'no'"), "no");
    assert.equal(await evalPage(send, `${CARD("spent")}.querySelector('[data-compare-line]') ? 'yes' : 'no'`), "yes");
    // The change line names its comparison: this month so far against last month (spent and income are flows).
    assert.match(String(await evalPage(send, `${CARD("spent")}.querySelector('[data-change-label]')?.innerText || ''`)), /^vs\. [A-Z][a-z]{2} \d{1,2}–\d{1,2}$/);
    const resting = String(await evalPage(send, `${CARD("spent")}.querySelector('[data-value]').innerText`));
    const points = String(await evalPage(send, `${CARD("spent")}.querySelector('[data-chart]').getAttribute('data-points')`)).split(",").map(Number);
    const xs = String(await evalPage(send, `${CARD("spent")}.querySelector('[data-chart]').getAttribute('data-xs')`)).split(",").map(Number);
    const box = await chartBox(send, "spent");
    const scrollBefore = Number(await evalPage(send, `${SCROLLER}.scrollLeft`));
    const y = box.top + box.height / 2;
    const atIndex = (index) => box.left + xs[index] * box.width;
    // Nov 5, early in the month: a different figure from today's.
    await touch(send, "touchStart", atIndex(8), y);
    for (const index of [7, 6, 5, 4]) await touch(send, "touchMove", atIndex(index), y);
    await waitFor(send, `${CARD("spent")}.getAttribute('data-scrub') === '${points[4]}' ? 'yes' : ''`, "scrubbed value");
    const scrubbed = String(await evalPage(send, `${CARD("spent")}.querySelector('[data-value]').innerText`));
    assert.notEqual(scrubbed, resting);
    assert.ok(scrubbed.startsWith(`$${Math.trunc(points[4] / 100).toLocaleString("en-US")}`), scrubbed);
    // The date, then last month's figure on the same day.
    assert.match(String(await evalPage(send, `${CARD("spent")}.querySelector('[data-scrub-label]').innerText`)), /^[A-Z][a-z]{2} \d{1,2}( · [A-Z][a-z]{2} \$[\d,]+)?$/);
    assert.equal(await evalPage(send, `${CARD("spent")}.querySelector('[data-marker]').style.display`), "");
    // Dragging across the chart never moves the carousel.
    assert.equal(Number(await evalPage(send, `${SCROLLER}.scrollLeft`)), scrollBefore);
    assert.equal(await evalPage(send, "document.querySelector('[data-headline]').getAttribute('data-headline')"), "spent");
    await touch(send, "touchEnd", atIndex(4), y);
    await waitFor(send, `!${CARD("spent")}.hasAttribute('data-scrub') ? 'yes' : ''`, "released");
    assert.equal(String(await evalPage(send, `${CARD("spent")}.querySelector('[data-value]').innerText`)), resting);
    assert.equal(await evalPage(send, `${CARD("spent")}.querySelector('[data-scrub-label]').style.display`), "none");
    assert.equal(Number(await evalPage(send, `${SCROLLER}.scrollLeft`)), scrollBefore);
    assert.equal(await evalPage(send, "document.querySelector('[data-headline]').getAttribute('data-headline')"), "spent");

    // Balance cards with one day of history show the number and when history starts, never a line.
    assert.equal(await evalPage(send, `${CARD("cash")}.querySelector('[data-chart]') ? 'yes' : 'no'`), "no");
    assert.match(String(await evalPage(send, `${CARD("cash")}.querySelector('[data-history-note]')?.textContent || ''`)), /^History starts [A-Z][a-z]{2} \d{1,2}$/);
    await evalPage(send, "localStorage.removeItem('joehub.finance.headline'); 'yes'");
    ws.close();
  } finally {
    await stopProcess(chrome);
    await stopProcess(child);
    await release();
  }
});
