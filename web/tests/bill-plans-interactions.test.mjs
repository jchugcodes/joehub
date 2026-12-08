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
      JOEHUB_SESSION_SECRET: "bill-plans-secret-value",
    },
  });
  child = started.child;
  await waitForHttp(`${base()}/finance/bills`, {
    child,
    log: started.log,
    accept: (response) => response.status === 200 && (response.headers.get("content-type") || "").includes("text/html"),
  });
  chrome = startChrome(chromeBin, cdp, `/tmp/chrome-bill-plans-${process.pid}`);
  await waitForChrome(cdp, chrome);
  const logged = await fetch(`${base()}/api/session/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ username: "synthetic", password: "synthetic", device_label: "bill-plans" }),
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


// A control in a sheet is tapped only once it sits still on screen: a tap mid-slide lands where it was, not where it is.
const steady = (finder) => `new Promise((resolve) => {
  const el = ${finder};
  if (!el) return resolve("");
  el.scrollIntoView({ block: "center" });
  const a = el.getBoundingClientRect();
  requestAnimationFrame(() => requestAnimationFrame(() => {
    const b = el.getBoundingClientRect();
    const still = Math.abs(a.top - b.top) < 0.5 && Math.abs(a.left - b.left) < 0.5 && b.top >= -1 && b.bottom <= window.innerHeight;
    resolve(still && !document.getAnimations().some((x) => x.playState === "running" && x.effect && x.effect.getTiming().iterations !== Infinity && x.effect.target instanceof Element && x.effect.target.contains(el)) ? "yes" : "");
  }));
})`;
const SHEET = "document.querySelector('[data-sheet]')";
const PLAN = "document.querySelector('[data-sheet] [data-field=\"plan\"]')";
const saveButton = "document.querySelector('button[type=\"submit\"][form=\"bill-form\"]')";
const planOnRow = "(() => { const row = document.querySelector('[data-bill-row=\"bill-annual\"]'); const el = row && row.querySelector('[data-bill-plan]'); return el ? el.getAttribute('data-bill-plan') + '|' + el.innerText.trim() : ''; })()";
const BILL = "fetch('/api/finance/bills', { cache: 'no-store' }).then((r) => r.json()).then((body) => { const b = body.bills.find((x) => x.id === 'bill-annual'); return JSON.stringify([b.plan, b.planBy, b.planNote, b.amountCents, b.dueDate, b.recurrence, b.paid]); })";

async function openBillSheet(send) {
  await send("Page.navigate", { url: `${base()}/finance/bills` });
  await waitFor(send, ready, "bills");
  await waitFor(send, "!document.querySelector('[aria-busy=\"true\"]') ? 'yes' : ''", "rows settled");
  await pointerClick(send, evalPage, "document.querySelector('[data-bill-row=\"bill-annual\"]')");
  await waitFor(send, "location.pathname === '/finance/bills/bill-annual' && document.querySelector(\"[data-overlay='panel'] [data-bill-detail]\") ? 'yes' : ''", "bill panel");
  await waitFor(send, settled, "panel settled");
  await waitFor(send, steady(`[...document.querySelectorAll("[data-overlay='panel'] button")].find((b) => b.innerText.trim() === "Edit")`), "edit steady");
  await pressLabel(send, evalPage, "Edit", "document.querySelector(\"[data-overlay='panel']\")");
  await waitFor(send, `${SHEET} && ${PLAN} ? 'yes' : ''`, "edit sheet");
  await waitFor(send, settled, "sheet settled");
}

// BC (Dec 8): a bill can carry a renewal or cancellation plan. It only tracks: nothing else about the bill moves.
// Pinned to Nov 20, 2026 by pinAsOfScript.
test("bills: set a Cancel plan with a date, reload and see it, then clear it, at 390", { skip, timeout: 240000 }, async () => {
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

    // Set Cancel by Dec 5 with a note.
    await openBillSheet(send);
    const before = await evalPage(send, BILL);
    assert.equal(JSON.parse(before)[0], null);
    assert.equal(await evalPage(send, `${PLAN}.innerText.replace(/\\s+/g, ' ')`), "None Renew Cancel");
    assert.equal(await evalPage(send, "document.querySelector('[data-sheet] [data-field=\"plan-details\"]') ? 'open' : 'closed'"), "closed");
    await waitFor(send, steady(`[...${PLAN}.querySelectorAll("button")].find((b) => b.innerText.trim() === "Cancel")`), "cancel steady");
    await pressLabel(send, evalPage, "Cancel", PLAN);
    await waitFor(send, "document.querySelector(\"[data-sheet] input[aria-label='Plan by']\") ? 'yes' : ''", "plan date field");
    await evalPage(send, typeInto("[data-sheet] input[aria-label='Plan by']", "2026-12-05"));
    await evalPage(send, typeInto("[data-sheet] input[aria-label='Plan note']", "Switch to the monthly deal"));
    assert.equal(await evalPage(send, fits), "fit");
    await waitFor(send, steady(saveButton), "save steady");
    await pressLabel(send, evalPage, "Save", "document.querySelector('[data-overlay=\"panel\"]')");
    await waitFor(send, "document.querySelector(\"[data-overlay='panel'] [data-fact='plan']\") ? 'yes' : ''", "saved, plan fact");
    const detail = await evalPage(send, "document.querySelector(\"[data-overlay='panel']\").innerText.replace(/\\s+/g, ' ')");
    assert.match(detail, /Plan Cancel by Dec 5/);
    assert.match(detail, /Switch to the monthly deal/);

    // It holds after a reload, on the row, and nothing else about the bill changed.
    await send("Page.navigate", { url: `${base()}/finance/bills` });
    await waitFor(send, ready, "bills after reload");
    await waitFor(send, `${planOnRow} === 'set|Cancel by Dec 5' ? 'yes' : ''`, "label on the row");
    assert.deepEqual(JSON.parse(await evalPage(send, BILL)), ["cancel", "2026-12-05", "Switch to the monthly deal", 9900, "2027-01-15", "yearly", false]);
    assert.equal(await evalPage(send, fits), "fit");

    // Once the date has passed and the bill is still live, the row says so in the warning tone.
    const late = await evalPage(send, "fetch('/api/finance/bills/bill-annual', { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ planBy: '2026-11-10' }) }).then((r) => String(r.status))");
    assert.equal(late, "200");
    await send("Page.navigate", { url: `${base()}/finance/bills` });
    await waitFor(send, ready, "bills overdue");
    await waitFor(send, `${planOnRow} === 'overdue|Cancel overdue' ? 'yes' : ''`, "overdue label");
    assert.equal(await evalPage(send, "document.querySelector('[data-bill-row=\"bill-annual\"] [data-bill-plan]').className.includes('text-warn') ? 'warn' : 'plain'"), "warn");

    // Clear it: the label goes and the bill is as it was.
    await openBillSheet(send);
    await waitFor(send, steady(`[...${PLAN}.querySelectorAll("button")].find((b) => b.innerText.trim() === "None")`), "none steady");
    await pressLabel(send, evalPage, "None", PLAN);
    await waitFor(send, "document.querySelector('[data-sheet] [data-field=\"plan-details\"]') ? '' : 'yes'", "details closed");
    await waitFor(send, steady(saveButton), "save steady again");
    await pressLabel(send, evalPage, "Save", "document.querySelector('[data-overlay=\"panel\"]')");
    await waitFor(send, "document.querySelector(\"[data-overlay='panel'] [data-bill-detail]\") && !document.querySelector(\"[data-overlay='panel'] [data-fact='plan']\") ? 'yes' : ''", "cleared in panel");
    await send("Page.navigate", { url: `${base()}/finance/bills` });
    await waitFor(send, ready, "bills after clear");
    await waitFor(send, `[...document.querySelectorAll('[data-bill-row]')].length > 1 && ${planOnRow} === '' ? 'yes' : ''`, "no label");
    assert.deepEqual(JSON.parse(await evalPage(send, BILL)), [null, null, "", 9900, "2027-01-15", "yearly", false]);
  } finally {
    if (chrome) await stopProcess(chrome);
    if (child) await stopProcess(child);
    await release();
  }
});
