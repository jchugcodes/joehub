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
      JOEHUB_SESSION_SECRET: "forecast-secret-value",
    },
  });
  child = started.child;
  await waitForHttp(`${base()}/finance`, {
    child,
    log: started.log,
    accept: (response) => response.status === 200 && (response.headers.get("content-type") || "").includes("text/html"),
  });
  chrome = startChrome(chromeBin, cdp, `/tmp/chrome-forecast-${process.pid}`);
  await waitForChrome(cdp, chrome);
  const logged = await fetch(`${base()}/api/session/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ username: "synthetic", password: "synthetic", device_label: "forecast" }),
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

// FG, FY: the hero's arrow on Now opens "Can I buy it?" with the line, the upcoming bills and anything not counted. Pinned to Nov 20, 2026; the seeded checking balance dates from
// Nov 8, so the panel must say it is not live.
test("forecast: the hero's arrow on Now opens a panel that matches the API, flags the stale balance, and closes", { skip, timeout: 240000 }, async () => {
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

    for (const [width, height, mobile] of [[390, 844, true], [1280, 900, false]]) {
      await send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile });
      await send("Page.navigate", { url: `${base()}/finance` });
      await waitFor(send, "document.querySelector('main[data-ready=\"true\"] [data-hero=\"safe\"]') && !document.querySelector('[aria-busy=\"true\"]') ? 'yes' : ''", `now ${width}`);
      const api = JSON.parse(await evalPage(send, API));
      assert.equal(api.today, "2026-11-20");
      assert.equal(api.empty, false);
      assert.equal(api.stale, true);
      assert.ok(api.events.length > 0);

      await pointerClick(send, evalPage, "document.querySelector('[data-hero] button[aria-label=\"Open forecast\"]')");
      await waitFor(send, settled, `panel ${width}`);
      await waitFor(send, "document.querySelector('[data-forecast=\"ready\"]') ? 'yes' : ''", `forecast ${width}`);
      const text = String(await evalPage(send, "document.querySelector(\"[data-overlay='panel']\").innerText"));
      // FY: "Can I buy it?" on checking and wallet, with an answer for the starting price and the line's low.
      assert.ok(text.includes("Can I buy it?"), text);
      assert.equal(api.points.length, 31);
      assert.ok(["today", "wait", "never"].includes(String(await evalPage(send, "document.querySelector('[data-forecast]').dataset.answer"))));
      assert.match(String(await evalPage(send, "document.querySelector('[data-buy-answer]').innerText")), /^(Yes, today\.|Wait until .+\.|Not within 30 days\.)$/);
      assert.equal(Number(await evalPage(send, "document.querySelector('[data-forecast]').dataset.end")), api.endCents);
      assert.ok(text.includes("Not live"), "a stale balance is never shown as live");
      assert.equal(await evalPage(send, "document.querySelectorAll('[data-forecast-event]').length"), Math.min(8, api.events.length));
      assert.ok(text.includes(api.events[0].name));
      assert.equal(await evalPage(send, fits), "fit");
      assert.match(String(await evalPage(send, "location.search")), /panel=forecast/);

      await pressLabel(send, evalPage, "Close");
      await waitFor(send, "!document.querySelector(\"[data-overlay='panel']\") && !location.search.includes('panel=') ? 'yes' : ''", `closed ${width}`);
    }
  } finally {
    if (chrome) await stopProcess(chrome);
    if (child) await stopProcess(child);
    await release();
  }
});
