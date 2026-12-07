import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { acquireBrowserLock, reservePort, spawnLogged, startChrome, stopProcess, waitForChrome, waitForHttp } from "./support/harness.mjs";
import { pinAsOfScript } from "./support/as-of.mjs";
import { pointerClick, pressLabel } from "./support/pointer.mjs";
import { goalsSummary, goalsView } from "../lib/goals-view.mjs";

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
      JOEHUB_SESSION_SECRET: "goals-browser-secret-value",
      ...extra,
    },
  });
  child = started.child;
  await waitForHttp(`${base()}/finance/goals`, {
    child,
    log: started.log,
    accept: (response) => response.status === 200 && (response.headers.get("content-type") || "").includes("text/html"),
  });
  chrome = startChrome(chromeBin, cdp, `/tmp/chrome-goals-${process.pid}`);
  await waitForChrome(cdp, chrome);
  const logged = await fetch(`${base()}/api/session/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ username: "synthetic", password: "synthetic", device_label: "goals-browser" }),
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

async function open(send, path, width, height) {
  await send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: width < 500 });
  await send("Page.navigate", { url: `${base()}${path}` });
  await waitFor(send, "document.querySelector('[data-ready]') ? 'yes' : ''", path);
  await waitFor(send, "document.querySelector('[data-hydrated]') ? 'yes' : ''", `${path} hydrated`);
  await evalPage(send, "document.querySelectorAll('nextjs-portal').forEach((node) => node.style.setProperty('display', 'none', 'important')); 'yes'");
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
  await send("Page.addScriptToEvaluateOnNewDocument", { source: pinAsOfScript() });
  const cooked = await send("Network.setCookie", { name: "joehub_session", value: cookie, url: `${base()}/`, httpOnly: true });
  assert.equal(cooked.result?.success, true);
  return { send, ws };
}

const settled = `(() => {
  const panel = document.querySelector("[data-overlay='panel']");
  if (!panel || panel.getAttribute("data-state") !== "open") return "";
  return panel.getAnimations({ subtree: true }).some((animation) => animation.playState === "running") ? "" : "yes";
})()`;

const fits = "document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1 ? 'fit' : String(document.documentElement.scrollWidth)";
const ready = "document.querySelector('main[data-ready=\"true\"] [data-reveal=\"goals\"] [data-headline=\"goals\"]') && !document.querySelector('[aria-busy=\"true\"]') ? 'yes' : ''";

// Every figure on the screen, read from the page: the headline, its line, and the rows.
const READ = `(() => {
  const head = document.querySelector('[data-headline="goals"]');
  return JSON.stringify({
    monthly: Number(head.getAttribute('data-monthly')),
    saved: Number(head.getAttribute('data-saved')),
    target: Number(head.getAttribute('data-target')),
    count: Number(head.getAttribute('data-count')),
    big: head.innerText,
    summary: head.querySelector('[data-summary]').innerText.trim(),
    rows: [...document.querySelectorAll('[data-reveal="goals"] > ul [data-goal]')].map((row) => row.getAttribute('data-goal')),
    lines: [...document.querySelectorAll('[data-reveal="goals"] > ul [data-goal-line]')].map((el) => el.innerText.trim()),
    bars: [...document.querySelectorAll('[data-reveal="goals"] > ul [data-goal-bar]')].map((el) => el.getAttribute('data-goal-bar')),
    rings: document.querySelectorAll('[data-reveal="goals"] svg circle').length,
    cards: document.querySelectorAll('[data-reveal="goals"] .card').length,
    colored: [...document.querySelectorAll('[data-reveal="goals"] [style]')].map((el) => el.getAttribute('style')).filter((style) => /#[0-9a-f]{3,6}/i.test(style)).length,
    text: document.querySelector('main').innerText,
  });
})()`;

const API = "fetch('/api/finance/goals', { cache: 'no-store' }).then((r) => r.json()).then((body) => JSON.stringify(body))";

// FO, Dec 6: Goals answers "am I on track?" The monthly total going to goals leads, saved of target is the
// line under it, then one list of rows (saved of target, a thin progress line, one muted line). The ring
// lives in the goal's panel. Paused and inactive goals stay behind "Show N hidden".
test("goals: the monthly headline reconciles with the rows, one row style, a row opens its panel, both widths", { skip, timeout: 240000 }, async () => {
  const cookie = await boot();
  try {
    const { send, ws } = await attach(cookie);
    await open(send, "/finance/goals", 390, 844);
    await waitFor(send, ready, "goals");
    const view = JSON.parse(await evalPage(send, READ));
    const goals = JSON.parse(await evalPage(send, API));
    const expected = goalsView(goals);

    assert.match(view.big, /^Going to goals/);
    assert.match(view.big, /\$740 a month/);
    assert.equal(view.monthly, expected.monthlyCents);
    assert.equal(view.monthly, 74_000);
    // The counted rows' monthly amounts add up to the headline.
    const monthlyOf = (slug) => goals.find((goal) => goal.slug === slug).monthlyCents ?? 0;
    assert.equal(view.rows.reduce((sum, slug) => sum + monthlyOf(slug), 0), view.monthly);
    assert.equal(view.saved, expected.savedCents);
    assert.equal(view.target, expected.targetCents);
    assert.equal(view.summary, goalsSummary(expected));
    assert.equal(view.summary, "$24,240 saved of $46,600 · 4 goals");
    assert.deepEqual(view.rows, ["student-loan-payoff", "emergency-fund", "nyc-move-fund", "lake-cabin"]);
    assert.equal(view.lines[1], "67% · $220 a month");
    assert.equal(view.lines[3], "20% · Yearly");
    assert.deepEqual(view.bars, ["62", "67", "28", "20"]);
    // No rings, cards, or category colors on the list.
    assert.equal(view.rings, 0);
    assert.equal(view.cards, 0);
    assert.equal(view.colored, 0);
    assert.doesNotMatch(view.text, /Travel — Japan/);
    assert.match(view.text, /Show 1 hidden/);
    assert.equal(await evalPage(send, fits), "fit");

    // The hidden goal shows under its own heading and stays out of the totals.
    await pointerClick(send, evalPage, "document.querySelector('[data-hidden-toggle]')");
    await waitFor(send, "document.querySelector('[data-group=\"hidden\"] [data-goal=\"travel-japan\"]') ? 'yes' : ''", "hidden shown");
    const hiddenLine = String(await evalPage(send, "document.querySelector('[data-group=\"hidden\"] [data-goal-line]').innerText"));
    assert.equal(hiddenLine, "15% · Paused");
    assert.equal(Number(await evalPage(send, "document.querySelector('[data-headline=\"goals\"]').getAttribute('data-monthly')")), 74_000);
    const toggle = JSON.parse(await evalPage(send, "(() => { const box = document.querySelector('[data-hidden-toggle]').getBoundingClientRect(); return JSON.stringify({ w: box.width, h: box.height }); })()"));
    assert.ok(toggle.w >= 44 && toggle.h >= 44, JSON.stringify(toggle));
    await pointerClick(send, evalPage, "document.querySelector('[data-hidden-toggle]')");
    await waitFor(send, "!document.querySelector('[data-group=\"hidden\"]') && document.body.innerText.includes('Show 1 hidden') ? 'yes' : ''", "hidden again");

    // A row opens the goal's panel: the ring, saved of target, and the facts.
    await pointerClick(send, evalPage, "document.querySelector(\"a[data-goal='emergency-fund']\")");
    await waitFor(send, settled, "goal panel");
    await waitFor(send, "document.querySelector(\"[data-overlay='panel'] [data-goal-detail='emergency-fund']\") ? 'yes' : ''", "goal detail");
    const detail = JSON.parse(await evalPage(send, `(() => {
      const panel = document.querySelector("[data-overlay='panel']");
      return JSON.stringify({
        title: panel.querySelector("h2")?.textContent || "",
        ring: panel.querySelector("[data-ring]")?.getAttribute("data-ring") || "",
        facts: [...panel.querySelectorAll("[data-fact]")].map((el) => (el.innerText || "").replace(/\\s+/g, " ").trim()),
        controls: [...panel.querySelectorAll("button")].map((el) => (el.getAttribute("aria-label") || el.innerText || "").trim()),
        text: panel.innerText,
      });
    })()`));
    assert.equal(detail.title, "Emergency fund");
    assert.equal(detail.ring, "67");
    assert.match(detail.text, /\$8,400/);
    assert.match(detail.text, /of \$12,600/);
    assert.match(detail.text, /3 months of expenses/);
    assert.deepEqual(detail.facts, ["Monthly $220", "Target date None", "Status Active", "Type Savings", "In account Emergency savings"]);
    assert.deepEqual(detail.controls, ["Close", "Edit"]);
    assert.match(String(await evalPage(send, "location.pathname")), /\/finance\/goals\/emergency-fund$/);
    // The goal's own URL is its own page, so the list behind the panel can arrive a beat after the panel.
    await waitFor(send, "document.querySelector(\"[data-goal='emergency-fund']\") ? 'yes' : ''", "list behind panel");
    assert.equal(await evalPage(send, "document.querySelector(\"[data-goal='emergency-fund']\").closest('li').classList.contains('row-selected') ? 'yes' : 'no'"), "yes");
    await pressLabel(send, evalPage, "Close");
    await waitFor(send, "location.pathname === '/finance/goals' && !document.querySelector(\"[data-overlay='panel']\") ? 'yes' : ''", "closed");

    // Desktop: the 600px column, the panel opening to its right, Add reachable with it open, no sideways scroll.
    await open(send, "/finance/goals", 1280, 900);
    await waitFor(send, ready, "desktop goals");
    assert.equal(await evalPage(send, fits), "fit");
    const column = await evalPage(send, "Math.round(document.querySelector('[data-reveal=\"goals\"]').parentElement.getBoundingClientRect().width)");
    assert.ok(column <= 600, `column ${column}px`);
    await pointerClick(send, evalPage, "document.querySelector(\"a[data-goal='nyc-move-fund']\")");
    await waitFor(send, settled, "desktop panel");
    await waitFor(send, "document.querySelector(\"[data-goal-detail='nyc-move-fund']\") ? 'yes' : ''", "desktop detail");
    const sideBySide = JSON.parse(
      await evalPage(
        send,
        "(() => { const list = document.querySelector('[data-reveal=\"goals\"]').getBoundingClientRect(); const panel = document.querySelector(\"[data-overlay='panel']\").getBoundingClientRect(); const add = document.querySelector(\"[aria-label='Add a goal']\").getBoundingClientRect(); return JSON.stringify({ listRight: list.right, panelLeft: panel.left, panelRight: panel.right, addRight: add.right, width: window.innerWidth }); })()",
      ),
    );
    assert.ok(sideBySide.panelLeft >= sideBySide.listRight - 1, JSON.stringify(sideBySide));
    assert.ok(sideBySide.panelRight <= sideBySide.width + 1, JSON.stringify(sideBySide));
    assert.ok(sideBySide.addRight <= sideBySide.panelLeft, JSON.stringify(sideBySide));
    assert.equal(await evalPage(send, fits), "fit");
    await pressLabel(send, evalPage, "Add a goal");
    await waitFor(send, "(() => { const panel = document.querySelector(\"[data-overlay='panel']\"); return panel && panel.innerText.includes('Add a goal') && document.getElementById('goal-name') === document.activeElement ? 'yes' : ''; })()", "desktop add with a panel open");
    assert.equal(await evalPage(send, fits), "fit");
    ws.close();
  } finally {
    await shutdown();
  }
});

test("an empty goals list offers Add, and a new goal saves and leads the headline", { skip, timeout: 240000 }, async () => {
  const cookie = await boot({ JOEHUB_SEED_GOALS: "0" });
  try {
    const { send, ws } = await attach(cookie);
    await open(send, "/finance/goals", 390, 844);
    await waitFor(send, "document.querySelector('main[data-ready=\"true\"] [data-empty]') && document.body.innerText.includes('No goals yet') ? 'yes' : ''", "empty");
    assert.equal(await evalPage(send, "document.querySelector('[data-goals]')?.getAttribute('data-goals')"), "empty");
    assert.equal(await evalPage(send, "document.body.innerText.includes('$740') || document.body.innerText.includes('Emergency fund') ? 'yes' : 'no'"), "no");
    const height = await evalPage(send, "document.querySelector('[data-empty] button')?.getBoundingClientRect().height || 0");
    assert.ok(height >= 44);
    await pointerClick(send, evalPage, "document.querySelector('[data-empty] button')");
    await waitFor(send, `${settled} && document.getElementById('goal-name') ? 'yes' : ''`, "add sheet");
    const header = JSON.parse(await evalPage(send, `(() => {
      const panel = document.querySelector("[data-overlay='panel']");
      const save = [...panel.querySelectorAll("button")].find((el) => (el.innerText || "").trim() === "Save");
      return JSON.stringify({
        title: panel.querySelector("h2")?.textContent || "",
        disabled: Boolean(save?.disabled),
        savedMode: document.getElementById("goal-saved")?.getAttribute("inputmode") || "",
        nameSize: parseFloat(getComputedStyle(document.getElementById("goal-name")).fontSize),
      });
    })()`));
    assert.equal(header.title, "Add a goal");
    assert.equal(header.disabled, true);
    assert.equal(header.savedMode, "decimal");
    assert.ok(header.nameSize >= 16);
    await evalPage(send, setField("goal-name", "Cabin fund"));
    await evalPage(send, setField("goal-target", "500"));
    await pressLabel(send, evalPage, "Save");
    await waitFor(send, "document.querySelector(\"[role='alert'][data-field='saved']\")?.innerText.includes('Enter an amount.') ? 'yes' : ''", "blank amount");
    await evalPage(send, setField("goal-saved", "100"));
    await evalPage(send, setField("goal-monthly", "10"));
    await pressLabel(send, evalPage, "Save");
    // Saving opens the new goal's panel; the list behind it leads with its monthly amount.
    await waitFor(send, "document.querySelector(\"[data-goal-detail='cabin-fund']\") && document.querySelector('[data-headline=\"goals\"]')?.innerText.includes('$10 a month') ? 'yes' : ''", "saved");
    assert.equal(String(await evalPage(send, "document.querySelector('[data-summary]').innerText")), "$100 saved of $500 · 1 goal");
    ws.close();
  } finally {
    await shutdown();
  }
});
