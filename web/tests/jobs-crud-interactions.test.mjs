import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { acquireBrowserLock, reservePort, spawnLogged, startChrome, stopProcess, waitForChrome, waitForHttp } from "./support/harness.mjs";
import { pointerClick, pressLabel } from "./support/pointer.mjs";

// JC and JD at 390 wide, in preview mode: add a job, edit it, set its stage and outcome, reload, then
// delete it with Cancel and then confirm. Jobs have no dates on screen, so there is nothing to pin with asOf.
// Fictional company only.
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
      JOEHUB_SESSION_SECRET: "jobs-crud-secret-value",
    },
  });
  child = started.child;
  await waitForHttp(`${base()}/jobs`, {
    child,
    log: started.log,
    accept: (response) => response.status === 200 && (response.headers.get("content-type") || "").includes("text/html"),
  });
  chrome = startChrome(chromeBin, cdp, `/tmp/chrome-jobs-crud-${process.pid}`);
  await waitForChrome(cdp, chrome);
  const logged = await fetch(`${base()}/api/session/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ username: "synthetic", password: "synthetic", device_label: "jobs-crud" }),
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

// A row opens the detail page (JE); Edit on that page opens the same edit panel the list used to open.
async function openEditor(send, label) {
  await pointerClick(send, evalPage, "document.querySelector('[data-job-row]')");
  await waitFor(send, "document.querySelector('[data-edit-job]') ? 'yes' : ''", `${label}: detail page`);
  await pointerClick(send, evalPage, "document.querySelector('[data-edit-job]')");
  await waitFor(send, "document.querySelector('[data-sheet]') && document.body.innerText.includes('Edit job') ? 'yes' : ''", `${label}: edit form`);
  await waitFor(send, settled, `${label}: edit settled`);
}

test("jobs: add, edit, set stage and outcome, reload, then delete with Cancel and confirm, at 390", { skip, timeout: 300000 }, async () => {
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
    const cooked = await send("Network.setCookie", { name: "joehub_session", value: cookie, url: `${base()}/`, httpOnly: true });
    assert.equal(cooked.result?.success, true);
    await send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
    const open = async () => {
      await send("Page.navigate", { url: `${base()}/jobs` });
      await waitFor(send, `${section} && document.querySelector('[data-add-job]') ? 'yes' : ''`, "jobs list loaded");
      // The board is the first view; these steps read the rows of the List view (remembered after the first tap).
      if ((await evalPage(send, section)) === "list") {
        await pointerClick(send, evalPage, "document.querySelector('[data-view=\"list\"]')");
        await waitFor(send, "document.querySelector('[data-job-row]') ? 'yes' : ''", "list view");
      }
    };

    await open();
    await waitFor(send, `${section} === 'empty' ? 'yes' : ''`, "empty list");
    assert.match(await evalPage(send, "document.querySelector('[data-jobs-section]').innerText"), /No jobs yet/);

    // Add: Save is off until the company and title are in, and a failed save keeps the sheet and says so.
    await pointerClick(send, evalPage, "document.querySelector('[data-add-job]')");
    await waitFor(send, "document.querySelector('[data-sheet]') && document.activeElement && document.activeElement.id === 'job-company' ? 'yes' : ''", "add form");
    await waitFor(send, settled, "add form settled");
    assert.equal(await evalPage(send, "document.querySelector('button[form=\"job-form\"]').disabled ? 'off' : 'on'"), "off");
    await send("Input.insertText", { text: "Northwind Traders (example)" });
    await type(send, "#job-title", "Operations Analyst");
    await type(send, "#job-location", "Remote");
    assert.equal(await evalPage(send, "document.querySelector('button[form=\"job-form\"]').disabled ? 'off' : 'on'"), "on");
    assert.deepEqual(JSON.parse(await evalPage(send, pressed("stage"))), ["Saved"]);
    assert.deepEqual(JSON.parse(await evalPage(send, pressed("outcome"))), ["Open"]);
    await evalPage(send, failNext("POST"));
    await pressLabel(send, evalPage, "Save", "document.querySelector('[data-sheet]')");
    await waitFor(send, "document.querySelector('[data-job-error]') ? 'yes' : ''", "save error");
    assert.match(await evalPage(send, "document.querySelector('[data-job-error]').innerText"), /Couldn.t save\. Nothing was changed\.|unavailable/);
    assert.ok(await evalPage(send, "document.querySelector('[data-sheet]') ? 'open' : ''"), "the sheet stays open");
    assert.equal(await evalPage(send, "document.querySelector('#job-title').value"), "Operations Analyst");
    assert.equal(await evalPage(send, stored), "[]", "a failed save adds nothing");
    await evalPage(send, "window.__restore(); 'yes'");
    await pressLabel(send, evalPage, "Save", "document.querySelector('[data-sheet]')");
    await waitFor(send, `${section} === 'list' && !document.querySelector('[data-sheet]') ? 'yes' : ''`, "job added");
    await pointerClick(send, evalPage, "document.querySelector('[data-view=\"list\"]')");
    await waitFor(send, "document.querySelector('[data-job-row]') ? 'yes' : ''", "list view after add");
    assert.deepEqual(JSON.parse(await evalPage(send, rows)), ["Operations Analyst Northwind Traders (example) · Remote Saved"]);
    assert.equal(await evalPage(send, fits), "fit");

    // Reload: it holds.
    await open();
    assert.deepEqual(JSON.parse(await evalPage(send, rows)), ["Operations Analyst Northwind Traders (example) · Remote Saved"]);

    // Edit the title and move it to Applied.
    await openEditor(send, "edit");
    assert.equal(await evalPage(send, "document.querySelector('#job-title').value"), "Operations Analyst");
    assert.deepEqual(JSON.parse(await evalPage(send, pressed("stage"))), ["Saved"]);
    await type(send, "#job-title", "Senior Operations Analyst", true);
    await pressLabel(send, evalPage, "Applied", "document.querySelector('[data-sheet]')");
    assert.deepEqual(JSON.parse(await evalPage(send, pressed("stage"))), ["Applied"]);
    await pressLabel(send, evalPage, "Save", "document.querySelector('[data-sheet]')");
    await waitFor(send, "!document.querySelector('[data-sheet]') && document.querySelector('[data-job-title]') && document.querySelector('[data-job-title]').innerText === 'Senior Operations Analyst' && document.querySelector('[data-fact=\"stage\"]').innerText.includes('Applied') ? 'yes' : ''", "edit saved on the detail page");
    assert.equal(await evalPage(send, stored), JSON.stringify([["Senior Operations Analyst", "applied", null]]));
    await open();

    // Cancel changes nothing: edit the title and a stage, then Cancel.
    await openEditor(send, "edit again");
    await type(send, "#job-title", "Should not be saved", true);
    await pressLabel(send, evalPage, "Offer", "document.querySelector('[data-sheet]')");
    await pressLabel(send, evalPage, "Cancel", "document.querySelector('[data-sheet]')");
    await waitFor(send, "!document.querySelector('[data-sheet]') && !document.querySelector(\"[data-overlay='panel']\") ? 'yes' : ''", "cancelled");
    assert.equal(await evalPage(send, stored), JSON.stringify([["Senior Operations Analyst", "applied", null]]));
    assert.equal(await evalPage(send, "document.querySelector('[data-job-title]').innerText"), "Senior Operations Analyst", "the page still shows the saved title");
    await open();
    assert.deepEqual(JSON.parse(await evalPage(send, rows)), ["Senior Operations Analyst Northwind Traders (example) · Remote Applied"]);

    // JD: set the stage to Interviewing and the outcome to Withdrawn; reload and both are still there.
    await openEditor(send, "stage");
    await pressLabel(send, evalPage, "Interviewing", "document.querySelector('[data-sheet]')");
    await pressLabel(send, evalPage, "Withdrawn", "document.querySelector('[data-sheet]')");
    assert.deepEqual(JSON.parse(await evalPage(send, pressed("outcome"))), ["Withdrawn"]);
    await pressLabel(send, evalPage, "Save", "document.querySelector('[data-sheet]')");
    await waitFor(send, "!document.querySelector('[data-sheet]') && document.querySelector('[data-fact=\"outcome\"]').innerText.includes('Withdrawn') ? 'yes' : ''", "stage saved");
    await open();
    assert.deepEqual(JSON.parse(await evalPage(send, rows)), ["Senior Operations Analyst Northwind Traders (example) · Remote Interviewing Withdrawn"]);
    assert.equal(await evalPage(send, stored), JSON.stringify([["Senior Operations Analyst", "interviewing", "withdrawn"]]));

    // Delete asks first. A failed delete says so and keeps the job; Cancel keeps it; confirming removes it for good.
    await openEditor(send, "delete");
    await waitFor(send, deleteSteady, "delete steady");
    await pressLabel(send, evalPage, "Delete", "document.querySelector('[data-sheet]')");
    await waitFor(send, "document.querySelector('[role=\"alertdialog\"]') ? 'yes' : ''", "confirm");
    assert.match(await evalPage(send, "document.querySelector('[role=\"alertdialog\"]').innerText"), /Delete this job\?/);
    await pressLabel(send, evalPage, "Cancel", "document.querySelector('[role=\"alertdialog\"]')");
    await waitFor(send, "document.querySelector('[role=\"alertdialog\"]') ? '' : 'yes'", "confirm closed");
    assert.equal(await evalPage(send, stored), JSON.stringify([["Senior Operations Analyst", "interviewing", "withdrawn"]]));

    await waitFor(send, deleteSteady, "delete steady again");
    await pressLabel(send, evalPage, "Delete", "document.querySelector('[data-sheet]')");
    await waitFor(send, "document.querySelector('[role=\"alertdialog\"]') ? 'yes' : ''", "confirm again");
    await evalPage(send, failNext("DELETE"));
    await pressLabel(send, evalPage, "Delete", "document.querySelector('[role=\"alertdialog\"]')");
    await waitFor(send, "document.querySelector('[role=\"alertdialog\"]') && /unavailable|still here/.test(document.querySelector('[role=\"alertdialog\"]').innerText) ? 'yes' : ''", "delete error");
    assert.equal(await evalPage(send, stored), JSON.stringify([["Senior Operations Analyst", "interviewing", "withdrawn"]]), "a failed delete keeps the job");
    await evalPage(send, "window.__restore(); 'yes'");
    await pressLabel(send, evalPage, "Delete", "document.querySelector('[role=\"alertdialog\"]')");
    await waitFor(send, `${section} === 'empty' && !document.querySelector('[data-sheet]') && !document.querySelector('[role="alertdialog"]') ? 'yes' : ''`, "job deleted");
    assert.equal(await evalPage(send, stored), "[]");
    await open();
    assert.equal(await evalPage(send, section), "empty");
    assert.equal(await evalPage(send, fits), "fit");
  } finally {
    if (chrome) await stopProcess(chrome);
    if (child) await stopProcess(child);
    await release();
  }
});
