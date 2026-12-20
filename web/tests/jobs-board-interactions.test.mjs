import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { acquireBrowserLock, reservePort, spawnLogged, startChrome, stopProcess, waitForChrome, waitForHttp } from "./support/harness.mjs";
import { pointerClick, pressLabel } from "./support/pointer.mjs";

// JF at 390 wide: three fictional jobs added through the API, the board columns, then the List view with a
// search, a filter, no results and Clear filters. Nothing here is real data.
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
      JOEHUB_SESSION_SECRET: "jobs-board-secret-value",
    },
  });
  child = started.child;
  await waitForHttp(`${base()}/jobs`, {
    child,
    log: started.log,
    accept: (response) => response.status === 200 && (response.headers.get("content-type") || "").includes("text/html"),
  });
  chrome = startChrome(chromeBin, cdp, `/tmp/chrome-jobs-board-${process.pid}`);
  await waitForChrome(cdp, chrome);
  const logged = await fetch(`${base()}/api/session/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ username: "synthetic", password: "synthetic", device_label: "jobs-board" }),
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

// The edit sheet is open and its slide has finished.
const settled = `(() => {
  const panel = document.querySelector("[data-overlay='panel']");
  if (!panel || panel.getAttribute("data-state") !== "open") return "";
  return panel.getAnimations({ subtree: true }).some((animation) => animation.playState === "running") ? "" : "yes";
})()`;

// A control inside the sheet sits still for two frames (1px slack at the top edge) before it is tapped.
const steady = (label) => `new Promise((resolve) => {
  const sheet = document.querySelector("[data-sheet]");
  const el = sheet && [...sheet.querySelectorAll("button")].find((b) => (b.innerText || "").replace(/\\s+/g, " ").trim() === ${JSON.stringify(label)});
  if (!el) return resolve("");
  el.scrollIntoView({ block: "center" });
  const a = el.getBoundingClientRect();
  requestAnimationFrame(() => requestAnimationFrame(() => {
    const b = el.getBoundingClientRect();
    const still = Math.abs(a.top - b.top) < 0.5 && Math.abs(a.left - b.left) < 0.5 && b.top >= -1 && b.bottom <= window.innerHeight;
    resolve(still && !document.getAnimations().some((x) => x.playState === "running" && x.effect && x.effect.getTiming().iterations !== Infinity) ? "yes" : "");
  }));
})`;

const columns = `JSON.stringify(Object.fromEntries([...document.querySelectorAll("[data-column]")].map((column) => [column.getAttribute("data-column"), [...column.querySelectorAll("[data-job-card]")].map((card) => card.querySelector("span").innerText.trim())])))`;
const counts = `JSON.stringify([...document.querySelectorAll("[data-stage-count]")].map((item) => item.innerText.replace(/\\s+/g, " ").trim()))`;
const rows = `JSON.stringify([...document.querySelectorAll("[data-job-row]")].map((row) => row.querySelector("[data-job-row-title]").innerText.trim()))`;
const status = `document.querySelector("[data-job-count]") ? document.querySelector("[data-job-count]").innerText.trim() : ""`;
const fits = "document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1 ? 'fit' : String(document.documentElement.scrollWidth)";

function setSelect(field, value) {
  return `(() => {
    const el = document.querySelector("[data-job-filter='${field}']");
    if (!el) return "";
    Object.getOwnPropertyDescriptor(window.HTMLSelectElement.prototype, "value").set.call(el, ${JSON.stringify(value)});
    el.dispatchEvent(new Event("change", { bubbles: true }));
    return el.value;
  })()`;
}

test("jobs: board columns, then the list with search, a filter, no results and Clear filters, at 390", { skip, timeout: 300000 }, async () => {
  const cookie = await boot();
  try {
    for (const job of [
      { company: "Northwind Traders (example)", title: "Operations Analyst", stage: "saved" },
      { company: "Globex (example)", title: "Product Planner", stage: "applied", outcome: "rejected" },
      { company: "Umbrella (example)", title: "Operations Lead", stage: "interviewing" },
    ]) {
      const made = await fetch(`${base()}/api/jobs`, { method: "POST", headers: { "content-type": "application/json", cookie: `joehub_session=${cookie}` }, body: JSON.stringify(job) });
      assert.equal(made.status, 201);
    }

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
    await send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
    const open = async () => {
      await send("Page.navigate", { url: `${base()}/jobs` });
      await waitFor(send, "document.querySelector('[data-jobs-section=\"list\"]') && document.querySelector('[data-view]') ? 'yes' : ''", "jobs loaded");
    };

    // Board: one column per stage with the right cards, and a count per stage.
    await open();
    assert.equal(await evalPage(send, "document.querySelector('[data-view=\"board\"]').getAttribute('aria-checked')"), "true");
    assert.deepEqual(JSON.parse(await evalPage(send, columns)), {
      saved: ["Operations Analyst"],
      applied: ["Product Planner"],
      interviewing: ["Operations Lead"],
      offer: [],
    });
    // JJ: the pipeline is one bar per stage, its count above its name.
    assert.deepEqual(JSON.parse(await evalPage(send, counts)), ["1 Saved", "1 Applied", "1 Interviewing", "0 Offer"]);
    assert.equal(await evalPage(send, "document.querySelector('[data-column=\"applied\"] [data-job-outcome]').innerText.trim()"), "Rejected");
    assert.equal(await evalPage(send, fits), "fit");

    // JJ: tap a stage to filter; tap it again for all of them.
    await pointerClick(send, evalPage, "document.querySelector('[data-stage-count=\"interviewing\"]')");
    await waitFor(send, `document.querySelector('[data-stage-count="interviewing"]').getAttribute('aria-pressed') === 'true' && ${columns} === JSON.stringify({ interviewing: ["Operations Lead"] }) ? 'yes' : ''`, "stage filter on the board");
    assert.equal(await evalPage(send, "document.querySelector('[data-jobs-heading]').innerText.trim()"), "Interviewing");
    await pointerClick(send, evalPage, "document.querySelector('[data-stage-count=\"interviewing\"]')");
    await waitFor(send, "document.querySelectorAll('[data-column]').length === 4 && document.querySelector('[data-jobs-heading]').innerText.trim() === 'All jobs' ? 'yes' : ''", "stage filter cleared");

    // Tapping a card opens the job's detail page (JE); Edit opens the panel and Cancel closes it without a change.
    await pointerClick(send, evalPage, "document.querySelector('[data-column=\"saved\"] [data-job-card]')");
    await waitFor(send, "document.querySelector('[data-edit-job]') && document.querySelector('[data-job-title]').innerText === 'Operations Analyst' ? 'yes' : ''", "detail page");
    assert.match(await evalPage(send, "location.pathname"), /^\/jobs\/job-/);
    await pointerClick(send, evalPage, "document.querySelector('[data-edit-job]')");
    await waitFor(send, "document.querySelector('[data-sheet]') && document.body.innerText.includes('Edit job') ? 'yes' : ''", "edit panel");
    await waitFor(send, settled, "edit panel settled");
    assert.equal(await evalPage(send, "document.querySelector('#job-title').value"), "Operations Analyst");
    await waitFor(send, steady("Cancel"), "cancel steady");
    await pressLabel(send, evalPage, "Cancel", "document.querySelector('[data-sheet]')");
    await waitFor(send, "!document.querySelector('[data-sheet]') && !document.querySelector(\"[data-overlay='panel']\") ? 'yes' : ''", "panel closed");
    assert.equal(await evalPage(send, "document.querySelector('[data-job-title]').innerText"), "Operations Analyst");
    await send("Page.navigate", { url: `${base()}/jobs` });
    await waitFor(send, "document.querySelector('[data-view=\"list\"]') && document.querySelector('[data-job-card]') ? 'yes' : ''", "back on the board");

    // List: all three, newest first.
    await pointerClick(send, evalPage, "document.querySelector('[data-view=\"list\"]')");
    await waitFor(send, "document.querySelector('[data-job-row]') ? 'yes' : ''", "list view");
    assert.deepEqual(JSON.parse(await evalPage(send, rows)).slice().sort(), ["Operations Analyst", "Operations Lead", "Product Planner"]);
    assert.equal(await evalPage(send, status), "3 jobs");
    // JJ: each row's ticks show how far it got: one per stage, filled through its own.
    const ticks = `JSON.stringify(Object.fromEntries([...document.querySelectorAll("[data-job-row]")].map((row) => [row.querySelector("[data-job-row-title]").innerText.trim(), row.querySelector("[data-ticks]").getAttribute("aria-label")])))`;
    assert.deepEqual(JSON.parse(await evalPage(send, ticks)), {
      "Operations Analyst": "Saved, stage 1 of 4",
      "Product Planner": "Applied, stage 2 of 4",
      "Operations Lead": "Interviewing, stage 3 of 4",
    });

    // The choice is remembered: a reload comes back to the list.
    await send("Page.navigate", { url: `${base()}/jobs` });
    await waitFor(send, "document.querySelector('[data-view=\"list\"][aria-checked=\"true\"]') && document.querySelector('[data-job-row]') ? 'yes' : ''", "list remembered");

    // Search, case-insensitive, matches company or title.
    assert.equal(await evalPage(send, "document.querySelector('[data-job-search]') ? (document.querySelector('[data-job-search]').focus(), 'yes') : ''"), "yes");
    await send("Input.insertText", { text: "OPERATIONS" });
    await waitFor(send, `${status} === '2 of 3 jobs' ? 'yes' : ''`, "search applied");
    assert.deepEqual(JSON.parse(await evalPage(send, rows)).slice().sort(), ["Operations Analyst", "Operations Lead"]);

    // Add a stage filter: exactly the matching job.
    assert.equal(await evalPage(send, setSelect("stage", "interviewing")), "interviewing");
    await waitFor(send, `${status} === '1 of 3 jobs' ? 'yes' : ''`, "stage filter applied");
    assert.deepEqual(JSON.parse(await evalPage(send, rows)), ["Operations Lead"]);

    // No results: a calm empty state, and Clear filters brings everything back in one tap.
    assert.equal(await evalPage(send, setSelect("outcome", "rejected")), "rejected");
    await waitFor(send, "document.querySelector('[data-job-none]') ? 'yes' : ''", "no results");
    assert.match(await evalPage(send, "document.querySelector('[data-job-none]').innerText"), /No jobs match/);
    assert.equal(await evalPage(send, "document.querySelectorAll('[data-job-row]').length"), 0);
    assert.equal(await evalPage(send, fits), "fit");
    await pressLabel(send, evalPage, "Clear filters");
    await waitFor(send, `${status} === '3 jobs' ? 'yes' : ''`, "filters cleared");
    assert.equal(await evalPage(send, "document.querySelector('[data-job-search]').value"), "");
    assert.equal(await evalPage(send, "document.querySelector(\"[data-job-filter='stage']\").value + '|' + document.querySelector(\"[data-job-filter='outcome']\").value"), "|");
    assert.equal(await evalPage(send, "document.querySelectorAll('[data-job-row]').length"), 3);

    // Back to the board from the toggle.
    await pointerClick(send, evalPage, "document.querySelector('[data-view=\"board\"]')");
    await waitFor(send, "document.querySelector('[data-column]') ? 'yes' : ''", "board again");
    assert.equal(await evalPage(send, fits), "fit");
    ws.close();
  } finally {
    if (chrome) await stopProcess(chrome);
    if (child) await stopProcess(child);
    await release();
  }
});
