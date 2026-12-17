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
      JOEHUB_SESSION_SECRET: "debt-terms-secret-value",
    },
  });
  child = started.child;
  await waitForHttp(`${base()}/finance/accounts`, {
    child,
    log: started.log,
    accept: (response) => response.status === 200 && (response.headers.get("content-type") || "").includes("text/html"),
  });
  chrome = startChrome(chromeBin, cdp, `/tmp/chrome-debt-terms-${process.pid}`);
  await waitForChrome(cdp, chrome);
  const logged = await fetch(`${base()}/api/session/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ username: "synthetic", password: "synthetic", device_label: "debt-terms" }),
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

// The panel or sheet is open and its slide has finished: only then does a tap land where the control is.
const settled = `(() => {
  const panel = document.querySelector("[data-overlay='panel']");
  if (!panel || panel.getAttribute("data-state") !== "open") return "";
  return panel.getAnimations({ subtree: true }).some((animation) => animation.playState === "running") ? "" : "yes";
})()`;

// The sheet's first field sits still on screen for two frames (1px slack at the top edge): a tap mid-slide lands where it was.
const fieldSteady = `new Promise((resolve) => {
  const sheet = document.querySelector("[data-sheet]");
  const el = sheet && sheet.querySelector("[data-terms-field='rate']");
  if (!el) return resolve("");
  const a = el.getBoundingClientRect();
  requestAnimationFrame(() => requestAnimationFrame(() => {
    const b = el.getBoundingClientRect();
    const still = Math.abs(a.top - b.top) < 0.5 && Math.abs(a.left - b.left) < 0.5 && b.top >= -1 && b.bottom <= window.innerHeight;
    resolve(still && !document.getAnimations().some((x) => x.playState === "running" && x.effect && x.effect.getTiming().iterations !== Infinity) ? "yes" : "");
  }));
})`;

const field = (key) => `(() => { const el = document.querySelector("[data-overlay='panel'] [data-debt-field='${key}']"); return el ? el.innerText.replace(/\\s+/g, " ").trim() : ""; })()`;
const fits = "document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1 ? 'fit' : String(document.documentElement.scrollWidth)";
const detailReady = "document.querySelector(\"[data-overlay='panel'] [data-debt-field='rate']\") ? 'yes' : ''";

function typeInto(selector, value) {
  return `(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) return "";
    const set = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value").set;
    set.call(el, ${JSON.stringify(value)});
    el.dispatchEvent(new Event("input", { bubbles: true }));
    return el.value;
  })()`;
}

const payoffBody = "fetch('/api/finance/payoff', { cache: 'no-store' }).then((r) => r.json())";

// Rate, minimum and due date entered by hand on a debt. Pinned to Nov 20, 2026 by pinAsOfScript. The seeded auto loan
// has none of the three, so payoff plans list it as unknown until they are entered.
test("accounts: enter a loan's rate, minimum and due date, reload, and payoff plans count it, at 390", { skip, timeout: 240000 }, async () => {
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
    await send("Page.addScriptToEvaluateOnNewDocument", { source: pinAsOfScript() });
    const cooked = await send("Network.setCookie", { name: "joehub_session", value: cookie, url: `${base()}/`, httpOnly: true });
    assert.equal(cooked.result?.success, true);
    await send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });

    // The loan starts with nothing: three Unknowns, and payoff plans list it as unknown.
    await send("Page.navigate", { url: `${base()}/finance/accounts/acct-loan` });
    await waitFor(send, detailReady, "loan detail");
    await waitFor(send, settled, "loan panel settled");
    assert.equal(await evalPage(send, field("rate")), "Rate Unknown");
    assert.equal(await evalPage(send, field("minimum")), "Minimum payment Unknown");
    assert.equal(await evalPage(send, field("due")), "Due date Unknown");
    const before = await evalPage(send, `${payoffBody}.then((body) => JSON.stringify({ unknown: body.unknown.map((item) => item.id), counted: body.debts.map((item) => item.id) }))`);
    const listedBefore = JSON.parse(before);
    assert.ok(listedBefore.unknown.includes("acct-loan"));
    assert.equal(listedBefore.counted.includes("acct-loan"), false);

    // Edit opens a sheet with three optional fields. A bad rate is refused in place.
    await pointerClick(send, evalPage, "document.querySelector(\"[data-overlay='panel'] [data-edit-terms]\")");
    await waitFor(send, "document.querySelector('[data-sheet] [data-terms-form]') && document.body.innerText.includes('Edit terms') ? 'yes' : ''", "terms sheet");
    await waitFor(send, settled, "terms sheet settled");
    await waitFor(send, fieldSteady, "terms field steady");
    await evalPage(send, typeInto("[data-sheet] [data-terms-field='rate']", "100.5"));
    await pressLabel(send, evalPage, "Save", "document.querySelector('[data-sheet], [data-overlay=\"panel\"]')");
    await waitFor(send, "(document.querySelector('[data-terms-error]')?.innerText || '').includes('Enter a rate') ? 'yes' : ''", "rate error");

    await evalPage(send, typeInto("[data-sheet] [data-terms-field='rate']", "5.25"));
    await evalPage(send, typeInto("[data-sheet] [data-terms-field='minimum']", "250.00"));
    await evalPage(send, typeInto("[data-sheet] [data-terms-field='due']", "2026-12-15"));
    assert.equal(await evalPage(send, fits), "fit");
    await pressLabel(send, evalPage, "Save", "document.querySelector('[data-sheet], [data-overlay=\"panel\"]')");
    await waitFor(send, `!document.querySelector('[data-terms-form]') && /^Rate 5\\.25% Updated /.test(${field("rate")}) ? 'yes' : ''`, "saved terms");
    assert.match(await evalPage(send, field("rate")), /^Rate 5\.25% Updated /);
    assert.match(await evalPage(send, field("minimum")), /^Minimum payment \$250\.00 Updated /);
    assert.match(await evalPage(send, field("due")), /^Due date Dec 15, 2026 Updated /);

    // Reload: the same three values come back.
    await send("Page.navigate", { url: `${base()}/finance/accounts/acct-loan` });
    await waitFor(send, detailReady, "reloaded detail");
    await waitFor(send, settled, "reloaded settled");
    assert.match(await evalPage(send, field("rate")), /^Rate 5\.25% Updated /);
    assert.match(await evalPage(send, field("minimum")), /^Minimum payment \$250\.00 Updated /);
    assert.match(await evalPage(send, field("due")), /^Due date Dec 15, 2026 Updated /);

    // Payoff plans count the loan now, with no other change.
    await pressLabel(send, evalPage, "Close");
    await waitFor(send, "location.pathname === '/finance/accounts' && !document.querySelector(\"[data-overlay='panel']\") ? 'yes' : ''", "closed");
    // The list may still be loading after the panel closes; wait for it before reaching for Payoff plans.
    await waitFor(send, "document.querySelector('[data-open-payoff]') ? 'yes' : ''", "payoff link");
    await pointerClick(send, evalPage, "document.querySelector('[data-open-payoff]')");
    await waitFor(send, "document.querySelector('[data-payoff=\"ready\"]') ? 'yes' : ''", "payoff ready");
    assert.equal(await evalPage(send, "document.querySelector('[data-payoff-unknown=\"acct-loan\"]') ? 'listed' : 'counted'"), "counted");
    const counted = JSON.parse(await evalPage(send, `${payoffBody}.then((body) => JSON.stringify(body.debts.find((item) => item.id === 'acct-loan') || null))`));
    assert.deepEqual([counted.rateBps, counted.minimumCents], [525, 25000]);
    assert.equal(await evalPage(send, fits), "fit");
  } finally {
    if (chrome) await stopProcess(chrome);
    if (child) await stopProcess(child);
    await release();
  }
});
