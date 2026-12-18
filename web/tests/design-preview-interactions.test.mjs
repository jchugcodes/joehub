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

async function boot(extra = {}) {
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
      JOEHUB_SESSION_SECRET: "design-browser-secret-value",
      ...extra,
    },
  });
  child = started.child;
  await waitForHttp(`${base()}/finance`, {
    child,
    log: started.log,
    accept: (response) => response.status === 200 && (response.headers.get("content-type") || "").includes("text/html"),
  });
  chrome = startChrome(chromeBin, cdp, `/tmp/chrome-design-${process.pid}`);
  await waitForChrome(cdp, chrome);
  const logged = await fetch(`${base()}/api/session/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ username: "synthetic", password: "synthetic", device_label: "design-browser" }),
  });
  assert.equal(logged.status, 200);
  return cookieValue(logged);
}

async function evalPage(send, expression) {
  const result = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
  if (result.result?.exceptionDetails) throw new Error(JSON.stringify(result.result.exceptionDetails));
  return result.result?.result?.value;
}

// Page.navigate and Page.reload return before the new document is live. Mark the old one, then wait until a fresh,
// fully loaded document replaces it, so later checks never read the page being left.
async function freshDocument(send, start, label) {
  try {
    await evalPage(send, "window.__leaving = true; 'yes'");
  } catch {
    /* about:blank or a page mid-load */
  }
  await start();
  await waitFor(send, "!window.__leaving && document.readyState === 'complete' ? 'yes' : ''", label);
}

function navigateTo(send, url) {
  return freshDocument(send, () => send("Page.navigate", { url }), `load ${url}`);
}

function reloadPage(send) {
  return freshDocument(send, () => send("Page.reload", { ignoreCache: true }), "reload");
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
    body = await evalPage(send, "document.body ? document.body.innerText.slice(0, 500) : ''");
  } catch {
    body = last;
  }
  throw new Error(`timed out waiting for ${label}; last=${last}; body=${body}`);
}


// DS: the design-system preview renders every shared piece with fictional data, and they behave.
test("the design preview renders the hero, gauges, tiles, rows and every icon, and they respond", { skip }, async () => {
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
    await send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
    await navigateTo(send, `${base()}/more/design`);
    await waitFor(send, "document.querySelector('[data-design-preview]') ? 'yes' : ''", "preview");

    // The hero: the notch holds the clock, the score is one number, and the gauge is labeled with its numbers.
    assert.equal(await evalPage(send, "document.querySelector('.hero-card .notch').textContent.replace(/\\s+/g, ' ').trim()"), "7 days to payday");
    assert.equal(await evalPage(send, "document.querySelector('.hero-card .text-score').innerText.replace(/\\s+/g, '')"), "$358");
    assert.equal(await evalPage(send, "document.querySelector('.hero-card .ds-ticks').getAttribute('aria-label')"), "$358 safe, $440 bills first, $300 set aside");
    assert.equal(await evalPage(send, "document.querySelectorAll('.hero-card .ds-ticks > i').length"), 40);
    // The notch is cut to the page color.
    assert.equal(
      await evalPage(send, "getComputedStyle(document.querySelector('.notch')).backgroundColor === getComputedStyle(document.body).backgroundColor ? 'yes' : 'no'"),
      "yes",
    );
    // The hero action is a 44px+ target.
    assert.ok(Number(await evalPage(send, "document.querySelector('.hero-card button').getBoundingClientRect().height")) >= 44);

    // Tiles: one is over its cap, so it is warn with the alert icon; a tap fills another until it tips over.
    assert.equal(await evalPage(send, "document.querySelectorAll('.fill-tile').length"), 4);
    assert.equal(await evalPage(send, "[...document.querySelectorAll('.fill-tile')].filter((t) => t.dataset.over === 'true').map((t) => t.querySelector('[data-icon]').dataset.icon).join()"), "alert");
    const groceries = "[...document.querySelectorAll('.fill-tile')][0]";
    const before = Number(await evalPage(send, `parseFloat(${groceries}.style.getPropertyValue('--p'))`));
    await pointerClick(send, evalPage, groceries);
    await waitFor(send, `parseFloat(${groceries}.style.getPropertyValue('--p')) > ${before} ? 'yes' : ''`, "tile filled");
    for (let tap = 0; tap < 3; tap += 1) await pointerClick(send, evalPage, groceries);
    await waitFor(send, `${groceries}.dataset.over === 'true' && ${groceries}.querySelector('[data-icon]').dataset.icon === 'alert' ? 'yes' : ''`, "tile over");

    // Rows are at least 60px; the guess row confirms on tap.
    assert.ok(Number(await evalPage(send, "Math.min(...[...document.querySelectorAll('.min-h-row')].map((r) => r.getBoundingClientRect().height))")) >= 60);
    assert.equal(await evalPage(send, "document.querySelectorAll('.ds-ico[data-ask=\"true\"]').length"), 1);
    await pointerClick(send, evalPage, "[...document.querySelectorAll('button.min-h-row')].find((b) => b.innerText.includes('Corner Roast'))");
    await waitFor(send, "document.querySelectorAll('.ds-ico[data-ask=\"true\"]').length === 0 ? 'yes' : ''", "guess confirmed");

    // Every icon draws a visible path.
    const icons = await evalPage(send, "[...document.querySelectorAll('[data-icon-cell]')].map((cell) => { const svg = cell.querySelector('svg'); const box = svg.getBBox(); return [cell.dataset.iconCell, svg.querySelectorAll('path').length, box.width + box.height]; })");
    assert.ok(icons.length >= 40, String(icons.length));
    for (const [name, paths, size] of icons) assert.ok(paths > 0 && size > 0, name);

    // The hero's action swaps in a Moment once, and its button brings the hero back.
    await pointerClick(send, evalPage, "document.querySelector('[aria-label=\"Show the small win\"]')");
    await waitFor(send, "document.querySelector('.hero-card h2')?.innerText === 'All sorted.' ? 'yes' : ''", "moment");
    await pointerClick(send, evalPage, "[...document.querySelectorAll('.hero-card button')].find((b) => b.innerText === 'Done')");
    await waitFor(send, "document.querySelector('.hero-card .text-score') ? 'yes' : ''", "hero back");
    ws.close();
  } finally {
    await stopProcess(chrome);
    await stopProcess(child);
    await release();
  }
});
