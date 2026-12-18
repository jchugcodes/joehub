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
      JOEHUB_SESSION_SECRET: "income-secret-value",
    },
  });
  child = started.child;
  await waitForHttp(`${base()}/finance`, {
    child,
    log: started.log,
    accept: (response) => response.status === 200 && (response.headers.get("content-type") || "").includes("text/html"),
  });
  chrome = startChrome(chromeBin, cdp, `/tmp/chrome-income-${process.pid}`);
  await waitForChrome(cdp, chrome);
  const logged = await fetch(`${base()}/api/session/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ username: "synthetic", password: "synthetic", device_label: "income" }),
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

const API = "fetch('/api/finance/forecast', { cache: 'no-store' }).then((r) => r.json()).then((body) => JSON.stringify(body))";

function money(cents) {
  const abs = Math.abs(cents);
  const text = abs % 100 ? (abs / 100).toFixed(2) : String(abs / 100);
  const [whole, frac] = text.split(".");
  return `${cents < 0 ? "−" : ""}$${whole.replace(/\B(?=(\d{3})+(?!\d))/g, ",")}${frac ? `.${frac}` : ""}`;
}

// The Delete row sits at the foot of a sheet that can still be settling (height, scroll) after it opens.
// Tap it only once its box holds still across two frames, so the tap can't land on the scrim instead.
const deleteSteady = `new Promise((resolve) => {
  const el = document.querySelector("[data-overlay='panel'] [data-delete-row]");
  if (!el) return resolve("");
  el.scrollIntoView({ block: "center" });
  const a = el.getBoundingClientRect();
  requestAnimationFrame(() => requestAnimationFrame(() => {
    const b = el.getBoundingClientRect();
    const still = Math.abs(a.top - b.top) < 0.5 && Math.abs(a.left - b.left) < 0.5 && b.top >= 0 && b.bottom <= window.innerHeight;
    resolve(still && !document.getAnimations().some((x) => x.playState === "running" && x.effect && x.effect.getTiming().iterations !== Infinity) ? "yes" : "");
  }));
})`;

const sheetReady = `(() => {
  const panel = document.querySelector("[data-overlay='panel'][data-sheet]");
  if (!panel || panel.getAttribute("data-state") !== "open") return "";
  const box = panel.getBoundingClientRect();
  if (!(box.width > 200 && box.left >= -2 && box.right <= window.innerWidth + 2)) return "";
  return panel.getAnimations({ subtree: true }).some((animation) => animation.playState === "running") ? "" : "yes";
})()`;

function setField(label, value) {
  return `(() => {
    const row = [...document.querySelectorAll("label")].find((el) => (el.innerText || "").trim().startsWith(${JSON.stringify(label)}));
    const el = row && row.querySelector("input");
    if (!el) return "";
    const set = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value").set;
    set.call(el, ${JSON.stringify(value)});
    el.dispatchEvent(new Event("input", { bubbles: true }));
    return el.value;
  })()`;
}

// FG-2: add a paycheck from the forecast panel, see it counted as income, reload, then delete it.
test("income: add a paycheck in the forecast panel, it is counted and persists, and delete confirms", { skip, timeout: 240000 }, async () => {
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

    async function openForecast(label) {
      await send("Page.navigate", { url: `${base()}/finance` });
      await waitFor(send, "document.querySelector('main[data-ready=\"true\"] [data-hero=\"safe\"]') && !document.querySelector('[aria-busy=\"true\"]') ? 'yes' : ''", `now ${label}`);
      await pointerClick(send, evalPage, "document.querySelector('[data-hero] button[aria-label=\"Open forecast\"]')");
      await waitFor(send, settled, `panel ${label}`);
      await waitFor(send, "document.querySelector('[data-forecast=\"ready\"]') ? 'yes' : ''", `forecast ${label}`);
    }

    await openForecast("start");
    const before = JSON.parse(await evalPage(send, API));
    assert.equal(before.events.some((event) => event.kind === "income"), false);
    assert.ok(await evalPage(send, "document.querySelector('[data-income-none]') ? 'yes' : ''"), "empty income state");
    assert.ok(String(await evalPage(send, "document.querySelector(\"[data-overlay='panel']\").innerText")).includes("bills and paydays only"));

    await pressLabel(send, evalPage, "Add income");
    await waitFor(send, `${sheetReady} && document.querySelector('[data-autofocus]') === document.activeElement ? 'yes' : ''`, "add sheet");
    assert.equal(await evalPage(send, "[...document.querySelectorAll('button')].find((el) => (el.innerText || '').trim() === 'Save')?.disabled ? 'yes' : 'no'"), "yes");
    assert.equal(await evalPage(send, setField("Name", "Paycheck (example)")), "Paycheck (example)");
    assert.equal(await evalPage(send, setField("Amount", "1500.00")), "1500.00");
    assert.equal(await evalPage(send, setField("Next date", "2026-11-27")), "2026-11-27");
    await pressLabel(send, evalPage, "Everyday checking");
    await pressLabel(send, evalPage, "Every 2 weeks");
    await pressLabel(send, evalPage, "Save");
    await waitFor(send, "!document.querySelector('[data-sheet]') && document.querySelector('[data-income-row]') && document.querySelector('[data-forecast=\"ready\"]') ? 'yes' : ''", "saved");
    await waitFor(send, settled, "back on the forecast");

    const after = JSON.parse(await evalPage(send, API));
    // Biweekly from Nov 27 inside Nov 20 to Dec 20: Nov 27 and Dec 11.
    assert.deepEqual(after.events.filter((event) => event.kind === "income").map((event) => [event.date, event.amountCents]), [["2026-11-27", 150_000], ["2026-12-11", 150_000]]);
    assert.equal(after.endCents, before.endCents + 300_000);
    assert.equal(await evalPage(send, "document.querySelector('[data-forecast]').dataset.end"), String(after.endCents));
    // The list shows the first eight events, so only the Nov 27 payday is on it; the Dec 11 one is in the total.
    assert.equal(await evalPage(send, "document.querySelectorAll('[data-forecast-event][data-kind=\"income\"]').length"), 1);
    const text = String(await evalPage(send, "document.querySelector(\"[data-overlay='panel']\").innerText"));
    assert.ok(text.includes("Paycheck (example)") && text.includes("+$1,500"), text);
    assert.equal(await evalPage(send, fits), "fit");

    await openForecast("reloaded");
    assert.equal(await evalPage(send, "document.querySelectorAll('[data-income-row]').length"), 1, "the paycheck survives a reload");
    assert.equal(await evalPage(send, "document.querySelector('[data-forecast]').dataset.end"), String(after.endCents));

    await pointerClick(send, evalPage, "document.querySelector('[data-income-row]')");
    await waitFor(send, `${sheetReady} && document.body.innerText.includes('Edit income') ? 'yes' : ''`, "edit sheet");
    assert.equal(await evalPage(send, "document.querySelector('input[aria-label=\"Name\"]').value"), "Paycheck (example)");
    await waitFor(send, deleteSteady, "delete steady");
    await pointerClick(send, evalPage, "document.querySelector(\"[data-overlay='panel'] [data-delete-row]\")");
    await waitFor(send, "document.body.innerText.includes('Delete this income?') ? 'yes' : ''", "confirm");
    // Cancel (last in the DOM, first on screen) keeps it.
    await pointerClick(send, evalPage, "[...document.querySelectorAll('[role=alertdialog] button')].at(-1)");
    await waitFor(send, "document.body.innerText.includes('Delete this income?') ? '' : 'closed'", "cancelled");
    assert.equal(JSON.parse(await evalPage(send, "fetch('/api/finance/income', { cache: 'no-store' }).then((r) => r.json()).then((b) => JSON.stringify(b))")).income.length, 1);
    await waitFor(send, deleteSteady, "delete steady");
    await pointerClick(send, evalPage, "document.querySelector(\"[data-overlay='panel'] [data-delete-row]\")");
    await waitFor(send, "document.body.innerText.includes('Delete this income?') ? 'yes' : ''", "confirm again");
    await pointerClick(send, evalPage, "[...document.querySelectorAll('[role=alertdialog] button')].at(0)");
    await waitFor(send, "!document.querySelector('[data-sheet]') && !document.querySelector('[data-income-row]') && document.querySelector('[data-income-none]') ? 'yes' : ''", "deleted");
    const gone = JSON.parse(await evalPage(send, API));
    assert.equal(gone.events.some((event) => event.kind === "income"), false);
    assert.equal(gone.endCents, before.endCents);
  } finally {
    if (chrome) await stopProcess(chrome);
    if (child) await stopProcess(child);
    await release();
  }
});
