import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { acquireBrowserLock, reservePort, spawnLogged, startChrome, stopProcess, waitForChrome, waitForHttp } from "./support/harness.mjs";
import { pinAsOfScript } from "./support/as-of.mjs";
import { pointerClick, pressLabel } from "./support/pointer.mjs";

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
      JOEHUB_SESSION_SECRET: "search-browser-secret-value",
    },
  });
  child = started.child;
  await waitForHttp(`${base()}/finance/spending`, {
    child,
    log: started.log,
    accept: (response) => response.status === 200 && (response.headers.get("content-type") || "").includes("text/html"),
  });
  chrome = startChrome(chromeBin, cdp, `/tmp/chrome-search-${process.pid}`);
  await waitForChrome(cdp, chrome);
  const logged = await fetch(`${base()}/api/session/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ username: "synthetic", password: "synthetic", device_label: "search-browser" }),
  });
  assert.equal(logged.status, 200);
  return cookieValue(logged);
}

async function shutdown() {
  await stopProcess(chrome);
  await stopProcess(child);
  chrome = null;
  child = null;
  await release();
  release = async () => {};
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
      last = error instanceof Error ? error.message.slice(0, 160) : "error";
    }
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  let body = "";
  try {
    body = await evalPage(send, "document.body ? document.body.innerText.slice(0, 700) : ''");
  } catch {
    body = last;
  }
  throw new Error(`timed out waiting for ${label}; last=${last}; body=${body}`);
}

async function onScreen(send, finder, label) {
  await waitFor(
    send,
    `(() => {
      const el = ${finder};
      if (!el) return "";
      const box = el.getBoundingClientRect();
      const on = box.width >= 44 && box.height >= 44 && box.left >= -1 && box.top >= -1 && box.right <= window.innerWidth + 1 && box.bottom <= window.innerHeight + 1;
      return on ? "yes" : "";
    })()`,
    label,
  );
}

async function fit(send, width, height) {
  await send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: width < 500 });
  await waitFor(send, `document.querySelector('[data-layout]')?.getAttribute('data-layout') === '${width >= 1024 ? "panel" : "sheet"}' ? 'yes' : ''`, `layout ${width}`);
  const overflow = await evalPage(send, "document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1 ? 'yes' : 'no'");
  assert.equal(overflow, "yes", `horizontal overflow at ${width}`);
}

function setField(id, value) {
  return `(() => {
    const el = document.getElementById(${JSON.stringify(id)});
    if (!el) return "";
    const set = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value").set;
    set.call(el, ${JSON.stringify(value)});
    el.dispatchEvent(new Event("input", { bubbles: true }));
    return el.value;
  })()`;
}

async function attach(cookie) {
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
  // The ledger is November 2026: pin Finance to it so the test does not depend on today.
  await send("Page.addScriptToEvaluateOnNewDocument", { source: pinAsOfScript() });
  const cooked = await send("Network.setCookie", { name: "joehub_session", value: cookie, url: `${base()}/`, httpOnly: true });
  assert.equal(cooked.result?.success, true);
  return { send, ws };
}

function setText(id, value) {
  return `(() => {
    const el = document.getElementById(${JSON.stringify(id)});
    if (!el) return "";
    const proto = el instanceof HTMLTextAreaElement ? window.HTMLTextAreaElement.prototype : window.HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, "value").set.call(el, ${JSON.stringify(value)});
    el.dispatchEvent(new Event("input", { bubbles: true }));
    return el.value;
  })()`;
}

const still = "!document.getAnimations().some((animation) => animation.playState === 'running' && animation.effect && animation.effect.getTiming().iterations !== Infinity)";
const panelSettled = `(() => {
  const panel = document.querySelector("[data-txn-sheet] [role=dialog]");
  if (!panel || !(${still})) return "";
  const box = panel.getBoundingClientRect();
  return box.width > 200 && box.left >= -1 && box.right <= window.innerWidth + 2 && box.top >= -1 && box.top < window.innerHeight - 100 ? "yes" : "";
})()`;
const row = (payee) => `[...document.querySelectorAll('[data-txn]')].find((el) => el.getAttribute('aria-label') === ${JSON.stringify(payee)})`;

const typed = (value) => `(() => {
  const el = document.querySelector("[data-search-input]");
  if (!el) return "";
  Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value").set.call(el, ${JSON.stringify(value)});
  el.dispatchEvent(new Event("input", { bubbles: true }));
  return el.value;
})()`;

test("search: finds across all time, groups by day, empty clears in one tap, error retries, a row opens its week", { timeout: 240000, skip }, async () => {
  const cookie = await boot();
  try {
    const { send, ws } = await attach(cookie);
    await send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
    await send("Page.navigate", { url: `${base()}/finance/transactions?week=2026-11-16` });
    await waitFor(send, "document.querySelector('[data-week-nav]') ? 'yes' : ''", "week");
    await waitFor(send, `document.querySelector("[data-search-input]") ? "yes" : ""`, "search field");
    assert.equal(await evalPage(send, "document.querySelector('[data-search]').getAttribute('data-search')"), "idle");

    // Typing finds rows from other weeks, case ignored, and the URL carries the search.
    await evalPage(send, typed("JOE'S PIZZA"));
    await waitFor(send, "document.querySelector('[data-search=\"results\"] [data-day]') && new URLSearchParams(location.search).get('q') === \"JOE'S PIZZA\" ? 'yes' : ''", "results");
    // The bars stay; the results reach past the seven days.
    assert.equal(await evalPage(send, "document.querySelector('[data-week-bars]') ? 'bars' : 'none'"), "bars");
    const days = JSON.parse(await evalPage(send, "JSON.stringify([...document.querySelectorAll('[data-search=\"results\"] [data-day]')].map((el) => el.getAttribute('data-day')))"));
    assert.ok(days.some((day) => day < "2026-11-14"), JSON.stringify(days));
    const names = await evalPage(send, "[...document.querySelectorAll('[data-search=\"results\"] [data-txn]')].map((el) => el.getAttribute('aria-label')).join('|')");
    assert.match(names, /Joe's Pizza/);

    // No match: an empty state, cleared in one tap, and the week comes back.
    await evalPage(send, typed("zzzz nothing"));
    const reset = "[...document.querySelectorAll('[data-search=\"empty\"] button')].find((el) => el.innerText.trim() === 'Clear filters')";
    await waitFor(send, `${reset} ? 'yes' : ''`, "empty state");
    await onScreen(send, reset, "clear button");
    await pointerClick(send, evalPage, reset);
    await waitFor(send, "document.querySelector('[data-week-nav]') && !location.search.includes('q=') && document.querySelector('[data-search-input]').value === '' ? 'yes' : ''", "week back");

    // A failed search shows Retry, and Retry brings the results.
    await send("Fetch.enable", { patterns: [{ urlPattern: "*/api/finance/transactions?*q=*" }] });
    let failing = true;
    ws.addEventListener("message", (event) => {
      const message = JSON.parse(event.data);
      if (message.method !== "Fetch.requestPaused") return;
      void send(failing ? "Fetch.failRequest" : "Fetch.continueRequest", failing ? { requestId: message.params.requestId, errorReason: "Failed" } : { requestId: message.params.requestId });
    });
    await evalPage(send, typed("sweetgreen"));
    await waitFor(send, "document.querySelector('[data-search=\"error\"] [data-state=\"error\"]') ? 'yes' : ''", "search error");
    await evalPage(send, "document.querySelectorAll('nextjs-portal').forEach((node) => node.style.setProperty('display', 'none', 'important')); 'yes'");
    failing = false;
    await pressLabel(send, evalPage, "Retry");
    await waitFor(send, "document.querySelector('[data-search=\"results\"] [data-txn]') ? 'yes' : ''", "results after retry");

    // A row from any week opens its sheet in place.
    const hit = "document.querySelector('[data-search=\"results\"] [data-txn]')";
    await onScreen(send, hit, "result row");
    const id = await evalPage(send, `${hit}.getAttribute('data-txn')`);
    await pointerClick(send, evalPage, hit);
    await waitFor(send, `new URLSearchParams(location.search).get('txn') === ${JSON.stringify(id)} ? 'yes' : ''`, "row url");
    await waitFor(send, panelSettled, "panel");
    await waitFor(send, "document.getElementById('txn-payee')?.value ? 'yes' : ''", "sheet fields");
    ws.close();
  } finally {
    await shutdown();
  }
});
