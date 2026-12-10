import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { acquireBrowserLock, reservePort, spawnLogged, startChrome, stopProcess, waitForChrome, waitForHttp } from "./support/harness.mjs";
import { controlFinder, pointerClick, pressLabel } from "./support/pointer.mjs";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const ARTIFACTS = "/opt/cursor/artifacts";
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
      JOEHUB_SESSION_SECRET: "grocery-browser-secret-value",
    },
  });
  child = started.child;
  await waitForHttp(`${base()}/grocery`, {
    child,
    log: started.log,
    accept: (response) => response.status === 200 && (response.headers.get("content-type") || "").includes("text/html"),
  });
  chrome = startChrome(chromeBin, cdp, `/tmp/chrome-grocery-live-${process.pid}`);
  await waitForChrome(cdp, chrome);
  const logged = await fetch(`${base()}/api/session/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ username: "synthetic", password: "synthetic", device_label: "grocery-browser" }),
  });
  assert.equal(logged.status, 200);
  return cookieValue(logged);
}

async function openPage(cookie) {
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
    if (message.id && pending.has(message.id)) {
      pending.get(message.id)(message);
      pending.delete(message.id);
    }
  });
  const send = (method, params = {}) =>
    new Promise((resolve) => {
      const id = ++seq;
      pending.set(id, resolve);
      ws.send(JSON.stringify({ id, method, params }));
    });
  await send("Page.enable");
  await send("Network.enable");
  await send("Page.addScriptToEvaluateOnNewDocument", {
    source: `(() => {
      const orig = EventTarget.prototype.addEventListener;
      EventTarget.prototype.addEventListener = function (type, listener, options) {
        if (type === "online") {
          window.__joehubIgnoredOnline = (window.__joehubIgnoredOnline || 0) + 1;
          return;
        }
        return orig.call(this, type, listener, options);
      };
    })();`,
  });
  const cooked = await send("Network.setCookie", {
    name: "joehub_session",
    value: cookie,
    url: `${base()}/`,
    httpOnly: true,
  });
  assert.equal(cooked.result?.success, true);
  return {
    send,
    async close() {
      ws.close();
      await fetch(`http://127.0.0.1:${cdp}/json/close/${created.id}`);
    },
  };
}

async function evalPage(send, expression) {
  const result = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
  if (result.result?.exceptionDetails) throw new Error(JSON.stringify(result.result.exceptionDetails));
  return result.result?.result?.value;
}

