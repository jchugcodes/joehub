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
      JOEHUB_SESSION_SECRET: "spending-calm-secret-value",
    },
  });
  child = started.child;
  await waitForHttp(`${base()}/finance/spending`, {
    child,
    log: started.log,
    accept: (response) => response.status === 200 && (response.headers.get("content-type") || "").includes("text/html"),
  });
  chrome = startChrome(chromeBin, cdp, `/tmp/chrome-spending-calm-${process.pid}`);
  await waitForChrome(cdp, chrome);
  const logged = await fetch(`${base()}/api/session/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ username: "synthetic", password: "synthetic", device_label: "spending-calm" }),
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

// FO, Dec 2: Spending leads with one figure per view, bucket rows follow, and detail stays one tap away.
// Pinned to Nov 20, 2026 (Friday of the week of Nov 16, which has no spending), so the test walks back to Nov 9–15.
test("spending week and month: headline first, rows add up, past weeks, bucket detail, and Manage", { skip, timeout: 240000 }, async () => {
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

    // Week view, this week (Nov 16–22): no spending yet, the caps still listed at $0.
    await send("Page.navigate", { url: `${base()}/finance/spending?period=week` });
    await waitFor(send, "document.querySelector('main[data-ready=\"true\"]') && document.querySelector('[data-week=\"2026-11-16\"] [data-headline-spending=\"week\"]') ? 'yes' : ''", "this week");
    assert.equal(await evalPage(send, "document.querySelector('[data-week-nav] h2')?.innerText.trim()"), "This week");
    assert.equal(await evalPage(send, "document.querySelector('[data-headline-spending]')?.getAttribute('data-week-total')"), "0");

    // A past week through the arrow: the headline compares capped spending with caps; the total holds the rest.
    await pressLabel(send, evalPage, "Previous week");
    await waitFor(send, "(() => { const box = document.querySelector('[data-week=\"2026-11-09\"]'); return box && !box.hasAttribute('aria-busy') && box.querySelector('h2')?.innerText.trim() === 'Nov 9–15' ? 'yes' : ''; })()", "Nov 9–15");
    assert.match(String(await evalPage(send, "location.search")), /week=2026-11-09/);
    const head = JSON.parse(await evalPage(send, `(() => {
      const el = document.querySelector('[data-headline-spending="week"]');
      return JSON.stringify({ text: el.innerText.replace(/\\s+/g, " "), capped: el.getAttribute('data-week-capped'), caps: el.getAttribute('data-week-caps'), total: el.getAttribute('data-week-total') });
    })()`));
    assert.equal(head.capped, "31193");
    assert.equal(head.caps, "39000");
    assert.equal(head.total, "38543");
    assert.match(head.text, /Spent against caps \$311\.93 of \$390 caps/);
    assert.match(head.text, /\$385\.43 spent in all · \$73\.50 outside caps/);
    // The headline comes before the first row.
    assert.equal(await evalPage(send, "(document.querySelector('[data-headline-spending]').compareDocumentPosition(document.querySelector('[data-bucket-row]')) & Node.DOCUMENT_POSITION_FOLLOWING) ? 'yes' : 'no'"), "yes");
    const rows = JSON.parse(await evalPage(send, `JSON.stringify([...document.querySelectorAll('[data-bucket-row]')].map((li) => ({
      slug: li.getAttribute('data-bucket-row'),
      group: li.closest('[data-rows]')?.getAttribute('data-rows'),
      text: li.innerText.replace(/\\s+/g, " "),
      over: li.querySelector('[data-bar]')?.getAttribute('data-over'),
    })))`));
    assert.deepEqual(rows.filter((row) => row.group === "capped").map((row) => row.slug), ["groceries", "dining-out", "transport", "subscriptions", "shopping"]);
    assert.deepEqual(rows.filter((row) => row.group === "outside").map((row) => row.slug), ["utilities", "uncategorized"]);
    const dining = rows.find((row) => row.slug === "dining-out");
    assert.match(dining.text, /\$92 of \$80/);
    assert.match(dining.text, /115% · \$12 over/);
    assert.equal(dining.over, "true");
    assert.equal(rows.filter((row) => row.over === "true").length, 1, "only the over row is loud");
    // The Transactions row opens the same week.
    assert.match(String(await evalPage(send, "document.querySelector('[data-week-transactions]')?.getAttribute('href') || ''")), /^\/finance\/transactions\?.*week=2026-11-09/);

    // A bucket tap opens its detail, and the figure matches the row.
    await pointerClick(send, evalPage, "document.querySelector('[data-bucket-row=\"dining-out\"] a')");
    await waitFor(send, settled, "dining panel");
    await waitFor(send, "document.querySelector('[data-category-detail] [data-item-meta]')?.innerText.trim() === '$92 of $80' && document.querySelector('[data-category-detail]')?.innerText.includes(\"Joe's Pizza\") ? 'yes' : ''", "dining detail");
    await pressLabel(send, evalPage, "Close");
    await waitFor(send, "!document.querySelector(\"[data-overlay='panel']\") ? 'yes' : ''", "dining closed");

    // Manage is still one tap away from the week view.
    await pointerClick(send, evalPage, "document.querySelector('[data-open-buckets]')");
    await waitFor(send, "document.querySelector('[data-buckets=\"list\"] [data-bucket=\"dining-out\"]') ? 'yes' : ''", "buckets panel");
    await pressLabel(send, evalPage, "Close");
    await waitFor(send, "!document.querySelector(\"[data-overlay='panel']\") ? 'yes' : ''", "buckets closed");

    // Month view: where the money went. The rows add up to the headline, and the quiet list sits below.
    await pressLabel(send, evalPage, "Month");
    // The week stays up, dimmed and busy, until the month lands.
    await waitFor(send, "document.querySelector('[data-headline-spending=\"month\"]') && document.querySelector('[data-list-spent]') && !document.querySelector('[data-reveal=\"spending\"] [aria-busy]') ? 'yes' : ''", "month");
    const month = JSON.parse(await evalPage(send, `(() => {
      const head = document.querySelector('[data-headline-spending="month"]');
      const figures = [...document.querySelectorAll('[data-rows="month"] [data-bucket-row]')].map((li) => li.querySelector('.tabular-nums').firstChild.textContent);
      return JSON.stringify({ spent: Number(head.getAttribute('data-month-spent')), text: head.innerText.replace(/\\s+/g, " "), figures, list: Number(document.querySelector('[data-list-spent]').getAttribute('data-list-spent')), chips: Boolean(document.querySelector('[role=group][aria-label=Category]')), manage: Boolean(document.querySelector('[data-open-buckets]')), edit: [...document.querySelectorAll('button')].some((el) => el.innerText.trim() === 'Edit budgets') });
    })()`));
    const cents = (text) => Math.round(Number(text.replace(/[$,]/g, "").replace("−", "-")) * 100);
    assert.equal(month.figures.reduce((sum, text) => sum + cents(text), 0), month.spent, JSON.stringify(month.figures));
    assert.equal(month.list, month.spent);
    assert.match(month.text, /^Spent this month/);
    assert.match(month.text, /% used · Day \d+ of 30/);
    assert.equal(month.chips, false);
    assert.equal(month.manage, true);
    assert.equal(month.edit, true);

    for (const width of [390, 1280]) {
      await send("Emulation.setDeviceMetricsOverride", { width, height: 900, deviceScaleFactor: 1, mobile: width < 500 });
      const overflow = await evalPage(send, "document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1 ? 'fit' : String(document.documentElement.scrollWidth)");
      assert.equal(overflow, "fit", `width ${width}`);
    }

    // Desktop: the selected row's highlight sits evenly around the row's content (12px each side, no clipping):
    // nothing above it cuts the wash off, and the name isn't cut at the left edge.
    await pointerClick(send, evalPage, "document.querySelector('[data-rows=\"month\"] [data-bucket-row=\"groceries\"] a')");
    await waitFor(send, settled, "groceries panel 1280");
    const wash = JSON.parse(await waitFor(send, `(() => {
      const link = document.querySelector('[data-bucket-row="groceries"] a[data-selected="true"]');
      if (!link) return "";
      const row = link.getBoundingClientRect();
      const li = link.parentElement.getBoundingClientRect();
      const name = link.querySelector('.truncate');
      const text = name.getBoundingClientRect();
      const chevron = link.lastElementChild.getBoundingClientRect();
      let clipped = false;
      for (let node = link.parentElement; node && node !== document.body; node = node.parentElement) {
        const style = getComputedStyle(node);
        const box = node.getBoundingClientRect();
        if ((style.overflowX !== "visible" || style.clipPath !== "none") && (box.left > row.left + 0.5 || box.right < row.right - 0.5)) clipped = true;
      }
      const edge = document.elementFromPoint(row.left + 2, (row.top + row.bottom) / 2);
      return JSON.stringify({
        left: text.left - row.left, right: row.right - chevron.right, liLeft: li.left - row.left, liRight: row.right - li.right,
        clipped, edgeIsRow: Boolean(edge && link.contains(edge)), nameFits: name.scrollWidth <= name.clientWidth + 1,
        washed: getComputedStyle(link).backgroundColor !== "rgba(0, 0, 0, 0)",
      });
    })()`, "selected row 1280"));
    assert.equal(wash.washed, true, JSON.stringify(wash));
    assert.ok(Math.abs(wash.left - 12) <= 1 && Math.abs(wash.right - 12) <= 1, `even inset: ${JSON.stringify(wash)}`);
    assert.ok(Math.abs(wash.liLeft - 12) <= 1 && Math.abs(wash.liRight - 12) <= 1, `wash reaches past the row's hairline evenly: ${JSON.stringify(wash)}`);
    assert.equal(wash.clipped, false, JSON.stringify(wash));
    assert.equal(wash.edgeIsRow, true, JSON.stringify(wash));
    assert.equal(wash.nameFits, true, JSON.stringify(wash));
    ws.close();
  } finally {
    await stopProcess(chrome);
    await stopProcess(child);
    await release();
  }
});
