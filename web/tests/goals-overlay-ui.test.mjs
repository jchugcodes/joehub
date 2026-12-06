import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { acquireBrowserLock, reservePort, spawnLogged, startChrome, stopProcess, waitForChrome, waitForHttp } from "./support/harness.mjs";
import { pinAsOfScript } from "./support/as-of.mjs";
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
      JOEHUB_SESSION_SECRET: "goals-overlay-secret-value",
      JOEHUB_SCREENSHOTS: "1",
      ...extra,
    },
  });
  child = started.child;
  await waitForHttp(`${base()}/finance/goals`, {
    child,
    log: started.log,
    accept: (response) => response.status === 200 && (response.headers.get("content-type") || "").includes("text/html"),
  });
  chrome = startChrome(chromeBin, cdp, `/tmp/chrome-goals-overlay-${process.pid}`);
  await waitForChrome(cdp, chrome);
  const logged = await fetch(`${base()}/api/session/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ username: "synthetic", password: "synthetic", device_label: "goals-overlay" }),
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
  await send("Runtime.enable");
  await send("Page.addScriptToEvaluateOnNewDocument", { source: pinAsOfScript() });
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

async function waitFor(send, expression, label) {
  const deadline = Date.now() + 45000;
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
  const body = await evalPage(send, "document.body ? document.body.innerText.slice(0, 500) : ''").catch(() => last);
  throw new Error(`timed out waiting for ${label}; last=${last}; body=${body}`);
}

async function size(send, width, height) {
  await send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: width < 500 });
}

const settled = `(() => { const panel = document.querySelector("[data-overlay='panel']"); if (!panel) return ""; const box = panel.getBoundingClientRect(); const busy = panel.getAnimations({ subtree: true }).some((animation) => animation.playState === "running"); return !busy && panel.getAttribute("data-state") === "open" && box.width > 200 ? "yes" : ""; })()`;

const fill = (values) => `(() => {
  const set = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value").set;
  for (const [id, value] of Object.entries(${JSON.stringify(values)})) {
    const el = document.getElementById(id);
    set.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  }
  return "yes";
})()`;

const ready = "document.querySelector('main[data-ready=\"true\"] [data-headline=\"goals\"]') && !document.querySelector('[aria-busy=\"true\"]') ? 'yes' : ''";
const headline = "JSON.stringify((() => { const head = document.querySelector('[data-headline=\"goals\"]'); return { monthly: Number(head.getAttribute('data-monthly')), saved: Number(head.getAttribute('data-saved')), count: Number(head.getAttribute('data-count')) }; })())";
const panelButtons = `[...document.querySelector("[data-overlay='panel']").querySelectorAll("button")].map((el) => (el.innerText || el.getAttribute("aria-label") || "").replace(/\\s+/g, " ").trim()).filter(Boolean)`;
const saveButton = `[...document.querySelector("[data-overlay='panel']").querySelectorAll("button")].find((el) => (el.innerText || "").trim() === "Save")`;

// Money and deletes (FO, Dec 6). Adding to a goal is an edit of Saved; the row, the panel, and the headline's
// saved figure all follow it. Delete is the warn row at the bottom of Edit and asks in the shared dialog.
test("editing a goal's saved amount updates the row and the headline, and delete asks first", { timeout: 240000, skip }, async () => {
  let page = null;
  try {
    const cookie = await boot();
    page = await openPage(cookie);
    const { send } = page;
    await size(send, 390, 844);
    await send("Page.navigate", { url: `${base()}/finance/goals` });
    await waitFor(send, ready, "goals");
    const before = JSON.parse(await evalPage(send, headline));
    assert.deepEqual(before, { monthly: 74_000, saved: 2_424_000, count: 4 });

    await pointerClick(send, evalPage, "document.querySelector(\"a[data-goal='emergency-fund']\")");
    await waitFor(send, `${settled} && document.querySelector("[data-goal-action='edit']") ? "yes" : ""`, "detail");
    await pointerClick(send, evalPage, "document.querySelector(\"[data-goal-action='edit']\")");
    await waitFor(send, `${settled} && document.getElementById("goal-edit-saved") ? "yes" : ""`, "edit sheet");
    const untouched = JSON.parse(await evalPage(send, `(() => {
      const save = ${saveButton};
      const field = (id) => document.getElementById(id);
      const prefix = (id) => field(id)?.parentElement?.querySelector("[data-prefix]")?.textContent || "";
      return JSON.stringify({
        title: document.querySelector("[data-overlay='panel'] h2")?.textContent || "",
        disabled: Boolean(save?.disabled),
        saveH: save ? Math.round(save.getBoundingClientRect().height) : 0,
        saved: field("goal-edit-saved").value,
        focused: document.activeElement === field("goal-edit-saved"),
        modes: ["goal-edit-saved", "goal-edit-target", "goal-edit-monthly"].map((id) => field(id).getAttribute("inputmode")),
        prefixes: ["goal-edit-saved", "goal-edit-target", "goal-edit-monthly"].map(prefix),
        sizes: ["goal-edit-saved", "goal-edit-name"].map((id) => parseFloat(getComputedStyle(field(id)).fontSize)),
        deleteRow: Boolean(document.querySelector("[data-delete-row]")),
        buttons: ${panelButtons},
      });
    })()`));
    assert.equal(untouched.title, "Edit goal");
    assert.equal(untouched.disabled, true, "Save waits for a change");
    assert.equal(untouched.saveH, 44);
    assert.equal(untouched.saved, "8400");
    assert.equal(untouched.focused, true, "Saved is focused first");
    assert.deepEqual(untouched.modes, ["decimal", "decimal", "decimal"]);
    assert.deepEqual(untouched.prefixes, ["$", "$", "$"]);
    assert.ok(untouched.sizes.every((value) => value >= 16), JSON.stringify(untouched.sizes));
    assert.equal(untouched.deleteRow, true);
    assert.ok(untouched.buttons.includes("Save") && untouched.buttons.includes("Delete"), JSON.stringify(untouched.buttons));

    // A zero target can't save; a bad amount can't save.
    await evalPage(send, fill({ "goal-edit-target": "0" }));
    assert.equal(await evalPage(send, `${saveButton}.disabled ? "yes" : "no"`), "yes");
    await evalPage(send, fill({ "goal-edit-target": "12600", "goal-edit-saved": "12.345" }));
    assert.equal(await evalPage(send, `${saveButton}.disabled ? "yes" : "no"`), "yes");

    // Add $250.50 to the fund.
    await evalPage(send, fill({ "goal-edit-saved": "8650.50" }));
    assert.equal(await evalPage(send, `${saveButton}.disabled ? "yes" : "no"`), "no");
    await pointerClick(send, evalPage, saveButton);
    await waitFor(send, "document.querySelector(\"[data-goal-detail='emergency-fund']\")?.innerText.includes('$8,650.50') ? 'yes' : ''", "saved in panel");
    await waitFor(send, "document.querySelector(\"a[data-goal='emergency-fund']\")?.innerText.includes('$8,650.50') ? 'yes' : ''", "saved in row");
    const after = JSON.parse(await evalPage(send, headline));
    assert.deepEqual(after, { monthly: 74_000, saved: 2_424_000 + 25_050, count: 4 });
    const stored = await evalPage(send, "fetch('/api/finance/goals', { cache: 'no-store' }).then((r) => r.json()).then((rows) => rows.find((goal) => goal.slug === 'emergency-fund').savedCents)");
    assert.equal(stored, 865_050);
    assert.equal(await evalPage(send, "document.querySelector(\"[data-goal-detail='emergency-fund'] [data-ring]\").getAttribute('data-ring')"), "69");

    // Delete: the row asks in the dialog; Cancel keeps the goal.
    await pointerClick(send, evalPage, "document.querySelector(\"[data-goal-action='edit']\")");
    await waitFor(send, `${settled} && document.querySelector("[data-delete-row]") ? "yes" : ""`, "edit again");
    await pointerClick(send, evalPage, "document.querySelector('[data-delete-row]')");
    await waitFor(send, "document.querySelector('[role=alertdialog]')?.innerText.includes('Delete this goal?') ? 'yes' : ''", "confirm");
    await pointerClick(send, evalPage, "[...document.querySelectorAll('[role=alertdialog] button')].find((el) => el.innerText.trim() === 'Cancel')");
    await waitFor(send, "!document.querySelector('[role=alertdialog]') && document.getElementById('goal-edit-saved') ? 'yes' : ''", "cancelled");
    assert.equal(JSON.parse(await evalPage(send, headline)).count, 4);

    await pointerClick(send, evalPage, "document.querySelector('[data-delete-row]')");
    await waitFor(send, "document.querySelector('[role=alertdialog]') ? 'yes' : ''", "confirm again");
    await pointerClick(send, evalPage, "[...document.querySelectorAll('[role=alertdialog] button')].find((el) => el.innerText.trim() === 'Delete')");
    await waitFor(send, "location.pathname === '/finance/goals' && !document.querySelector(\"[data-overlay='panel']\") && !document.querySelector(\"a[data-goal='emergency-fund']\") ? 'yes' : ''", "deleted");
    await waitFor(send, `(() => { const h = ${headline}; return JSON.parse(h).count === 3 ? "yes" : ""; })()`, "headline after delete");
    assert.deepEqual(JSON.parse(await evalPage(send, headline)), { monthly: 74_000 - 22_000, saved: 2_424_000 - 840_000, count: 3 });
  } finally {
    if (page) await page.close();
    await stopProcess(chrome);
    await stopProcess(child);
    await release();
  }
});

test("offline, the goal's panel says so and offers no Edit; a failed load offers Retry", { timeout: 180000, skip }, async () => {
  let page = null;
  try {
    const cookie = await boot();
    page = await openPage(cookie);
    const { send } = page;
    await size(send, 390, 844);
    await send("Page.navigate", { url: `${base()}/finance/goals/emergency-fund?xe=offline` });
    await waitFor(send, `${settled} && document.querySelector("[data-overlay='panel'] [data-state='offline']") ? "yes" : ""`, "offline banner");
    const offline = JSON.parse(await evalPage(send, `(() => JSON.stringify({ banner: document.querySelector("[data-overlay='panel'] [data-state='offline']").textContent.trim(), buttons: ${panelButtons} }))()`));
    assert.equal(offline.banner, "You are offline.");
    assert.deepEqual(offline.buttons, ["Close"]);

    // A failed load shows Retry in place of the list (the error hold).
    await send("Page.navigate", { url: `${base()}/finance/goals?xd=error` });
    await waitFor(send, "document.querySelector(\"main[data-ready='error'] [data-state='error']\")?.innerText.includes('Retry') ? 'yes' : ''", "error state");
    assert.equal(await evalPage(send, "document.querySelector('[data-headline]') ? 'yes' : 'no'"), "no");
  } finally {
    if (page) await page.close();
    await stopProcess(chrome);
    await stopProcess(child);
    await release();
  }
});

test("add goal Save stays disabled until the name and target are valid", { timeout: 180000, skip }, async () => {
  let page = null;
  try {
    const cookie = await boot({ JOEHUB_SEED_GOALS: "0" });
    page = await openPage(cookie);
    const { send } = page;
    await size(send, 390, 844);
    await send("Page.navigate", { url: `${base()}/finance/goals` });
    await waitFor(send, "document.querySelector(\"main[data-ready='true']\") && document.querySelector('[data-hydrated]') && document.body.innerText.includes('No goals yet') ? 'yes' : ''", "empty");
    await pointerClick(send, evalPage, "document.querySelector(\"[aria-label='Add a goal']\")");
    await waitFor(send, `${settled} && document.getElementById('goal-name') ? "yes" : ""`, "add form");
    const measure = `(() => {
      const save = ${saveButton};
      const pill = save?.querySelector("span");
      return JSON.stringify({
        disabled: Boolean(save?.disabled),
        opacity: save ? getComputedStyle(save).opacity : "",
        buttonH: save ? Math.round(save.getBoundingClientRect().height) : 0,
        pillH: pill ? Math.round(pill.getBoundingClientRect().height) : 0,
        pillBg: pill ? getComputedStyle(pill).backgroundColor : "",
      });
    })()`;
    const empty = JSON.parse(await evalPage(send, measure));
    assert.equal(empty.disabled, true);
    assert.equal(empty.opacity, "0.5");
    assert.equal(empty.buttonH, 44);
    assert.equal(empty.pillH, 32);
    assert.equal(empty.pillBg, "rgb(255, 122, 0)");
    await evalPage(send, fill({ "goal-name": "   ", "goal-target": "0" }));
    assert.equal(JSON.parse(await evalPage(send, measure)).disabled, true);
    await evalPage(send, fill({ "goal-name": "Cabin fund", "goal-target": "500" }));
    const ready = JSON.parse(await evalPage(send, measure));
    assert.equal(ready.disabled, false);
    assert.equal(ready.opacity, "1");
  } finally {
    if (page) await page.close();
    await stopProcess(chrome);
    await stopProcess(child);
    await release();
  }
});
