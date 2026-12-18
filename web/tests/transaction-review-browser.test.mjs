import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { acquireBrowserLock, reservePort, spawnLogged, startChrome, stopProcess, waitForChrome, waitForHttp } from "./support/harness.mjs";
import { pinAsOfScript } from "./support/as-of.mjs";
import { controlFinder, pointerClick, pressLabel } from "./support/pointer.mjs";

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
      JOEHUB_SESSION_SECRET: "review-browser-secret-value",
    },
  });
  child = started.child;
  await waitForHttp(`${base()}/finance/spending`, {
    child,
    log: started.log,
    accept: (response) => response.status === 200 && (response.headers.get("content-type") || "").includes("text/html"),
  });
  chrome = startChrome(chromeBin, cdp, `/tmp/chrome-review-${process.pid}`);
  await waitForChrome(cdp, chrome);
  const logged = await fetch(`${base()}/api/session/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ username: "synthetic", password: "synthetic", device_label: "review-browser" }),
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

const still = "!document.getAnimations().some((animation) => animation.playState === 'running' && animation.effect && animation.effect.getTiming().iterations !== Infinity)";
// The transaction's panel is up and still. With a form (Edit), the [data-sheet] box must be on screen too:
// the panel can report open while the sheet is still parked off-screen.
const panelSettled = (form) => `(() => {
  const panel = document.querySelector("[data-overlay='panel'][data-state='open']${form ? "[data-sheet]" : ""}");
  if (!panel || !(${still})) return "";
  const box = panel.getBoundingClientRect();
  // The edit slides in over the detail a frame after the panel says open: wait until the form sits inside the panel.
  const form = ${form ? "document.getElementById('txn-form')?.getBoundingClientRect()" : "null"};
  if (${form ? "!form || form.left < box.left - 1 || form.right > box.right + 1" : "false"}) return "";
  return box.width > 200 && box.left >= -1 && box.right <= window.innerWidth + 2 && box.top >= -1 && box.top < window.innerHeight - 100 ? "yes" : "";
})()`;
const closed = "!document.querySelector(\"[data-overlay='panel']\") && !location.search.includes('txn=') ? 'yes' : ''";
const api = (path) => `fetch(${JSON.stringify(path)}, { cache: 'no-store' }).then((response) => response.json())`;

const count = "(document.querySelector('[data-review-count]')?.innerText.trim() || '')";
const topCard = "(document.querySelector('[data-review-card]')?.getAttribute('data-review-card') || '')";
const cardBucket = "(document.querySelector('[data-review-card]')?.getAttribute('data-deck-bucket') || '')";
const deckState = "(document.querySelector('[data-review]')?.getAttribute('data-review') || '')";
const queued = (send) => evalPage(send, `fetch('/api/finance/transactions?review=1', { cache: 'no-store' }).then((r) => r.json()).then((body) => body.count)`);
const shell = (send) => evalPage(send, "fetch('/api/finance/transactions/fin-shell', { cache: 'no-store' }).then((r) => r.json()).then((b) => [b.category, b.amountCents, b.reviewed, b.corrected].join('|'))");
const patch = (send, id, body) => evalPage(send, `fetch('/api/finance/transactions/${id}', { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: ${JSON.stringify(JSON.stringify(body))} }).then((r) => r.status)`);
const action = (name) => `document.querySelector('[data-deck-action=${name}]')`;
const chip = (slug) => `document.querySelector('[data-deck-chip=${slug}]')`;

async function key(send, name, extra = {}) {
  const codes = { ArrowRight: 39, ArrowLeft: 37, u: 85, z: 90, 1: 49 };
  const single = name.length === 1;
  const digit = /^\d$/.test(name);
  const base = { key: name, code: digit ? `Digit${name}` : single ? `Key${name.toUpperCase()}` : name, windowsVirtualKeyCode: codes[name], ...extra };
  await send("Input.dispatchKeyEvent", { type: "keyDown", ...base, ...(single && !extra.modifiers ? { text: name } : {}) });
  await send("Input.dispatchKeyEvent", { type: "keyUp", ...base });
}

async function showsCard(send, id, remaining) {
  await waitFor(send, `${topCard} === ${JSON.stringify(id)} && ${count} === ${JSON.stringify(`${remaining} to sort`)} && ${still} ? 'yes' : ''`, `card ${id} of ${remaining}`);
}

const cardBox = "(() => { const b = document.querySelector('[data-review-card]').getBoundingClientRect(); return JSON.stringify({ x: b.left + b.width / 2, y: b.top + b.height / 2, w: b.width }); })()";
const cardAtRest = `(!document.querySelector('[data-review-card]').style.transform && ${still}) ? 'yes' : ''`;

async function drag(send, from, steps, release = true) {
  await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: from.x, y: from.y });
  await send("Input.dispatchMouseEvent", { type: "mousePressed", x: from.x, y: from.y, button: "left", clickCount: 1 });
  for (const step of steps) {
    await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: from.x + step, y: from.y, button: "left" });
    await new Promise((resolve) => setTimeout(resolve, 30));
  }
  if (release) await send("Input.dispatchMouseEvent", { type: "mouseReleased", x: from.x + steps[steps.length - 1], y: from.y, button: "left", clickCount: 1 });
}

test("sort deck: guess, change the bucket, keep, Later, Undo, swipes, keys, the finish and the edit sheet", { timeout: 300000, skip }, async () => {
  const cookie = await boot();
  try {
    const { send, ws } = await attach(cookie);
    await send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
    await send("Page.navigate", { url: `${base()}/finance/transactions` });
    await waitFor(send, "document.querySelector('[data-txn-action=\"review\"]')?.innerText.trim() === 'Sort 2' ? 'yes' : ''", "sort entry with a count");
    await fit(send, 390, 844);
    await pressLabel(send, evalPage, "Sort 2");
    await showsCard(send, "fin-shell", 2);
    // The card guesses the bucket used last time for the name, and a corrected row shows what Ledger had.
    assert.equal(await evalPage(send, cardBucket), "transport");
    assert.equal(await evalPage(send, `${chip("transport")}.getAttribute('aria-pressed')`), "true");
    assert.match(String(await evalPage(send, `${action("keep")}.innerText`)), /Gas & Transport/);
    assert.match(String(await evalPage(send, "document.querySelector('[data-review-original]')?.innerText || ''")), /Ledger had Shopping/);
    await onScreen(send, action("keep"), "keep button");
    await onScreen(send, action("later"), "later button");
    await onScreen(send, action("undo"), "undo in the corner");
    await fit(send, 390, 844);

    // Tap a bucket, then keep: it saves the bucket and the reviewed mark, and both hold after a reload.
    await pointerClick(send, evalPage, chip("shopping"));
    await waitFor(send, `${cardBucket} === 'shopping' ? 'yes' : ''`, "picked shopping");
    await pointerClick(send, evalPage, action("keep"));
    await showsCard(send, "fin-payroll", 1);
    assert.equal(await shell(send), "shopping|-2218|true|true");
    assert.equal(await queued(send), 1);
    await send("Page.navigate", { url: `${base()}/finance/transactions?review=1` });
    await showsCard(send, "fin-payroll", 1);
    // Income takes no bucket.
    assert.equal(await evalPage(send, "document.querySelector('[data-deck-dock]') ? 'dock' : 'none'"), "none");
    assert.equal(await patch(send, "fin-shell", { category: "transport", reviewed: false }), 200);
    await send("Page.navigate", { url: `${base()}/finance/transactions?review=1` });
    await showsCard(send, "fin-shell", 2);

    // Keep with a changed bucket, then Undo: the card is back on top and the bucket and mark are taken back.
    await pointerClick(send, evalPage, chip("shopping"));
    await pointerClick(send, evalPage, action("keep"));
    await showsCard(send, "fin-payroll", 1);
    await pressLabel(send, evalPage, "Undo");
    await showsCard(send, "fin-shell", 2);
    assert.equal(await shell(send), "transport|-2218|false|true");
    assert.equal(await queued(send), 2);

    // A short drag follows the finger, shows the stamp, and springs back keeping nothing.
    let at = JSON.parse(await evalPage(send, cardBox));
    await drag(send, at, [10, 20, 40], false);
    await waitFor(send, "document.querySelector('[data-review-card]').style.transform.includes('translate3d(40px') ? 'yes' : ''", "card follows the finger");
    assert.equal(await evalPage(send, "document.querySelector('.ds-stamp').style.opacity"), "1");
    await send("Input.dispatchMouseEvent", { type: "mouseReleased", x: at.x + 40, y: at.y, button: "left", clickCount: 1 });
    await waitFor(send, cardAtRest, "spring back");
    assert.equal(await queued(send), 2);

    // Swipe right keeps (with the guess); Undo. Swipe left is Later: nothing saved; Undo.
    at = JSON.parse(await evalPage(send, cardBox));
    await drag(send, at, [40, 90, 150]);
    await showsCard(send, "fin-payroll", 1);
    assert.equal(await queued(send), 1);
    await pressLabel(send, evalPage, "Undo");
    await showsCard(send, "fin-shell", 2);
    at = JSON.parse(await evalPage(send, cardBox));
    await drag(send, at, [-40, -90, -150]);
    await showsCard(send, "fin-payroll", 1);
    assert.equal(await queued(send), 2, "Later saves nothing");
    await pressLabel(send, evalPage, "Undo");
    await showsCard(send, "fin-shell", 2);

    // Later, then keep the last: the finish counts it and says one was left for later.
    await pointerClick(send, evalPage, action("later"));
    await showsCard(send, "fin-payroll", 1);
    await pointerClick(send, evalPage, action("keep"));
    await waitFor(send, `${deckState} === 'done' ? 'yes' : ''`, "finish");
    assert.match(String(await evalPage(send, "document.querySelector('[data-state=done]').innerText")), /1 sorted[\s\S]*Nice run\.[\s\S]*Done in \d+ seconds?, 1 left for later/);
    assert.equal(await queued(send), 1, "the card left for later is still queued");
    // Undo works from the finish too.
    await pressLabel(send, evalPage, "Undo");
    await showsCard(send, "fin-payroll", 1);
    await pressLabel(send, evalPage, "Undo");
    await showsCard(send, "fin-shell", 2);
    assert.equal(await queued(send), 2);

    // The pencil opens the existing edit sheet on this row; Cancel changes nothing.
    await pointerClick(send, evalPage, action("edit"));
    await waitFor(send, "document.getElementById('txn-payee')?.value === 'Shell (example)' ? 'yes' : ''", "edit form");
    await waitFor(send, panelSettled(true), "edit sheet");
    await pressLabel(send, evalPage, "Cancel");
    await waitFor(send, `${closed}`, "sheet closed");
    await showsCard(send, "fin-shell", 2);
    assert.equal(await queued(send), 2);
    assert.equal(await shell(send), "transport|-2218|false|true");

    // Keep one card, Close, then open Sort again: the kept card is gone and the count is right.
    await pointerClick(send, evalPage, action("keep"));
    await showsCard(send, "fin-payroll", 1);
    await pointerClick(send, evalPage, "document.querySelector('[data-review] button[aria-label=Close]')");
    await waitFor(send, "!location.search.includes('review=1') && document.querySelector('[data-txn-action=\"review\"]')?.innerText.trim() === 'Sort 1' ? 'yes' : ''", "closed, one left to sort");
    await pressLabel(send, evalPage, "Sort 1");
    await showsCard(send, "fin-payroll", 1);
    assert.equal(await evalPage(send, "document.querySelector('[data-review-card=\"fin-shell\"]') ? 'back' : 'gone'"), "gone");
    assert.equal(await evalPage(send, "document.querySelector('[data-deck-progress]').getAttribute('data-deck-progress')"), "0/1");
    // Browser Back closes it the same way; Forward deals a fresh deck from the queue.
    await evalPage(send, "history.back()");
    await waitFor(send, "!location.search.includes('review=1') && !document.querySelector('[data-review]') ? 'yes' : ''", "back closes sort");
    await evalPage(send, "history.forward()");
    await showsCard(send, "fin-payroll", 1);
    assert.equal(await evalPage(send, "document.querySelector('[data-deck-progress]').getAttribute('data-deck-progress')"), "0/1");
    // Put fin-shell back in the queue for the rest of the run (the earlier Shopping tap was still on it).
    assert.equal(await patch(send, "fin-shell", { category: "transport", reviewed: false }), 200);
    await send("Page.navigate", { url: `${base()}/finance/transactions?review=1` });
    await showsCard(send, "fin-shell", 2);
    assert.equal(await shell(send), "transport|-2218|false|true");

    // Desktop: arrows, a number for a bucket, U and Ctrl+Z do the same.
    await fit(send, 1280, 800);
    await key(send, "ArrowRight");
    await showsCard(send, "fin-payroll", 1);
    await key(send, "u");
    await showsCard(send, "fin-shell", 2);
    await key(send, "ArrowLeft");
    await showsCard(send, "fin-payroll", 1);
    await key(send, "z", { modifiers: 2 });
    await showsCard(send, "fin-shell", 2);
    const first = await evalPage(send, "document.querySelector('[data-deck-chip]').getAttribute('data-deck-chip')");
    await key(send, "1");
    await waitFor(send, `${cardBucket} === ${JSON.stringify(first)} ? 'yes' : ''`, "1 picks the first bucket");
    await pointerClick(send, evalPage, chip("transport"));
    await waitFor(send, `${cardBucket} === 'transport' ? 'yes' : ''`, "back to transport");

    // All sorted: the Moment with the count and the time; Done leaves, and the queue is empty.
    await key(send, "ArrowRight");
    await showsCard(send, "fin-payroll", 1);
    await key(send, "ArrowRight");
    await waitFor(send, `${deckState} === 'done' ? 'yes' : ''`, "all sorted");
    assert.match(String(await evalPage(send, "document.querySelector('[data-state=done]').innerText")), /2 sorted[\s\S]*All sorted\.[\s\S]*Done in \d+ seconds?/);
    assert.equal(await queued(send), 0);
    assert.equal(await shell(send), "transport|-2218|true|true");
    await pressLabel(send, evalPage, "Done");
    await waitFor(send, "!location.search.includes('review=1') && !document.querySelector('[data-txn-action=\"review\"]') ? 'yes' : ''", "deck closed, nothing left to sort");

    // With nothing queued, the deck says so.
    await send("Page.navigate", { url: `${base()}/finance/transactions?review=1` });
    await waitFor(send, `${deckState} === 'empty' ? 'yes' : ''`, "empty state");
    assert.match(String(await evalPage(send, "document.querySelector('[data-state=empty]').innerText")), /Nothing to sort/);
    ws.close();
  } finally {
    await shutdown();
  }
});
