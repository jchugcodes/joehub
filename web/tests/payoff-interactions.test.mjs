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
      JOEHUB_SESSION_SECRET: "payoff-secret-value",
    },
  });
  child = started.child;
  await waitForHttp(`${base()}/finance`, {
    child,
    log: started.log,
    accept: (response) => response.status === 200 && (response.headers.get("content-type") || "").includes("text/html"),
  });
  chrome = startChrome(chromeBin, cdp, `/tmp/chrome-payoff-${process.pid}`);
  await waitForChrome(cdp, chrome);
  const logged = await fetch(`${base()}/api/session/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ username: "synthetic", password: "synthetic", device_label: "payoff" }),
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

const plans = "JSON.stringify(Object.fromEntries([...document.querySelectorAll('[data-plan]')].map((el) => [el.getAttribute('data-plan'), [el.getAttribute('data-months'), el.getAttribute('data-debt-free')]])))";

// SB: payoff plans open from the Debt section on Accounts. Pinned to Nov 20, 2026 by pinAsOfScript. The seeded
// student loans carry a rate and a minimum; the auto loan and card have neither, so they are listed as unknown.
test("payoff plans: open from Accounts, the extra amount changes the dates at once, and the panel closes", { skip, timeout: 240000 }, async () => {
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
    await send("Page.navigate", { url: `${base()}/finance/accounts` });
    await waitFor(send, "document.querySelector('main[data-ready=\"true\"] [data-side=\"debt\"] [data-open-payoff]') ? 'yes' : ''", "accounts");

    const api = JSON.parse(await evalPage(send, "fetch('/api/finance/payoff', { cache: 'no-store' }).then((r) => r.json()).then((body) => JSON.stringify(body))"));
    assert.equal(api.today, "2026-11-20");
    assert.equal(api.plans.length, 3);
    assert.ok(api.unknown.some((item) => item.reason.startsWith("No ")), "debts without a rate or minimum are listed as unknown");
    assert.equal(await evalPage(send, "fetch('/api/finance/payoff?extra=-1').then((r) => r.status)"), 400);

    await pointerClick(send, evalPage, "document.querySelector('[data-side=\"debt\"] [data-open-payoff]')");
    await waitFor(send, settled, "panel");
    await waitFor(send, "document.querySelector('[data-payoff=\"ready\"]') ? 'yes' : ''", "payoff ready");
    const text = String(await evalPage(send, "document.querySelector(\"[data-overlay='panel']\").innerText"));
    assert.ok(text.includes("Payoff plans") && text.includes("Extra per month") && text.includes("Unknown, not included") && text.includes("Assumptions"), text);
    assert.equal(await evalPage(send, fits), "fit");

    const before = JSON.parse(await evalPage(send, plans));
    assert.deepEqual(Object.keys(before).sort(), ["avalanche", "minimums", "snowball"]);
    for (const name of Object.keys(before)) assert.match(before[name][1], /^\d{4}-\d{2}$/);
    assert.equal(before.minimums[0], String(api.plans.find((item) => item.strategy === "minimums").months));

    await evalPage(send, typeInto("[data-panel='payoff'] input", "500"));
    await waitFor(send, `(() => { const now = ${plans}; return JSON.parse(now).avalanche[0] !== ${JSON.stringify(before.avalanche[0])} ? 'yes' : ''; })()`, "extra changes the plan");
    const after = JSON.parse(await evalPage(send, plans));
    assert.ok(Number(after.avalanche[0]) < Number(before.avalanche[0]), "extra payment shortens avalanche");
    assert.notEqual(after.avalanche[1], before.avalanche[1]);
    assert.deepEqual(after.minimums, before.minimums, "minimums only ignores the extra");

    await pressLabel(send, evalPage, "Close");
    await waitFor(send, "!document.querySelector(\"[data-overlay='panel']\") ? 'yes' : ''", "closed");
  } finally {
    if (chrome) await stopProcess(chrome);
    if (child) await stopProcess(child);
    await release();
  }
});
