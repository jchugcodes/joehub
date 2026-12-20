import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { acquireBrowserLock, reservePort, spawnLogged, startChrome, stopProcess, waitForChrome, waitForHttp } from "./support/harness.mjs";
import { pinAsOfScript } from "./support/as-of.mjs";
import { controlFinder, pointerClick } from "./support/pointer.mjs";

// LB at 390 and 1280, in preview mode: write an entry, save, reload and see it; Cancel changes nothing; a failed
// save keeps the text and says so; an empty entry can not be saved. Dec 17: open the entry, edit it (Cancel and a
// failed save change nothing), reload, then delete it after a confirm; the streak and the list drop it. Fictional text only. The entry's day comes
// from the server clock, so the test checks the text and not the date.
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
      JOEHUB_SESSION_SECRET: "journal-notes-secret-value",
    },
  });
  child = started.child;
  await waitForHttp(`${base()}/journal`, {
    child,
    log: started.log,
    accept: (response) => response.status === 200 && (response.headers.get("content-type") || "").includes("text/html"),
  });
  chrome = startChrome(chromeBin, cdp, `/tmp/chrome-journal-notes-${process.pid}`);
  await waitForChrome(cdp, chrome);
  const logged = await fetch(`${base()}/api/session/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ username: "synthetic", password: "synthetic", device_label: "journal-notes" }),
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

// The control sits still for two frames and nothing is animating: only then does a tap land where it is.
const steady = (selector) => `new Promise((resolve) => {
  const el = document.querySelector(${JSON.stringify(selector)});
  if (!el) return resolve("");
  const a = el.getBoundingClientRect();
  requestAnimationFrame(() => requestAnimationFrame(() => {
    const b = el.getBoundingClientRect();
    const still = Math.abs(a.top - b.top) < 0.5 && Math.abs(a.left - b.left) < 0.5;
    resolve(still && !document.getAnimations().some((x) => x.playState === "running" && x.effect && x.effect.getTiming().iterations !== Infinity) ? "yes" : "");
  }));
})`;

const fits = "document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1 ? 'fit' : String(document.documentElement.scrollWidth)";
const stored = "fetch('/api/journal/notes', { cache: 'no-store' }).then((r) => r.json()).then((body) => JSON.stringify(body.entries.map((entry) => entry.text)))";
const shown = "JSON.stringify([...document.querySelectorAll('[data-entry-note]')].map((el) => el.innerText.split('\\n').slice(1).join('\\n').trim()))";

const failNext = (method) => `(() => {
  const real = window.fetch.bind(window);
  window.__restore = () => { window.fetch = real; };
  window.fetch = (input, init) => (init && init.method === ${JSON.stringify(method)}
    ? Promise.resolve(new Response(JSON.stringify({ detail: "unavailable" }), { status: 503, headers: { "content-type": "application/json" } }))
    : real(input, init));
  return "yes";
})()`;

async function press(send, selector) {
  await waitFor(send, steady(selector), `${selector} steady`);
  await pointerClick(send, evalPage, `document.querySelector(${JSON.stringify(selector)})`);
}

async function openPage(cookie, width, height) {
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
  const cooked = await send("Network.setCookie", { name: "joehub_session", value: cookie, url: `${base()}/`, httpOnly: true });
  assert.equal(cooked.result?.success, true);
  await send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: width < 600 });
  await send("Page.addScriptToEvaluateOnNewDocument", { source: pinAsOfScript() });
  return { send, close: () => ws.close() };
}

async function journeyAt(cookie, width, height, label, text) {
  const { send, close } = await openPage(cookie, width, height);
  try {
    const open = async () => {
      await send("Page.navigate", { url: `${base()}/journal` });
      await waitFor(send, "document.querySelector('[data-journal-notes]') && document.querySelector('[data-notes-state]') && document.querySelector('[data-notes-state]').getAttribute('data-notes-state') !== 'loading' ? 'yes' : ''", `${label}: notes loaded`);
    };
    await open();
    const before = await evalPage(send, stored);

    // JJ: write first. The prompt is the first thing under the title.
    assert.equal(await evalPage(send, "document.querySelector('[data-journal-notes] button, [data-journal-notes] form').hasAttribute('data-write-entry') ? 'first' : 'not first'"), "first");
    // Cancel changes nothing: the text is thrown away and nothing is saved.
    await press(send, "[data-write-entry]");
    await waitFor(send, "document.activeElement && document.activeElement.id === 'journal-text' ? 'yes' : ''", `${label}: composer focused`);
    assert.equal(await evalPage(send, "document.querySelector('[data-save-entry]').disabled ? 'off' : 'on'"), "off", "empty text can not be saved");
    await send("Input.insertText", { text: "   " });
    assert.equal(await evalPage(send, "document.querySelector('[data-save-entry]').disabled ? 'off' : 'on'"), "off", "spaces alone can not be saved");
    await send("Input.insertText", { text: "Thrown away (example)" });
    await press(send, "[data-cancel-entry]");
    await waitFor(send, "document.querySelector('[data-composer]') ? '' : 'yes'", `${label}: composer closed`);
    assert.equal(await evalPage(send, stored), before, "Cancel saved nothing");

    // A failed save keeps the text, says so, and saves nothing; Retry then saves.
    await press(send, "[data-write-entry]");
    await waitFor(send, "document.activeElement && document.activeElement.id === 'journal-text' ? 'yes' : ''", `${label}: composer focused again`);
    assert.equal(await evalPage(send, "document.querySelector('#journal-text').value"), "", "the composer reopens empty");
    await send("Input.insertText", { text });
    assert.equal(await evalPage(send, "document.querySelector('[data-save-entry]').disabled ? 'off' : 'on'"), "on");
    await evalPage(send, failNext("POST"));
    await press(send, "[data-save-entry]");
    await waitFor(send, "document.querySelector('[data-composer-error]') ? 'yes' : ''", `${label}: save error`);
    assert.match(await evalPage(send, "document.querySelector('[data-composer-error]').innerText"), /wasn.t saved/);
    assert.equal(await evalPage(send, "document.querySelector('#journal-text').value"), text, "a failed save keeps the text");
    assert.equal(await evalPage(send, stored), before, "a failed save saved nothing");
    await evalPage(send, "window.__restore(); 'yes'");

    await press(send, "[data-save-entry]");
    await waitFor(send, "document.querySelector('[data-composer]') ? '' : 'yes'", `${label}: saved and closed`);
    assert.equal((await evalPage(send, shown)).includes(text), true, "the entry is on the page");
    assert.equal(JSON.parse(await evalPage(send, stored))[0], text, "newest first");

    // LC: the saved entry makes a streak from today, and tapping it shows the entry it is based on.
    // JJ: the streak is a FillTile (1, "day in a row"); the look back knows today is written.
    assert.match(await evalPage(send, "document.querySelector('[data-streak-current]').innerText"), /Streak[\s\S]*1[\s\S]*day in a row/);
    assert.match(await evalPage(send, "document.querySelector('[data-streak-current]').getAttribute('aria-label')"), /1 day, written today/);
    assert.equal(await evalPage(send, "document.querySelector('[data-streak-card]').getAttribute('data-today')"), "written");
    // The grid is the last 28 days with today last.
    assert.equal(await evalPage(send, "document.querySelectorAll('.ds-heat > [data-day]').length"), 28);
    assert.equal(await evalPage(send, "document.querySelector('.ds-heat > [data-day]:last-child').getAttribute('data-today')"), "true");
    assert.equal(await evalPage(send, "document.querySelectorAll('[data-day][data-written=yes]').length"), 1);
    assert.ok((await evalPage(send, "document.querySelectorAll('[data-day][data-written=no]').length")) >= 1, "days without an entry stay empty");
    assert.equal(await evalPage(send, "document.querySelector('[data-streak-based]') ? 'open' : 'closed'"), "closed");
    await press(send, "[data-streak-current]");
    await waitFor(send, "document.querySelector('[data-streak-based]') ? 'yes' : ''", `${label}: streak entries open`);
    assert.match(await evalPage(send, "document.querySelector('[data-streak-entry]').innerText"), new RegExp(text.slice(0, 12)));
    assert.equal(await evalPage(send, fits), "fit", `${label}: streak card fits`);
    await press(send, "[data-streak-current]");

    // Still there after a reload, and only saved entries are on the page: no sample feed.
    await open();
    assert.equal(JSON.parse(await evalPage(send, shown))[0], text);
    assert.equal(await evalPage(send, "document.querySelector('[data-demo-note], [aria-label=\"Journal filters\"]') ? 'demo' : 'none'"), "none");
    assert.doesNotMatch(await evalPage(send, "document.body.innerText"), /Example check-ins|Wins & dates/);
    assert.equal(await evalPage(send, fits), "fit", `${label}: no sideways scroll`);

    // Open the entry in its panel.
    const id = await evalPage(send, "fetch('/api/journal/notes', { cache: 'no-store' }).then((r) => r.json()).then((body) => body.entries[0].id)");
    const row = `[data-entry-note=${JSON.stringify(id)}]`;
    await press(send, row);
    await waitFor(send, "document.querySelector('[data-overlay=panel] [data-entry-text]') ? 'yes' : ''", `${label}: panel open`);
    assert.equal(await evalPage(send, "document.querySelector('[data-entry-text]').innerText"), text);
    assert.equal(await evalPage(send, fits), "fit", `${label}: panel fits`);

    // Edit, then Cancel: nothing changes.
    await press(send, "[data-edit-entry]");
    await waitFor(send, "document.querySelector('#journal-edit-text') ? 'yes' : ''", `${label}: edit open`);
    assert.equal(await evalPage(send, "document.querySelector('#journal-edit-text').value"), text, "prefilled");
    await evalPage(send, "(() => { const el = document.querySelector('#journal-edit-text'); el.focus(); el.select(); return 'yes'; })()");
    await send("Input.insertText", { text: "Thrown away edit (example)" });
    await waitFor(send, steady("[data-overlay=panel] h2"), `${label}: edit settled`);
    await pointerClick(send, evalPage, controlFinder("Cancel", "document.querySelector('[data-overlay=panel]')"));
    await waitFor(send, "document.querySelector('[data-entry-text]') ? 'yes' : ''", `${label}: back to view`);
    assert.equal(await evalPage(send, "document.querySelector('[data-entry-text]').innerText"), text, "Cancel changed nothing");
    assert.equal(JSON.parse(await evalPage(send, stored))[0], text);

    // A failed save keeps the edit and changes nothing; then it saves.
    const changed = `${text} and a walk (example)`;
    await press(send, "[data-edit-entry]");
    await waitFor(send, "document.querySelector('#journal-edit-text') ? 'yes' : ''", `${label}: edit open again`);
    await evalPage(send, "(() => { const el = document.querySelector('#journal-edit-text'); el.focus(); el.select(); return 'yes'; })()");
    await send("Input.insertText", { text: changed });
    await evalPage(send, failNext("PATCH"));
    await press(send, "[data-save-edit]");
    await waitFor(send, "document.querySelector('[data-edit-error]') ? 'yes' : ''", `${label}: edit error`);
    assert.equal(await evalPage(send, "document.querySelector('#journal-edit-text').value"), changed);
    assert.equal(JSON.parse(await evalPage(send, stored))[0], text, "a failed edit saved nothing");
    await evalPage(send, "window.__restore(); 'yes'");
    await press(send, "[data-save-edit]");
    await waitFor(send, "document.querySelector('[data-entry-text]') ? 'yes' : ''", `${label}: edit saved`);
    assert.equal(await evalPage(send, "document.querySelector('[data-entry-text]').innerText"), changed);
    assert.match(await evalPage(send, "document.querySelector('[data-entry-meta]').innerText"), /Edited/);
    assert.equal(JSON.parse(await evalPage(send, stored))[0], changed);

    // Holds after a reload of the entry's own address.
    await send("Page.navigate", { url: `${base()}/journal/${encodeURIComponent(id)}` });
    await waitFor(send, "document.querySelector('[data-entry-text]') ? document.querySelector('[data-entry-text]').innerText : ''", `${label}: reopened`);
    assert.equal(await evalPage(send, "document.querySelector('[data-entry-text]').innerText"), changed);

    // Delete asks first; Cancel keeps it; Delete removes it and the streak with it.
    await press(send, "[data-delete-row]");
    await waitFor(send, "document.querySelector('[role=alertdialog]') ? 'yes' : ''", `${label}: confirm open`);
    await pointerClick(send, evalPage, controlFinder("Cancel", "document.querySelector('[role=alertdialog]')"));
    await waitFor(send, "document.querySelector('[role=alertdialog]') ? '' : 'yes'", `${label}: confirm closed`);
    assert.equal(JSON.parse(await evalPage(send, stored)).length, 1, "Cancel deleted nothing");
    await press(send, "[data-delete-row]");
    await waitFor(send, "document.querySelector('[role=alertdialog]') ? 'yes' : ''", `${label}: confirm open again`);
    await pointerClick(send, evalPage, controlFinder("Delete", "document.querySelector('[role=alertdialog]')"));
    await waitFor(send, "location.pathname === '/journal' && !document.querySelector('[data-overlay=panel]') ? 'yes' : ''", `${label}: back on the list`);
    assert.equal(await evalPage(send, stored), "[]", "deleted on the server");
    await open();
    assert.equal(await evalPage(send, "document.querySelector('[data-notes-state]').getAttribute('data-notes-state')"), "empty");
    assert.equal(await evalPage(send, "document.querySelector('[data-streak-card]') ? 'streak' : 'none'"), "none");
    assert.match(await evalPage(send, "document.querySelector('[data-state=empty]').innerText"), /No entries yet/);
  } finally {
    close();
  }
}

test("journal: write, cancel, fail, save and reload at 390 and 1280", { skip, timeout: 300000 }, async () => {
  const cookie = await boot();
  try {
    await journeyAt(cookie, 390, 844, "390", "A slow morning with coffee (example)");
    await journeyAt(cookie, 1280, 900, "1280", "Planning the weekend trip (example)");
  } finally {
    if (chrome) await stopProcess(chrome);
    if (child) await stopProcess(child);
    await release();
  }
});
