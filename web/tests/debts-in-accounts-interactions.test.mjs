import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { acquireBrowserLock, reservePort, spawnLogged, startChrome, stopProcess, waitForChrome, waitForHttp } from "./support/harness.mjs";
import { pinAsOfScript } from "./support/as-of.mjs";
import { pointerClick, pressLabel } from "./support/pointer.mjs";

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
      JOEHUB_SESSION_SECRET: "debts-in-accounts-secret-value",
    },
  });
  child = started.child;
  await waitForHttp(`${base()}/finance/accounts`, {
    child,
    log: started.log,
    accept: (response) => response.status === 200 && (response.headers.get("content-type") || "").includes("text/html"),
  });
  chrome = startChrome(chromeBin, cdp, `/tmp/chrome-debts-in-accounts-${process.pid}`);
  await waitForChrome(cdp, chrome);
  const logged = await fetch(`${base()}/api/session/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ username: "synthetic", password: "synthetic", device_label: "debts-in-accounts" }),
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

// The panel or sheet is open and its slide has finished: only then does a tap land where the control is.
const settled = `(() => {
  const panel = document.querySelector("[data-overlay='panel']");
  if (!panel || panel.getAttribute("data-state") !== "open") return "";
  return panel.getAnimations({ subtree: true }).some((animation) => animation.playState === "running") ? "" : "yes";
})()`;

// The sheet's Delete sits still on screen for two frames: a tap mid-slide lands where it was, not where it is.
const deleteSteady = `new Promise((resolve) => {
  const sheet = document.querySelector("[data-sheet]");
  const el = sheet && [...sheet.querySelectorAll("button")].find((b) => (b.innerText || "").replace(/\\s+/g, " ").trim() === "Delete");
  if (!el) return resolve("");
  el.scrollIntoView({ block: "center" });
  const a = el.getBoundingClientRect();
  requestAnimationFrame(() => requestAnimationFrame(() => {
    const b = el.getBoundingClientRect();
    const still = Math.abs(a.top - b.top) < 0.5 && Math.abs(a.left - b.left) < 0.5 && b.top >= 0 && b.bottom <= window.innerHeight;
    resolve(still && !document.getAnimations().some((x) => x.playState === "running" && x.effect && x.effect.getTiming().iterations !== Infinity) ? "yes" : "");
  }));
})`;

const read = (attr) => `document.querySelector('[data-headline="netWorth"]').getAttribute('${attr}')`;
const field = (key) => `(() => { const el = document.querySelector("[data-overlay='panel'] [data-debt-field='${key}']"); return el ? el.innerText.replace(/\\s+/g, " ").trim() : ""; })()`;
const groupNames = "JSON.stringify([...document.querySelectorAll('[data-side=\"debt\"] [data-group]')].map((group) => group.getAttribute('data-group')))";
const fits = "document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1 ? 'fit' : String(document.documentElement.scrollWidth)";

function typeInto(selector, value) {
  return `(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) return "";
    const set = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value").set;
    set.call(el, ${JSON.stringify(value)});
    el.dispatchEvent(new Event("input", { bubbles: true }));
    return el.value;
  })()`;
}

// SA (Dec 7): debts live on Accounts as Loans, Cards and Owed. Pinned to Nov 20, 2026 by pinAsOfScript.
test("accounts: Loans, Cards and Owed, add an owed item, a debt's detail, delete with confirmation, at 390", { skip, timeout: 240000 }, async () => {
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
    await send("Page.addScriptToEvaluateOnNewDocument", { source: pinAsOfScript() });
    const cooked = await send("Network.setCookie", { name: "joehub_session", value: cookie, url: `${base()}/`, httpOnly: true });
    assert.equal(cooked.result?.success, true);
    await send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });

    await send("Page.navigate", { url: `${base()}/finance/accounts` });
    await waitFor(send, "document.querySelector('main[data-ready=\"true\"] [data-reveal=\"accounts\"] [data-headline=\"netWorth\"]') ? 'yes' : ''", "accounts");
    // No Debts tab any more, and nothing links to the old page.
    assert.equal(await evalPage(send, "[...document.querySelectorAll('a')].some((a) => /\\/finance\\/debts/.test(a.getAttribute('href') || '') || a.innerText.trim() === 'Debts') ? 'link' : 'none'"), "none");
    assert.deepEqual(JSON.parse(await evalPage(send, groupNames)), ["Loans", "Cards"]);
    const debt0 = Number(await evalPage(send, read("data-debt")));
    const net0 = Number(await evalPage(send, read("data-net-worth")));

    // Add owed: a name, the amount left, a due date. The new item opens in its detail.
    await pointerClick(send, evalPage, "document.querySelector('[data-add-owed]')");
    await waitFor(send, "document.querySelector('[data-sheet]') && document.body.innerText.includes('Add owed') && document.querySelector('input') === document.activeElement ? 'yes' : ''", "owed form");
    await waitFor(send, settled, "owed form settled");
    await send("Input.insertText", { text: "Rent share (example)" });
    await evalPage(send, "document.querySelector('[data-sheet] input[inputmode=\"decimal\"]').focus(); 'yes'");
    await send("Input.insertText", { text: "125.00" });
    await evalPage(send, typeInto("[data-sheet] [data-owed-due]", "2026-11-27"));
    await pressLabel(send, evalPage, "Save", "document.querySelector('[data-sheet], [data-overlay=\"panel\"]')");
    await waitFor(send, "/finance\\/accounts\\/acct-/.test(location.pathname) && document.querySelector(\"[data-overlay='panel'] [data-debt-field='due']\") ? 'yes' : ''", "owed detail");
    await waitFor(send, settled, "owed detail settled");
    assert.match(await evalPage(send, field("due")), /^Due date Nov 27, 2026 Updated /);
    assert.equal(await evalPage(send, field("rate")), "Rate Unknown");
    assert.equal(await evalPage(send, field("minimum")), "Minimum payment Unknown");
    const owedId = String(await evalPage(send, "location.pathname.split('/').pop()"));

    // Back on the list: the third group, and the debt total and net worth moved by the amount.
    await pressLabel(send, evalPage, "Close");
    await waitFor(send, "location.pathname === '/finance/accounts' && !document.querySelector(\"[data-overlay='panel']\") && document.querySelector('[data-group=\"Owed\"]') ? 'yes' : ''", "owed group");
    assert.deepEqual(JSON.parse(await evalPage(send, groupNames)), ["Loans", "Cards", "Owed"]);
    assert.equal(Number(await evalPage(send, read("data-debt"))), debt0 + 12500);
    assert.equal(Number(await evalPage(send, read("data-net-worth"))), net0 - 12500);
    assert.equal(Number(await evalPage(send, "document.querySelector('[data-side=\"debt\"]').getAttribute('data-side-total')")), debt0 + 12500);
    assert.equal(Number(await evalPage(send, "document.querySelector('[data-group=\"Owed\"]').getAttribute('data-group-total')")), 12500);
    assert.match(await evalPage(send, `document.querySelector('[data-account-row="${owedId}"]').innerText`), /Rent share \(example\)[\s\S]*Manual · due Nov 27/);
    assert.equal(await evalPage(send, fits), "fit");

    // The forecast takes it out of cash on its due date.
    const forecast = JSON.parse(await evalPage(send, "fetch('/api/finance/forecast', { cache: 'no-store' }).then((r) => r.json()).then((body) => JSON.stringify(body.events.filter((event) => event.kind === 'owed')))"));
    assert.deepEqual(forecast.map((event) => [event.date, event.amountCents]), [["2026-11-27", -12500]]);

    // A loan's detail: its balance, and rate, minimum and due date, each Unknown when missing.
    await pointerClick(send, evalPage, "document.querySelector('[data-account-row=\"acct-loan\"]')");
    await waitFor(send, settled, "loan panel");
    await waitFor(send, "document.querySelector(\"[data-overlay='panel'] [data-debt-field='rate']\") ? 'yes' : ''", "loan detail");
    assert.equal(await evalPage(send, field("rate")), "Rate Unknown");
    assert.equal(await evalPage(send, field("minimum")), "Minimum payment Unknown");
    assert.equal(await evalPage(send, field("due")), "Due date Unknown");
    assert.match(await evalPage(send, "document.querySelector(\"[data-overlay='panel']\").innerText"), /\$7,600\.00/);
    await pressLabel(send, evalPage, "Close");
    await waitFor(send, "location.pathname === '/finance/accounts' && !document.querySelector(\"[data-overlay='panel']\") ? 'yes' : ''", "loan closed");

    // A loan that has the figures shows them with when they were updated.
    await send("Page.navigate", { url: `${base()}/finance/accounts/acct-student-01` });
    await waitFor(send, "document.querySelector(\"[data-overlay='panel'] [data-debt-field='rate']\") ? 'yes' : ''", "student detail");
    await waitFor(send, settled, "student settled");
    assert.match(await evalPage(send, field("rate")), /^Rate 4\.99% Updated /);
    assert.match(await evalPage(send, field("minimum")), /^Minimum payment \$30\.90 Updated /);
    assert.match(await evalPage(send, field("due")), /^Due date Dec 1, 2026 Updated /);
    await send("Page.navigate", { url: `${base()}/finance/accounts` });
    await waitFor(send, "document.querySelector('main[data-ready=\"true\"] [data-reveal=\"accounts\"]') ? 'yes' : ''", "reloaded");

    // Delete asks first: Cancel keeps it, Delete removes it, and the totals return.
    await pointerClick(send, evalPage, `document.querySelector('[data-account-row="${owedId}"]')`);
    await waitFor(send, settled, "owed panel");
    await pressLabel(send, evalPage, "Edit", "document.querySelector(\"[data-overlay='panel']\")");
    await waitFor(send, "document.querySelector('[data-sheet]') && document.body.innerText.includes('Edit owed') ? 'yes' : ''", "edit owed");
    await waitFor(send, settled, "edit settled");
    await waitFor(send, deleteSteady, "delete steady");
    await pressLabel(send, evalPage, "Delete", "document.querySelector('[data-sheet]')");
    await waitFor(send, "document.querySelector('[role=\"alertdialog\"]') ? 'yes' : ''", "confirm");
    assert.match(await evalPage(send, "document.querySelector('[role=\"alertdialog\"]').innerText"), /Delete this account\?/);
    await pressLabel(send, evalPage, "Cancel", "document.querySelector('[role=\"alertdialog\"]')");
    await waitFor(send, "document.querySelector('[role=\"alertdialog\"]') ? '' : 'yes'", "confirm closed");
    await waitFor(send, deleteSteady, "delete steady");
    await pressLabel(send, evalPage, "Delete", "document.querySelector('[data-sheet]')");
    await waitFor(send, "document.querySelector('[role=\"alertdialog\"]') ? 'yes' : ''", "confirm again");
    await pressLabel(send, evalPage, "Delete", "document.querySelector('[role=\"alertdialog\"]')");
    await waitFor(send, "location.pathname === '/finance/accounts' && !document.querySelector(\"[data-overlay='panel']\") && !document.querySelector('[data-group=\"Owed\"]') ? 'yes' : ''", "owed deleted");
    assert.equal(Number(await evalPage(send, read("data-debt"))), debt0);
    assert.equal(Number(await evalPage(send, read("data-net-worth"))), net0);
    assert.deepEqual(JSON.parse(await evalPage(send, groupNames)), ["Loans", "Cards"]);
  } finally {
    if (chrome) await stopProcess(chrome);
    if (child) await stopProcess(child);
    await release();
  }
});
