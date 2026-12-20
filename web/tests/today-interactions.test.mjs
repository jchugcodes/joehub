import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { acquireBrowserLock, reservePort, spawnLogged, startChrome, stopProcess, waitForChrome, waitForHttp } from "./support/harness.mjs";
import { pressLabel } from "./support/pointer.mjs";

/**
 * TD: Today and the new tab bar, in a real browser at 390 and 1280. Done on the hero brings the next task in;
 * the Add sheet saves a task through the Tasks API (Cancel saves nothing); the bar is Today, Finance, Add, Jobs,
 * Journal, and Tasks keeps Today selected. Fictional tasks only.
 */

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
      JOEHUB_SESSION_SECRET: "today-browser-secret-value",
    },
  });
  child = started.child;
  const html = (response) => response.status === 200 && (response.headers.get("content-type") || "").includes("text/html");
  await waitForHttp(`${base()}/`, { child, log: started.log, accept: html });
  await waitForHttp(`${base()}/tasks`, { child, log: started.log, accept: html });
  chrome = startChrome(chromeBin, cdp, `/tmp/chrome-today-${process.pid}`);
  await waitForChrome(cdp, chrome);
  const logged = await fetch(`${base()}/api/session/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ username: "synthetic", password: "synthetic", device_label: "today-browser" }),
  });
  assert.equal(logged.status, 200);
  return cookieValue(logged);
}

async function openPage(cookie) {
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
    if (message.id && pending.has(message.id)) {
      pending.get(message.id)(message);
      pending.delete(message.id);
    }
  });
  const send = (method, params = {}) =>
    new Promise((resolve) => {
      const id = ++seq;
      pending.set(id, resolve);
      ws.send(JSON.stringify({ id, method, params }));
    });
  await send("Page.enable");
  await send("Network.enable");
  const cooked = await send("Network.setCookie", { name: "joehub_session", value: cookie, url: `${base()}/`, httpOnly: true });
  assert.equal(cooked.result?.success, true);
  return {
    send,
    async close() {
      ws.close();
      await fetch(`http://127.0.0.1:${cdp}/json/close/${created.id}`);
    },
  };
}

async function evalPage(send, expression) {
  const result = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
  if (result.result?.exceptionDetails) throw new Error(JSON.stringify(result.result.exceptionDetails));
  return result.result?.result?.value;
}

async function waitFor(send, expression, label) {
  const deadline = Date.now() + 45000;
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
  const body = await evalPage(send, "document.body ? document.body.innerText.slice(0, 400) : ''").catch(() => last);
  throw new Error(`timed out waiting for ${label}; last=${last}; body=${body}`);
}

async function gotoToday(send, width) {
  await send("Emulation.setDeviceMetricsOverride", { width, height: 900, deviceScaleFactor: 1, mobile: width < 500 });
  await send("Page.navigate", { url: `${base()}/` });
  await waitFor(send, "document.querySelector(\"[data-today='ok'] [data-hero='task']\") ? 'yes' : ''", `today at ${width}`);
}

const BAR = `(() => {
  const nav = document.querySelector("nav[aria-label='Primary']");
  if (!nav) return null;
  const items = [...nav.querySelectorAll("li")].map((li) => {
    const el = li.querySelector("a, button");
    return el ? (el.tagName === "A" ? (el.textContent || "").replace(/\\s+/g, " ").trim() : el.getAttribute("aria-label")) : "";
  });
  const current = nav.querySelector("a[aria-current='page']");
  const heights = [...nav.querySelectorAll("a, button")].map((el) => Math.round(el.getBoundingClientRect().height));
  return JSON.stringify({ items, current: current ? current.getAttribute("href") : "", heights, fits: document.documentElement.scrollWidth <= document.documentElement.clientWidth });
})()`;

async function bar(send) {
  return JSON.parse(await evalPage(send, BAR));
}

const heroTask = "document.querySelector(\"[data-hero='task']\")?.getAttribute('data-task-id') || ''";

function setText(value) {
  return `(() => {
    const el = document.getElementById("add-text");
    if (!el) return "";
    const desc = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), "value");
    desc.set.call(el, ${JSON.stringify(value)});
    el.dispatchEvent(new Event("input", { bubbles: true }));
    return el.value;
  })()`;
}

async function todayTitles(auth) {
  const response = await fetch(`${base()}/api/today`, { headers: auth });
  assert.equal(response.status, 200);
  const body = await response.json();
  return body.tasks.map((task) => task.title);
}

test.after(async () => {
  await stopProcess(chrome);
  await stopProcess(child);
  await release();
});

