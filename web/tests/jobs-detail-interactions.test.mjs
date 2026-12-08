import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { acquireBrowserLock, reservePort, spawnLogged, startChrome, stopProcess, waitForChrome, waitForHttp } from "./support/harness.mjs";
import { pointerClick, pressLabel } from "./support/pointer.mjs";

// JE at 390 wide, in preview mode: open a job made through the API from the list, see Not added, fill in the
// detail fields in the edit panel, save, reload, then delete a blocker. Jobs show no dates, so there is nothing to
// pin with asOf. Fictional company only.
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
      JOEHUB_SESSION_SECRET: "jobs-detail-flow-secret",
    },
  });
  child = started.child;
  await waitForHttp(`${base()}/jobs`, {
    child,
    log: started.log,
    accept: (response) => response.status === 200 && (response.headers.get("content-type") || "").includes("text/html"),
  });
  chrome = startChrome(chromeBin, cdp, `/tmp/chrome-jobs-detail-flow-${process.pid}`);
  await waitForChrome(cdp, chrome);
  const logged = await fetch(`${base()}/api/session/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ username: "synthetic", password: "synthetic", device_label: "jobs-detail-flow" }),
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

const section = `(document.querySelector('[data-jobs-section]') ? document.querySelector('[data-jobs-section]').getAttribute('data-jobs-section') : '')`;
const rows = `JSON.stringify([...document.querySelectorAll('[data-job-row]')].map((row) => row.innerText.replace(/\\s+/g, ' ').trim()))`;
const fits = "document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1 ? 'fit' : String(document.documentElement.scrollWidth)";
const pressed = (field) => `JSON.stringify([...document.querySelectorAll("[data-sheet] [data-field='${field}'] [aria-pressed='true']")].map((b) => b.innerText.trim()))`;
const stored = "fetch('/api/jobs', { cache: 'no-store' }).then((r) => r.json()).then((body) => JSON.stringify(body.jobs.map((job) => [job.title, job.stage, job.outcome])))";

// Make the next write fail the way a dropped connection or a server error does.
const failNext = (method) => `(() => {
  const real = window.fetch.bind(window);
  window.__restore = () => { window.fetch = real; };
  window.fetch = (input, init) => (init && init.method === ${JSON.stringify(method)}
    ? Promise.resolve(new Response(JSON.stringify({ detail: "unavailable" }), { status: 503, headers: { "content-type": "application/json" } }))
    : real(input, init));
  return "yes";
})()`;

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

const facts = `JSON.stringify(Object.fromEntries([...document.querySelectorAll("[data-fact]")].map((el) => [el.getAttribute("data-fact"), el.innerText.replace(/\\s+/g, " ").trim()])))`;
const detailReady = "document.querySelector('[data-job-title]') && document.querySelector('[data-edit-job]') ? 'yes' : ''";
const blockerState = "document.querySelector('[data-fact=\"blockers\"]').getAttribute('data-blockers')";

async function openEditor(send, label) {
  await tap(send, "[data-edit-job]", `${label}: Edit`);
  await waitFor(send, "document.querySelector('[data-sheet]') && document.body.innerText.includes('Edit job') ? 'yes' : ''", `${label}: edit form`);
  await waitFor(send, settled, `${label}: edit settled`);
}

test("job detail: open from the list, see Not added, fill it in, reload, then delete a blocker, at 390", { skip, timeout: 300000 }, async () => {
  const cookie = await boot();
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
        const id = ++seq;
        pending.set(id, resolve);
        ws.send(JSON.stringify({ id, method, params }));
      });
    await send("Page.enable");
    await send("Network.enable");
    await send("Runtime.enable");
    const cooked = await send("Network.setCookie", { name: "joehub_session", value: cookie, url: `${base()}/`, httpOnly: true });
    assert.equal(cooked.result?.success, true);
    // The device size is set before the first navigation, so nothing lays out at the default width first.
    await send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });

    // Open it from the list.
    await send("Page.navigate", { url: `${base()}/jobs` });
    await waitFor(send, "document.querySelector('[data-view=\"list\"]') ? 'yes' : ''", "jobs loaded");
    await pointerClick(send, evalPage, "document.querySelector('[data-view=\"list\"]')");
    await waitFor(send, "document.querySelector('[data-job-row]') ? 'yes' : ''", "list view");
    await pointerClick(send, evalPage, "document.querySelector('[data-job-row]')");
    await waitFor(send, detailReady, "detail page");
    assert.equal(await evalPage(send, "location.pathname"), `/jobs/${id}`);
    assert.equal(await evalPage(send, "document.querySelector('[data-job-title]').innerText"), "Operations Analyst");

    // Nothing was filled in, so every optional field says so.
    const bare = JSON.parse(await evalPage(send, facts));
    for (const key of ["pay", "location", "arrangement", "fit", "link", "description", "notes", "questions", "blockers"]) assert.match(bare[key], /Not added/, key);
    assert.equal(await evalPage(send, blockerState), "none");
    assert.equal(await evalPage(send, fits), "fit");

    // Edit: a bad link is refused in the panel and nothing is saved.
    await openEditor(send, "first edit");
    await type(send, "#job-link", "javascript:alert(1)");
    await pressLabel(send, evalPage, "Save", "document.querySelector('[data-sheet]')");
    await waitFor(send, "document.querySelector('[data-job-error]') ? 'yes' : ''", "link refused");
    assert.match(await evalPage(send, "document.querySelector('[data-job-error]').innerText"), /http or https/);
    assert.equal(await evalPage(send, "fetch('/api/jobs', { cache: 'no-store' }).then((r) => r.json()).then((b) => b.jobs[0].link)"), "");
    await type(send, "#job-link", "https://jobs.example.com/analyst", true);

    // Fill in the rest and save.
    await type(send, "#job-pay", "$80k to $95k (example)");
    await tap(send, "[data-sheet] [data-field='arrangement'] [data-value='hybrid']", "arrangement");
    await tap(send, "[data-sheet] [data-field='fit'] [data-value='good']", "fit");
    assert.deepEqual(JSON.parse(await evalPage(send, pressed("arrangement"))), ["Hybrid"]);
    assert.deepEqual(JSON.parse(await evalPage(send, pressed("fit"))), ["Good"]);
    await type(send, "#job-description", "Own the weekly operations review.");
    await type(send, "#job-notes", "Referred by a friend.");
    await type(send, "#job-questions", "How big is the team?");
    await tap(send, "[data-sheet] [data-add-blocker]", "add blocker");
    await waitFor(send, "document.querySelectorAll('[data-sheet] [data-blocker-input]').length === 1 ? 'yes' : ''", "first blocker field");
    await type(send, "[data-sheet] [data-blocker-input]", "Needs a work visa");
    await tap(send, "[data-sheet] [data-add-blocker]", "add second blocker");
    await waitFor(send, "document.querySelectorAll('[data-sheet] [data-blocker-input]').length === 2 ? 'yes' : ''", "second blocker field");
    assert.equal(await evalPage(send, "(() => { const el = document.querySelectorAll('[data-sheet] [data-blocker-input]')[1]; el.focus(); return document.activeElement === el ? 'yes' : ''; })()"), "yes");
    await send("Input.insertText", { text: "Start date is in March" });
    await pressLabel(send, evalPage, "Save", "document.querySelector('[data-sheet]')");
    await waitFor(send, "!document.querySelector('[data-sheet]') && document.querySelector('[data-fact=\"pay\"]').innerText.includes('$80k') ? 'yes' : ''", "saved on the detail page");

    // Reload: everything holds, and the blocker block is in its warning tone.
    await send("Page.navigate", { url: `${base()}/jobs/${id}` });
    await waitFor(send, detailReady, "reloaded detail");
    const filled = JSON.parse(await evalPage(send, facts));
    assert.match(filled.pay, /\$80k to \$95k \(example\)/);
    assert.match(filled.arrangement, /Hybrid/);
    assert.match(filled.fit, /Good/);
    assert.match(filled.description, /Own the weekly operations review\./);
    assert.match(filled.notes, /Referred by a friend\./);
    assert.match(filled.questions, /How big is the team\?/);
    assert.match(filled.blockers, /Needs a work visa/);
    assert.match(filled.blockers, /Start date is in March/);
    assert.match(filled.location, /Not added/, "a field that was left alone is still Not added");
    assert.doesNotMatch(filled.link, /Not added/);
    assert.equal(await evalPage(send, "document.querySelector('[data-job-link]').href"), "https://jobs.example.com/analyst");
    assert.equal(await evalPage(send, "document.querySelector('[data-job-link]').rel"), "noopener noreferrer");
    assert.equal(await evalPage(send, blockerState), "some");
    assert.equal(await evalPage(send, "getComputedStyle(document.querySelector('[data-fact=\"blockers\"] h2')).color"), "rgb(196, 22, 28)");
    assert.equal(await evalPage(send, fits), "fit");

    // Delete a blocker: the panel shows both, one is removed, and after saving only the other is left.
    await openEditor(send, "second edit");
    assert.equal(await evalPage(send, "document.querySelectorAll('[data-sheet] [data-blocker-input]').length"), 2);
    assert.equal(await evalPage(send, "document.querySelectorAll('[data-sheet] [data-blocker-input]')[0].value"), "Needs a work visa");
    await tap(send, "[data-sheet] [data-remove-blocker]", "remove blocker");
    await waitFor(send, "document.querySelectorAll('[data-sheet] [data-blocker-input]').length === 1 ? 'yes' : ''", "one blocker field");
    await pressLabel(send, evalPage, "Save", "document.querySelector('[data-sheet]')");
    await waitFor(send, "!document.querySelector('[data-sheet]') && document.querySelectorAll('[data-blocker]').length === 1 ? 'yes' : ''", "blocker deleted");
    assert.equal(await evalPage(send, "document.querySelector('[data-blocker]').innerText.trim()"), "Start date is in March");
    assert.equal(await evalPage(send, "fetch('/api/jobs', { cache: 'no-store' }).then((r) => r.json()).then((b) => JSON.stringify(b.jobs[0].blockers))"), JSON.stringify(["Start date is in March"]));

    // Remove the last one, reload, and the block goes back to Not added in its calm tone.
    await openEditor(send, "third edit");
    await tap(send, "[data-sheet] [data-remove-blocker]", "remove last blocker");
    await waitFor(send, "document.querySelectorAll('[data-sheet] [data-blocker-input]').length === 0 ? 'yes' : ''", "no blocker fields");
    await pressLabel(send, evalPage, "Save", "document.querySelector('[data-sheet]')");
    await waitFor(send, `!document.querySelector('[data-sheet]') && ${blockerState} === 'none' ? 'yes' : ''`, "all blockers gone");
    await send("Page.navigate", { url: `${base()}/jobs/${id}` });
    await waitFor(send, detailReady, "reloaded again");
    assert.match(JSON.parse(await evalPage(send, facts)).blockers, /Not added/);
    assert.equal(await evalPage(send, fits), "fit");
  } finally {
    if (chrome) await stopProcess(chrome);
    if (child) await stopProcess(child);
    await release();
  }
});
