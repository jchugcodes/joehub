import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { acquireBrowserLock, reservePort, spawnLogged, startChrome, stopProcess, waitForChrome, waitForHttp } from "./support/harness.mjs";
import { pointerClick } from "./support/pointer.mjs";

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
      JOEHUB_SESSION_SECRET: "wealth-secret-value",
      JOEHUB_SEED_HISTORY: "1",
    },
  });
  child = started.child;
  await waitForHttp(`${base()}/finance`, {
    child,
    log: started.log,
    accept: (response) => response.status === 200 && (response.headers.get("content-type") || "").includes("text/html"),
  });
  chrome = startChrome(chromeBin, cdp, `/tmp/chrome-wealth-${process.pid}`);
  await waitForChrome(cdp, chrome);
  const logged = await fetch(`${base()}/api/session/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ username: "synthetic", password: "synthetic", device_label: "wealth" }),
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


const fits = "document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1 ? 'fit' : String(document.documentElement.scrollWidth)";


function setInput(selector, value) {
  return `(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) return "";
    const set = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value").set;
    set.call(el, ${JSON.stringify(String(value))});
    el.dispatchEvent(new Event("input", { bubbles: true }));
    return el.value;
  })()`;
}

const WEALTH = "fetch('/api/finance/overview?wealth=1&range=All', { cache: 'no-store' }).then((r) => r.json()).then((body) => JSON.stringify(body.wealth))";
const READY = "document.querySelector('main[data-ready=\"true\"][data-wealth=\"ok\"] [data-hero=\"net-worth\"]') ? 'yes' : ''";

function dollars(cents) {
  return `${cents < 0 ? "−" : ""}$${Math.round(Math.abs(cents) / 100).toLocaleString("en-US")}`;
}

// FY: Wealth (net worth with history and pace, Have and Owe into Accounts, goals with a behind word, the debt-free
// lever) and the forecast's "Can I buy it?", at 390 and 1280. Synthetic data with a fictional seeded history.
test("wealth and forecast: net worth, Have and Owe, a goal behind, the extra payment moves the month, and a price gets an answer", { skip, timeout: 300000 }, async () => {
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
    const cooked = await send("Network.setCookie", { name: "joehub_session", value: cookie, url: `${base()}/`, httpOnly: true });
    assert.equal(cooked.result?.success, true);

    // A goal due in two months that its monthly amount cannot reach is behind.
    const patched = await fetch(`${base()}/api/finance/goals/nyc-move-fund`, {
      method: "PATCH",
      headers: { "content-type": "application/json", cookie: `joehub_session=${cookie}` },
      body: JSON.stringify({ targetDate: new Date(Date.now() + 60 * 86_400_000).toISOString().slice(0, 10) }),
    });
    assert.equal(patched.status, 200);

    for (const [width, height, mobile] of [[390, 844, true], [1280, 900, false]]) {
      await send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile });
      await send("Page.navigate", { url: `${base()}/finance/wealth` });
      await waitFor(send, READY, `wealth ${width}`, 90000);
      const api = JSON.parse(await evalPage(send, WEALTH));
      assert.equal(Number(await evalPage(send, "document.querySelector('[data-hero=\"net-worth\"]').dataset.netWorth")), api.netWorth.valueCents);
      const hero = String(await evalPage(send, "document.querySelector('[data-hero=\"net-worth\"]').innerText"));
      assert.ok(hero.includes("Net worth"), hero);
      assert.ok(api.netWorth.change, "the seeded history has a change");
      assert.ok(hero.includes(`since`), hero);
      assert.ok(await evalPage(send, "document.querySelector('[data-trend] [data-pace-line]') ? 'yes' : ''"), "the dotted pace line is drawn");
      // A negative figure is plain, never warn.
      assert.equal(await evalPage(send, "document.querySelector('[data-hero=\"net-worth\"] .text-warn') ? 'warn' : 'plain'"), "plain");
      assert.equal(String(await evalPage(send, "document.querySelector('[data-tile=\"have\"]').innerText")).replace(/\s+/g, ""), `Have${dollars(api.haveCents)}`);
      assert.equal(String(await evalPage(send, "document.querySelector('[data-tile=\"owe\"]').innerText")).replace(/\s+/g, ""), `Owe${dollars(api.oweCents)}`);
      assert.equal(await evalPage(send, "document.querySelector('[data-goal=\"nyc-move-fund\"]').dataset.pace"), "behind");
      assert.ok(String(await evalPage(send, "document.querySelector('[data-goal=\"nyc-move-fund\"] [data-behind]').className")).includes("text-warn"));
      assert.equal(await evalPage(send, fits), "fit");

      // Drag the extra payment: the debt-free month moves sooner.
      const before = String(await evalPage(send, "document.querySelector('[data-debt-month]').dataset.debtMonth"));
      assert.match(before, /^\d{4}-\d{2}$/);
      assert.equal(await evalPage(send, setInput("#wealth-extra", 30000)), "30000");
      await waitFor(send, `document.querySelector('[data-debt-month]').dataset.debtMonth < ${JSON.stringify(before)} && document.querySelector('[data-sooner]') ? 'yes' : ''`, `sooner ${width}`);
      assert.ok(String(await evalPage(send, "document.querySelector('[data-sooner]').innerText")).endsWith("sooner"));

      // Have opens Accounts, where every account is still added and edited; Wealth stays selected.
      await pointerClick(send, evalPage, "document.querySelector('[data-tile=\"have\"]')");
      await waitFor(send, "location.pathname === '/finance/accounts' && document.querySelector('main[data-ready=\"true\"]') ? 'yes' : ''", `accounts ${width}`, 60000);
      assert.equal(await evalPage(send, "document.querySelector(\"nav[aria-label='Finance sections'] a[aria-current='page']\").innerText.trim()"), "Wealth");

      // Can I buy it? from Now's hero.
      await send("Page.navigate", { url: `${base()}/finance?panel=forecast` });
      await waitFor(send, "document.querySelector('[data-forecast=\"ready\"]') ? 'yes' : ''", `forecast ${width}`, 90000);
      assert.equal(await evalPage(send, setInput("#buy-price", "0")), "0");
      await waitFor(send, "document.querySelector('[data-forecast]').dataset.price === '0' ? 'yes' : ''", `price 0 ${width}`);
      const zero = await evalPage(send, "document.querySelector('[data-forecast]').dataset.answer");
      assert.ok(["today", "wait", "never"].includes(zero));
      if (zero === "today") assert.equal(await evalPage(send, "document.querySelector('[data-buy-answer]').innerText"), "Yes, today.");
      await evalPage(send, setInput("#buy-price", "900000"));
      await waitFor(send, "document.querySelector('[data-forecast]').dataset.answer === 'never' ? 'yes' : ''", `never ${width}`);
      assert.equal(await evalPage(send, "document.querySelector('[data-buy-answer]').innerText"), "Not within 30 days.");
      assert.equal(await evalPage(send, "document.querySelector('[data-forecast] [data-runway-line]').dataset.runwayLine"), "below");
      // The slider moves the price, the answer and the line together.
      await evalPage(send, setInput("[data-price-range]", "0"));
      await waitFor(send, `document.querySelector('[data-forecast]').dataset.answer === ${JSON.stringify(zero)} && document.querySelector('#buy-price').value === '0' ? 'yes' : ''`, `slider ${width}`);
      assert.equal(await evalPage(send, fits), "fit");
    }
  } finally {
    if (chrome) await stopProcess(chrome);
    if (child) await stopProcess(child);
    await release();
  }
});
