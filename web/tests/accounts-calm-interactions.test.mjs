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
      JOEHUB_SESSION_SECRET: "accounts-calm-secret-value",
    },
  });
  child = started.child;
  await waitForHttp(`${base()}/finance/accounts`, {
    child,
    log: started.log,
    accept: (response) => response.status === 200 && (response.headers.get("content-type") || "").includes("text/html"),
  });
  chrome = startChrome(chromeBin, cdp, `/tmp/chrome-accounts-calm-${process.pid}`);
  await waitForChrome(cdp, chrome);
  const logged = await fetch(`${base()}/api/session/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ username: "synthetic", password: "synthetic", device_label: "accounts-calm" }),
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

// Every figure on the screen, read from the page: the headline, each side, and each group with its rows.
const READ = `(() => {
  const head = document.querySelector('[data-headline="netWorth"]');
  const num = (el, name) => Number(el.getAttribute(name));
  const sides = [...document.querySelectorAll('[data-side]')].map((side) => ({
    key: side.getAttribute('data-side'),
    total: num(side, 'data-side-total'),
    // Joe's own groups (AE) are parent rows; the student loans start as one.
    parents: [...side.querySelectorAll('[data-group-row]')].map((row) => ({ id: row.getAttribute('data-group-row'), total: num(row, 'data-group-total') })),
    groups: [...side.querySelectorAll('[data-group]')].map((group) => ({
      name: group.getAttribute('data-group'),
      total: num(group, 'data-group-total'),
      rows: group.querySelectorAll('[data-account-row], [data-student-loans]').length,
    })),
  }));
  return JSON.stringify({
    netWorth: num(head, 'data-net-worth'),
    assets: num(head, 'data-assets'),
    debt: num(head, 'data-debt'),
    cash: num(head, 'data-cash'),
    line: head.querySelector('[data-reconcile]').innerText.trim(),
    big: head.innerText,
    sides,
  });
})()`;

const dollars = (cents) => `$${(Math.abs(cents) / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

// FO, Dec 2: Accounts answers "what do I have and what do I owe?" Net worth leads, assets − debt reconciles
// it, and the groups under Assets and Debt add up to those two figures. Pinned to Nov 20, 2026.
test("accounts: net worth that reconciles with its groups and Overview, a row opens its detail, Add, both widths", { skip, timeout: 240000 }, async () => {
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
    const view = JSON.parse(await evalPage(send, READ));

    // The headline is net worth; the line under it is assets − debt.
    assert.match(view.big, /^Net worth/);
    assert.equal(view.netWorth, view.assets - view.debt);
    assert.equal(view.line, `${dollars(view.assets)} assets − ${dollars(view.debt)} debt`);
    // Assets, then Debt, then the hidden accounts that count nowhere.
    assert.deepEqual(view.sides.map((side) => side.key), ["assets", "debt", "hidden"]);
    const [assets, debt] = view.sides;
    assert.equal(assets.total, view.assets);
    assert.equal(debt.total, view.debt);
    for (const side of [assets, debt]) {
      assert.ok(side.groups.length > 0, side.key);
      assert.equal(side.groups.reduce((sum, group) => sum + group.total, 0) + side.parents.reduce((sum, row) => sum + row.total, 0), side.total, side.key);
      for (const group of side.groups) assert.ok(group.rows > 0, group.name);
    }
    assert.deepEqual(debt.groups.map((group) => group.name), ["Credit cards", "Loans"]);
    const cashGroups = assets.groups.filter((group) => group.name === "Checking" || group.name === "Savings");
    assert.equal(cashGroups.reduce((sum, group) => sum + group.total, 0), view.cash);

    // Overview's Net worth, Cash and Debt cards show the same figures for the same accounts.
    const cards = JSON.parse(
      await evalPage(
        send,
        "fetch('/api/finance/overview', { cache: 'no-store' }).then((r) => r.json()).then((body) => JSON.stringify(Object.fromEntries(body.metrics.cards.map((card) => [card.key, card.valueCents]))))",
      ),
    );
    assert.equal(cards.netWorth, view.netWorth);
    assert.equal(cards.cash, view.cash);
    assert.equal(cards.debt, view.debt);

    // Stale stays visible but quiet in each row's muted line; one warn line under the headline sums it up.
    const stale = JSON.parse(
      await evalPage(
        send,
        "(() => { const rows = [...document.querySelectorAll('[data-stale]')]; const el = rows[0]; if (!el) return JSON.stringify({ found: false }); const own = getComputedStyle(el); const sum = document.querySelector('[data-headline=\"netWorth\"] [data-stale-summary]'); const muted = getComputedStyle(document.querySelector('[data-reconcile]')).color; return JSON.stringify({ found: true, text: el.innerText, bg: own.backgroundColor, colored: rows.some((row) => getComputedStyle(row).color !== getComputedStyle(row.parentElement).color), rows: rows.length, count: sum ? Number(sum.getAttribute('data-stale-summary')) : 0, line: sum ? sum.innerText.trim() : '', warn: sum ? getComputedStyle(sum).color !== muted : false }); })()",
      ),
    );
    assert.equal(stale.found, true);
    assert.equal(stale.text, "Stale");
    assert.equal(stale.bg, "rgba(0, 0, 0, 0)");
    assert.equal(stale.colored, false, "row Stale is muted");
    assert.ok(stale.rows > 0);
    // The summary counts every stale balance, including the student loans folded into the Debts row.
    const staleInData = await evalPage(send, "fetch('/api/finance/accounts', { cache: 'no-store' }).then((r) => r.json()).then((body) => body.accounts.filter((account) => account.stale).length)");
    assert.ok(stale.count >= stale.rows);
    assert.equal(stale.count, staleInData);
    assert.match(stale.line, new RegExp(`^${stale.count} balances? not updated since [A-Z][a-z]{2} \\d{1,2}$`));
    assert.equal(stale.warn, true, "the summary line is the one warn line");
    assert.equal(await evalPage(send, fits), "fit");

    // A row opens its account in the side panel, with its transactions; closing returns to the list.
    await pointerClick(send, evalPage, "document.querySelector('[data-account-row=\"acct-checking\"]')");
    await waitFor(send, settled, "checking panel");
    await waitFor(
      send,
      "(() => { const panel = document.querySelector(\"[data-overlay='panel']\"); return panel && panel.innerText.includes('Everyday checking') && panel.innerText.includes('Recent') && panel.querySelector(\"[aria-label='Hide from net worth']\") ? 'yes' : ''; })()",
      "checking detail",
    );
    assert.match(String(await evalPage(send, "location.pathname")), /\/finance\/accounts\/acct-checking$/);
    // A failed hide/show (here a thrown fetch) says so inside the panel, where a phone can see it.
    await evalPage(send, "window.__fetch = window.fetch; window.fetch = (input, init) => init && init.method === 'PATCH' ? Promise.reject(new TypeError('Failed to fetch')) : window.__fetch(input, init); 'yes'");
    await pressLabel(send, evalPage, "Hide from net worth", "document.querySelector(\"[data-overlay='panel']\")");
    await waitFor(send, "(() => { const el = document.querySelector(\"[data-overlay='panel'] [data-hide-error]\"); if (!el) return ''; const r = el.getBoundingClientRect(); return el.innerText.trim() === 'Couldn’t update that account.' && r.top >= 0 && r.bottom <= window.innerHeight ? 'yes' : ''; })()", "panel error");
    assert.equal(await evalPage(send, "document.querySelector(\"[data-overlay='panel'] [role='switch']\").getAttribute('aria-checked')"), "false");
    await evalPage(send, "window.fetch = window.__fetch; 'yes'");
    await pressLabel(send, evalPage, "Close");
    await waitFor(send, "location.pathname === '/finance/accounts' && !document.querySelector(\"[data-overlay='panel']\") && document.querySelector('[data-headline=\"netWorth\"]') ? 'yes' : ''", "closed");

    // Add is the header's one action and opens the add form.
    await pressLabel(send, evalPage, "Add a manual account");
    await waitFor(send, "document.querySelector('[data-sheet]') && document.body.innerText.includes('Add account') && document.querySelector('input') === document.activeElement ? 'yes' : ''", "add form");
    // The sheet enters in two steps: it mounts parked off-screen (data-state "enter", no transition yet), then
    // slides in once data-state is "open". Wait for "open" with the slide finished, as a person would, not merely
    // for no animation (true while still parked). The slim header's baseline row sits up to 0.5px above the top.
    await waitFor(send, settled, "add form settled");
    assert.equal(await evalPage(send, "(() => { const cancel = [...document.querySelector('[data-sheet]').querySelectorAll('button')].find((el) => el.innerText.trim() === 'Cancel'); const r = cancel.getBoundingClientRect(); return r.left >= 0 && r.right <= window.innerWidth && r.top >= -1 && r.bottom <= window.innerHeight ? 'yes' : JSON.stringify([r.left, r.right, r.top, r.bottom]); })()"), "yes");
    await pressLabel(send, evalPage, "Cancel");
    await waitFor(send, "document.querySelector('[data-sheet]') ? '' : 'yes'", "add closed");

    // Desktop: Overview's 600px column, the panel opening to its right, no sideways scroll.
    await send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
    await send("Page.navigate", { url: `${base()}/finance/accounts` });
    await waitFor(send, "document.querySelector('main[data-ready=\"true\"] [data-reveal=\"accounts\"]') ? 'yes' : ''", "desktop accounts");
    assert.equal(await evalPage(send, fits), "fit");
    const column = await evalPage(send, "Math.round(document.querySelector('[data-reveal=\"accounts\"]').parentElement.getBoundingClientRect().width)");
    assert.ok(column <= 600, `column ${column}px`);
    assert.equal(await evalPage(send, "document.querySelector(\"[data-overlay='panel']\") ? 'panel' : 'none'"), "none");
    await pointerClick(send, evalPage, "document.querySelector('[data-account-row=\"acct-card\"]')");
    await waitFor(send, settled, "desktop panel");
    const sideBySide = JSON.parse(
      await evalPage(
        send,
        "(() => { const list = document.querySelector('[data-reveal=\"accounts\"]').getBoundingClientRect(); const panel = document.querySelector(\"[data-overlay='panel']\").getBoundingClientRect(); return JSON.stringify({ listRight: list.right, panelLeft: panel.left, panelRight: panel.right, width: window.innerWidth }); })()",
      ),
    );
    assert.ok(sideBySide.panelLeft >= sideBySide.listRight - 1, JSON.stringify(sideBySide));
    assert.ok(sideBySide.panelRight <= sideBySide.width + 1, JSON.stringify(sideBySide));
    // The header's Add sits in the same column, so the open panel never covers it, even pinned to the top after a scroll.
    const addClear = JSON.parse(
      await evalPage(
        send,
        "(() => { const add = document.querySelector(\"[aria-label='Add a manual account']\").getBoundingClientRect(); const panel = document.querySelector(\"[data-overlay='panel']\").getBoundingClientRect(); return JSON.stringify({ addRight: add.right, panelLeft: panel.left }); })()",
      ),
    );
    assert.ok(addClear.addRight <= addClear.panelLeft, JSON.stringify(addClear));
    await pressLabel(send, evalPage, "Add a manual account");
    await waitFor(send, "(() => { const panel = document.querySelector(\"[data-overlay='panel']\"); return panel && panel.innerText.includes('Add account') && document.querySelector('input') === document.activeElement ? 'yes' : ''; })()", "desktop add with a panel open");
    assert.equal(await evalPage(send, fits), "fit");
  } finally {
    if (chrome) await stopProcess(chrome);
    if (child) await stopProcess(child);
    await release();
  }
});
