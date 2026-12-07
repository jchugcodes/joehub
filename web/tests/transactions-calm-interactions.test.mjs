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
// The transaction's panel is up and still. With a form (Edit), the [data-sheet] box must be on screen too:
// the panel can report open while the sheet is still parked off-screen.
const panelSettled = (form) => `(() => {
  const panel = document.querySelector("[data-overlay='panel'][data-state='open']${form ? "[data-sheet]" : ""}");
  if (!panel || !(${still})) return "";
  const box = panel.getBoundingClientRect();
  // The edit slides in over the detail a frame after the panel says open: wait until the form sits inside the panel.
  const form = ${form ? "document.getElementById('txn-form')?.getBoundingClientRect()" : "null"};
  if (${form ? "!form || form.left < box.left - 1 || form.right > box.right + 1" : "false"}) return "";
  return box.width > 200 && box.left >= -1 && box.right <= window.innerWidth + 2 && box.top >= -1 && box.top < window.innerHeight - 100 ? "yes" : "";
})()`;
const closed = "!document.querySelector(\"[data-overlay='panel']\") && !location.search.includes('txn=') ? 'yes' : ''";
const row = (payee) => `[...document.querySelectorAll('[data-txn]')].find((el) => el.getAttribute('aria-label') === ${JSON.stringify(payee)})`;
const WEEK = "2026-11-09";
const api = (path) => `fetch(${JSON.stringify(path)}, { cache: 'no-store' }).then((response) => response.json())`;

async function openRow(send, payee) {
  await waitFor(send, `${row(payee)} ? 'yes' : ''`, `row ${payee}`);
  await pointerClick(send, evalPage, row(payee));
  await waitFor(send, panelSettled(false), `panel ${payee}`);
  await waitFor(send, "document.querySelector('[data-txn-detail]') ? 'yes' : ''", `detail ${payee}`);
}

async function openEdit(send, payee) {
  await openRow(send, payee);
  await pressLabel(send, evalPage, "Edit");
  await waitFor(send, `document.getElementById('txn-payee')?.value === ${JSON.stringify(payee)} ? 'yes' : ''`, `edit ${payee}`);
  await waitFor(send, panelSettled(true), `edit sheet ${payee}`);
}

async function lead(send) {
  return JSON.parse(await evalPage(send, `(() => {
    const head = document.querySelector('[data-headline="transactions"]');
    return JSON.stringify({ spent: Number(head?.getAttribute('data-spent')), count: Number(head?.getAttribute('data-count')), rows: document.querySelectorAll('[data-txn]').length, summary: head?.querySelector('[data-summary]')?.innerText || '' });
  })()`));
}

