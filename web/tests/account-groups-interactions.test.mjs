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
      JOEHUB_SESSION_SECRET: "account-groups-secret-value",
    },
  });
  child = started.child;
  await waitForHttp(`${base()}/finance/accounts`, {
    child,
    log: started.log,
    accept: (response) => response.status === 200 && (response.headers.get("content-type") || "").includes("text/html"),
  });
  chrome = startChrome(chromeBin, cdp, `/tmp/chrome-account-groups-${process.pid}`);
  await waitForChrome(cdp, chrome);
  const logged = await fetch(`${base()}/api/session/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ username: "synthetic", password: "synthetic", device_label: "account-groups" }),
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

const NUM = (selector, name) => `Number(document.querySelector('${selector}').getAttribute('${name}'))`;
const HEAD = `document.querySelector('[data-headline="netWorth"]')`;
const read = (name) => `Number(${HEAD}.getAttribute('${name}'))`;

// AE: Joe's own groups. The student loans start grouped (derived on read), a group is one parent row with the
// combined balance, and hiding it takes it out of every total with a note; Show brings it all back.
test("account groups: default student loans, hide and show move every total together, delete only ungroups", { skip, timeout: 240000 }, async () => {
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

    // The student loans start as one parent row under Debt, with the combined balance.
    const rowSel = "[data-side=\"debt\"] [data-group-row]";
    assert.equal(await evalPage(send, `document.querySelectorAll('${rowSel}').length`), 1);
    const owed = await evalPage(send, NUM(rowSel, "data-group-total"));
    assert.ok(owed > 0);
    assert.match(await evalPage(send, `document.querySelector('${rowSel}').innerText`), /^Student loans/);
    const debt = await evalPage(send, read("data-debt"));
    const net = await evalPage(send, read("data-net-worth"));
    assert.equal(await evalPage(send, "document.querySelector('[data-excluded-note]') ? 'note' : 'none'"), "none");
    assert.equal(await evalPage(send, "document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1 ? 'fit' : 'wide'"), "fit");

    // Tapping the row shows its accounts in the panel.
    await pointerClick(send, evalPage, `document.querySelector('${rowSel}')`);
    await waitFor(send, settled, "group panel");
    await waitFor(send, "document.querySelector(\"[data-overlay='panel'] [data-group-panel]\") && document.querySelectorAll('[data-group-member]').length >= 2 ? 'yes' : ''", "group members");

    // Hide: the panel says so, and debt, net worth and the headline note move together.
    await pressLabel(send, evalPage, "Hide group from net worth", "document.querySelector(\"[data-overlay='panel']\")");
    await waitFor(send, `${read("data-debt")} === ${debt - owed} ? 'yes' : ''`, "debt dropped");
    assert.equal(await evalPage(send, read("data-net-worth")), net + owed);
    assert.match(await evalPage(send, "document.querySelector('[data-excluded-note]').innerText"), /Not counting 1 hidden group/);
    await waitFor(send, "document.querySelector(\"[data-overlay='panel']\").innerText.includes('Not counted in net worth') ? 'yes' : ''", "panel note");
    await pressLabel(send, evalPage, "Close");
    await waitFor(send, "!document.querySelector(\"[data-overlay='panel']\") ? 'yes' : ''", "panel closed");
    // It moves under Hidden with a note, and Overview agrees.
    assert.equal(await evalPage(send, "document.querySelectorAll('[data-side=\"debt\"] [data-group-row]').length"), 0);
    assert.equal(await evalPage(send, "document.querySelector('[data-side=\"hidden\"] [data-group-row]') ? 'yes' : 'no'"), "yes");
    assert.match(await evalPage(send, "document.querySelector('[data-side=\"hidden\"]').innerText"), /Not counted in net worth/);
    const cards = JSON.parse(
      await evalPage(
        send,
        "fetch('/api/finance/overview', { cache: 'no-store' }).then((r) => r.json()).then((body) => JSON.stringify({ excluded: body.metrics.excludedGroups, ...Object.fromEntries(body.metrics.cards.map((card) => [card.key, card.valueCents])) }))",
      ),
    );
    assert.equal(cards.excluded, 1);
    assert.equal(cards.netWorth, net + owed);
    assert.equal(cards.debt, debt - owed);

    // Show restores every figure.
    await pointerClick(send, evalPage, "document.querySelector('[data-side=\"hidden\"] [data-group-row]')");
    await waitFor(send, settled, "hidden group panel");
    await pressLabel(send, evalPage, "Hide group from net worth", "document.querySelector(\"[data-overlay='panel']\")");
    await waitFor(send, `${read("data-debt")} === ${debt} && !document.querySelector('[data-excluded-note]') ? 'yes' : ''`, "debt restored");
    assert.equal(await evalPage(send, read("data-net-worth")), net);

    // Delete asks first and only ungroups: the accounts stay and every total is unchanged.
    await pressLabel(send, evalPage, "Delete group", "document.querySelector(\"[data-overlay='panel']\")");
    await waitFor(send, "document.querySelector('[role=\"alertdialog\"]') ? 'yes' : ''", "confirm");
    await pressLabel(send, evalPage, "Cancel");
    assert.equal(await evalPage(send, "document.querySelector('[data-group-row]') ? 'still' : 'gone'"), "still");
    await pressLabel(send, evalPage, "Delete group", "document.querySelector(\"[data-overlay='panel']\")");
    await waitFor(send, "document.querySelector('[role=\"alertdialog\"]') ? 'yes' : ''", "confirm again");
    await pressLabel(send, evalPage, "Delete", "document.querySelector('[role=\"alertdialog\"]')");
    await waitFor(send, "!document.querySelector('[data-group-row]') && !document.querySelector(\"[data-overlay='panel']\") ? 'yes' : ''", "group deleted");
    assert.equal(await evalPage(send, read("data-debt")), debt);
    assert.equal(await evalPage(send, read("data-net-worth")), net);
    assert.ok(Number(await evalPage(send, "document.querySelectorAll('[data-account-row]').length")) > 0);
    // The default does not come back after Delete: a reload still shows no group.
    await send("Page.navigate", { url: `${base()}/finance/accounts` });
    await waitFor(send, "document.querySelector('main[data-ready=\"true\"] [data-reveal=\"accounts\"]') ? 'yes' : ''", "reloaded");
    assert.equal(await evalPage(send, "document.querySelector('[data-group-row]') ? 'back' : 'none'"), "none");

    // Make a group by hand: name it, pick two accounts, save, and it is a parent row with their combined balance.
    await pointerClick(send, evalPage, "document.querySelector('[data-group-new]')");
    await waitFor(send, settled, "group form");
    await waitFor(send, "document.querySelector('[data-group-form] input') === document.activeElement ? 'yes' : ''", "name focus");
    await send("Input.insertText", { text: "Everyday cash" });
    const picks = JSON.parse(await evalPage(send, "JSON.stringify([...document.querySelectorAll('[data-group-form] [data-pick]:not([disabled])')].slice(0, 2).map((el) => el.getAttribute('data-pick')))"));
    for (const id of picks) await pointerClick(send, evalPage, `document.querySelector('[data-pick="${id}"]')`);
    await waitFor(send, "[...document.querySelectorAll('[data-pick][aria-checked=\"true\"]')].length === 2 ? 'yes' : ''", "two picked");
    await pressLabel(send, evalPage, "Save", "document.querySelector('[data-sheet], [data-overlay=\"panel\"]')");
    await waitFor(send, "document.querySelector('[data-group-row]') && !document.querySelector('[data-group-form]') ? 'yes' : ''", "group saved");
    assert.match(await evalPage(send, "document.querySelector('[data-group-row]').innerText"), /^Everyday cash/);
    assert.equal(await evalPage(send, read("data-net-worth")), net);
  } finally {
    if (chrome) await stopProcess(chrome);
    if (child) await stopProcess(child);
    await release();
  }
});
