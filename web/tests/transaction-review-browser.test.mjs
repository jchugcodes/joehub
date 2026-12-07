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
const queued = (send) => evalPage(send, `fetch('/api/finance/transactions?review=1', { cache: 'no-store' }).then((r) => r.json()).then((body) => body.count)`);

async function key(send, name, extra = {}) {
  const codes = { ArrowRight: 39, ArrowLeft: 37, u: 85, z: 90 };
  const single = name.length === 1;
  const base = { key: name, code: single ? `Key${name.toUpperCase()}` : name, windowsVirtualKeyCode: codes[name], ...extra };
  await send("Input.dispatchKeyEvent", { type: "keyDown", ...base, ...(single && !extra.modifiers ? { text: name } : {}) });
  await send("Input.dispatchKeyEvent", { type: "keyUp", ...base });
}

async function showsCard(send, id, remaining) {
  await waitFor(send, `${topCard} === ${JSON.stringify(id)} && ${count} === ${JSON.stringify(`${remaining} to review`)} && ${still} ? 'yes' : ''`, `card ${id} of ${remaining}`);
}

test("review: looks good, undo, swipe, keys and Fix open the existing sheet; Cancel changes nothing", { timeout: 240000, skip }, async () => {
  const cookie = await boot();
  try {
    const { send, ws } = await attach(cookie);
    await send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
    await send("Page.navigate", { url: `${base()}/finance/transactions` });
    await waitFor(send, "document.querySelector('[data-txn-action=\"review\"]')?.innerText.trim() === 'Review 2' ? 'yes' : ''", "review entry with a count");
    await fit(send, 390, 844);
    await pressLabel(send, evalPage, "Review 2");
    await showsCard(send, "fin-shell", 2);
    // A corrected row shows what Ledger had.
    assert.match(String(await evalPage(send, "document.querySelector('[data-review-original]')?.innerText || ''")), /^Ledger had Shopping/);

    // Looks good marks it reviewed, and that holds after a reload.
    await pressLabel(send, evalPage, "Looks good");
    await showsCard(send, "fin-payroll", 1);
    assert.equal(await queued(send), 1);
    await send("Page.navigate", { url: `${base()}/finance/transactions?review=1` });
    await showsCard(send, "fin-payroll", 1);
    assert.equal(await queued(send), 1);
    // Put it back through the API, and reload.
    assert.equal(await evalPage(send, "fetch('/api/finance/transactions/fin-shell', { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ reviewed: false }) }).then((r) => r.status)"), 200);
    await send("Page.navigate", { url: `${base()}/finance/transactions?review=1` });
    await showsCard(send, "fin-shell", 2);

    // Looks good, then Undo restores it on top.
    await pressLabel(send, evalPage, "Looks good");
    await showsCard(send, "fin-payroll", 1);
    await pressLabel(send, evalPage, "Undo");
    await showsCard(send, "fin-shell", 2);
    assert.equal(await queued(send), 2);

    // A swipe right does the same as Looks good.
    const at = JSON.parse(await evalPage(send, "(() => { const b = document.querySelector('[data-review-card]').getBoundingClientRect(); return JSON.stringify({ x: b.left + b.width / 2, y: b.top + b.height / 2 }); })()"));
    await send("Input.dispatchMouseEvent", { type: "mousePressed", x: at.x, y: at.y, button: "left", clickCount: 1 });
    for (const step of [40, 90, 140]) await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: at.x + step, y: at.y, button: "left" });
    await send("Input.dispatchMouseEvent", { type: "mouseReleased", x: at.x + 140, y: at.y, button: "left", clickCount: 1 });
    await showsCard(send, "fin-payroll", 1);
    await pressLabel(send, evalPage, "Undo");
    await showsCard(send, "fin-shell", 2);

    // Fix opens the existing edit sheet on this row; Cancel changes nothing.
    await pressLabel(send, evalPage, "Fix");
    await waitFor(send, "document.getElementById('txn-payee')?.value === 'Shell (example)' ? 'yes' : ''", "edit form");
    await waitFor(send, panelSettled(true), "edit sheet");
    await pressLabel(send, evalPage, "Cancel");
    await waitFor(send, `${closed}`, "sheet closed");
    await showsCard(send, "fin-shell", 2);
    assert.equal(await queued(send), 2);
    assert.equal(await evalPage(send, "fetch('/api/finance/transactions/fin-shell').then((r) => r.json()).then((b) => b.category + '|' + b.amountCents)"), "transport|-2218");

    // Desktop: the arrow keys, U and Ctrl+Z do the same, and the buttons are there too.
    await fit(send, 1280, 800);
    await key(send, "ArrowRight");
    await showsCard(send, "fin-payroll", 1);
    await key(send, "u");
    await showsCard(send, "fin-shell", 2);
    await key(send, "ArrowRight");
    await showsCard(send, "fin-payroll", 1);
    await key(send, "z", { modifiers: 2 });
    await showsCard(send, "fin-shell", 2);
    await key(send, "ArrowLeft");
    await waitFor(send, "document.getElementById('txn-payee')?.value === 'Shell (example)' ? 'yes' : ''", "edit form by key");
    await waitFor(send, panelSettled(true), "edit sheet by key");
    await pressLabel(send, evalPage, "Cancel");
    await waitFor(send, `${closed}`, "sheet closed by key");
    assert.equal(await queued(send), 2);
    ws.close();
  } finally {
    await shutdown();
  }
});