// kick: the page reloads when the window gets focus (there is no polling), so a wait for a change made elsewhere re-focuses it now and then.
async function waitFor(send, expression, label, { budget = 45000, kick = false } = {}) {
  const deadline = Date.now() + budget;
  let last = "";
  let turn = 0;
  while (Date.now() < deadline) {
    try {
      if (kick && turn++ % 10 === 0) await evalPage(send, "window.dispatchEvent(new Event('focus'))");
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

async function size(send, width, height = 844) {
  await send("Emulation.setDeviceMetricsOverride", {
    width,
    height,
    deviceScaleFactor: 1,
    mobile: width < 500,
  });
  const onGrocery = await evalPage(send, "document.querySelector('[data-layout]') ? 'yes' : ''");
  if (onGrocery) {
    await waitFor(send, `document.querySelector("[data-layout='${width >= 1024 ? "panel" : "sheet"}']") ? 'yes' : ''`, `layout ${width}`);
  }
}

async function shot(send, name) {
  await new Promise((resolve) => setTimeout(resolve, 150));
  const image = await send("Page.captureScreenshot", { format: "png" });
  mkdirSync(ARTIFACTS, { recursive: true });
  writeFileSync(`${ARTIFACTS}/${name}`, Buffer.from(image.result.data, "base64"));
}

async function press(send, label, scope) {
  if (typeof label === "string" && label.startsWith("Edit ") && !scope) {
    if ((await evalPage(send, "document.querySelector(\"[data-overlay='panel']\") ? 'yes' : ''")) !== "yes") {
      await pressLabel(send, evalPage, label, scope);
      if ((await evalPage(send, "document.getElementById('grocery-name') ? 'yes' : ''")) === "yes") return "yes";
    }
    const settled = `(() => { const panel = document.querySelector("[data-overlay='panel']"); if (!panel) return ""; const busy = panel.getAnimations({ subtree: true }).some((animation) => animation.playState === "running"); return !busy && panel.getAttribute("data-state") === "open" ? "yes" : ""; })()`;
    const openBy = Date.now() + 8000;
    while (Date.now() < openBy && (await evalPage(send, settled)) !== "yes") await new Promise((resolve) => setTimeout(resolve, 50));
    if ((await evalPage(send, "document.getElementById('grocery-name') ? 'yes' : ''")) === "yes") return "yes";
    await pressLabel(send, evalPage, "Edit");
    const formBy = Date.now() + 8000;
    while (Date.now() < formBy && (await evalPage(send, "document.getElementById('grocery-name') ? 'yes' : ''")) !== "yes") await new Promise((resolve) => setTimeout(resolve, 50));
    const idleBy = Date.now() + 8000;
    while (Date.now() < idleBy && (await evalPage(send, settled)) !== "yes") await new Promise((resolve) => setTimeout(resolve, 50));
    return "yes";
  }
  return pressLabel(send, evalPage, label, scope);
}

function fill(id, value) {
  return `(() => {
    const el = document.getElementById(${JSON.stringify(id)});
    if (!el) return "";
    const set = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), "value").set;
    set.call(el, ${JSON.stringify(value)});
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
    return "yes";
  })()`;
}

function clickBox(send, selector) {
  return pointerClick(send, evalPage, `document.querySelector(${JSON.stringify(selector)})`);
}

async function gotoGrocery(send, width, height = 844) {
  await size(send, width, height);
  await send("Page.navigate", { url: `${base()}/grocery` });
  await waitFor(send, "document.querySelector(\"[data-ready='true'] h1\")?.textContent === 'Grocery' ? 'yes' : ''", "grocery");
}

test.after(async () => {
  if (chrome) await stopProcess(chrome);
  if (child) await stopProcess(child);
  await release();
});

// Holds back the answer to the list read so it lands after a change (a reload that started earlier and finishes later).
const delayScript = (path) => `(() => {
  const real = window.fetch.bind(window);
  window.__held = 0;
  window.__delayMs = 0;
  window.fetch = async (input, init) => {
    const url = typeof input === "string" ? input : input.url;
    const method = (init && init.method) || "GET";
    const here = new URL(url, location.href).pathname;
    if (method === "GET" && here === ${JSON.stringify(path)}) window.__listReads = (window.__listReads || 0) + 1;
    if (!window.__delayMs || method !== "GET" || new URL(url, location.href).pathname !== ${JSON.stringify(path)}) return real(input, init);
    const ms = window.__delayMs;
    const response = await real(input, init);
    const text = await response.text();
    window.__held += 1;
    await new Promise((resolve) => setTimeout(resolve, ms));
    return new Response(text, { status: response.status, headers: response.headers });
  };
})()`;

let booted = null;
const ensureBoot = () => (booted ||= boot());
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const nameValue = "(document.getElementById('grocery-name')?.value || '')";
const noticeKind = "document.querySelector('[data-conflict]')?.getAttribute('data-conflict') || ''";
const onPage = (text) => `document.body.innerText.includes(${JSON.stringify(text)}) ? 'yes' : ''`;

test("grocery picks up a new item without a refresh and keeps an unsaved edit", { timeout: 300000, skip }, async () => {
  const cookie = await ensureBoot();
  const headers = { cookie: `joehub_session=${cookie}`, "content-type": "application/json" };
  let keys = 0;
  const add = async (name) => {
    const response = await fetch(`${base()}/api/grocery`, { method: "POST", headers: { ...headers, "idempotency-key": `live-${++keys}-abcdefgh` }, body: JSON.stringify({ name }) });
    assert.equal(response.status, 201, await response.clone().text());
    return response.json();
  };
  const patch = async (id, body) => {
    const response = await fetch(`${base()}/api/grocery/${id}`, { method: "PATCH", headers, body: JSON.stringify(body) });
    assert.equal(response.status, 200, await response.clone().text());
  };
  const item = await add("Sample oats");
  const page = await openPage(cookie);
  const { send } = page;
  try {
    for (const width of [390, 1280]) {
      await gotoGrocery(send, width);
      await waitFor(send, onPage("Sample oats"), `seed ${width}`);
      await evalPage(send, "window.__marker = 'same page'");
      await add(`Sample pears ${width}`);
      await waitFor(send, onPage(`Sample pears ${width}`), `new item ${width}`, { kick: true });
      assert.equal(await evalPage(send, "window.__marker"), "same page");
      // Open the edit form. Nothing unsaved: a change elsewhere just appears.
      assert.equal(await press(send, "Edit Sample oats"), "yes");
      await patch(item.id, { name: "Sample oats rolled" });
      await waitFor(send, `${nameValue} === 'Sample oats rolled' ? 'yes' : ''`, `quiet refresh ${width}`, { kick: true });
      assert.equal(await evalPage(send, `${noticeKind} || 'none'`), "none");
      // Unsaved edit: draft kept, notice shown.
      assert.equal(await evalPage(send, fill("grocery-notes", "My unsaved note.")), "yes");
      await patch(item.id, { name: "Sample oats steel-cut" });
      await waitFor(send, `${noticeKind} === 'changed' ? 'yes' : ''`, `notice ${width}`, { kick: true });
      assert.equal(await evalPage(send, nameValue), "Sample oats rolled");
      assert.equal(await evalPage(send, "document.getElementById('grocery-notes').value"), "My unsaved note.");
      assert.ok((await evalPage(send, "document.documentElement.scrollWidth - document.documentElement.clientWidth")) <= 1);
      assert.equal(await pressLabel(send, evalPage, "Load latest"), "yes");
      await waitFor(send, `${nameValue} === 'Sample oats steel-cut' ? 'yes' : ''`, `loaded ${width}`);
      assert.equal(await evalPage(send, "document.getElementById('grocery-notes').value"), "");
      assert.equal(await evalPage(send, `${noticeKind} || 'none'`), "none");
      // Keep my edits dismisses the notice and leaves the draft.
      assert.equal(await evalPage(send, fill("grocery-notes", "Mine again.")), "yes");
      await patch(item.id, { name: "Sample oats instant" });
      await waitFor(send, `${noticeKind} === 'changed' ? 'yes' : ''`, `second notice ${width}`, { kick: true });
      assert.equal(await pressLabel(send, evalPage, "Keep my edits"), "yes");
      await waitFor(send, `${noticeKind} === '' ? 'yes' : ''`, `notice gone ${width}`);
      assert.equal(await evalPage(send, "document.getElementById('grocery-notes').value"), "Mine again.");
      await sleep(2500);
      assert.equal(await evalPage(send, `${noticeKind} || 'none'`), "none", "no repeat notice for the same change");
      await patch(item.id, { name: "Sample oats", notes: "" });
    }
  } finally {
    await page.close();
  }
});

test("an item removed elsewhere is said so and the draft stays", { timeout: 300000, skip }, async () => {
  const cookie = await ensureBoot();
  const headers = { cookie: `joehub_session=${cookie}`, "content-type": "application/json" };
  const made = await fetch(`${base()}/api/grocery`, { method: "POST", headers: { ...headers, "idempotency-key": "live-gone-abcdefgh" }, body: JSON.stringify({ name: "Sample jam" }) });
  assert.equal(made.status, 201, await made.clone().text());
  const item = await made.json();
  const page = await openPage(cookie);
  const { send } = page;
  try {
    await gotoGrocery(send, 390);
    await waitFor(send, onPage("Sample jam"), "seed");
    assert.equal(await press(send, "Edit Sample jam"), "yes");
    assert.equal(await evalPage(send, fill("grocery-notes", "Keep this text.")), "yes");
    const removed = await fetch(`${base()}/api/grocery/${item.id}`, { method: "DELETE", headers: { cookie: headers.cookie } });
    assert.ok(removed.status === 200 || removed.status === 204, String(removed.status));
    await waitFor(send, `${noticeKind} === 'gone' ? 'yes' : ''`, "gone notice", { kick: true });
    assert.equal(await evalPage(send, "document.getElementById('grocery-notes').value"), "Keep this text.");
    assert.equal(await pressLabel(send, evalPage, "Close"), "yes");
    await waitFor(send, "document.getElementById('grocery-name') ? '' : 'yes'", "closed");
  } finally {
    await page.close();
  }
});

test("a list read that lands after a check does not undo it, and a new item still arrives", { timeout: 300000, skip }, async () => {
  const cookie = await ensureBoot();
  const headers = { cookie: `joehub_session=${cookie}`, "content-type": "application/json" };
  const add = async (name, key) => {
    const response = await fetch(`${base()}/api/grocery`, { method: "POST", headers: { ...headers, "idempotency-key": key }, body: JSON.stringify({ name }) });
    assert.equal(response.status, 201, await response.clone().text());
  };
  await add("Sample rice", "live-t1-abcdefgh");
  const page = await openPage(cookie);
  const { send } = page;
  await send("Page.addScriptToEvaluateOnNewDocument", { source: delayScript("/api/grocery") });
  try {
    await gotoGrocery(send, 390);
    await waitFor(send, onPage("Sample rice"), "seed");
    // A focus reload reads the list (rice unchecked) and is held for 6 seconds.
    await evalPage(send, "window.__held = 0; window.__delayMs = 6000");
    await add("Sample lentils", "live-t0-abcdefgh");
    await evalPage(send, "window.dispatchEvent(new Event('focus'))");
    await waitFor(send, "window.__held >= 1 ? 'yes' : ''", "a held read");
    await evalPage(send, "window.__delayMs = 0");
    // A script click, not a pointer tap: a tap fires a focus reload that would hide the race.
    await evalPage(send, "document.querySelector(\"[aria-label='Check Sample rice']\").click()");
    await waitFor(send, "document.querySelector(\"[aria-label='Uncheck Sample rice']\") ? 'yes' : ''", "checked");
    // Watch for the old tick coming back at any moment, not just at the end.
    await evalPage(send, "window.__reverted = false; setInterval(() => { if (document.querySelector(\"[aria-label='Check Sample rice']\")) window.__reverted = true; }, 50); 'ok'");
    await add("Sample beans", "live-t2-abcdefgh");
    await new Promise((resolve) => setTimeout(resolve, 9000));
    assert.equal(await evalPage(send, "window.__reverted"), false, "the stale read briefly undid the check");
    assert.equal(await evalPage(send, "document.querySelector(\"[aria-label='Uncheck Sample rice']\") ? 'yes' : 'no'"), "yes", "the stale read did not undo the check");
    await waitFor(send, onPage("Sample beans"), "new item after the check", { kick: true });
    assert.equal(await evalPage(send, "document.querySelector(\"[aria-label='Uncheck Sample rice']\") ? 'yes' : 'no'"), "yes");
  } finally {
    await page.close();
  }
});
