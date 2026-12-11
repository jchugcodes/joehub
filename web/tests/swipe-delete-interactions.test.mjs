import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { acquireBrowserLock, reservePort, spawnLogged, startChrome, stopProcess, waitForChrome, waitForHttp } from "./support/harness.mjs";
import { pressLabel } from "./support/pointer.mjs";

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
      JOEHUB_SESSION_SECRET: "swipe-delete-browser-secret",
      JOEHUB_SCREENSHOTS: "1",
    },
  });
  child = started.child;
  await waitForHttp(`${base()}/tasks`, {
    child,
    log: started.log,
    accept: (response) => response.status === 200 && (response.headers.get("content-type") || "").includes("text/html"),
  });
  chrome = startChrome(chromeBin, cdp, `/tmp/chrome-swipe-delete-${process.pid}`);
  await waitForChrome(cdp, chrome);
  const logged = await fetch(`${base()}/api/session/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ username: "synthetic", password: "synthetic", device_label: "swipe-delete" }),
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
      if (kick && turn++ % 30 === 0) await evalPage(send, "window.dispatchEvent(new Event('focus'))");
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
  await send("Emulation.setDeviceMetricsOverride", { width, height: 900, deviceScaleFactor: 1, mobile: width < 500, hasTouch: width < 500 });
}

test.after(async () => {
  if (chrome) await stopProcess(chrome);
  if (child) await stopProcess(child);
  await release();
});

let booted = null;
const ensureBoot = () => (booted ||= boot());
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const onPage = (text) => `document.body.innerText.includes(${JSON.stringify(text)}) ? 'yes' : ''`;
const gone = (text) => `document.body.innerText.includes(${JSON.stringify(text)}) ? '' : 'yes'`;

// Counts the page's own requests: DELETEs sent, and list reads.
const countScript = `(() => {
  const real = window.fetch.bind(window);
  window.__deletes = [];
  window.__reads = 0;
  window.fetch = (input, init) => {
    const url = typeof input === "string" ? input : input.url;
    const method = (init && init.method) || "GET";
    if (method === "DELETE") window.__deletes.push(new URL(url, location.href).pathname);
    if (method === "GET" && /^\\/api\\/(tasks|grocery)$/.test(new URL(url, location.href).pathname)) window.__reads += 1;
    return real(input, init);
  };
})()`;

// A finger on a row, sent as touch events from inside the page: down, then moves of (dx, dy) in steps, then (optionally) up.
async function finger(send, label, dx, dy, { end = true } = {}) {
  return evalPage(send, `(async () => {
    const target = document.querySelector(${JSON.stringify(`[aria-label="${label}"]`)});
    const rect = target.getBoundingClientRect();
    const x0 = rect.left + rect.width * 0.7;
    const y0 = rect.top + rect.height / 2;
    const fire = (type, x, y, ended) => {
      const touch = new Touch({ identifier: 7, target, clientX: x, clientY: y });
      const event = new TouchEvent(type, { touches: ended ? [] : [touch], changedTouches: [touch], bubbles: true, cancelable: true });
      target.dispatchEvent(event);
      return event.defaultPrevented;
    };
    fire("touchstart", x0, y0);
    let prevented = 0;
    for (let step = 1; step <= 10; step += 1) {
      if (fire("touchmove", x0 + (${dx} * step) / 10, y0 + (${dy} * step) / 10)) prevented += 1;
      await new Promise((resolve) => setTimeout(resolve, 16));
    }
    ${end ? 'fire("touchend", x0 + ' + dx + ', y0 + ' + dy + ', true);' : ""}
    return prevented;
  })()`);
}

const rowOf = (label) => `document.querySelector(${JSON.stringify(`[aria-label="${label}"]`)})?.closest("li")`;
const rowPresent = (label) => `${rowOf(label)} ? 'yes' : ''`;
const rowAbsent = (label) => `${rowOf(label)} ? '' : 'yes'`;
const noteText = "document.querySelector(\"[role='status'][data-undo-note]\")?.innerText.replace(/\\s+/g, ' ').trim() || ''";

async function cases({ cookie, path, editLabel, addLabel, tap }) {
  const headers = { cookie: `joehub_session=${cookie}` };
  const list = () => fetch(`${base()}${path}`, { headers }).then((response) => response.json());
  const page = await openPage(cookie);
  const { send } = page;
  await send("Page.addScriptToEvaluateOnNewDocument", { source: countScript });
  try {
    await size(send, 390);
    await send("Page.navigate", { url: `${base()}${path.replace("/api", "")}` });
    await waitFor(send, "document.querySelector(\"[data-ready='true'] h1\") ? 'yes' : ''", "screen");
    const first = editLabel(0);
    await waitFor(send, rowPresent(first), "seed rows");
    await sleep(800);
    const before = await list();
    const deletes = () => evalPage(send, "window.__deletes.length");

    // A short swipe follows the finger, shows Delete, then snaps back and does nothing.
    await finger(send, first, -50, 0, { end: false });
    assert.equal(await evalPage(send, `${rowOf(first)}.dataset.swiping`), "true", "the row is being dragged");
    assert.match(await evalPage(send, `${rowOf(first)}.style.transform`), /translate3d\(-50px/, "the row tracks the finger");
    assert.equal(await evalPage(send, `(() => { const g = ${rowOf(first)}.querySelector('[data-swipe-delete]'); return g.getBoundingClientRect().width >= 49 && getComputedStyle(g).opacity === '1' && g.innerText.trim() === 'Delete' ? 'yes' : 'no'; })()`), "yes", "Delete shows in the gap");
    await evalPage(send, `(() => { const t = document.querySelector(${JSON.stringify(`[aria-label="${first}"]`)}); t.dispatchEvent(new TouchEvent('touchend', { bubbles: true, cancelable: true, changedTouches: [], touches: [] })); })()`);
    await waitFor(send, `${rowOf(first)}.style.transform === '' ? 'yes' : ''`, "snapped back");
    await sleep(400);
    assert.equal(await evalPage(send, noteText), "", "a short swipe says nothing");
    assert.equal(await deletes(), 0);

    // Swipe right and a vertical drag are not swipes.
    assert.equal(await finger(send, first, 150, 0), 0);
    // (The page may take a downward drag; the row must not.)
    await finger(send, first, -10, 120);
    assert.equal(await evalPage(send, `${rowOf(first)}.dataset.swiping || ''`), "", "a mostly vertical drag is left to scrolling");
    assert.equal(await evalPage(send, `${rowOf(first)}.style.transform`), "");
    assert.equal(await evalPage(send, noteText), "");

    // A long swipe deletes at once on screen, with a note and Undo, but the server keeps it for now.
    assert.ok((await finger(send, first, -220, 6)) > 0, "the browser's own scroll is held back for a swipe");
    await waitFor(send, rowAbsent(first), "row hidden");
    await waitFor(send, `${noteText}.includes('deleted') ? 'yes' : ''`, "note");
    const undoBox = await evalPage(send, "(() => { const b = [...document.querySelectorAll(\"[role='status'] button\")].find((x) => x.innerText.trim() === 'Undo'); const r = b.getBoundingClientRect(); return r.width >= 44 && r.height >= 44 ? 'ok' : r.width + 'x' + r.height; })()");
    assert.equal(undoBox, "ok");
    // The note sits clear of the round add button.
    assert.equal(await evalPage(send, `(() => {
      const a = document.querySelector("[role='status'][data-undo-note]").getBoundingClientRect();
      const b = document.querySelector(${JSON.stringify(`[aria-label="${addLabel}"]`)}).getBoundingClientRect();
      const apart = a.bottom <= b.top || a.top >= b.bottom || a.right <= b.left || a.left >= b.right;
      return apart && b.width > 0 ? "clear" : JSON.stringify([a, b]);
    })()`), "clear", "the Undo note must not cover the add button");
    assert.equal(await deletes(), 0, "nothing is sent while Undo is open");
    assert.deepEqual(await list(), before, "the server still has everything");

    // Undo brings it back exactly, and nothing is ever sent.
    await pressLabel(send, evalPage, "Undo");
    await waitFor(send, rowPresent(first), "row restored");
    assert.equal(await evalPage(send, noteText), "");
    await sleep(5600);
    assert.equal(await deletes(), 0, "undone: no DELETE");
    assert.deepEqual(await list(), before, "restored exactly");

    // A reload during the window does not bring the row back, and does not cancel the delete.
    await finger(send, first, -220, 0);
    await waitFor(send, rowAbsent(first), "row hidden again");
    const reads = await evalPage(send, "window.__reads");
    await evalPage(send, "window.dispatchEvent(new Event('focus')); 'ok'");
    await waitFor(send, `window.__reads > ${reads} ? 'yes' : ''`, "a reload");
    await sleep(500);
    assert.equal(await evalPage(send, rowAbsent(first)), "yes", "a reload does not show a row waiting to be deleted");
    await waitFor(send, "window.__deletes.length === 1 ? 'yes' : ''", "the delete goes out when the window closes");
    let after = [];
    for (let tries = 0; tries < 40 && after.length !== before.length - 1; tries += 1) {
      await sleep(150);
      after = (await list()).map((item) => item.id);
    }
    assert.equal(await evalPage(send, rowAbsent(first)), "yes");
    const hid = before.map((item) => item.id).filter((id) => !after.includes(id));
    assert.equal(hid.length, 1, "exactly one thing was deleted");
    await sleep(2000);
    assert.equal(await deletes(), 1, "one delete is one request");

    // Leaving the page sends a waiting delete at once, once.
    const second = editLabel(1);
    await finger(send, second, -220, 0);
    await waitFor(send, rowAbsent(second), "second hidden");
    assert.equal(await deletes(), 1);
    await evalPage(send, "window.dispatchEvent(new Event('pagehide')); document.dispatchEvent(new Event('visibilitychange')); 'ok'");
    await waitFor(send, "window.__deletes.length === 2 ? 'yes' : ''", "flush on pagehide");
    await sleep(5600);
    assert.equal(await deletes(), 2, "no second send");
    for (let tries = 0; tries < 40 && (await list()).length !== before.length - 2; tries += 1) await sleep(150);
    assert.equal((await list()).length, before.length - 2);

    // A tap still works on the rows that are left.
    await tap(send);
  } finally {
    await page.close();
  }
}

test("Tasks at 390: swipe left deletes with Undo; short swipes, vertical drags and taps are left alone", { timeout: 300000, skip }, async () => {
  const cookie = await ensureBoot();
  const make = async (title, notes, key) => {
    const response = await fetch(`${base()}/api/tasks`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: `joehub_session=${cookie}`, "idempotency-key": key },
      body: JSON.stringify({ title, notes, status: "Doing", priority: "High" }),
    });
    assert.equal(response.status, 201, await response.clone().text());
  };
  await make("Swipe sample paint", "Two coats, matte.", "swipe-t1-abcdefgh");
  await make("Swipe sample shelf", "Measure twice.", "swipe-t2-abcdefgh");
  await make("Swipe sample lamp", "", "swipe-t3-abcdefgh");
  const labels = async () => {
    const all = await fetch(`${base()}/api/tasks`, { headers: { cookie: `joehub_session=${cookie}` } }).then((response) => response.json());
    return all.map((task) => `Edit ${task.title}`);
  };
  const order = await labels();
  await cases({
    cookie,
    path: "/api/tasks",
    editLabel: (n) => order[n],
    addLabel: "Add a task",
    tap: async (send) => {
      const label = order[2];
      assert.equal(await pressLabel(send, evalPage, label), "yes");
      await waitFor(send, "document.querySelector(\"[data-overlay='panel']\") || document.getElementById('task-title') ? 'yes' : ''", "a tap opens the task");
    },
  });
});

test("Grocery at 390: swipe left deletes with Undo; short swipes, vertical drags and a checkbox tap are left alone", { timeout: 300000, skip }, async () => {
  const cookie = await ensureBoot();
  const make = async (name, key) => {
    const response = await fetch(`${base()}/api/grocery`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: `joehub_session=${cookie}`, "idempotency-key": key },
      body: JSON.stringify({ name, quantity: "2", section: "Produce", notes: "Ripe ones." }),
    });
    assert.equal(response.status, 201, await response.clone().text());
  };
  await make("Sample pears", "swipe-g1-abcdefgh");
  await make("Sample leeks", "swipe-g2-abcdefgh");
  await make("Sample plums", "swipe-g3-abcdefgh");
  const names = (await fetch(`${base()}/api/grocery`, { headers: { cookie: `joehub_session=${cookie}` } }).then((response) => response.json())).map((item) => item.name);
  await cases({
    cookie,
    path: "/api/grocery",
    editLabel: (n) => `Edit ${names[n]}`,
    addLabel: "Add an item",
    tap: async (send) => {
      const name = names[2];
      assert.equal(await pressLabel(send, evalPage, `Check ${name}`), "yes");
      await waitFor(send, `document.querySelector(${JSON.stringify(`[aria-label="Uncheck ${name}"]`)})?.getAttribute('aria-checked') === 'true' ? 'yes' : ''`, "a tap checks the item");
    },
  });
});

test("Tasks: a failed earlier delete shows its error and the Undo for the delete still waiting", { timeout: 300000, skip }, async () => {
  const cookie = await ensureBoot();
  for (const [title, key] of [["Fail sample one", "swipe-f1-abcdefgh"], ["Fail sample two", "swipe-f2-abcdefgh"]]) {
    const response = await fetch(`${base()}/api/tasks`, { method: "POST", headers: { "content-type": "application/json", cookie: `joehub_session=${cookie}`, "idempotency-key": key }, body: JSON.stringify({ title, status: "To do" }) });
    assert.equal(response.status, 201, await response.clone().text());
  }
  const page = await openPage(cookie);
  const { send } = page;
  // The first DELETE fails; later ones go through.
  await send("Page.addScriptToEvaluateOnNewDocument", {
    source: `(() => { const real = window.fetch.bind(window); let failed = false; window.fetch = (input, init) => { if (init && init.method === "DELETE" && !failed) { failed = true; return Promise.reject(new TypeError("offline")); } return real(input, init); }; })()`,
  });
  try {
    await size(send, 390);
    await send("Page.navigate", { url: `${base()}/tasks` });
    await waitFor(send, rowPresent("Edit Fail sample one"), "seed");
    await sleep(800);
    await finger(send, "Edit Fail sample one", -220, 0);
    await waitFor(send, rowAbsent("Edit Fail sample one"), "first hidden");
    await finger(send, "Edit Fail sample two", -220, 0);
    await waitFor(send, "document.querySelector(\"[role='alert']\") ? 'yes' : ''", "the error");
    assert.equal(await evalPage(send, rowPresent("Edit Fail sample one")), "yes", "the failed one is back");
    assert.equal(await evalPage(send, "[...document.querySelectorAll(\"[role='status'] button\")].some((b) => b.innerText.trim() === 'Undo') ? 'yes' : ''"), "yes", "Undo for the waiting delete is still there");
    assert.equal(await evalPage(send, rowAbsent("Edit Fail sample two")), "yes");
    await pressLabel(send, evalPage, "Undo");
    await waitFor(send, rowPresent("Edit Fail sample two"), "second restored");
  } finally {
    await page.close();
  }
});

test("Grocery: leaving the page during the Undo window still removes the item from the offline copy", { timeout: 300000, skip }, async () => {
  const cookie = await ensureBoot();
  const response = await fetch(`${base()}/api/grocery`, { method: "POST", headers: { "content-type": "application/json", cookie: `joehub_session=${cookie}`, "idempotency-key": "swipe-c1-abcdefgh" }, body: JSON.stringify({ name: "Cache sample figs" }) });
  assert.equal(response.status, 201, await response.clone().text());
  const page = await openPage(cookie);
  const { send } = page;
  try {
    await size(send, 390);
    await send("Page.navigate", { url: `${base()}/grocery` });
    await waitFor(send, rowPresent("Edit Cache sample figs"), "seed");
    await sleep(800);
    await finger(send, "Edit Cache sample figs", -220, 0);
    await waitFor(send, rowAbsent("Edit Cache sample figs"), "hidden");
    // Switch to Tasks (the screen unmounts inside the Undo window).
    await evalPage(send, "document.querySelector(\"nav a[href='/']\").click(); 'ok'");
    await waitFor(send, "location.pathname === '/tasks' || location.pathname === '/' ? 'yes' : ''", "left grocery");
    await sleep(1500);
    const cached = await evalPage(send, `new Promise((resolve) => {
      const open = indexedDB.open("joehub-grocery", 1);
      open.onsuccess = () => {
        const get = open.result.transaction("cache", "readonly").objectStore("cache").get("list");
        get.onsuccess = () => resolve(JSON.stringify((get.result && get.result.items || []).map((item) => item.name)));
      };
      open.onerror = () => resolve("error");
    })`);
    assert.ok(!cached.includes("Cache sample figs"), `the deleted item is still in the offline copy: ${cached}`);
  } finally {
    await page.close();
  }
});
