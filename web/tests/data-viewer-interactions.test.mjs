import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { createClient } from "@libsql/client";
import { migrateLibsql } from "../scripts/libsql-migrate.mjs";
import { acquireBrowserLock, reservePort, spawnLogged, startChrome, stopProcess, waitForChrome, waitForHttp } from "./support/harness.mjs";
import { pointerClick } from "./support/pointer.mjs";

// DV: Settings → Data lists the tables, opens one, pages it, and shows a row in a panel. Fictional rows only.
const ROOT = fileURLToPath(new URL("..", import.meta.url));
const chromeBin = ["google-chrome", "google-chrome-stable"].find((bin) => spawnSync("which", [bin]).status === 0);
const skip = chromeBin ? false : "google-chrome is not installed";

function cookieValue(response) {
  const rows = typeof response.headers.getSetCookie === "function" ? response.headers.getSetCookie() : [];
  const raw = rows.find((row) => row.startsWith("joehub_session=")) || response.headers.get("set-cookie") || "";
  return raw.split(";", 1)[0].slice("joehub_session=".length);
}

async function evalPage(send, expression) {
  const result = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
  if (result.result?.exceptionDetails) throw new Error(JSON.stringify(result.result.exceptionDetails));
  return result.result?.result?.value;
}

async function waitFor(send, expression, label) {
  const deadline = Date.now() + 30000;
  let last = "";
  while (Date.now() < deadline) {
    try {
      const value = await evalPage(send, expression);
      last = value == null ? "" : String(value);
      if (value) return value;
    } catch (error) {
      last = error instanceof Error ? error.message.slice(0, 160) : "error";
    }
    await new Promise((resolve) => setTimeout(resolve, 120));
  }
  throw new Error(`timed out waiting for ${label}; last=${last}`);
}

test("Settings → Data lists tables, pages a bot table, and shows a row on phone and desktop", { skip }, async () => {
  const release = await acquireBrowserLock();
  const port = await reservePort();
  const cdp = await reservePort();
  const base = `http://127.0.0.1:${port}`;
  const dir = mkdtempSync(path.join(tmpdir(), "data-viewer-"));
  const dbUrl = `file:${path.join(dir, "hub.db")}`;
  const db = createClient({ url: dbUrl });
  await migrateLibsql({ client: db, url: dbUrl, test: true });
  for (let index = 1; index <= 60; index += 1) {
    await db.execute({
      sql: "INSERT INTO open_loops (id, item, status, notes, created_at, updated_at, updated_by) VALUES (?, ?, ?, ?, ?, ?, ?)",
      args: [`loop-${String(index).padStart(2, "0")}`, `Sample loop ${index}`, "Open", index === 51 ? "A long sample note. ".repeat(20) : null, 1, 1, "Sample bot"],
    });
  }
  db.close();

  let child = null;
  let chrome = null;
  const started = spawnLogged(["node_modules/next/dist/bin/next", "dev", "-H", "127.0.0.1", "-p", String(port)], {
    cwd: ROOT,
    env: {
      PATH: process.env.PATH,
      HOME: process.env.HOME || "/tmp",
      TMPDIR: process.env.TMPDIR || "/tmp",
      LANG: "C.UTF-8",
      NODE_ENV: "development",
      JOEHUB_DEV_AUTH: "1",
      JOEHUB_SESSION_SECRET: "data-viewer-browser-secret-value",
      JOEHUB_LIBSQL_URL: dbUrl,
    },
  });
  child = started.child;
  try {
    await waitForHttp(`${base}/more/settings`, { child, log: started.log, accept: (response) => response.status === 200 });
    chrome = startChrome(chromeBin, cdp, `/tmp/chrome-data-viewer-${process.pid}`);
    await waitForChrome(cdp, chrome);
    const logged = await fetch(`${base}/api/session/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ username: "synthetic", password: "synthetic", device_label: "data-viewer-browser" }),
    });
    assert.equal(logged.status, 200);
    const cookie = cookieValue(logged);
    const created = await fetch(`http://127.0.0.1:${cdp}/json/new?about:blank`, { method: "PUT" }).then((response) => response.json());
    const ws = new WebSocket(created.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => {
      ws.addEventListener("open", resolve);
      ws.addEventListener("error", reject);
    });
    const pending = new Map();
    let seq = 0;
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
    await send("Runtime.enable");
    await send("Network.enable");
    const cooked = await send("Network.setCookie", { name: "joehub_session", value: cookie, url: `${base}/`, httpOnly: true });
    assert.equal(cooked.result?.success, true);

    // Phone: Settings has a Data entry that opens the table list.
    await send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
    await send("Page.navigate", { url: `${base}/more/settings` });
    await waitFor(send, "document.querySelector('[data-settings-link=\"data\"]') ? 'yes' : ''", "data link");
    await pointerClick(send, evalPage, "document.querySelector('[data-settings-link=\"data\"]')");
    await waitFor(send, "document.querySelector('[data-table=\"open_loops\"]')?.innerText.includes('60 rows') ? 'yes' : ''", "table list");
    const first = await evalPage(send, "[...document.querySelectorAll('[data-table]')].slice(0, 5).map((el) => el.getAttribute('data-table')).join(',')");
    assert.equal(first, "open_loops,sell_items,dream_items,ideas,budget_limits");
    await pointerClick(send, evalPage, "document.querySelector('[data-table=\"open_loops\"]')");
    await waitFor(send, "document.querySelector('[data-layout=\"cards\"]') && document.querySelector('[data-range]')?.innerText === '1–50 of 60' ? 'yes' : ''", "first page");
    assert.equal(await evalPage(send, "document.querySelector('[data-title]').innerText"), "Open Loops");
    assert.equal(await evalPage(send, "document.querySelector('[data-page=\"prev\"]').disabled"), true);
    await pointerClick(send, evalPage, "document.querySelector('[data-page=\"next\"]')");
    await waitFor(send, "document.querySelector('[data-range]')?.innerText === '51–60 of 60' ? 'yes' : ''", "second page");
    assert.equal(await evalPage(send, "document.querySelector('[data-page=\"next\"]').disabled"), true);
    await pointerClick(send, evalPage, "document.querySelector('[data-row=\"0\"]')");
    await waitFor(send, "document.querySelector('[data-overlay=\"panel\"] [data-field=\"notes\"]')?.innerText.includes('A long sample note.') ? 'yes' : ''", "row panel");
    const noEdit = await evalPage(send, "document.querySelectorAll('[data-overlay=\"panel\"] input, [data-overlay=\"panel\"] textarea').length");
    assert.equal(noEdit, 0);

    // Desktop: the same table is a scrollable table.
    await send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
    await send("Page.navigate", { url: `${base}/more/settings/data?table=open_loops` });
    await waitFor(send, "document.querySelector('[data-layout=\"table\"] tbody tr') && document.querySelectorAll('[data-layout=\"table\"] tbody tr').length === 50 ? 'yes' : ''", "desktop table");
    ws.close();
  } finally {
    await stopProcess(chrome);
    await stopProcess(child);
    await release();
  }
});
