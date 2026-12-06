import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { acquireBrowserLock, reservePort, spawnLogged, startChrome, stopProcess, waitForChrome, waitForHttp } from "./support/harness.mjs";
import { pinAsOfScript } from "./support/as-of.mjs";
import { pointerClick, pressLabel } from "./support/pointer.mjs";
import { billsView, nextLine } from "../lib/bills-view.mjs";
import { billsRowSummary } from "../lib/overview-rows.mjs";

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

const ready = "document.querySelector('main[data-ready=\"true\"] [data-reveal=\"bills\"] [data-headline=\"monthly\"]') ? 'yes' : ''";

// Every figure on the screen, read from the page: the headline, its line, and each group with its rows.
const READ = `(() => {
  const head = document.querySelector('[data-headline="monthly"]');
  return JSON.stringify({
    monthly: Number(head.getAttribute('data-monthly')),
    count: Number(head.getAttribute('data-count')),
    big: head.innerText,
    next: head.querySelector('[data-next]').innerText.trim(),
    nextId: head.querySelector('[data-next]').getAttribute('data-next'),
    groups: [...document.querySelectorAll('[data-group]')].map((group) => ({
      name: group.getAttribute('data-group'),
      total: Number(group.getAttribute('data-group-total')),
      rows: [...group.querySelectorAll('[data-bill-row]')].map((row) => row.getAttribute('data-bill-row')),
      lines: [...group.querySelectorAll('[data-bill-line]')].map((el) => el.innerText.trim()),
    })),
    paidControls: document.querySelectorAll('[data-paid-check], [role=switch], [role=checkbox]').length,
    text: document.querySelector('main').innerText,
  });
})()`;

const API = "fetch('/api/finance/bills', { cache: 'no-store' }).then((r) => r.json()).then((body) => JSON.stringify(body))";

// FO, reworked Dec 2 from Joe: Bills is the list of recurring autopay bills. The monthly cost leads, the next
// autopay is under it, and rows are grouped by when they next autopay. Pinned to Nov 20, 2026 (a Friday; the
// week is Nov 16–22).
test("bills: the monthly cost and next autopay match Overview, groups by next autopay, a row opens its detail, Add, both widths", { skip, timeout: 240000 }, async () => {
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
    const body = JSON.parse(await evalPage(send, API));
    const expected = billsView(body.bills, body.today);
    assert.equal(body.today, "2026-11-20");

    // The headline is the monthly cost of every bill, the same figure Overview's Bills row shows.
    assert.match(view.big, /^Recurring bills/);
    assert.match(view.big, /a month/);
    assert.equal(view.monthly, expected.monthlyCents);
    assert.equal(view.monthly, billsRowSummary(body.bills, body.today).monthlyCents);
    assert.equal(view.count, body.bills.length);
    // Seeds on Nov 20: Lawn (weekly, Nov 13) and Internet (Nov 20) autopay today.
    assert.match(view.next, /^Next: .+ \(example\), Nov 20$/);
    assert.equal(view.next, nextLine(expected, body.today));

    // Groups by next autopay, in order; each subtotal is its rows' next charges; every bill is listed once.
    assert.deepEqual(view.groups.map((group) => group.name), expected.sections.map((section) => section.name));
    assert.deepEqual(view.groups.map((group) => group.name), ["This week", "Next month", "Later"]);
    const amount = (id) => Math.abs(body.bills.find((bill) => bill.id === id).amountCents);
    for (const group of view.groups) assert.equal(group.rows.reduce((sum, id) => sum + amount(id), 0), group.total, group.name);
    assert.equal(view.groups.flatMap((group) => group.rows).length, body.bills.length);
    assert.deepEqual(view.groups.find((group) => group.name === "This week").rows.sort(), ["bill-internet", "bill-lawn"]);
    // City Water's Nov 9 has passed and was never marked paid: it shows its next autopay, not overdue.
    const water = view.groups.find((group) => group.rows.includes("bill-water"));
    assert.equal(water.name, "Next month");
    assert.ok(water.lines[water.rows.indexOf("bill-water")].startsWith("Autopays Dec 9 · Monthly"));
    assert.doesNotMatch(view.text, /overdue|Paid\b(?! from)/i);
    assert.equal(view.paidControls, 0, "no manual paid controls");
    assert.equal(await evalPage(send, fits), "fit");

    // A row opens its bill in the side panel, once the rows have settled; closing returns to the list.
    const target = "bill-internet";
    await waitFor(send, `document.querySelector('[data-bill-row="${target}"]') && !document.querySelector('[aria-busy="true"]') ? 'yes' : ''`, "rows settled");
    await pointerClick(send, evalPage, `document.querySelector('[data-bill-row="${target}"]')`);
    await waitFor(send, settled, "bill panel");
    await waitFor(
      send,
      `(() => { const panel = document.querySelector("[data-overlay='panel']"); const detail = panel && panel.querySelector('[data-bill-detail="${target}"]'); return detail && detail.innerText.includes('Autopays Nov 20') && detail.innerText.includes('Next autopay') && detail.innerText.includes('Paid from') && !panel.querySelector("[role='switch']") ? 'yes' : ''; })()`,
      "bill detail",
    );
    assert.match(String(await evalPage(send, "location.pathname")), new RegExp(`/finance/bills/${target}$`));
    await pressLabel(send, evalPage, "Close");
    await waitFor(send, `location.pathname === '/finance/bills' && !document.querySelector("[data-overlay='panel']") ? 'yes' : ''`, "closed");

    // Overview's Bills row says the same: the monthly cost and the next autopay.
    await send("Page.navigate", { url: `${base()}/finance` });
    await waitFor(send, "document.querySelector('[data-row=\"bills\"]')?.innerText.includes('next ') ? 'yes' : ''", "overview bills row");
    const row = String(await evalPage(send, "document.querySelector('[data-row=\"bills\"]').innerText"));
    const dollars = `$${(view.monthly / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
    assert.ok(row.includes(dollars), `${row} has ${dollars}`);
    assert.ok(row.includes(view.next.replace(/^Next: /, "next ")), row);

    // Desktop: the 600px column, the panel opening to its right, Add reachable with it open, no sideways scroll.
    await send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
    await send("Page.navigate", { url: `${base()}/finance/bills` });
    await waitFor(send, ready, "desktop bills");
    assert.equal(await evalPage(send, fits), "fit");
    const column = await evalPage(send, "Math.round(document.querySelector('[data-reveal=\"bills\"]').parentElement.getBoundingClientRect().width)");
    assert.ok(column <= 600, `column ${column}px`);
    assert.equal(await evalPage(send, "document.querySelector(\"[data-overlay='panel']\") ? 'panel' : 'none'"), "none");
    await waitFor(send, `document.querySelector('[data-bill-row="${target}"]') && !document.querySelector('[aria-busy="true"]') ? 'yes' : ''`, "desktop rows settled");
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