test("Today: hero Done, Add a task, and the five-place bar at 390 and 1280", { timeout: 300000, skip }, async () => {
  const cookie = await boot();
  const auth = { "content-type": "application/json", cookie: `joehub_session=${cookie}` };
  for (const [index, title] of ["Water the sample fern", "Sort the sample mail", "Wipe the sample shelf"].entries()) {
    const made = await fetch(`${base()}/api/tasks`, { method: "POST", headers: { ...auth, "idempotency-key": `today-browser-${index}` }, body: JSON.stringify({ title }) });
    assert.equal(made.status, 201, await made.clone().text());
  }
  const page = await openPage(cookie);
  const { send } = page;
  try {
    // 390: the bar, then Done on the hero.
    await gotoToday(send, 390);
    const phone = await bar(send);
    assert.deepEqual(phone.items, ["Today", "Finance", "Add", "Jobs", "Journal"]);
    assert.equal(phone.current, "/");
    assert.ok(phone.heights.every((height) => height >= 44), JSON.stringify(phone.heights));
    assert.equal(phone.fits, true);

    const first = await evalPage(send, heroTask);
    assert.ok(first);
    assert.equal(await pressLabel(send, evalPage, "Done"), "yes");
    await waitFor(send, `(() => { const id = ${heroTask}; return id && id !== ${JSON.stringify(first)} && document.querySelector('[data-today-undo]') ? 'yes' : ''; })()`, "next task slides in");
    const before = await todayTitles(auth);
    assert.equal(before.length, 2);

    // Cancel changes nothing.
    assert.equal(await pressLabel(send, evalPage, "Add"), "yes");
    await waitFor(send, "document.getElementById('add-text') ? 'yes' : ''", "add sheet");
    assert.equal(await evalPage(send, setText("Do not keep this sample")), "Do not keep this sample");
    await evalPage(send, "document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); 'yes'");
    await waitFor(send, "document.getElementById('add-text') ? '' : 'yes'", "sheet closed");
    assert.deepEqual(await todayTitles(auth), before);

    // Add a task through the sheet: it lands on the list and Today reads it.
    assert.equal(await pressLabel(send, evalPage, "Add"), "yes");
    await waitFor(send, "document.querySelector('#add-form')?.getAttribute('data-add-kind') === 'Task' ? 'yes' : ''", "task kind");
    assert.equal(await evalPage(send, setText("Return the sample library book")), "Return the sample library book");
    assert.equal(await pressLabel(send, evalPage, "Add task"), "yes");
    await waitFor(send, "document.querySelector(\"[data-added='Task']\") && !document.getElementById('add-text') ? 'yes' : ''", "task added");
    assert.ok((await todayTitles(auth)).includes("Return the sample library book"));

    // The Settings corner opens Settings, and Tasks keeps Today selected.
    assert.equal(await pressLabel(send, evalPage, "Settings"), "yes");
    await waitFor(send, "location.pathname.startsWith('/more') ? 'yes' : ''", "settings");
    assert.equal((await bar(send)).current, "/");
    await send("Page.navigate", { url: `${base()}/tasks` });
    await waitFor(send, "document.querySelector(\"[data-ready='true'] h1\")?.textContent === 'Tasks' ? 'yes' : ''", "tasks");
    assert.equal((await bar(send)).current, "/");

    // 1280: the task list sits beside the hero; Done on the hero still works.
    await gotoToday(send, 1280);
    const wide = await bar(send);
    assert.deepEqual(wide.items, ["Today", "Finance", "Add", "Jobs", "Journal"]);
    assert.equal(wide.current, "/");
    const layout = JSON.parse(
      await waitFor(
        send,
        `(() => {
          const hero = document.querySelector("[data-hero='task']");
          const list = document.querySelector("[data-today-list]");
          if (!hero || !list) return "";
          const a = hero.getBoundingClientRect();
          const b = list.getBoundingClientRect();
          return JSON.stringify({ beside: b.left >= a.right - 1 && b.top < a.bottom, rows: list.querySelectorAll("[data-today-task]").length });
        })()`,
        "list beside hero",
      ),
    );
    assert.equal(layout.beside, true);
    assert.equal(layout.rows, 3);
    const second = await evalPage(send, heroTask);
    assert.equal(await pressLabel(send, evalPage, "Done"), "yes");
    await waitFor(send, `(() => { const id = ${heroTask}; return id && id !== ${JSON.stringify(second)} && document.querySelectorAll("[data-today-task]").length === 2 ? 'yes' : ''; })()`, "next task at 1280");
    assert.equal((await todayTitles(auth)).length, 2);
  } finally {
    await page.close();
  }
});
