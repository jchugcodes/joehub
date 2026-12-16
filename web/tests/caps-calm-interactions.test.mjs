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
      JOEHUB_SESSION_SECRET: "caps-browser-secret-value",
    },
  });
  child = started.child;
  await waitForHttp(`${base()}/finance/spending`, {
    child,
    log: started.log,
    accept: (response) => response.status === 200 && (response.headers.get("content-type") || "").includes("text/html"),
  });
  chrome = startChrome(chromeBin, cdp, `/tmp/chrome-caps-${process.pid}`);
  await waitForChrome(cdp, chrome);
  const logged = await fetch(`${base()}/api/session/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ username: "synthetic", password: "synthetic", device_label: "caps-browser" }),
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

// The caps sheet is up and still: open, no finite animation running, the sheet on screen, and the fields filled.
const capsSettled = `(() => {
  const panel = document.querySelector("[data-overlay='panel'][data-state='open'][data-sheet]");
  if (!panel || !document.querySelector("[data-caps='sheet']") || !document.getElementById("cap-dining-out")?.value) return "";
  if (document.getAnimations().some((animation) => animation.playState === "running" && animation.effect && animation.effect.getTiming().iterations !== Infinity)) return "";
  const box = panel.getBoundingClientRect();
  return box.width > 200 && box.left >= -1 && box.right <= window.innerWidth + 2 && box.top >= -1 && box.top < window.innerHeight - 100 ? "yes" : "";
})()`;
const capsClosed = "!document.querySelector('[data-caps]') && !document.querySelector(\"[data-overlay='panel']\") && location.pathname === '/finance/spending' && !location.search.includes('edit=') ? 'yes' : ''";
const listSettled = `(() => {
  const panel = document.querySelector("[data-overlay='panel'][data-state='open']");
  if (!panel || !document.querySelector("[data-buckets='list']")) return "";
  if (document.getAnimations().some((animation) => animation.playState === "running" && animation.effect && animation.effect.getTiming().iterations !== Infinity)) return "";
  const box = panel.getBoundingClientRect();
  return box.width > 200 && box.left >= -1 && box.right <= window.innerWidth + 2 ? "yes" : "";
})()`;
const sheetText = "(document.querySelector(\"[data-caps='sheet']\")?.innerText || '').replace(/\\s+/g, ' ')";

test("caps: a sheet over Spending's week whose total reconciles, with balanced saves, and Hide sends once", { timeout: 240000, skip }, async () => {
  const cookie = await boot();
  try {
    const { send, ws } = await attach(cookie);
    await send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });

    // The old caps link lands on Spending's week view with the sheet open, the week kept.
    await send("Page.navigate", { url: `${base()}/finance/caps?week=2026-11-09&from=spending` });
    await waitFor(send, capsSettled, "caps sheet from the old link");
    await evalPage(send, "document.querySelectorAll('nextjs-portal').forEach((node) => node.style.setProperty('display', 'none', 'important')); 'yes'");
    const landed = new URLSearchParams(String(await evalPage(send, "location.search")));
    assert.equal(await evalPage(send, "location.pathname"), "/finance/spending");
    assert.equal(landed.get("period"), "week");
    assert.equal(landed.get("edit"), "caps");
    assert.equal(landed.get("week"), "2026-11-09");
    assert.equal(landed.get("from"), null);
    await fit(send, 390, 844);

    // One lead: the weekly total, the same figure Spending's week headline compares against.
    const lead = JSON.parse(await evalPage(send, `(() => {
      const total = document.querySelector('[data-caps-total]');
      const head = document.querySelector('[data-headline-spending="week"]');
      return JSON.stringify({ total: total?.getAttribute('data-caps-total'), shown: total?.getAttribute('data-caps-shown'), head: head?.getAttribute('data-week-caps'), line: document.querySelector('[data-caps-line]')?.getAttribute('data-caps-line'), title: document.querySelector("[data-overlay='panel'] h2")?.innerText.trim() });
    })()`));
    assert.deepEqual(lead, { total: "39000", shown: "39000", head: "39000", line: "plain", title: "Weekly caps" });
    const text = String(await evalPage(send, sheetText));
    assert.match(text, /Each week \$390 10 buckets · move money between them/);
    // One row per envelope bucket in the old order, then each shown bucket without a cap; no color marks; fields are 16px and 44px tall.
    assert.equal(await evalPage(send, "[...document.querySelectorAll('[data-cap]')].map((el) => el.getAttribute('data-cap')).join(',')"), "dining-out,groceries,transport,subscriptions,shopping,utilities,health-fitness,fun,school,other");
    assert.equal(await evalPage(send, "document.querySelector(\"[data-caps='sheet'] [data-category], [data-caps='sheet'] svg\") ? 'yes' : 'no'"), "no");
    const field = JSON.parse(await evalPage(send, "(() => { const el = document.getElementById('cap-dining-out'); const box = el.getBoundingClientRect(); return JSON.stringify({ font: parseFloat(getComputedStyle(el).fontSize), h: box.height, mode: el.getAttribute('inputmode'), value: el.value, util: document.getElementById('cap-utilities').value }); })()"));
    assert.ok(field.font >= 16 && field.h >= 44, JSON.stringify(field));
    assert.equal(field.mode, "decimal");
    assert.equal(field.value, "80");
    assert.equal(field.util, "");

    // The line follows the draft: left to place, then over in warn, and Save names the rule.
    assert.equal(await evalPage(send, setField("cap-dining-out", "70")), "70");
    await waitFor(send, `${sheetText}.includes('$380 placed · $10 left to place') && document.querySelector('[data-caps-line]')?.getAttribute('data-caps-line') === 'plain' ? 'yes' : ''`, "left to place");
    assert.equal(await evalPage(send, setField("cap-shopping", "95")), "95");
    await waitFor(send, `${sheetText}.includes('$400 placed · $10 over') && document.querySelector('[data-caps-line]')?.getAttribute('data-caps-line') === 'over' ? 'yes' : ''`, "over");
    await pressLabel(send, evalPage, "Save");
    await waitFor(send, "document.querySelector(\"[data-caps='sheet'] [role='alert']\")?.innerText.includes('That total has to stay $390.') ? 'yes' : ''", "server keeps the total");
    assert.equal(await evalPage(send, "document.querySelector('[data-caps]') && location.search.includes('edit=caps') ? 'yes' : 'no'"), "yes");
    assert.equal(await evalPage(send, setField("cap-transport", "-1")), "-1");
    await pressLabel(send, evalPage, "Save");
    await waitFor(send, "document.querySelector(\"[data-caps='sheet'] [role='alert']\")?.innerText.includes('Can’t be negative.') && document.getElementById('cap-transport').getAttribute('aria-invalid') === 'true' ? 'yes' : ''", "negative named");
    assert.equal(await evalPage(send, setField("cap-transport", "60")), "60");
    assert.equal(await evalPage(send, setField("cap-shopping", "85")), "85");
    await waitFor(send, `${sheetText}.includes('10 buckets · move money between them') ? 'yes' : ''`, "balanced again");

    // A balanced move saves, closes the sheet, and the week shows the new caps with the same total.
    await pressLabel(send, evalPage, "Save");
    await waitFor(send, capsClosed, "saved and closed");
    await waitFor(send, "(() => { const rows = document.querySelector(\"[data-rows='capped']\")?.innerText || ''; return /\\$[\\d,.]+ of \\$70\\b/.test(rows) && rows.includes(' over') && document.querySelector('[data-headline-spending=\"week\"]')?.getAttribute('data-week-caps') === '39000' ? 'yes' : ''; })()", "new caps on the week");
    assert.equal(await evalPage(send, "document.querySelector('[data-week=\"2026-11-09\"]') ? 'yes' : 'no'"), "yes");

    // Edit caps is the header's one action; it opens the sheet again, with the saved caps, and Cancel leaves it unsaved.
    await pressLabel(send, evalPage, "Edit caps");
    await waitFor(send, `${capsSettled} === 'yes' && document.getElementById('cap-dining-out').value === '70' && document.getElementById('cap-shopping').value === '85' ? 'yes' : ''`, "reopened");
    assert.equal(await evalPage(send, setField("cap-dining-out", "10")), "10");
    await pressLabel(send, evalPage, "Cancel");
    await waitFor(send, capsClosed, "cancel closes");
    // Back (the iPhone swipe) closes it too, and stays on the week.
    await pressLabel(send, evalPage, "Edit caps");
    await waitFor(send, `${capsSettled} === 'yes' && document.getElementById('cap-dining-out').value === '70' ? 'yes' : ''`, "cancel saved nothing");
    await evalPage(send, "history.back(); 'yes'");
    await waitFor(send, `${capsClosed} === 'yes' && document.querySelector('[data-week=\"2026-11-09\"]') ? 'yes' : ''`, "back closes");

    // Hide on a quick double tap sends one request.
    await evalPage(send, `(() => {
      window.__hidePatches = 0;
      const real = window.fetch;
      window.fetch = (input, init) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
        if (url.includes("/api/finance/categories/groceries") && init && init.method === "PATCH") window.__hidePatches += 1;
        return real(input, init);
      };
      return "yes";
    })()`);
    const openBuckets = "document.querySelector('[data-open-buckets]')";
    await waitFor(send, `(() => { const el = ${openBuckets}; if (!el || el.disabled) return ''; el.scrollIntoView({ block: 'center' }); return 'yes'; })()`, "buckets row");
    await onScreen(send, openBuckets, "buckets");
    await pointerClick(send, evalPage, openBuckets);
    await waitFor(send, listSettled, "bucket list");
    const hideGroceries = "document.querySelector(\"[data-bucket='groceries'] [data-bucket-action='hide']\")";
    await onScreen(send, hideGroceries, "hide control");
    await pointerClick(send, evalPage, hideGroceries, 2);
    await waitFor(send, "document.querySelector(\"[data-bucket='groceries']\")?.getAttribute('data-hidden') === 'true' && !document.querySelector(\"[data-bucket='groceries'] [data-bucket-action='hide']\")?.disabled ? 'yes' : ''", "hidden once");
    await new Promise((resolve) => setTimeout(resolve, 400));
    assert.equal(await evalPage(send, "window.__hidePatches"), 1);
    assert.equal(await evalPage(send, "document.querySelector(\"[data-bucket='groceries']\")?.getAttribute('data-hidden')"), "true");
    await pressLabel(send, evalPage, "Close");
    await waitFor(send, "!document.querySelector(\"[data-overlay='panel']\") ? 'yes' : ''", "list closed");

    // A hidden bucket keeps its cap: the sheet lists it and says what it holds, so shown plus hidden is the total.
    await pressLabel(send, evalPage, "Edit caps");
    await waitFor(send, `${capsSettled} === 'yes' && document.querySelector('[data-cap="groceries"]')?.innerText.includes('Hidden') ? 'yes' : ''`, "caps with hidden");
    const hidden = JSON.parse(await evalPage(send, "(() => { const total = document.querySelector('[data-caps-total]'); return JSON.stringify({ total: total.getAttribute('data-caps-total'), shown: total.getAttribute('data-caps-shown'), head: document.querySelector('[data-headline-spending=\"week\"]')?.getAttribute('data-week-caps') }); })()"));
    assert.deepEqual(hidden, { total: "39000", shown: "27000", head: "27000" });
    assert.match(String(await evalPage(send, sheetText)), /10 buckets · \$120 in hidden buckets/);
    await pressLabel(send, evalPage, "Cancel");
    await waitFor(send, capsClosed, "closed with hidden");

    // Desktop: Edit caps sits in the 600px column and the sheet opens to its right, covering nothing.
    await fit(send, 1280, 900);
    await pressLabel(send, evalPage, "Edit caps");
    await waitFor(send, capsSettled, "desktop caps");
    const desk = JSON.parse(await evalPage(send, `(() => {
      const button = document.querySelector('[data-open-caps]').getBoundingClientRect();
      const head = document.querySelector('[data-headline-spending="week"]').getBoundingClientRect();
      const panel = document.querySelector("[data-overlay='panel']").getBoundingClientRect();
      return JSON.stringify({ buttonRight: button.right, headRight: head.right, panelLeft: panel.left });
    })()`));
    assert.ok(desk.buttonRight <= desk.headRight + 21, JSON.stringify(desk));
    assert.ok(desk.panelLeft >= desk.buttonRight, JSON.stringify(desk));
    await pressLabel(send, evalPage, "Cancel");
    await waitFor(send, capsClosed, "desktop closed");

    // Put things back: show Groceries again and return the caps to the seed.
    const restored = await evalPage(send, `Promise.all([
      fetch('/api/finance/categories/groceries', { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ hidden: false }) }).then((r) => r.status),
      fetch('/api/finance/caps', { method: 'PATCH', headers: { 'content-type': 'application/json', 'idempotency-key': crypto.randomUUID() }, body: JSON.stringify({ caps: { 'dining-out': 8000, groceries: 12000, transport: 6000, subscriptions: 5500, shopping: 7500, utilities: 0 } }) }).then((r) => r.status),
    ]).then((list) => list.join(','))`);
    assert.equal(restored, "200,200");
    ws.close();
  } finally {
    await shutdown();
  }
});
