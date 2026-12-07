import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { acquireBrowserLock, reservePort, spawnLogged, startChrome, stopProcess, waitForChrome, waitForHttp } from "./support/harness.mjs";
import { pinAsOfScript } from "./support/as-of.mjs";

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
      JOEHUB_SESSION_SECRET: "investments-secret-value",
    },
  });
  child = started.child;
  await waitForHttp(`${base()}/finance`, {
    child,
    log: started.log,
    accept: (response) => response.status === 200 && (response.headers.get("content-type") || "").includes("text/html"),
  });
  chrome = startChrome(chromeBin, cdp, `/tmp/chrome-investments-${process.pid}`);
  await waitForChrome(cdp, chrome);
  const logged = await fetch(`${base()}/api/session/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ username: "synthetic", password: "synthetic", device_label: "investments" }),
  });
  assert.equal(logged.status, 200);
  return cookieValue(logged);
}

async function evalPage(send, expression) {
  const result = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
  if (result.result?.exceptionDetails) throw new Error(JSON.stringify(result.result.exceptionDetails));
  return result.result?.result?.value;
}

async function waitFor(send, expression, label, budget = 60000) {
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
  throw new Error(`timed out waiting for ${label}; last=${last}`);
}

// Investments ships hidden: the preview path shows fictional data, pinned to Nov 20, 2026. At 390 wide it must
// show all four sections, mark the one position recorded on Nov 5 as Not live, break the line at the missing
// June, carry no trade, edit or message control, and not scroll sideways.
test("investments: the preview page shows holdings, performance, dividends and the plan at 390", { skip, timeout: 240000 }, async () => {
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
    await send("Page.navigate", { url: `${base()}/finance/investments` });
    await waitFor(send, "document.querySelector('main[data-investments=\"ready\"]') && !document.querySelector('[aria-busy=\"true\"]') ? 'yes' : ''", "investments ready");

    const facts = JSON.parse(
      await evalPage(
        send,
        `JSON.stringify({
          sections: [...document.querySelectorAll('[data-section]')].map((el) => el.getAttribute('data-section')),
          total: document.querySelector('[data-total]').getAttribute('data-total'),
          notLive: [...document.querySelectorAll('[data-not-live]')].map((el) => el.closest('[data-position]')?.getAttribute('data-position') || 'section'),
          runs: document.querySelector('svg[data-runs]').getAttribute('data-runs'),
          gains: document.querySelector('[data-gains]').getAttribute('data-gains'),
          dividends: document.querySelector('[data-dividend-total]').getAttribute('data-dividend-total'),
          targets: document.querySelectorAll('[data-target]').length,
          shares: [...document.querySelectorAll('[data-share]')].reduce((sum, el) => sum + Number(el.getAttribute('data-share')), 0),
          controls: document.querySelectorAll('main button, main input, main textarea, main select, main form').length,
          fits: document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1,
        })`,
      ),
    );
    assert.deepEqual(facts.sections, ["holdings", "performance", "dividends", "plan"]);
    assert.equal(facts.total, "3670000");
    assert.deepEqual(facts.notLive, ["Example Dividend ETF"], "only the Nov 5 position is Not live on Nov 20");
    assert.equal(facts.runs, "2", "the missing June breaks the line");
    assert.equal(facts.gains, "170000");
    assert.equal(facts.dividends, "36600");
    assert.equal(facts.targets, 4);
    assert.equal(facts.shares, 1000, "position shares add to 100.0%");
    assert.equal(facts.controls, 0, "read-only: nothing to trade, edit or message");
    assert.equal(facts.fits, true, "no sideways scroll at 390");
  } finally {
    if (chrome) await stopProcess(chrome);
    if (child) await stopProcess(child);
    await release();
  }
});
