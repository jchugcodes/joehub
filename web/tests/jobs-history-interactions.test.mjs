import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { acquireBrowserLock, reservePort, spawnLogged, startChrome, stopProcess, waitForChrome, waitForHttp } from "./support/harness.mjs";
import { pointerClick, pressLabel } from "./support/pointer.mjs";

// JG and JH at 390 wide, in preview mode: change a stage and see it in the history, add a manual event, a contact and
// a message from them, reload, then delete the message (Cancel first, then confirm). Dates start as today in the page
// and are never typed. Fictional names only.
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
      JOEHUB_SESSION_SECRET: "jobs-history-flow-secret",
    },
  });
  child = started.child;
  await waitForHttp(`${base()}/jobs`, {
    child,
    log: started.log,
    accept: (response) => response.status === 200 && (response.headers.get("content-type") || "").includes("text/html"),
  });
  chrome = startChrome(chromeBin, cdp, `/tmp/chrome-jobs-history-flow-${process.pid}`);
  await waitForChrome(cdp, chrome);
  const logged = await fetch(`${base()}/api/session/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ username: "synthetic", password: "synthetic", device_label: "jobs-history-flow" }),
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

// The panel is open and its slide has finished: only then does a tap land where the control is.
const settled = `(() => {
  const panel = document.querySelector("[data-overlay='panel']");
  if (!panel || panel.getAttribute("data-state") !== "open") return "";
  return panel.getAnimations({ subtree: true }).some((animation) => animation.playState === "running") ? "" : "yes";
})()`;

// The sheet's Delete sits still on screen for two frames (1px slack at the top edge): a tap mid-slide lands
// where it was, not where it is.
const deleteSteady = `new Promise((resolve) => {
  const sheet = document.querySelector("[data-sheet]");
  const el = sheet && [...sheet.querySelectorAll("button")].find((b) => (b.innerText || "").replace(/\\s+/g, " ").trim() === "Delete");
  if (!el) return resolve("");
  el.scrollIntoView({ block: "center" });
  const a = el.getBoundingClientRect();
  requestAnimationFrame(() => requestAnimationFrame(() => {
    const b = el.getBoundingClientRect();
    const still = Math.abs(a.top - b.top) < 0.5 && Math.abs(a.left - b.left) < 0.5 && b.top >= -1 && b.bottom <= window.innerHeight;
    resolve(still && !document.getAnimations().some((x) => x.playState === "running" && x.effect && x.effect.getTiming().iterations !== Infinity) ? "yes" : "");
  }));
})`;

function typeInto(selector, value, replace = false) {
  return `(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) return "";
    el.focus();
    ${replace ? "el.select();" : ""}
    return document.activeElement === el ? "yes" : "";
  })()`;
}

async function type(send, selector, text, replace = false) {
  assert.equal(await evalPage(send, typeInto(selector, text, replace)), "yes", `focus ${selector}`);
  await send("Input.insertText", { text });
}


// Any control inside the open sheet holds still for two frames (1px slack at the top edge) before a tap, as
// the Delete row does in debts-in-accounts-interactions: a tap mid-slide lands where the control was.
const steady = (selector) => `new Promise((resolve) => {
  const el = document.querySelector(${JSON.stringify(selector)});
  if (!el) return resolve("");
  el.scrollIntoView({ block: "center" });
  const a = el.getBoundingClientRect();
  requestAnimationFrame(() => requestAnimationFrame(() => {
    const b = el.getBoundingClientRect();
    const still = Math.abs(a.top - b.top) < 0.5 && Math.abs(a.left - b.left) < 0.5 && b.top >= -1 && b.bottom <= window.innerHeight;
    resolve(still && !document.getAnimations().some((x) => x.playState === "running" && x.effect && x.effect.getTiming().iterations !== Infinity) ? "yes" : "");
  }));
})`;

async function tap(send, selector, label) {
  await waitFor(send, steady(selector), `${label} steady`);
  await pointerClick(send, evalPage, `document.querySelector(${JSON.stringify(selector)})`);
}


const historyLines = "JSON.stringify([...document.querySelectorAll('[data-fact=\"history\"] [data-event]')].map((el) => el.querySelector('p:last-child').innerText.trim()))";
const detailReady = "document.querySelector('[data-job-title]') && document.querySelector('[data-add=\"event\"]') ? 'yes' : ''";
const fits = "document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1 ? 'fit' : String(document.documentElement.scrollWidth)";
const sheetGone = "!document.querySelector('[data-sheet]')";
const stored = () => fetch(`${base()}/api/jobs`, { headers: { cookie: `joehub_session=${theCookie}` } }).then((r) => r.json());
let theCookie = "";

async function openSheet(send, selector, label, marker) {
  await tap(send, selector, label);
  await waitFor(send, `document.querySelector('[data-sheet]') && document.querySelector('[data-extra-sheet="${marker}"]') ? 'yes' : ''`, `${label}: sheet`);
  await waitFor(send, settled, `${label}: settled`);
}

test("job history, contacts and messages: record, reload, delete with confirmation, at 390", { skip, timeout: 300000 }, async () => {
  const cookie = await boot();
  theCookie = cookie;
  try {
    const made = await fetch(`${base()}/api/jobs`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: `joehub_session=${cookie}` },
      body: JSON.stringify({ company: "Northwind Traders (example)", title: "Operations Analyst" }),
    });
    assert.equal(made.status, 201);
    const id = (await made.json()).id;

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
        const callId = ++seq;
        pending.set(callId, resolve);
        ws.send(JSON.stringify({ id: callId, method, params }));
      });
    await send("Page.enable");
    await send("Network.enable");
    await send("Runtime.enable");
    const cooked = await send("Network.setCookie", { name: "joehub_session", value: cookie, url: `${base()}/`, httpOnly: true });
    assert.equal(cooked.result?.success, true);
    // The device size is set before the first navigation, so nothing lays out at the default width first.
    await send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
    await send("Page.navigate", { url: `${base()}/jobs/${id}` });
    await waitFor(send, detailReady, "detail page");

    // A new job has one recorded line, and no contacts or messages.
    assert.deepEqual(JSON.parse(await evalPage(send, historyLines)), ["Added"]);
    assert.match(await evalPage(send, "document.querySelector('[data-fact=\"contacts\"]').innerText"), /No contacts yet/);
    assert.match(await evalPage(send, "document.querySelector('[data-fact=\"messages\"]').innerText"), /No messages yet/);

    // Change the stage in the edit panel: the history records it.
    await tap(send, "[data-edit-job]", "edit");
    await waitFor(send, "document.querySelector('[data-sheet]') && document.body.innerText.includes('Edit job') ? 'yes' : ''", "edit form");
    await waitFor(send, settled, "edit settled");
    await tap(send, "[data-sheet] [data-field='stage'] [data-value='applied']", "stage applied");
    await pressLabel(send, evalPage, "Save", "document.querySelector('[data-sheet]')");
    await waitFor(send, `${sheetGone} && JSON.parse(${historyLines}).length === 2 ? 'yes' : ''`, "stage event shown");
    assert.ok(JSON.parse(await evalPage(send, historyLines)).includes("Stage: Saved → Applied"));

    // A manual event (the date starts as today).
    await openSheet(send, "[data-add='event']", "add event", "event");
    await type(send, "#extra-note", "Phone screen");
    await pressLabel(send, evalPage, "Save", "document.querySelector('[data-sheet]')");
    await waitFor(send, `${sheetGone} && JSON.parse(${historyLines}).includes('Phone screen') ? 'yes' : ''`, "manual event shown");

    // A contact, then a message from them.
    await openSheet(send, "[data-add='contact']", "add contact", "contact");
    await type(send, "#extra-name", "Alex Rivera (example)");
    await type(send, "#extra-role", "Recruiter");
    await type(send, "#extra-email", "alex@example.com");
    await pressLabel(send, evalPage, "Save", "document.querySelector('[data-sheet]')");
    await waitFor(send, `${sheetGone} && document.querySelector('[data-contact]') ? 'yes' : ''`, "contact shown");
    assert.match(await evalPage(send, "document.querySelector('[data-contact]').innerText"), /Alex Rivera \(example\)[\s\S]*Recruiter[\s\S]*alex@example\.com/);

    await openSheet(send, "[data-add='message']", "add message", "message");
    await tap(send, "[data-sheet] [data-field='direction'] [data-value='in']", "direction in");
    assert.equal(
      await evalPage(
        send,
        `(() => { const el = document.querySelector('#extra-contact'); const option = [...el.options].find((o) => o.text.startsWith('Alex')); if (!option) return ''; Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(el, option.value); el.dispatchEvent(new Event('change', { bubbles: true })); return el.value ? 'yes' : ''; })()`,
      ),
      "yes",
    );
    await type(send, "#extra-text", "Can we talk on Thursday?");
    await pressLabel(send, evalPage, "Save", "document.querySelector('[data-sheet]')");
    await waitFor(send, `${sheetGone} && document.querySelector('[data-message]') ? 'yes' : ''`, "message shown");
    assert.match(await evalPage(send, "document.querySelector('[data-message]').innerText"), /From Alex Rivera \(example\)[\s\S]*Can we talk on Thursday\?/);
    const lines = JSON.parse(await evalPage(send, historyLines));
    assert.ok(lines.includes("Message from Alex Rivera (example)"), JSON.stringify(lines));
    assert.equal(await evalPage(send, fits), "fit");

    // Reload: all of it holds.
    await send("Page.navigate", { url: `${base()}/jobs/${id}` });
    await waitFor(send, `${detailReady} && document.querySelector('[data-message]') ? 'yes' : ''`, "reloaded");
    const again = JSON.parse(await evalPage(send, historyLines));
    assert.equal(again.length, 4);
    for (const line of ["Added", "Stage: Saved → Applied", "Phone screen", "Message from Alex Rivera (example)"]) assert.ok(again.includes(line), line);
    assert.match(await evalPage(send, "document.querySelector('[data-contact]').innerText"), /Alex Rivera/);
    assert.match(await evalPage(send, "document.querySelector('[data-message]').innerText"), /Thursday/);
    assert.equal(await evalPage(send, fits), "fit");

    // Delete the message: Cancel keeps it, then confirm removes it. Its history line stays.
    await openSheet(send, "[data-message]", "open message", "message");
    await waitFor(send, deleteSteady, "delete steady");
    await pressLabel(send, evalPage, "Delete", "document.querySelector('[data-sheet]')");
    await waitFor(send, "document.querySelector('[role=\"alertdialog\"]') ? 'yes' : ''", "confirm");
    assert.match(await evalPage(send, "document.querySelector('[role=\"alertdialog\"]').innerText"), /Delete this message\?/);
    await pressLabel(send, evalPage, "Cancel", "document.querySelector('[role=\"alertdialog\"]')");
    await waitFor(send, "document.querySelector('[role=\"alertdialog\"]') ? '' : 'yes'", "confirm closed");
    assert.equal((await stored()).jobs[0].messages.length, 1, "Cancel keeps the message");
    await waitFor(send, deleteSteady, "delete steady again");
    await pressLabel(send, evalPage, "Delete", "document.querySelector('[data-sheet]')");
    await waitFor(send, "document.querySelector('[role=\"alertdialog\"]') ? 'yes' : ''", "confirm again");
    await pressLabel(send, evalPage, "Delete", "document.querySelector('[role=\"alertdialog\"]')");
    await waitFor(send, `${sheetGone} && !document.querySelector('[role="alertdialog"]') && !document.querySelector('[data-message]') ? 'yes' : ''`, "message deleted");
    assert.equal((await stored()).jobs[0].messages.length, 0);
    assert.ok(JSON.parse(await evalPage(send, historyLines)).includes("Message from Alex Rivera (example)"));
    assert.equal(await evalPage(send, fits), "fit");
  } finally {
    if (chrome) await stopProcess(chrome);
    if (child) await stopProcess(child);
    await release();
  }
});