test("transactions: one week that reconciles with Spending, rows by day, and rename, note, tags and bucket edits in the panel", { timeout: 240000, skip }, async () => {
  const cookie = await boot();
  try {
    const { send, ws } = await attach(cookie);
    await send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });

    // A failed first load shows Retry, and Retry brings the week.
    await send("Fetch.enable", { patterns: [{ urlPattern: "*/api/finance/transactions?*" }] });
    let failures = 0;
    ws.addEventListener("message", (event) => {
      const message = JSON.parse(event.data);
      if (message.method !== "Fetch.requestPaused") return;
      const id = message.params.requestId;
      // Only the week load fails; the review-count request passes through.
      if (message.params.request.url.includes("review=1")) { void send("Fetch.continueRequest", { requestId: id }); return; }
      failures += 1;
      void send(failures === 1 ? "Fetch.failRequest" : "Fetch.continueRequest", failures === 1 ? { requestId: id, errorReason: "Failed" } : { requestId: id });
    });
    await send("Page.navigate", { url: `${base()}/finance/transactions?week=${WEEK}` });
    await waitFor(send, "document.querySelector('[data-transactions=\"error\"] [data-state=\"error\"]') ? 'yes' : ''", "load error");
    await evalPage(send, "document.querySelectorAll('nextjs-portal').forEach((node) => node.style.setProperty('display', 'none', 'important')); 'yes'");
    await send("Fetch.disable");
    await pressLabel(send, evalPage, "Retry");
    await waitFor(send, "document.querySelector('[data-transactions=\"list\"]') && document.querySelector('[data-headline=\"transactions\"]') ? 'yes' : ''", "list after retry");
    await fit(send, 390, 844);

    // The lead is the week's spending: the same figure as Spending's week total; the count is Overview's.
    const first = await lead(send);
    const spending = await evalPage(send, `${api(`/api/finance/categories?period=week&week=${WEEK}`)}.then((body) => body.spentCents)`);
    const overviewCount = await evalPage(send, `${api(`/api/finance/overview?week=${WEEK}`)}.then((body) => body.recent.length)`);
    assert.ok(first.spent > 0, JSON.stringify(first));
    assert.equal(first.spent, spending);
    assert.equal(first.count, overviewCount);
    assert.equal(first.rows, first.count);
    assert.match(first.summary, new RegExp(`^${first.count} transactions · \\$[\\d,]+ in`));
    assert.equal(await evalPage(send, "document.querySelector('[data-headline=\"transactions\"]')?.innerText.includes('$' + (" + first.spent + " / 100).toFixed(2)) ? 'yes' : 'no'"), "yes");

    // Rows are grouped by day, newest first, one row style: name, amount, one muted line, no color marks.
    const days = JSON.parse(await evalPage(send, "JSON.stringify([...document.querySelectorAll('[data-day]')].map((el) => el.getAttribute('data-day')))"));
    assert.ok(days.length >= 2, JSON.stringify(days));
    assert.deepEqual(days, [...days].sort().reverse());
    assert.equal(await evalPage(send, "[...document.querySelectorAll('[data-txn]')].every((el) => el.querySelector('[data-txn-line]') && el.querySelectorAll('svg').length === 1) ? 'yes' : 'no'"), "yes");
    assert.equal(await evalPage(send, "document.querySelector('[data-transactions] [data-category]') ? 'yes' : 'no'"), "no");
    assert.match(String(await evalPage(send, `${row("Joe's Pizza")}?.innerText || ''`)), /^Joe's Pizza\s+−\$32\.40\s+Dining Out$/);

    // Rename, tags and note in one edit. Save waits for a change; the money does not move.
    await openEdit(send, "Joe's Pizza");
    assert.equal(await evalPage(send, "[...document.querySelectorAll('button[type=submit]')].find((el) => el.getAttribute('form') === 'txn-form')?.disabled ? 'yes' : 'no'"), "yes");
    assert.equal(await evalPage(send, setText("txn-payee", "Sample Pizza Night")), "Sample Pizza Night");
    assert.equal(await evalPage(send, setText("txn-tags", "date night, #Sample, Date Night")), "date night, #Sample, Date Night");
    assert.equal(await evalPage(send, setText("txn-note", "Fictional note for the test")), "Fictional note for the test");
    await pressLabel(send, evalPage, "Save");
    await waitFor(send, "!document.getElementById('txn-payee') && document.querySelector('[data-txn-note]')?.innerText === 'Fictional note for the test' && document.querySelector('[data-txn-tags]')?.innerText === 'date night, Sample' && document.querySelector(\"[data-overlay='panel'] h2\")?.innerText.trim() === 'Sample Pizza Night' ? 'yes' : ''", "renamed with note and tags");
    const saved = JSON.parse(await evalPage(send, `${api(`/api/finance/transactions/fin-pizza`)}.then((body) => JSON.stringify({ payee: body.payee, note: body.note, tags: body.tags, amountCents: body.amountCents, category: body.category }))`));
    assert.deepEqual(saved, { payee: "Sample Pizza Night", note: "Fictional note for the test", tags: ["date night", "Sample"], amountCents: -3240, category: "dining-out" });
    assert.equal((await lead(send)).spent, first.spent);

    // Cancel leaves an edit unsaved.
    await pressLabel(send, evalPage, "Edit");
    await waitFor(send, panelSettled(true), "edit again");
    assert.equal(await evalPage(send, setText("txn-note", "Not kept")), "Not kept");
    await pressLabel(send, evalPage, "Cancel");
    await waitFor(send, `!document.getElementById('txn-payee') && ${panelSettled(false)} === 'yes' ? 'yes' : ''`, "cancelled");
    assert.equal(await evalPage(send, `${api(`/api/finance/transactions/fin-pizza`)}.then((body) => body.note)`), "Fictional note for the test");
    await pressLabel(send, evalPage, "Close");
    await waitFor(send, closed, "panel closed");

    // A reload keeps the rename, the note and the tags.
    await send("Page.reload", { ignoreCache: true });
    await openRow(send, "Sample Pizza Night");
    assert.equal(await evalPage(send, "document.querySelector('[data-txn-note]')?.innerText"), "Fictional note for the test");
    await pressLabel(send, evalPage, "Close");
    await waitFor(send, closed, "closed after reload");

    // Back (the iPhone swipe) closes the panel.
    await openRow(send, "Sample Pizza Night");
    await evalPage(send, "history.back(); 'yes'");
    await waitFor(send, closed, "back closes");

    // An old link from a bucket's list (?edit=<id>) opens that row's edit, then lands on its panel.
    await send("Page.navigate", { url: `${base()}/finance/transactions?week=${WEEK}&edit=fin-pizza` });
    await waitFor(send, "document.getElementById('txn-payee')?.value === 'Sample Pizza Night' && location.search.includes('txn=fin-pizza') && !location.search.includes('edit=') ? 'yes' : ''", "old edit link");
    await evalPage(send, "document.querySelectorAll('nextjs-portal').forEach((node) => node.style.setProperty('display', 'none', 'important')); 'yes'");
    await waitFor(send, panelSettled(true), "old link sheet");
    await pressLabel(send, evalPage, "Cancel");
    await waitFor(send, `!document.getElementById('txn-payee') && ${panelSettled(false)} === 'yes' ? 'yes' : ''`, "old link detail");
    await pressLabel(send, evalPage, "Close");
    await waitFor(send, closed, "old link closed");

    // Moving a row out of spending (a transfer) takes it out of the lead, which still matches Spending.
    await openEdit(send, "Sample Pizza Night");
    await pressLabel(send, evalPage, "Transfer");
    await pressLabel(send, evalPage, "Save");
    await waitFor(send, `!document.getElementById('txn-payee') && Number(document.querySelector('[data-headline="transactions"]')?.getAttribute('data-spent')) === ${first.spent - 3240} ? 'yes' : ''`, "transfer lowers spent");
    assert.equal(await evalPage(send, `${api(`/api/finance/categories?period=week&week=${WEEK}`)}.then((body) => body.spentCents)`), first.spent - 3240);
    assert.match(String(await evalPage(send, `${row("Sample Pizza Night")}?.innerText || ''`)), /Transfer$/);
    // And back into Dining Out.
    await pressLabel(send, evalPage, "Edit");
    await waitFor(send, panelSettled(true), "edit to expense");
    await pressLabel(send, evalPage, "Expense");
    await pressLabel(send, evalPage, "Dining Out");
    await pressLabel(send, evalPage, "Save");
    await waitFor(send, `!document.getElementById('txn-payee') && Number(document.querySelector('[data-headline="transactions"]')?.getAttribute('data-spent')) === ${first.spent} ? 'yes' : ''`, "back to spent");
    await pressLabel(send, evalPage, "Close");
    await waitFor(send, closed, "closed after money edits");

    // The week arrows step back and forward, and the URL keeps the week.
    await pressLabel(send, evalPage, "Previous week");
    await waitFor(send, "document.querySelector('[data-week=\"2026-11-02\"]') && location.search.includes('week=2026-11-02') && !document.querySelector('[aria-busy=\"true\"]') ? 'yes' : ''", "previous week");
    await pressLabel(send, evalPage, "Next week");
    await waitFor(send, `document.querySelector('[data-week="${WEEK}"]') && location.search.includes('week=${WEEK}') ? 'yes' : ''`, "next week");

    // A week link on a day that is not a Monday lands on that week, not dimmed and busy.
    await send("Page.navigate", { url: `${base()}/finance/transactions?week=2026-11-12` });
    await waitFor(send, `document.querySelector('[data-week="${WEEK}"]') && document.querySelector('[data-headline="transactions"]') && !document.querySelector('[aria-busy="true"]') ? 'yes' : ''`, "mid-week link");
    await evalPage(send, "document.querySelectorAll('nextjs-portal').forEach((node) => node.style.setProperty('display', 'none', 'important')); 'yes'");

    // With a bucket hidden, its spending stays listed but out of the headline, which still matches Spending,
    // even when the buckets read fails: the hidden list comes with the week.
    assert.equal(await evalPage(send, "fetch('/api/finance/categories/groceries', { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ hidden: true }) }).then((r) => r.status)"), 200);
    await evalPage(send, `(() => { const real = window.fetch; window.fetch = (input, init) => { const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url; return url.includes("/api/finance/buckets") ? Promise.reject(new Error("blocked")) : real(input, init); }; return "yes"; })()`);
    await pressLabel(send, evalPage, "Previous week");
    await waitFor(send, `document.querySelector('[data-week="2026-11-02"]') && !document.querySelector('[aria-busy="true"]') ? 'yes' : ''`, "hidden: previous");
    await pressLabel(send, evalPage, "Next week");
    await waitFor(send, `document.querySelector('[data-week="${WEEK}"]') && !document.querySelector('[aria-busy="true"]') ? 'yes' : ''`, "hidden: back");
    const hiddenLead = await lead(send);
    const hiddenSpending = await evalPage(send, `${api(`/api/finance/categories?period=week&week=${WEEK}`)}.then((body) => body.spentCents)`);
    assert.ok(hiddenLead.spent < first.spent, JSON.stringify(hiddenLead));
    assert.equal(hiddenLead.spent, hiddenSpending);
    assert.equal(hiddenLead.count, first.count);
    const hiddenCents = first.spent - hiddenLead.spent;
    // money() drops .00 on whole dollars.
    assert.ok(hiddenLead.summary.endsWith(`$${hiddenCents % 100 ? (hiddenCents / 100).toFixed(2) : hiddenCents / 100} in hidden buckets, not counted`), hiddenLead.summary);
    assert.equal(await evalPage(send, "fetch('/api/finance/categories/groceries', { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ hidden: false }) }).then((r) => r.status)"), 200);
    await send("Page.reload", { ignoreCache: true });
    await waitFor(send, `Number(document.querySelector('[data-headline="transactions"]')?.getAttribute('data-spent')) === ${first.spent} ? 'yes' : ''`, "shown again");
    await evalPage(send, "document.querySelectorAll('nextjs-portal').forEach((node) => node.style.setProperty('display', 'none', 'important')); 'yes'");

    // Desktop: Add sits in the 600px column, and the panel opens to its right without covering it.
    await fit(send, 1280, 900);
    await openRow(send, "Sample Pizza Night");
    const desk = JSON.parse(await evalPage(send, `(() => {
      const add = document.querySelector('[aria-label="Add expense or income"]').getBoundingClientRect();
      const head = document.querySelector('[data-headline="transactions"]').getBoundingClientRect();
      const panel = document.querySelector("[data-overlay='panel']").getBoundingClientRect();
      return JSON.stringify({ addRight: add.right, headRight: head.right, panelLeft: panel.left });
    })()`));
    assert.ok(desk.addRight <= desk.headRight + 21, JSON.stringify(desk));
    assert.ok(desk.panelLeft >= desk.addRight, JSON.stringify(desk));
    await pressLabel(send, evalPage, "Close");
    await waitFor(send, closed, "desktop closed");

    // Offline: the screen says so, Add is off, and a row's panel offers no Edit.
    await fit(send, 390, 844);
    await send("Network.emulateNetworkConditions", { offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0 });
    await evalPage(send, "window.dispatchEvent(new Event('offline')); 'yes'");
    await waitFor(send, "document.querySelector('[data-state=\"offline\"]')?.innerText.includes('Can’t edit offline') && document.querySelector('[aria-label=\"Add expense or income\"]')?.disabled ? 'yes' : ''", "offline");
    await openRow(send, "Sample Pizza Night");
    assert.equal(await evalPage(send, "document.querySelector('[data-txn-action=\"edit\"]') ? 'yes' : 'no'"), "no");
    await send("Network.emulateNetworkConditions", { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
    await evalPage(send, "window.dispatchEvent(new Event('online')); 'yes'");
    await waitFor(send, "document.querySelector('[data-txn-action=\"edit\"]') ? 'yes' : ''", "online again");

    // FN-8: Exclude from spending is a quiet switch in Edit. The row stays listed with a muted Excluded, and the
    // lead drops by its amount, matching Spending's week once the write has landed.
    const spentLead = (cents) => `!document.getElementById('txn-payee') && Number(document.querySelector('[data-headline="transactions"]')?.getAttribute('data-spent')) === ${cents} ? 'yes' : ''`;
    await pressLabel(send, evalPage, "Edit");
    await waitFor(send, panelSettled(true), "edit to exclude");
    await pressLabel(send, evalPage, "Exclude from spending");
    await waitFor(send, "document.querySelector('[role=\"switch\"][aria-label=\"Exclude from spending\"]')?.getAttribute('aria-checked') === 'true' ? 'yes' : ''", "exclude on");
    await pressLabel(send, evalPage, "Save");
    await waitFor(send, spentLead(first.spent - 3240), "exclude lowers spent");
    assert.match(String(await evalPage(send, `${row("Sample Pizza Night")}?.innerText || ''`)), /· Excluded$/);
    assert.equal(await evalPage(send, `${api(`/api/finance/categories?period=week&week=${WEEK}`)}.then((body) => body.spentCents)`), first.spent - 3240);
    await pressLabel(send, evalPage, "Edit");
    await waitFor(send, panelSettled(true), "edit to include");
    await pressLabel(send, evalPage, "Exclude from spending");
    await pressLabel(send, evalPage, "Save");
    await waitFor(send, spentLead(first.spent), "include restores spent");
    assert.doesNotMatch(String(await evalPage(send, `${row("Sample Pizza Night")}?.innerText || ''`)), /Excluded/);

    // Make recurring seeds a bill from the row (its name, amount and next date on its day); Joe picks the account
    // and saves. The row says Monthly and Bills lists it; Stop recurring takes it off Bills again.
    await waitFor(send, "document.querySelector('[data-recurring=\"off\"] [data-txn-action=\"recur\"]') ? 'yes' : ''", "make recurring offered");
    await pressLabel(send, evalPage, "Make recurring…");
    await waitFor(send, `(() => {
      const panel = document.querySelector("[data-overlay='panel'][data-state='open'][data-sheet]");
      const form = document.querySelector('[data-recur]');
      if (!panel || !form || !(${still})) return "";
      const box = panel.getBoundingClientRect();
      const inner = form.getBoundingClientRect();
      return inner.left >= box.left - 1 && inner.right <= box.right + 1 && box.left >= -1 && box.right <= window.innerWidth + 2 ? "yes" : "";
    })()`, "recur sheet");
    const seeded = JSON.parse(await evalPage(send, "JSON.stringify({ name: document.getElementById('recur-name').value, amount: document.getElementById('recur-amount').value, date: document.getElementById('recur-date').value })"));
    assert.deepEqual(seeded, { name: "Sample Pizza Night", amount: "32.40", date: "2026-12-10" });
    await pointerClick(send, evalPage, "document.querySelector('[aria-label=\"Paid from\"] button')");
    await pressLabel(send, evalPage, "Save");
    await waitFor(send, "!document.querySelector('[data-recur]') && document.querySelector('[data-recurring=\"on\"] [data-recurring-line]')?.innerText.startsWith('Monthly · next autopay Dec 10') ? 'yes' : ''", "recurring on");
    assert.match(String(await evalPage(send, `${row("Sample Pizza Night")}?.innerText || ''`)), /· Monthly$/);
    const madeBill = await evalPage(send, `${api("/api/finance/bills")}.then((body) => JSON.stringify(body.bills.filter((bill) => bill.txnId === 'fin-pizza').map((bill) => [bill.name, bill.amountCents, bill.recurrence, bill.dueDate])))`);
    assert.equal(madeBill, JSON.stringify([["Sample Pizza Night", 3240, "monthly", "2026-12-10"]]));
    // Recurring is not exclude: the spending lead is unchanged.
    assert.equal((await lead(send)).spent, first.spent);
    await pressLabel(send, evalPage, "Stop recurring…");
    await waitFor(send, `document.querySelector('[role="alertdialog"]') && ${still} ? 'yes' : ''`, "stop confirm");
    await pressLabel(send, evalPage, "Stop");
    await waitFor(send, "!document.querySelector('[role=\"alertdialog\"]') && document.querySelector('[data-recurring=\"off\"]') ? 'yes' : ''", "recurring off");
    assert.equal(await evalPage(send, `${api("/api/finance/bills")}.then((body) => body.bills.some((bill) => bill.txnId === 'fin-pizza') ? 'still' : 'gone')`), "gone");
    assert.doesNotMatch(String(await evalPage(send, `${row("Sample Pizza Night")}?.innerText || ''`)), /Monthly/);

    // Put the row back as the seed had it.
    const restored = await evalPage(send, "fetch('/api/finance/transactions/fin-pizza', { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ payee: \"Joe's Pizza\", note: '', tags: [] }) }).then((r) => r.status)");
    assert.equal(restored, 200);
    ws.close();
  } finally {
    await shutdown();
  }
});