const position = "(document.querySelector('[data-review-position]')?.innerText.trim() || '')";
const status = "(document.querySelector('[data-review-status]')?.innerText.replace(/\\s+/g, ' ').trim() || '')";
const cardBox = "(() => { const b = document.querySelector('[data-review-card]').getBoundingClientRect(); return JSON.stringify({ x: b.left + b.width / 2, y: b.top + b.height / 2, w: b.width }); })()";
const hint = "(document.querySelector('[data-review-hint]') ? 'shown' : 'gone')";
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

test("review: swipe tracks the finger, shows direction, confirms with Undo, and teaches itself once", { timeout: 240000, skip }, async () => {
  const cookie = await boot();
  try {
    const { send, ws } = await attach(cookie);
    await send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
    await send("Page.navigate", { url: `${base()}/finance/transactions?review=1` });
    await showsCard(send, "fin-shell", 2);

    // First use: the hint, the buttons, "1 of 2", and a card peeking underneath.
    assert.equal(await evalPage(send, "document.querySelector('[data-review-hint]')?.innerText.trim() || ''"), "Swipe right if it looks right, left to fix it.");
    assert.equal(await evalPage(send, position), "1 of 2");
    assert.equal(await evalPage(send, "document.querySelector('[data-review-peek]') ? 'yes' : ''"), "yes");
    await onScreen(send, controlFinder("Looks good"), "Looks good button");
    await onScreen(send, controlFinder("Fix"), "Fix button");

    // A short drag follows the finger, shows the direction, tilts a little, and springs back marking nothing.
    let at = JSON.parse(await evalPage(send, cardBox));
    await drag(send, at, [10, 20, 30], false);
    await waitFor(send, "document.querySelector('[data-review-card]').style.transform.includes('translate3d(30px') ? 'yes' : ''", "card follows the finger");
    const tint = JSON.parse(await evalPage(send, "JSON.stringify({ good: Number(document.querySelector('[data-review-tint=good]').style.opacity), fix: Number(document.querySelector('[data-review-tint=fix]').style.opacity), transform: document.querySelector('[data-review-card]').style.transform })"));
    assert.ok(tint.good > 0 && tint.good < 1 && tint.fix === 0, `right tint ${JSON.stringify(tint)}`);
    const tilt = Number(/rotate\((-?[\d.]+)deg/.exec(tint.transform)?.[1]);
    assert.ok(tilt > 0 && tilt <= 6, `tilt ${tilt}`);
    await send("Input.dispatchMouseEvent", { type: "mouseReleased", x: at.x + 30, y: at.y, button: "left", clickCount: 1 });
    await waitFor(send, cardAtRest, "spring back");
    assert.equal(await evalPage(send, topCard), "fin-shell");
    assert.equal(await evalPage(send, count), "2 to review");
    assert.equal(await evalPage(send, status), "");
    assert.equal(await queued(send), 2);

    // Dragging left shows Fix, not Looks good, and also springs back when short.
    at = JSON.parse(await evalPage(send, cardBox));
    await drag(send, at, [-10, -25], false);
    await waitFor(send, "Number(document.querySelector('[data-review-tint=fix]').style.opacity) > 0 ? 'yes' : ''", "fix tint");
    assert.equal(await evalPage(send, "document.querySelector('[data-review-tint=good]').style.opacity"), "0");
    await send("Input.dispatchMouseEvent", { type: "mouseReleased", x: at.x - 25, y: at.y, button: "left", clickCount: 1 });
    await waitFor(send, cardAtRest, "spring back left");
    assert.equal(await queued(send), 2);
    assert.equal(await evalPage(send, hint), "shown");

    // A drag past the threshold marks it reviewed and says so, with Undo; the hint is gone and the count moves on.
    at = JSON.parse(await evalPage(send, cardBox));
    await drag(send, at, [40, 90, 150]);
    await showsCard(send, "fin-payroll", 1);
    assert.match(String(await evalPage(send, status)), /^Marked reviewed: Shell \(example\) .*22\.18.*Undo$/);
    assert.equal(await evalPage(send, position), "2 of 2");
    assert.equal(await evalPage(send, hint), "gone");
    assert.equal(await queued(send), 1);

    // The hint stays gone after a reload. Undo on the confirmation brings the card back.
    await send("Page.navigate", { url: `${base()}/finance/transactions?review=1` });
    await showsCard(send, "fin-payroll", 1);
    assert.equal(await evalPage(send, hint), "gone");
    await pressLabel(send, evalPage, "Looks good");
    await waitFor(send, `${status}.startsWith('Marked reviewed: ') ? 'yes' : ''`, "confirmation");
    await pressLabel(send, evalPage, "Undo");
    await showsCard(send, "fin-payroll", 1);
    assert.equal(await evalPage(send, status), "");
    ws.close();
  } finally {
    await shutdown();
  }
});
