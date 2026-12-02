import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { acquireBrowserLock, reservePort, spawnLogged, startChrome, stopProcess, waitForChrome, waitForHttp } from "./support/harness.mjs";
import { pinAsOfScript } from "./support/as-of.mjs";
import { pointerClick, pressLabel } from "./support/pointer.mjs";
import { billsDueSummary } from "../lib/overview-rows.mjs";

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
      JOEHUB_SESSION_SECRET: "bills-calm-secret-value",
    },
  });
  child = started.child;
  await waitForHttp(`${base()}/finance/bills`, {
    child,
    log: started.log,
    accept: (response) => response.status === 200 && (response.headers.get("content-type") || "").includes("text/html"),
  });
  chrome = startChrome(chromeBin, cdp, `/tmp/chrome-bills-calm-${process.pid}`);
  await waitForChrome(cdp, chrome);
  const logged = await fetch(`${base()}/api/session/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ username: "synthetic", password: "synthetic", device_label: "bills-calm" }),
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

const settled = `(() => {
  const panel = document.querySelector("[data-overlay='panel']");
  if (!panel || panel.getAttribute("data-state") !== "open") return "";
  return panel.getAnimations({ subtree: true }).some((animation) => animation.playState === "running") ? "" : "yes";
})()`;

const fits = "document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1 ? 'fit' : String(document.documentElement.scrollWidth)";

const ready = "document.querySelector('main[data-ready=\"true\"] [data-reveal=\"bills\"] [data-headline=\"due\"]') ? 'yes' : ''";

// Every figure on the screen, read from the page: the headline, its line, and each group with its rows.
const READ = `(() => {
  const head = document.querySelector('[data-headline="due"]');
  const num = (el, name) => Number(el.getAttribute(name));
  return JSON.stringify({
    due: num(head, 'data-due'),
    overdue: num(head, 'data-overdue'),
    week: num(head, 'data-week'),
    laterMonth: num(head, 'data-later-month'),
    big: head.innerText,
    line: head.querySelector('[data-reconcile]').innerText.trim(),
    lineColor: getComputedStyle(head.querySelector('[data-reconcile]')).color,
    warn: [...head.querySelectorAll('[data-overdue-summary]')].map((el) => ({ text: el.innerText.trim(), color: getComputedStyle(el).color })),
    groups: [...document.querySelectorAll('[data-group]')].map((group) => ({
      name: group.getAttribute('data-group'),
      total: num(group, 'data-group-total'),
      rows: [...group.querySelectorAll('[data-bill-row]')].map((row) => row.getAttribute('data-bill-row')),
    })),
    rowColors: [...document.querySelectorAll('[data-bill-line]')].map((el) => getComputedStyle(el).color),
  });
})()`;

const API = "fetch('/api/finance/bills', { cache: 'no-store' }).then((r) => r.json()).then((body) => JSON.stringify(body.bills))";

const dollars = (cents) => `$${(Math.abs(cents) / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

function checkReconciles(view, bills) {
  const amount = (id) => Math.abs(bills.find((bill) => bill.id === id)?.amountCents || 0);
  const group = (name) => view.groups.find((item) => item.name === name) || { total: 0, rows: [] };
  // The headline is the same billsDueSummary Overview's Bills row shows.
  assert.equal(view.due, billsDueSummary(bills).dueCents);
  assert.equal(view.overdue + view.week, view.due);
  assert.equal(group("Overdue").total, view.overdue);
  assert.equal(group("Due this week").total, view.week);
  assert.equal(group("Later this month").total, view.laterMonth);
  // Each group's subtotal is its rows, and every listed bill is in exactly one group.
  for (const item of view.groups) assert.equal(item.rows.reduce((sum, id) => sum + amount(id), 0), item.total, item.name);
  assert.equal(view.groups.flatMap((item) => item.rows).length, bills.length);
  // Paid bills are listed under Paid and count in nothing above.
  for (const id of group("Paid").rows) assert.equal(bills.find((bill) => bill.id === id).paid, true, id);
  for (const item of view.groups.filter((entry) => entry.name !== "Paid")) for (const id of item.rows) assert.equal(bills.find((bill) => bill.id === id).paid, false, id);
}

// FO, Dec 2: Bills answers "what do I have to pay, and when?" Due this week (overdue included) leads, the line
// under it reconciles, and the groups add up to it. Pinned to Nov 20, 2026 (a Friday; the week is Nov 16–22).
test("bills: due this week that reconciles with its groups and Overview, a row opens its detail, mark paid, Add, both widths", { skip, timeout: 240000 }, async () => {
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

    await send("Page.navigate", { url: `${base()}/finance/bills` });
    await waitFor(send, ready, "bills");
    const view = JSON.parse(await evalPage(send, READ));
    const bills = JSON.parse(await evalPage(send, API));
    assert.match(view.big, /^Due this week/);
    assert.deepEqual(
      view.groups.map((item) => item.name),
      ["Overdue", "Due this week", "Later this month", "Later", "Paid"].filter((name) => view.groups.some((item) => item.name === name)),
    );
    assert.ok(view.groups.some((item) => item.name === "Overdue"), "the seed has overdue bills on Nov 20");
    assert.ok(view.groups.some((item) => item.name === "Due this week"), "and one due this week");
    checkReconciles(view, bills);
    assert.ok(view.line.startsWith(`${dollars(view.week)} this week + ${dollars(view.overdue)} overdue`), view.line);
    // Overdue is warn once, in the summary line; every row's line stays muted.
    assert.equal(view.warn.length, 1);
    assert.match(view.warn[0].text, /^\d+ bills? overdue since [A-Z][a-z]{2} \d{1,2}$/);
    assert.notEqual(view.warn[0].color, view.lineColor);
    assert.ok(view.rowColors.every((color) => color === view.lineColor), "row lines are muted");
    assert.equal(await evalPage(send, fits), "fit");

    // A row opens its bill in the side panel; closing returns to the list.
    const target = view.groups.find((item) => item.name === "Due this week").rows[0];
    const targetCents = Math.abs(bills.find((bill) => bill.id === target).amountCents);
    await pointerClick(send, evalPage, `document.querySelector('[data-bill-row="${target}"]')`);
    await waitFor(send, settled, "bill panel");
    await waitFor(
      send,
      `(() => { const panel = document.querySelector("[data-overlay='panel']"); return panel && panel.querySelector('[data-bill-detail="${target}"]') && panel.innerText.includes('Paid from') && panel.querySelector("[aria-label='Paid']") ? 'yes' : ''; })()`,
      "bill detail",
    );
    assert.match(String(await evalPage(send, "location.pathname")), new RegExp(`/finance/bills/${target}$`));
    await pressLabel(send, evalPage, "Close");
    await waitFor(send, `location.pathname === '/finance/bills' && !document.querySelector("[data-overlay='panel']") ? 'yes' : ''`, "closed");

    // Marking it paid from the row moves it to Paid and takes it out of the totals; unmarking puts it back.
    // Closing the panel returns to the list, which can reload; wait for the row's check before tapping it.
    await waitFor(send, `document.querySelector('[data-paid-check="${target}"]') && !document.querySelector('[aria-busy="true"]') ? 'yes' : ''`, "row check back");
    await pointerClick(send, evalPage, `document.querySelector('[data-paid-check="${target}"]')`);
    await waitFor(send, `document.querySelector('[data-group="Paid"] [data-bill-row="${target}"]') ? 'yes' : ''`, "moved to Paid");
    const paid = JSON.parse(await evalPage(send, READ));
    assert.equal(paid.due, view.due - targetCents);
    assert.equal(paid.week, view.week - targetCents);
    checkReconciles(paid, JSON.parse(await evalPage(send, API)));
    await pointerClick(send, evalPage, `document.querySelector('[data-paid-check="${target}"]')`);
    await waitFor(send, `document.querySelector('[data-group="Due this week"] [data-bill-row="${target}"]') ? 'yes' : ''`, "back to due");
    assert.equal(JSON.parse(await evalPage(send, READ)).due, view.due);

    // Desktop: the 600px column, the panel opening to its right, Add reachable with it open, no sideways scroll.
    await send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
    await send("Page.navigate", { url: `${base()}/finance/bills` });
    await waitFor(send, ready, "desktop bills");
    assert.equal(await evalPage(send, fits), "fit");
    const column = await evalPage(send, "Math.round(document.querySelector('[data-reveal=\"bills\"]').parentElement.getBoundingClientRect().width)");
    assert.ok(column <= 600, `column ${column}px`);
    assert.equal(await evalPage(send, "document.querySelector(\"[data-overlay='panel']\") ? 'panel' : 'none'"), "none");
    await pointerClick(send, evalPage, `document.querySelector('[data-bill-row="${target}"]')`);
    await waitFor(send, settled, "desktop panel");
    const sideBySide = JSON.parse(
      await evalPage(
        send,
        "(() => { const list = document.querySelector('[data-reveal=\"bills\"]').getBoundingClientRect(); const panel = document.querySelector(\"[data-overlay='panel']\").getBoundingClientRect(); const add = document.querySelector(\"[aria-label='Add a bill']\").getBoundingClientRect(); return JSON.stringify({ listRight: list.right, panelLeft: panel.left, panelRight: panel.right, addRight: add.right, width: window.innerWidth }); })()",
      ),
    );
    assert.ok(sideBySide.panelLeft >= sideBySide.listRight - 1, JSON.stringify(sideBySide));
    assert.ok(sideBySide.panelRight <= sideBySide.width + 1, JSON.stringify(sideBySide));
    assert.ok(sideBySide.addRight <= sideBySide.panelLeft, JSON.stringify(sideBySide));
    assert.equal(await evalPage(send, fits), "fit");
    await pressLabel(send, evalPage, "Add a bill");
    await waitFor(send, "(() => { const panel = document.querySelector(\"[data-overlay='panel']\"); return panel && panel.innerText.includes('Add a bill') && document.querySelector('[data-autofocus]') === document.activeElement ? 'yes' : ''; })()", "desktop add with a panel open");
    assert.equal(await evalPage(send, fits), "fit");
  } finally {
    if (chrome) await stopProcess(chrome);
    if (child) await stopProcess(child);
    await release();
  }
});
