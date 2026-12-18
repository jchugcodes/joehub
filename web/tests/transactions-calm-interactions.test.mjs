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
      JOEHUB_SESSION_SECRET: "transactions-browser-secret-value",
    },
  });
  child = started.child;
  await waitForHttp(`${base()}/finance/spending`, {
    child,
    log: started.log,
    accept: (response) => response.status === 200 && (response.headers.get("content-type") || "").includes("text/html"),
  });
  chrome = startChrome(chromeBin, cdp, `/tmp/chrome-txns-${process.pid}`);
  await waitForChrome(cdp, chrome);
  const logged = await fetch(`${base()}/api/session/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ username: "synthetic", password: "synthetic", device_label: "transactions-browser" }),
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

function setField(id, value) {
  return `(() => {
    const el = document.getElementById(${JSON.stringify(id)});
    if (!el) return "";
    const set = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value").set;
    set.call(el, ${JSON.stringify(value)});
    el.dispatchEvent(new Event("input", { bubbles: true }));
    return el.value;
  })()`;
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

function setText(id, value) {
  return `(() => {
    const el = document.getElementById(${JSON.stringify(id)});
    if (!el) return "";
    const proto = el instanceof HTMLTextAreaElement ? window.HTMLTextAreaElement.prototype : window.HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, "value").set.call(el, ${JSON.stringify(value)});
    el.dispatchEvent(new Event("input", { bubbles: true }));
    return el.value;
  })()`;
}

const still = "!document.getAnimations().some((animation) => animation.playState === 'running' && animation.effect && animation.effect.getTiming().iterations !== Infinity)";
// FX: a row opens one sheet. It rises on a phone and slides in from the right at 1280; settled means still and on screen.
const sheetSettled = `(() => {
  const panel = document.querySelector("[data-txn-sheet] [role=dialog]");
  if (!panel || !(${still})) return "";
  const box = panel.getBoundingClientRect();
  return box.width > 200 && box.left >= -1 && box.right <= window.innerWidth + 2 && box.top >= -1 && box.top < window.innerHeight - 100 ? "yes" : "";
})()`;
const closed = "!document.querySelector('[data-txn-sheet]') && !location.search.includes('txn=') ? 'yes' : ''";
const inSheet = "document.querySelector('[data-txn-sheet]')";
const row = (payee) => `[...document.querySelectorAll('[data-txn]')].find((el) => el.getAttribute('aria-label') === ${JSON.stringify(payee)})`;
const WEEK = "2026-11-09";
const api = (path) => `fetch(${JSON.stringify(path)}, { cache: 'no-store' }).then((response) => response.json())`;
const hidePortal = "document.querySelectorAll('nextjs-portal').forEach((node) => node.style.setProperty('display', 'none', 'important')); 'yes'";

async function openRow(send, payee) {
  await waitFor(send, `${row(payee)} ? 'yes' : ''`, `row ${payee}`);
  await pointerClick(send, evalPage, row(payee));
  await waitFor(send, `document.getElementById('txn-payee')?.value === ${JSON.stringify(payee)} ? 'yes' : ''`, `sheet ${payee}`);
  await waitFor(send, sheetSettled, `sheet settled ${payee}`);
}

async function save(send) {
  await pressLabel(send, evalPage, "Save", inSheet);
  await waitFor(send, closed, "saved and closed");
}

async function lead(send) {
  return JSON.parse(await evalPage(send, `(() => {
    const head = document.querySelector('[data-headline="transactions"]');
    const bars = [...document.querySelectorAll('[data-bar]')].map((el) => ({ date: el.getAttribute('data-bar'), cents: Number(el.getAttribute('data-cents')) }));
    const days = [...document.querySelectorAll('[data-day]')].map((el) => ({ date: el.getAttribute('data-day'), cents: Number(el.getAttribute('data-day-cents')) }));
    return JSON.stringify({ spent: Number(head?.getAttribute('data-spent')), figure: Number(head?.getAttribute('data-figure')), count: Number(head?.getAttribute('data-count')), rows: document.querySelectorAll('[data-txn]').length, bars, days });
  })()`));
}

const spentIs = (cents) => `Number(document.querySelector('[data-headline="transactions"]')?.getAttribute('data-spent')) === ${cents} ? 'yes' : ''`;

test("activity: seven days of bars that reconcile with the list and Spending, filters that combine, and one sheet that fixes a row", { timeout: 300000, skip }, async () => {
  const cookie = await boot();
  try {
    const { send, ws } = await attach(cookie);
    await send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });

    // A failed first load shows Retry, and Retry brings the window.
    await send("Fetch.enable", { patterns: [{ urlPattern: "*/api/finance/transactions?*" }] });
    let failures = 0;
    const failFirst = (event) => {
      const message = JSON.parse(event.data);
      if (message.method !== "Fetch.requestPaused") return;
      const id = message.params.requestId;
      // Only the window load fails; the review-count request passes through.
      if (message.params.request.url.includes("review=1")) { void send("Fetch.continueRequest", { requestId: id }); return; }
      failures += 1;
      void send(failures === 1 ? "Fetch.failRequest" : "Fetch.continueRequest", failures === 1 ? { requestId: id, errorReason: "Failed" } : { requestId: id });
    };
    ws.addEventListener("message", failFirst);
    // An old week link shows that week's seven days.
    await send("Page.navigate", { url: `${base()}/finance/transactions?week=${WEEK}` });
    await waitFor(send, "document.querySelector('[data-transactions=\"error\"] [data-state=\"error\"]') ? 'yes' : ''", "load error");
    await evalPage(send, hidePortal);
    await send("Fetch.disable");
    ws.removeEventListener("message", failFirst);
    await pressLabel(send, evalPage, "Retry");
    await waitFor(send, "document.querySelector('[data-transactions=\"list\"]') && document.querySelector('[data-headline=\"transactions\"]') ? 'yes' : ''", "list after retry");
    await fit(send, 390, 844);

    // The figure is the week's spending, the same as Spending's week; the bars add up to it, and each day's
    // total on the list is its bar.
    const first = await lead(send);
    const spending = await evalPage(send, `${api(`/api/finance/categories?period=week&week=${WEEK}`)}.then((body) => body.spentCents)`);
    assert.ok(first.spent > 0, JSON.stringify(first));
    assert.equal(first.spent, spending);
    assert.equal(first.figure, first.spent);
    assert.deepEqual(first.bars.map((bar) => bar.date), ["2026-11-09", "2026-11-10", "2026-11-11", "2026-11-12", "2026-11-13", "2026-11-14", "2026-11-15"]);
    assert.equal(first.bars.reduce((sum, bar) => sum + bar.cents, 0), first.spent);
    for (const day of first.days) assert.equal(day.cents, first.bars.find((bar) => bar.date === day.date).cents, day.date);
    assert.equal(first.rows, first.count);
    assert.deepEqual(first.days.map((day) => day.date), [...first.days.map((day) => day.date)].sort().reverse());
    // The last day is ink until another is picked.
    assert.equal(await evalPage(send, "document.querySelector('[data-bar=\"2026-11-15\"]').getAttribute('data-on')"), "true");

    // Each row: the bucket icon in its color, the name and the amount. An unsorted Ledger row's icon is dashed.
    assert.match(String(await evalPage(send, `${row("Joe's Pizza")}?.innerText || ''`)), /^Joe's Pizza\s+\$32\.40\s+Dining Out\??$/);
    assert.equal(await evalPage(send, `${row("Joe's Pizza")}.querySelectorAll('.ds-ico svg').length`), 1);
    assert.equal(await evalPage(send, `${row("Shell (example)")}.getAttribute('data-unsorted')`), "true");
    assert.equal(await evalPage(send, `getComputedStyle(${row("Shell (example)")}.querySelector('.ds-ico')).borderStyle`), "dashed");
    assert.match(String(await evalPage(send, `${row("Shell (example)")}.innerText`)), /Gas & Transport\?/);
    // Money in reads with a plus.
    assert.match(String(await evalPage(send, `${row("Payroll (example)")}.innerText`)), /\+\$2,350\.00/);

    // Tap a bar: the list is that day, the figure is its bar; tap it again to clear.
    await pointerClick(send, evalPage, "document.querySelector('[data-bar=\"2026-11-10\"]')");
    await waitFor(send, "new URLSearchParams(location.search).get('day') === '2026-11-10' ? 'yes' : ''", "day picked");
    const tue = await lead(send);
    assert.deepEqual(tue.days.map((day) => day.date), ["2026-11-10"]);
    assert.equal(tue.figure, first.bars.find((bar) => bar.date === "2026-11-10").cents);
    assert.equal(await evalPage(send, "document.querySelector('[data-bar=\"2026-11-15\"]').getAttribute('data-on')"), "false");
    // A chip narrows it further: day and bucket together.
    await pointerClick(send, evalPage, "document.querySelector('[data-chip=\"dining-out\"]')");
    await waitFor(send, "new URLSearchParams(location.search).get('bucket') === 'dining-out' && [...document.querySelectorAll('[data-txn]')].every((el) => el.innerText.includes('Dining Out')) ? 'yes' : ''", "day and dining");
    assert.ok(await evalPage(send, "document.querySelectorAll('[data-txn]').length") >= 1);
    assert.deepEqual((await lead(send)).days.map((day) => day.date), ["2026-11-10"]);
    // A search word that fits nothing: the empty state, and one tap clears every filter.
    await evalPage(send, `(() => { const el = document.getElementById('txn-search'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, 'zzzz nothing'); el.dispatchEvent(new Event('input', { bubbles: true })); return 'yes'; })()`);
    await waitFor(send, "[...document.querySelectorAll('[data-state=\"empty\"] button')].some((el) => el.innerText.trim() === 'Clear filters') ? 'yes' : ''", "no matches");
    await pointerClick(send, evalPage, "[...document.querySelectorAll('[data-state=\"empty\"] button')].find((el) => el.innerText.trim() === 'Clear filters')");
    await waitFor(send, `!/[?&](q|day|bucket)=/.test(location.search) && document.getElementById('txn-search').value === '' && document.querySelectorAll('[data-txn]').length === ${first.rows} ? 'yes' : ''`, "cleared");
    // The chip alone, then Clear in the chip row.
    await pointerClick(send, evalPage, "document.querySelector('[data-chip=\"groceries\"]')");
    await waitFor(send, "document.querySelector('[data-chip=\"groceries\"]').getAttribute('aria-pressed') === 'true' && [...document.querySelectorAll('[data-txn]')].every((el) => el.innerText.includes('Groceries')) ? 'yes' : ''", "groceries chip");
    await pointerClick(send, evalPage, "document.querySelector('[data-chip=\"clear\"]')");
    await waitFor(send, `document.querySelectorAll('[data-txn]').length === ${first.rows} && !document.querySelector('[data-chip="clear"]') ? 'yes' : ''`, "chip cleared");

    // The sheet: rename, tags and note in one save; the money does not move.
    await openRow(send, "Joe's Pizza");
    assert.equal(await evalPage(send, "document.querySelector('[data-sheet-amount]').innerText"), "$32.40");
    assert.equal(await evalPage(send, setText("txn-payee", "Sample Pizza Night")), "Sample Pizza Night");
    assert.equal(await evalPage(send, setText("txn-tags", "date night, #Sample, Date Night")), "date night, #Sample, Date Night");
    assert.equal(await evalPage(send, setText("txn-note", "Fictional note for the test")), "Fictional note for the test");
    await save(send);
    await waitFor(send, `${row("Sample Pizza Night")} ? 'yes' : ''`, "renamed row");
    const saved = JSON.parse(await evalPage(send, `${api(`/api/finance/transactions/fin-pizza`)}.then((body) => JSON.stringify({ payee: body.payee, note: body.note, tags: body.tags, amountCents: body.amountCents, category: body.category }))`));
    assert.deepEqual(saved, { payee: "Sample Pizza Night", note: "Fictional note for the test", tags: ["date night", "Sample"], amountCents: -3240, category: "dining-out" });
    assert.equal((await lead(send)).spent, first.spent);

    // Close (Cancel) leaves an edit unsaved; a row entered by hand is already sorted, so no change means nothing to save.
    await openRow(send, "Sample Pizza Night");
    assert.equal(await evalPage(send, "document.querySelector('[data-txn-save]').disabled ? 'yes' : 'no'"), "yes");
    assert.equal(await evalPage(send, setText("txn-note", "Not kept")), "Not kept");
    await pressLabel(send, evalPage, "Close", inSheet);
    await waitFor(send, closed, "cancelled");
    assert.equal(await evalPage(send, `${api(`/api/finance/transactions/fin-pizza`)}.then((body) => body.note)`), "Fictional note for the test");
    // Back (the iPhone swipe) closes the sheet too.
    await openRow(send, "Sample Pizza Night");
    assert.equal(await evalPage(send, "document.getElementById('txn-note').value"), "Fictional note for the test");
    await evalPage(send, "history.back(); 'yes'");
    await waitFor(send, closed, "back closes");

    // Saving an unsorted Ledger row as it is counts as sorting it: it leaves the Sort count, its icon fills in.
    const queuedBefore = await evalPage(send, `${api("/api/finance/transactions?review=1")}.then((body) => body.count)`);
    await openRow(send, "Shell (example)");
    assert.equal(await evalPage(send, "document.querySelector('[data-txn-save]').disabled ? 'yes' : 'no'"), "no");
    await save(send);
    await waitFor(send, `${row("Shell (example)")}?.getAttribute('data-unsorted') === 'false' && document.querySelector('[data-sort-card]')?.getAttribute('data-sort-card') === '${queuedBefore - 1}' ? 'yes' : ''`, "sorted by saving");
    assert.equal(await evalPage(send, `${api("/api/finance/transactions/fin-shell")}.then((body) => [body.reviewed, body.amountCents, body.category].join('|'))`), "true|-2218|transport");
    assert.equal(await evalPage(send, "fetch('/api/finance/transactions/fin-shell', { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ reviewed: false }) }).then((r) => r.status)"), 200);

    // A failed save says so and changes nothing.
    await openRow(send, "Sample Pizza Night");
    await pressLabel(send, evalPage, "Transfer", inSheet);
    await send("Fetch.enable", { patterns: [{ urlPattern: "*/api/finance/transactions/fin-pizza*", requestStage: "Request" }] });
    const failPatch = (event) => {
      const message = JSON.parse(event.data);
      if (message.method !== "Fetch.requestPaused") return;
      const id = message.params.requestId;
      void send(message.params.request.method === "PATCH" ? "Fetch.failRequest" : "Fetch.continueRequest", message.params.request.method === "PATCH" ? { requestId: id, errorReason: "Failed" } : { requestId: id });
    };
    ws.addEventListener("message", failPatch);
    await pressLabel(send, evalPage, "Save", inSheet);
    await waitFor(send, "document.querySelector('[data-txn-sheet] [role=alert]')?.innerText.includes('Nothing changed') ? 'yes' : ''", "save error");
    ws.removeEventListener("message", failPatch);
    await send("Fetch.disable");
    assert.equal(await evalPage(send, `${api(`/api/finance/transactions/fin-pizza`)}.then((body) => body.type)`), "expense");
    assert.equal((await lead(send)).spent, first.spent);

    // Kind: a transfer leaves spending, and the figure still matches Spending; then back to Dining Out.
    await save(send);
    await waitFor(send, spentIs(first.spent - 3240), "transfer lowers spent");
    assert.equal(await evalPage(send, `${api(`/api/finance/categories?period=week&week=${WEEK}`)}.then((body) => body.spentCents)`), first.spent - 3240);
    assert.match(String(await evalPage(send, `${row("Sample Pizza Night")}?.innerText || ''`)), /Transfer$/);
    await openRow(send, "Sample Pizza Night");
    await pressLabel(send, evalPage, "Expense", inSheet);
    await pressLabel(send, evalPage, "Dining Out", inSheet);
    await save(send);
    await waitFor(send, spentIs(first.spent), "back to spent");

    // An old link from a bucket's list (?edit=<id>) opens that row's sheet.
    await send("Page.navigate", { url: `${base()}/finance/transactions?week=${WEEK}&edit=fin-pizza` });
    await waitFor(send, "document.getElementById('txn-payee')?.value === 'Sample Pizza Night' && location.search.includes('txn=fin-pizza') && !location.search.includes('edit=') ? 'yes' : ''", "old edit link");
    await evalPage(send, hidePortal);
    await waitFor(send, sheetSettled, "old link sheet");
    await pressLabel(send, evalPage, "Close", inSheet);
    await waitFor(send, closed, "old link closed");

    // The arrows step back seven days and forward again; the URL keeps the window.
    await pressLabel(send, evalPage, "Earlier days");
    await waitFor(send, "document.querySelector('[data-end=\"2026-11-08\"]') && location.search.includes('end=2026-11-08') ? 'yes' : ''", "earlier");
    assert.equal(await evalPage(send, "document.querySelector('[data-window-label]').innerText"), "Nov 2 – Nov 8");
    await pressLabel(send, evalPage, "Later days");
    await waitFor(send, "document.querySelector('[data-end=\"2026-11-15\"]') && location.search.includes('end=2026-11-15') ? 'yes' : ''", "later");

    // With a bucket hidden, its spending stays listed (muted) but out of the figure, which still matches Spending.
    assert.equal(await evalPage(send, "fetch('/api/finance/categories/groceries', { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ hidden: true }) }).then((r) => r.status)"), 200);
    await send("Page.reload", { ignoreCache: true });
    await waitFor(send, `Number(document.querySelector('[data-headline="transactions"]')?.getAttribute('data-spent')) < ${first.spent} ? 'yes' : ''`, "hidden out");
    await evalPage(send, hidePortal);
    const hiddenLead = await lead(send);
    assert.equal(hiddenLead.spent, await evalPage(send, `${api(`/api/finance/categories?period=week&week=${WEEK}`)}.then((body) => body.spentCents)`));
    assert.equal(hiddenLead.rows, first.rows);
    assert.equal(hiddenLead.bars.reduce((sum, bar) => sum + bar.cents, 0), hiddenLead.spent);
    assert.equal(await evalPage(send, `${row("Trader Joe's")}.getAttribute('data-excluded')`), "true");
    assert.equal(await evalPage(send, "fetch('/api/finance/categories/groceries', { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ hidden: false }) }).then((r) => r.status)"), 200);
    await send("Page.reload", { ignoreCache: true });
    await waitFor(send, spentIs(first.spent), "shown again");
    await evalPage(send, hidePortal);

    // Leave out of spending: the row stays listed, muted, and the figure drops by its amount.
    await openRow(send, "Sample Pizza Night");
    await pressLabel(send, evalPage, "Leave out of spending", inSheet);
    await waitFor(send, "document.querySelector('[role=\"switch\"][aria-label=\"Leave out of spending\"]')?.getAttribute('aria-checked') === 'true' ? 'yes' : ''", "exclude on");
    await save(send);
    await waitFor(send, spentIs(first.spent - 3240), "exclude lowers spent");
    assert.equal(await evalPage(send, `${row("Sample Pizza Night")}.getAttribute('data-excluded')`), "true");
    assert.match(String(await evalPage(send, `${row("Sample Pizza Night")}?.innerText || ''`)), /· Excluded$/);
    assert.equal(await evalPage(send, `${api(`/api/finance/categories?period=week&week=${WEEK}`)}.then((body) => body.spentCents)`), first.spent - 3240);
    await openRow(send, "Sample Pizza Night");
    await pressLabel(send, evalPage, "Leave out of spending", inSheet);
    await save(send);
    await waitFor(send, spentIs(first.spent), "include restores spent");

    // Repeats seeds a bill from the row; Joe picks the account and saves. Turning it off asks first.
    await openRow(send, "Sample Pizza Night");
    await waitFor(send, "document.querySelector('[data-recurring=\"off\"] [role=switch]') ? 'yes' : ''", "repeats offered");
    await pressLabel(send, evalPage, "Repeats", inSheet);
    await waitFor(send, `document.querySelector('[data-recur]') && ${still} ? 'yes' : ''`, "recur step");
    const seeded = JSON.parse(await evalPage(send, "JSON.stringify({ name: document.getElementById('recur-name').value, amount: document.getElementById('recur-amount').value, date: document.getElementById('recur-date').value })"));
    assert.deepEqual(seeded, { name: "Sample Pizza Night", amount: "32.40", date: "2026-12-10" });
    await pointerClick(send, evalPage, "document.querySelector('[aria-label=\"Paid from\"] button')");
    await pressLabel(send, evalPage, "Save", inSheet);
    await waitFor(send, "!document.querySelector('[data-recur]') && document.querySelector('[data-recurring=\"on\"] [data-recurring-line]')?.innerText.startsWith('Monthly · next autopay Dec 10') ? 'yes' : ''", "recurring on");
    const madeBill = await evalPage(send, `${api("/api/finance/bills")}.then((body) => JSON.stringify(body.bills.filter((bill) => bill.txnId === 'fin-pizza').map((bill) => [bill.name, bill.amountCents, bill.recurrence, bill.dueDate])))`);
    assert.equal(madeBill, JSON.stringify([["Sample Pizza Night", 3240, "monthly", "2026-12-10"]]));
    await pressLabel(send, evalPage, "Repeats", inSheet);
    await waitFor(send, `document.querySelector('[role="alertdialog"]') && ${still} ? 'yes' : ''`, "stop confirm");
    await pressLabel(send, evalPage, "Stop");
    await waitFor(send, "!document.querySelector('[role=\"alertdialog\"]') && document.querySelector('[data-recurring=\"off\"]') ? 'yes' : ''", "recurring off");
    assert.equal(await evalPage(send, `${api("/api/finance/bills")}.then((body) => body.bills.some((bill) => bill.txnId === 'fin-pizza') ? 'still' : 'gone')`), "gone");
    await pressLabel(send, evalPage, "Close", inSheet);
    await waitFor(send, closed, "closed after repeats");
    // Recurring is not exclude: the figure is unchanged.
    assert.equal((await lead(send)).spent, first.spent);

    // Desktop: the bars sit to the left of the list, and the sheet slides in from the right edge.
    await fit(send, 1280, 900);
    const desk = JSON.parse(await evalPage(send, `(() => {
      const bars = document.querySelector('[data-headline="transactions"]').getBoundingClientRect();
      const list = document.querySelector('[data-list]').getBoundingClientRect();
      return JSON.stringify({ barsRight: bars.right, listLeft: list.left, barsTop: bars.top, listTop: list.top });
    })()`));
    assert.ok(desk.barsRight <= desk.listLeft, JSON.stringify(desk));
    // The bar filter, a chip and a sheet save at 1280.
    await pointerClick(send, evalPage, "document.querySelector('[data-bar=\"2026-11-10\"]')");
    await waitFor(send, "new URLSearchParams(location.search).get('day') === '2026-11-10' ? 'yes' : ''", "desk day");
    await pointerClick(send, evalPage, "document.querySelector('[data-chip=\"dining-out\"]')");
    await waitFor(send, "[...document.querySelectorAll('[data-txn]')].length && [...document.querySelectorAll('[data-txn]')].every((el) => el.innerText.includes('Dining Out')) && [...document.querySelectorAll('[data-day]')].every((el) => el.getAttribute('data-day') === '2026-11-10') ? 'yes' : ''", "desk filters");
    await openRow(send, "Sample Pizza Night");
    const side = JSON.parse(await evalPage(send, "(() => { const box = document.querySelector('[data-txn-sheet] [role=dialog]').getBoundingClientRect(); return JSON.stringify({ left: box.left, right: box.right, width: box.width, edge: document.querySelector('[data-txn-sheet]').getBoundingClientRect().right }); })()"));
    assert.ok(Math.abs(side.right - side.edge) <= 1 && side.width === 400, JSON.stringify(side));
    assert.equal(await evalPage(send, setText("txn-tags", "desk")), "desk");
    await save(send);
    assert.deepEqual(JSON.parse(await evalPage(send, `${api(`/api/finance/transactions/fin-pizza`)}.then((body) => JSON.stringify(body.tags))`)), ["desk"]);
    await pointerClick(send, evalPage, "document.querySelector('[data-chip=\"clear\"]')");
    await waitFor(send, `document.querySelectorAll('[data-txn]').length === ${first.rows} ? 'yes' : ''`, "desk cleared");

    // Offline: the screen says so, Add is off, and a row's sheet cannot save.
    await fit(send, 390, 844);
    await send("Network.emulateNetworkConditions", { offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0 });
    await evalPage(send, "window.dispatchEvent(new Event('offline')); 'yes'");
    await waitFor(send, "document.querySelector('[data-state=\"offline\"]')?.innerText.includes('Can’t edit offline') && document.querySelector('[aria-label=\"Add expense or income\"]')?.disabled ? 'yes' : ''", "offline");
    await openRow(send, "Sample Pizza Night");
    assert.equal(await evalPage(send, "document.querySelector('[data-txn-save]').disabled ? 'yes' : 'no'"), "yes");
    await send("Network.emulateNetworkConditions", { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
    await evalPage(send, "window.dispatchEvent(new Event('online')); 'yes'");
    await waitFor(send, "!document.getElementById('txn-payee').disabled ? 'yes' : ''", "online again");
    await pressLabel(send, evalPage, "Close", inSheet);

    // Put the row back as the seed had it.
    const restored = await evalPage(send, "fetch('/api/finance/transactions/fin-pizza', { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ payee: \"Joe's Pizza\", note: '', tags: [] }) }).then((r) => r.status)");
    assert.equal(restored, 200);
    ws.close();
  } finally {
    await shutdown();
  }
});
