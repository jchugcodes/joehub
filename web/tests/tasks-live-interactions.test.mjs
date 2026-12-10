import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { acquireBrowserLock, reservePort, spawnLogged, startChrome, stopProcess, waitForChrome, waitForHttp } from "./support/harness.mjs";
import { pressLabel } from "./support/pointer.mjs";
import { detroitCalendarDate } from "../lib/detroit-date.mjs";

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
      JOEHUB_SESSION_SECRET: "tasks-edit-browser-secret",
      JOEHUB_SCREENSHOTS: "1",
    },
  });
  child = started.child;
  await waitForHttp(`${base()}/tasks`, {
    child,
    log: started.log,
    accept: (response) => response.status === 200 && (response.headers.get("content-type") || "").includes("text/html"),
  });
  chrome = startChrome(chromeBin, cdp, `/tmp/chrome-tasks-live-${process.pid}`);
  await waitForChrome(cdp, chrome);
  const logged = await fetch(`${base()}/api/session/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ username: "synthetic", password: "synthetic", device_label: "tasks-edit" }),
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
async function waitFor(send, expression, label, { kick = false } = {}) {
  const deadline = Date.now() + 45000;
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

async function size(send, width) {
  await send("Emulation.setDeviceMetricsOverride", {
    width,
    height: 900,
    deviceScaleFactor: 1,
    mobile: width < 500,
  });
}

async function shot(send, name) {
  await new Promise((resolve) => setTimeout(resolve, 150));
  const image = await send("Page.captureScreenshot", { format: "png" });
  writeFileSync(`${ARTIFACTS}/${name}`, Buffer.from(image.result.data, "base64"));
}

const overlaySettled = `(() => { const panel = document.querySelector("[data-overlay='panel']"); if (!panel) return ""; const box = panel.getBoundingClientRect(); const busy = panel.getAnimations({ subtree: true }).some((animation) => animation.playState === "running"); return !busy && panel.getAttribute("data-state") === "open" && box.width > 200 && box.right <= window.innerWidth + 2 && box.left >= -2 ? "yes" : ""; })()`;

async function press(send, label) {
  if (typeof label === "string" && label.startsWith("Edit ")) {
    if ((await evalPage(send, "document.querySelector(\"[data-overlay='panel']\") ? 'yes' : ''")) !== "yes") {
      assert.equal(await pressLabel(send, evalPage, label), "yes");
      if ((await evalPage(send, "document.getElementById('task-title') ? 'yes' : ''")) === "yes") return "yes";
    }
    await waitFor(send, overlaySettled, "task detail");
    if ((await evalPage(send, "document.getElementById('task-title') ? 'yes' : ''")) === "yes") {
      await waitFor(send, overlaySettled, "edit settled");
      return "yes";
    }
    assert.equal(await pressLabel(send, evalPage, "Edit"), "yes");
    await waitFor(send, "document.getElementById('task-title') ? 'yes' : ''", "edit form");
    await waitFor(send, overlaySettled, "edit settled");
    return "yes";
  }
  return pressLabel(send, evalPage, label);
}

const fill = (fields) => `(() => {
  const set = (id, value) => {
    const el = document.getElementById(id);
    const desc = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), "value");
    desc.set.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
  };
  ${Object.entries(fields)
    .map(([id, value]) => `set(${JSON.stringify(id)}, ${JSON.stringify(value)});`)
    .join("\n")}
  return document.getElementById("task-title").value;
})()`;

async function gotoTasks(send, width) {
  await size(send, width);
  await send("Page.navigate", { url: `${base()}/tasks` });
  await waitFor(send, "document.querySelector(\"[data-ready='true'] h1\")?.textContent === 'Tasks' ? 'yes' : ''", "tasks");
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

async function post(cookie, title, key) {
  const response = await fetch(`${base()}/api/tasks`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie: `joehub_session=${cookie}`, "idempotency-key": key },
    body: JSON.stringify({ title, status: "To do" }),
  });
  assert.equal(response.status, 201, await response.clone().text());
  return response.json();
}

// The API allows 60 requests a minute (a sliding window). The focus reloads in the earlier tests use most of it, so go quiet for a window before a test that needs room.
const calm = () => new Promise((resolve) => setTimeout(resolve, 61000));

async function patch(cookie, id, body) {
  const response = await fetch(`${base()}/api/tasks/${id}`, {
    method: "PATCH",
    headers: { "content-type": "application/json", cookie: `joehub_session=${cookie}` },
    body: JSON.stringify(body),
  });
  assert.equal(response.status, 200, await response.clone().text());
}

const titleValue = "(document.getElementById('task-title')?.value || '')";
const noticeKind = "document.querySelector('[data-conflict]')?.getAttribute('data-conflict') || ''";
const onPage = (text) => `document.body.innerText.includes(${JSON.stringify(text)}) ? 'yes' : ''`;

test("a task a bot adds appears without a refresh, and an open sheet stays open", { timeout: 300000, skip }, async () => {
  mkdirSync(ARTIFACTS, { recursive: true });
  const cookie = await ensureBoot();
  await post(cookie, "Sort the sample receipts", "live-1");
  const page = await openPage(cookie);
  const { send } = page;
  try {
    await gotoTasks(send, 390);
    await waitFor(send, onPage("Sort the sample receipts"), "seed");
    await evalPage(send, "window.__marker = 'same page'");
    await post(cookie, "Order the sample stamps", "live-2");
    await waitFor(send, onPage("Order the sample stamps"), "new task after a focus reload", { kick: true });
    assert.equal(await evalPage(send, "window.__marker"), "same page", "no reload");
    // With the add sheet open and typed in, the next reload leaves it alone.
    assert.equal(await pressLabel(send, evalPage, "Add a task"), "yes");
    await waitFor(send, "document.getElementById('task-title') ? 'yes' : ''", "add sheet");
    await evalPage(send, fill({ "task-title": "Half-typed draft" }));
    await post(cookie, "Book the sample van", "live-3");
    await waitFor(send, onPage("Book the sample van"), "second new task", { kick: true });
    assert.equal(await evalPage(send, titleValue), "Half-typed draft");
  } finally {
    await page.close();
  }
});

test("a change elsewhere never overwrites an unsaved edit, at phone and desktop widths", { timeout: 300000, skip }, async () => {
  const cookie = await ensureBoot();
  const task = await post(cookie, "Fold the sample towels", "live-c1");
  const page = await openPage(cookie);
  const { send } = page;
  try {
    for (const width of [390, 1280]) {
      await gotoTasks(send, width);
      await waitFor(send, onPage("Fold the sample towels"), `seed ${width}`);
      assert.equal(await press(send, "Edit Fold the sample towels"), "yes");
      await waitFor(send, "document.getElementById('task-title') ? 'yes' : ''", `edit form ${width}`);
      // Nothing unsaved: a change elsewhere just shows up, with no notice.
      await patch(cookie, task.id, { title: "Fold the sample towels now" });
      await waitFor(send, `${titleValue} === 'Fold the sample towels now' ? 'yes' : ''`, `quiet refresh ${width}`, { kick: true });
      assert.equal(await evalPage(send, `${noticeKind} || 'none'`), "none");
      // Unsaved edit: the draft stays, a notice asks.
      await evalPage(send, fill({ "task-notes": "My unsaved note." }));
      await patch(cookie, task.id, { title: "Fold the sample towels twice" });
      await waitFor(send, `${noticeKind} === 'changed' ? 'yes' : ''`, `notice ${width}`, { kick: true });
      assert.equal(await evalPage(send, titleValue), "Fold the sample towels now");
      assert.equal(await evalPage(send, "document.getElementById('task-notes').value"), "My unsaved note.");
      assert.ok((await evalPage(send, "document.documentElement.scrollWidth - document.documentElement.clientWidth")) <= 1);
      // Keep my edits: notice goes, draft stays.
      assert.equal(await pressLabel(send, evalPage, "Keep my edits"), "yes");
      await waitFor(send, `${noticeKind} === '' ? 'yes' : ''`, `notice gone ${width}`);
      assert.equal(await evalPage(send, "document.getElementById('task-notes').value"), "My unsaved note.");
      // Another change brings the notice back; Load latest replaces the draft.
      await patch(cookie, task.id, { title: "Fold the sample towels thrice" });
      await waitFor(send, `${noticeKind} === 'changed' ? 'yes' : ''`, `second notice ${width}`, { kick: true });
      assert.equal(await pressLabel(send, evalPage, "Load latest"), "yes");
      await waitFor(send, `${titleValue} === 'Fold the sample towels thrice' ? 'yes' : ''`, `loaded ${width}`);
      assert.equal(await evalPage(send, "document.getElementById('task-notes').value"), "");
      assert.equal(await evalPage(send, `${noticeKind} || 'none'`), "none");
      await patch(cookie, task.id, { title: "Fold the sample towels", notes: "" });
      await waitFor(send, `${titleValue} === 'Fold the sample towels' ? 'yes' : ''`, `reset ${width}`, { kick: true });
    }
  } finally {
    await page.close();
  }
});

test("an item removed elsewhere is said so and the draft stays", { timeout: 300000, skip }, async () => {
  const cookie = await ensureBoot();
  const task = await post(cookie, "Wash the sample jars", "live-g1");
  const page = await openPage(cookie);
  const { send } = page;
  try {
    await gotoTasks(send, 390);
    await waitFor(send, onPage("Wash the sample jars"), "seed");
    assert.equal(await press(send, "Edit Wash the sample jars"), "yes");
    await waitFor(send, "document.getElementById('task-title') ? 'yes' : ''", "edit form");
    await evalPage(send, fill({ "task-notes": "Keep this text." }));
    const gone = await fetch(`${base()}/api/tasks/${task.id}`, { method: "DELETE", headers: { cookie: `joehub_session=${cookie}` } });
    assert.ok(gone.status === 200 || gone.status === 204, String(gone.status));
    await waitFor(send, `${noticeKind} === 'gone' ? 'yes' : ''`, "gone notice", { kick: true });
    assert.equal(await evalPage(send, "document.getElementById('task-notes').value"), "Keep this text.");
    assert.equal(await pressLabel(send, evalPage, "Close"), "yes");
    await waitFor(send, "document.getElementById('task-title') ? '' : 'yes'", "closed");
  } finally {
    await page.close();
  }
});

test("a list read that lands after a delete does not bring the task back", { timeout: 300000, skip }, async () => {
  const cookie = await ensureBoot();
  await calm();
  await post(cookie, "Drop the sample cord", "live-d1");
  const page = await openPage(cookie);
  const { send } = page;
  await send("Page.addScriptToEvaluateOnNewDocument", { source: delayScript("/api/tasks") });
  try {
    await gotoTasks(send, 390);
    await waitFor(send, onPage("Drop the sample cord"), "seed");
    // Script clicks, not pointer taps: a tap fires a focus reload that would hide the race.
    await evalPage(send, "document.querySelector(\"[aria-label='Edit Drop the sample cord']\").click()");
    await waitFor(send, "document.getElementById('task-title') || [...document.querySelectorAll('[data-overlay=panel] button')].some((b) => b.innerText.trim() === 'Edit') ? 'yes' : ''", "edit form or detail");
    if (!(await evalPage(send, "document.getElementById('task-title') ? 'yes' : ''"))) {
      await new Promise((resolve) => setTimeout(resolve, 800));
      await evalPage(send, "[...document.querySelectorAll('[data-overlay=panel] button')].find((b) => b.innerText.trim() === 'Edit').click()");
    }
    await waitFor(send, "document.getElementById('task-title') ? 'yes' : ''", "edit form");
    // Let the sheet's own reloads settle. Focusing the window reads the list (task still there); that read is held for 9 seconds.
    await new Promise((resolve) => setTimeout(resolve, 1500));
    await evalPage(send, "window.__held = 0; window.__delayMs = 9000");
    await post(cookie, "Hold the sample rope", "live-d2");
    await evalPage(send, "window.dispatchEvent(new Event('focus'))");
    await waitFor(send, "window.__held >= 1 ? 'yes' : ''", "a held read");
    await evalPage(send, "window.__delayMs = 0");
    await evalPage(send, "document.querySelector('[data-delete-row]').click()");
    await waitFor(send, "document.querySelector(\"[role='alertdialog']\") ? 'yes' : ''", "confirm");
    await evalPage(send, "[...document.querySelectorAll(\"[role='alertdialog'] button\")].find((b) => b.innerText.trim() === 'Delete').click()");
    await waitFor(send, `(${onPage("Drop the sample cord")}) ? '' : 'yes'`, "deleted");
    // The held read now lands with the old list. The task stays gone, even for a moment.
    await evalPage(send, `window.__back = false; setInterval(() => { if (${onPage("Drop the sample cord")}) window.__back = true; }, 50); 'ok'`);
    await new Promise((resolve) => setTimeout(resolve, 10000));
    assert.equal(await evalPage(send, "window.__back"), false, "the stale read brought the task back");
    const listed = await fetch(`${base()}/api/tasks`, { headers: { cookie: `joehub_session=${cookie}` } }).then((r) => r.json());
    assert.equal(listed.some((task) => task.title === "Drop the sample cord"), false);
  } finally {
    await page.close();
  }
});

// A finger drag on the page, sent as touch events from inside it. (The browser's own touch input also focuses the window, which reloads the list and would be counted.)
async function drag(send, fromY, toY) {
  await evalPage(send, `(async () => {
    const target = document.body;
    const fire = (type, y, ended) => {
      const touch = new Touch({ identifier: 1, target, clientX: 195, clientY: y });
      const event = new TouchEvent(type, { touches: ended ? [] : [touch], changedTouches: [touch], bubbles: true, cancelable: true });
      target.dispatchEvent(event);
      return event.defaultPrevented;
    };
    fire("touchstart", ${fromY});
    for (let step = 1; step <= 8; step += 1) {
      if (fire("touchmove", ${fromY} + ((${toY} - ${fromY}) * step) / 8)) window.__prevented = (window.__prevented || 0) + 1;
      await new Promise((resolve) => setTimeout(resolve, 16));
    }
    fire("touchend", ${toY}, true);
  })()`);
}

test("pull down to refresh reads the list once, only at the top; at 1280 the Refresh control does the same", { timeout: 300000, skip }, async () => {
  const cookie = await ensureBoot();
  for (let n = 0; n < 8; n += 1) await post(cookie, `Pull sample ${n}`, `pull-${n}`);
  const page = await openPage(cookie);
  const { send } = page;
  await send("Page.addScriptToEvaluateOnNewDocument", { source: delayScript("/api/tasks") });
  try {
    await gotoTasks(send, 390);
    await waitFor(send, onPage("Pull sample 0"), "seed");
    await new Promise((resolve) => setTimeout(resolve, 1000));
    await evalPage(send, "window.__marker = 'same page'; window.__listReads = 0; window.__prevented = 0; 'ok'");
    // Not at the top: a downward drag is only a scroll, so nothing reads.
    await evalPage(send, "window.scrollTo(0, 150); 'ok'");
    await new Promise((resolve) => setTimeout(resolve, 300));
    await drag(send, 200, 500);
    await new Promise((resolve) => setTimeout(resolve, 800));
    assert.equal(await evalPage(send, "window.__listReads"), 0, "no refresh away from the top");
    // At the top: one pull, one read, and the native pull is held back.
    await evalPage(send, "window.scrollTo(0, 0); 'ok'");
    await new Promise((resolve) => setTimeout(resolve, 300));
    await post(cookie, "Fresh from a pull", "pull-new");
    await drag(send, 150, 480);
    await waitFor(send, onPage("Fresh from a pull"), "the pulled list");
    await new Promise((resolve) => setTimeout(resolve, 800));
    assert.equal(await evalPage(send, "window.__listReads"), 1, "one pull is one list read");
    assert.ok((await evalPage(send, "window.__prevented")) > 0, "the browser's own pull-to-reload was suppressed (touchmove default prevented)");
    assert.equal(await evalPage(send, "window.__marker"), "same page", "the page did not reload");
    // No Refresh control on a phone.
    assert.equal(await evalPage(send, "(() => { const b = document.querySelector(\"[aria-label='Refresh']\"); return b && getComputedStyle(b).display !== 'none' ? 'shown' : 'hidden'; })()"), "hidden");
    // A short pull does nothing.
    await evalPage(send, "window.__listReads = 0; 'ok'");
    await drag(send, 150, 200);
    await new Promise((resolve) => setTimeout(resolve, 800));
    assert.equal(await evalPage(send, "window.__listReads"), 0);
    // Desktop: the control is there, 44px, and reads once per press.
    await size(send, 1280);
    await new Promise((resolve) => setTimeout(resolve, 500));
    await post(cookie, "Fresh from the button", "pull-btn");
    await evalPage(send, "window.__listReads = 0; 'ok'");
    const box = await evalPage(send, "(() => { const r = document.querySelector(\"[aria-label='Refresh']\").getBoundingClientRect(); return r.width >= 44 && r.height >= 44 ? 'ok' : r.width + 'x' + r.height; })()");
    assert.equal(box, "ok");
    await evalPage(send, "document.querySelector(\"[aria-label='Refresh']\").click(); 'ok'");
    await waitFor(send, onPage("Fresh from the button"), "the refreshed list");
    await new Promise((resolve) => setTimeout(resolve, 800));
    assert.equal(await evalPage(send, "window.__listReads"), 1);
  } finally {
    await page.close();
  }
});
