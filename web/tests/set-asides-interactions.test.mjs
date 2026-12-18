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
      JOEHUB_SESSION_SECRET: "set-aside-secret-value",
    },
  });
  child = started.child;
  await waitForHttp(`${base()}/finance`, {
    child,
    log: started.log,
    accept: (response) => response.status === 200 && (response.headers.get("content-type") || "").includes("text/html"),
  });
  chrome = startChrome(chromeBin, cdp, `/tmp/chrome-set-aside-${process.pid}`);
  await waitForChrome(cdp, chrome);
  const logged = await fetch(`${base()}/api/session/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ username: "synthetic", password: "synthetic", device_label: "set-aside" }),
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

const sheetReady = `(() => {
  const panel = document.querySelector("[data-overlay='panel'][data-sheet]");
  if (!panel || panel.getAttribute("data-state") !== "open") return "";
  const box = panel.getBoundingClientRect();
  if (!(box.width > 200 && box.left >= -2 && box.right <= window.innerWidth + 2)) return "";
  return panel.getAnimations({ subtree: true }).some((animation) => animation.playState === "running") ? "" : "yes";
})()`;

const fits = "document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1 ? 'fit' : String(document.documentElement.scrollWidth)";

// The Delete row sits at the foot of a sheet that can still be settling. Tap it only once its box holds still
// across two frames (about 1px of slack at the top edge), so the tap can't land on the scrim instead.
const deleteSteady = `new Promise((resolve) => {
  const el = document.querySelector("[data-overlay='panel'] [data-delete-row]");
  if (!el) return resolve("");
  el.scrollIntoView({ block: "center" });
  const a = el.getBoundingClientRect();
  requestAnimationFrame(() => requestAnimationFrame(() => {
    const b = el.getBoundingClientRect();
    const still = Math.abs(a.top - b.top) < 0.5 && Math.abs(a.left - b.left) < 0.5 && b.top >= -1 && b.bottom <= window.innerHeight + 1;
    resolve(still && !document.getAnimations().some((x) => x.playState === "running" && x.effect && x.effect.getTiming().iterations !== Infinity) ? "yes" : "");
  }));
})`;

function money(cents) {
  const abs = Math.abs(cents);
  const text = abs % 100 ? (abs / 100).toFixed(2) : String(abs / 100);
  const [whole, frac] = text.split(".");
  return `${cents < 0 ? "−" : ""}$${whole.replace(/\B(?=(\d{3})+(?!\d))/g, ",")}${frac ? `.${frac}` : ""}`;
}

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

const API = "fetch('/api/finance/set-asides', { cache: 'no-store' }).then((r) => r.json()).then((body) => JSON.stringify(body))";
// FV: Finance Now's hero carries Set aside in its legend; the item opens the panel, and Safe to spend counts it.
const legendText = "document.querySelector('[data-legend=\"Set aside\"]')?.innerText.replace(/\\s+/g, ' ').trim() || ''";
const safeCents = "Number(document.querySelector('[data-hero=\"safe\"]')?.getAttribute('data-safe-cents'))";

// AC + SD, pinned to Nov 20, 2026 by pinAsOfScript: Now's hero, then add, spend, undo and delete in the panel.
test("set-aside: add one, see available vs set aside, spend, undo, reload, and delete with confirmation, at 390", { skip, timeout: 240000 }, async () => {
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

    async function openNow(label) {
      await send("Page.navigate", { url: `${base()}/finance` });
      await waitFor(send, "document.querySelector('main[data-ready=\"true\"] [data-hero=\"safe\"] [data-legend=\"Set aside\"]') && !document.querySelector('[aria-busy=\"true\"]') ? 'yes' : ''", `now ${label}`);
    }
    async function openPanel(label) {
      await openNow(label);
      await pointerClick(send, evalPage, "document.querySelector('[data-legend=\"Set aside\"]')");
      await waitFor(send, settled, `panel ${label}`);
      await waitFor(send, "document.querySelector('[data-setaside=\"ready\"]') ? 'yes' : ''", `set-aside ${label}`);
    }
    const attr = (name) => evalPage(send, `Number(document.querySelector('[data-setaside="ready"]').getAttribute('${name}'))`);

    // A paycheck to follow: every 2 weeks from Nov 6, so Nov 6 and Nov 20 are paydays by "today".
    await send("Page.navigate", { url: `${base()}/finance` });
    await waitFor(send, "document.querySelector('main[data-ready=\"true\"]') ? 'yes' : ''", "now for setup");
    const made = JSON.parse(await evalPage(send, "fetch('/api/finance/income', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'Paycheck (example)', amountCents: 250000, nextDate: '2026-11-06', recurrence: 'biweekly', accountId: 'acct-checking' }) }).then((r) => r.json()).then((b) => JSON.stringify(b))"));
    assert.match(made.id, /^inc-/);

    // Now: the hero's legend shows nothing set aside yet, and tapping it opens the panel.
    await openNow("start");
    const cash = JSON.parse(await evalPage(send, API)).totals.cashCents;
    assert.equal(cash, 247_236 + 840_000 + 160_000, "the panel's available figure still counts checking, savings and the cash reserve");
    assert.equal(String(await evalPage(send, legendText)), "$0 Set aside");
    const safe0 = Number(await evalPage(send, safeCents));
    assert.equal(await evalPage(send, fits), "fit");

    await pointerClick(send, evalPage, "document.querySelector('[data-legend=\"Set aside\"]')");
    await waitFor(send, settled, "panel start");
    await waitFor(send, "document.querySelector('[data-setaside=\"ready\"]') ? 'yes' : ''", "set-aside start");
    assert.ok(await evalPage(send, "document.querySelector('[data-setaside-none]') ? 'yes' : ''"), "empty state");
    assert.ok(await evalPage(send, "document.querySelector('[data-setaside-stale]') ? 'yes' : ''"), "stale note");
    assert.equal(await evalPage(send, "document.querySelector('[data-setaside-available]').innerText"), money(cash));

    // Add one: $100 each payday from Nov 6.
    await pressLabel(send, evalPage, "Add set-aside");
    await waitFor(send, `${sheetReady} && document.querySelector('[data-autofocus]') === document.activeElement ? 'yes' : ''`, "add sheet");
    assert.equal(await evalPage(send, "[...document.querySelectorAll('button')].find((el) => (el.innerText || '').trim() === 'Save')?.disabled ? 'yes' : 'no'"), "yes");
    assert.equal(await evalPage(send, setField("Name", "Trip (example)")), "Trip (example)");
    assert.equal(await evalPage(send, setField("Amount per payday", "100.00")), "100.00");
    assert.equal(await evalPage(send, setField("Start date", "2026-11-06")), "2026-11-06");
    await pressLabel(send, evalPage, "Save");
    await waitFor(send, "!document.querySelector('[data-sheet]') && document.querySelector('[data-setaside-row]') && document.querySelector('[data-setaside=\"ready\"]') ? 'yes' : ''", "saved");
    await waitFor(send, settled, "back on the list");
    assert.equal(await attr("data-set-aside"), 20_000, "Nov 6 and Nov 20 at $100");
    assert.equal(await attr("data-available"), cash - 20_000);
    assert.equal(await evalPage(send, "document.querySelector('[data-setaside-available]').innerText"), money(cash - 20_000));
    assert.ok(String(await evalPage(send, "document.querySelector('[data-setaside-total]').innerText")).includes(`${money(cash)} in cash − $200 set aside`));
    assert.equal(await evalPage(send, "document.querySelector('[data-setaside-held]').innerText"), "$200");
    assert.equal(await evalPage(send, fits), "fit");

    // Reload: the figures hold, on the panel and on Now's hero.
    await openPanel("reloaded");
    assert.equal(await evalPage(send, "document.querySelectorAll('[data-setaside-row]').length"), 1, "it survives a reload");
    assert.equal(await attr("data-set-aside"), 20_000);
    await pressLabel(send, evalPage, "Close");
    await waitFor(send, "!document.querySelector(\"[data-overlay='panel']\") ? 'yes' : ''", "panel closed");
    await waitFor(send, `${legendText} === '$200 Set aside' ? 'yes' : ''`, "the hero shows the set-aside after the panel closes");
    assert.equal(Number(await evalPage(send, safeCents)), safe0 - 20_000, "Safe to spend drops by what is set aside");

    // Spent from it: $50 leaves $150 held, and Undo puts it back.
    await openPanel("spend");
    await pressLabel(send, evalPage, "Spent from it");
    await waitFor(send, `${sheetReady} && document.querySelector('[data-autofocus]') === document.activeElement && document.body.innerText.includes('Amount spent') ? 'yes' : ''`, "spend sheet");
    assert.equal(await evalPage(send, setField("Amount spent", "50")), "50");
    await pressLabel(send, evalPage, "Save");
    await waitFor(send, "!document.querySelector('[data-sheet]') && document.querySelector('[data-setaside-undo]') ? 'yes' : ''", "spent");
    await waitFor(send, settled, "back after spend");
    assert.equal(await evalPage(send, "document.querySelector('[data-setaside-held]').innerText"), "$150");
    assert.equal(await attr("data-set-aside"), 15_000);
    assert.equal(JSON.parse(await evalPage(send, API)).setAsides[0].usedCents, 5_000);
    assert.ok(String(await evalPage(send, "document.querySelector('[data-setaside-undo]').innerText")).includes("Spent $50 from Trip (example)"));
    await pressLabel(send, evalPage, "Undo");
    await waitFor(send, "!document.querySelector('[data-setaside-undo]') && document.querySelector('[data-setaside-held]')?.innerText === '$200' ? 'yes' : ''", "undone");
    assert.equal(await attr("data-set-aside"), 20_000);
    assert.equal(JSON.parse(await evalPage(send, API)).setAsides[0].usedCents, 0);

    // Delete asks first: Cancel keeps it, Delete removes it.
    await pointerClick(send, evalPage, "document.querySelector('[data-setaside-edit]')");
    await waitFor(send, `${sheetReady} && document.body.innerText.includes('Edit set-aside') ? 'yes' : ''`, "edit sheet");
    assert.equal(await evalPage(send, "document.querySelector('input[aria-label=\"Name\"]').value"), "Trip (example)");
    assert.equal(await evalPage(send, "document.querySelector('input[aria-label=\"Amount per payday\"]').value"), "100.00");
    await waitFor(send, deleteSteady, "delete steady");
    await pointerClick(send, evalPage, "document.querySelector(\"[data-overlay='panel'] [data-delete-row]\")");
    await waitFor(send, "document.body.innerText.includes('Delete this set-aside?') ? 'yes' : ''", "confirm");
    // Cancel (last in the DOM, first on screen) keeps it.
    await pointerClick(send, evalPage, "[...document.querySelectorAll('[role=alertdialog] button')].at(-1)");
    await waitFor(send, "document.body.innerText.includes('Delete this set-aside?') ? '' : 'closed'", "cancelled");
    assert.equal(JSON.parse(await evalPage(send, API)).setAsides.length, 1);
    await waitFor(send, deleteSteady, "delete steady again");
    await pointerClick(send, evalPage, "document.querySelector(\"[data-overlay='panel'] [data-delete-row]\")");
    await waitFor(send, "document.body.innerText.includes('Delete this set-aside?') ? 'yes' : ''", "confirm again");
    await pointerClick(send, evalPage, "[...document.querySelectorAll('[role=alertdialog] button')].at(0)");
    await waitFor(send, "!document.querySelector('[data-sheet]') && !document.querySelector('[data-setaside-row]') && document.querySelector('[data-setaside-none]') ? 'yes' : ''", "deleted");
    const gone = JSON.parse(await evalPage(send, API));
    assert.equal(gone.setAsides.length, 0);
    assert.equal(gone.totals.availableCents, cash);
    assert.equal(await evalPage(send, "document.querySelector('[data-setaside-available]').innerText"), money(cash));
  } finally {
    if (chrome) await stopProcess(chrome);
    if (child) await stopProcess(child);
    await release();
  }
});
