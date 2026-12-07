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
      JOEHUB_SESSION_SECRET: "installments-secret-value",
    },
  });
  child = started.child;
  await waitForHttp(`${base()}/finance/bills`, {
    child,
    log: started.log,
    accept: (response) => response.status === 200 && (response.headers.get("content-type") || "").includes("text/html"),
  });
  chrome = startChrome(chromeBin, cdp, `/tmp/chrome-installments-${process.pid}`);
  await waitForChrome(cdp, chrome);
  const logged = await fetch(`${base()}/api/session/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ username: "synthetic", password: "synthetic", device_label: "installments" }),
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

const settled = `(() => {
  const panel = document.querySelector("[data-overlay='panel']");
  if (!panel || panel.getAttribute("data-state") !== "open") return "";
  return panel.getAnimations({ subtree: true }).some((animation) => animation.playState === "running") ? "" : "yes";
})()`;

const fits = "document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1 ? 'fit' : String(document.documentElement.scrollWidth)";
const ready = "document.querySelector('main[data-ready=\"true\"] [data-reveal=\"bills\"] [data-headline=\"monthly\"]') ? 'yes' : ''";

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

const OWED_BALANCE = "fetch('/api/finance/accounts', { cache: 'no-store' }).then((r) => r.json()).then((body) => String(body.accounts.find((a) => a.name === 'Couch plan (example)').balanceCents))";

// BB (Dec 7): an installment ends after N payments, pays off an Owed debt, and each paid one lowers it.
// Pinned to Nov 20, 2026 by pinAsOfScript.
test("bills: add an installment that pays off an Owed item, mark it paid, see 2 left and the balance drop, at 390", { skip, timeout: 240000 }, async () => {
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

    // The Owed debt to pay off (fictional), then the Bills page, which lists it in the picker.
    await send("Page.navigate", { url: `${base()}/finance/bills` });
    await waitFor(send, ready, "bills");
    const made = await evalPage(send, "fetch('/api/finance/accounts', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'Couch plan (example)', type: 'owed', balanceCents: 30000 }) }).then((r) => String(r.status))");
    assert.equal(made, "201");
    await send("Page.navigate", { url: `${base()}/finance/bills` });
    await waitFor(send, ready, "bills again");
    await waitFor(send, "!document.querySelector('[aria-busy=\"true\"]') ? 'yes' : ''", "rows settled");

    await pressLabel(send, evalPage, "Add a bill");
    await waitFor(send, "document.querySelector('[data-sheet]') && document.querySelector('[data-autofocus]') === document.activeElement ? 'yes' : ''", "add sheet");
    await waitFor(send, settled, "add sheet settled");
    assert.match(await evalPage(send, "document.querySelector('[data-sheet]').innerText"), /Every 2 weeks/);
    await evalPage(send, typeInto("[data-sheet] input[aria-label='Name']", "Couch installment (example)"));
    await evalPage(send, typeInto("[data-sheet] input[inputmode='decimal']", "100"));
    await evalPage(send, typeInto("[data-sheet] input[type='date']", "2026-11-20"));
    await pressLabel(send, evalPage, "Every 2 weeks", "document.querySelector('[data-sheet]')");
    await pressLabel(send, evalPage, "After N payments", "document.querySelector('[data-sheet]')");
    await waitFor(send, "document.querySelector(\"[data-sheet] input[aria-label='Payments left']\") ? 'yes' : ''", "payments left field");
    await evalPage(send, typeInto("[data-sheet] input[aria-label='Payments left']", "3"));
    await pressLabel(send, evalPage, "Couch plan (example)", "document.querySelector('[data-sheet] [data-field=\"owed\"]')");
    assert.equal(await evalPage(send, fits), "fit");
    await pressLabel(send, evalPage, "Save", "document.querySelector('[data-sheet], [data-overlay=\"panel\"]')");

    // Saved: the bill's panel opens, says 3 left and which debt it pays off, and offers Mark paid.
    await waitFor(send, "/finance\\/bills\\/bill-/.test(location.pathname) && document.querySelector(\"[data-overlay='panel'] [data-mark-paid='paid']\") ? 'yes' : ''", "bill detail");
    await waitFor(send, settled, "detail settled");
    const detail = await evalPage(send, "document.querySelector(\"[data-overlay='panel']\").innerText.replace(/\\s+/g, ' ')");
    assert.match(detail, /3 left/);
    assert.match(detail, /Couch plan \(example\)/);
    assert.equal(await evalPage(send, OWED_BALANCE), "30000");

    await pressLabel(send, evalPage, "Mark paid", "document.querySelector(\"[data-overlay='panel']\")");
    await waitFor(send, "document.querySelector(\"[data-overlay='panel'] [data-mark-paid='undo']\") && /2 left/.test(document.querySelector(\"[data-overlay='panel']\").innerText) ? 'yes' : ''", "2 left");
    assert.equal(await evalPage(send, OWED_BALANCE), "20000", "the Owed balance dropped by the payment");

    // Back on the list the row reads 2 left too.
    await pressLabel(send, evalPage, "Close");
    await waitFor(send, `location.pathname === '/finance/bills' && !document.querySelector("[data-overlay='panel']") && [...document.querySelectorAll('[data-bill-row]')].some((row) => row.innerText.includes('Couch installment') && row.querySelector('[data-bill-line]').innerText.includes('Every 2 weeks · 2 left')) ? 'yes' : ''`, "row says 2 left");
    assert.equal(await evalPage(send, fits), "fit");
  } finally {
    if (chrome) await stopProcess(chrome);
    if (child) await stopProcess(child);
    await release();
  }
});
