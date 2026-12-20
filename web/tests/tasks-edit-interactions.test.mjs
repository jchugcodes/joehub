import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { acquireBrowserLock, reservePort, spawnLogged, startChrome, stopProcess, waitForChrome, waitForHttp } from "./support/harness.mjs";
import { pressLabel } from "./support/pointer.mjs";
import { detroitCalendarDate } from "../lib/detroit-date.mjs";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const ARTIFACTS = "/opt/cursor/artifacts";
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
      JOEHUB_SESSION_SECRET: "tasks-edit-browser-secret",
      JOEHUB_SCREENSHOTS: "1",
    },
  });
  child = started.child;
  await waitForHttp(`${base()}/tasks`, {
    child,
    log: started.log,
    accept: (response) => response.status === 200 && (response.headers.get("content-type") || "").includes("text/html"),
  });
  chrome = startChrome(chromeBin, cdp, `/tmp/chrome-tasks-edit-${process.pid}`);
  await waitForChrome(cdp, chrome);
  const logged = await fetch(`${base()}/api/session/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ username: "synthetic", password: "synthetic", device_label: "tasks-edit" }),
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
  const cooked = await send("Network.setCookie", {
    name: "joehub_session",
    value: cookie,
    url: `${base()}/`,
    httpOnly: true,
  });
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
  let body = "";
  try {
    body = await evalPage(send, "document.body ? document.body.innerText.slice(0, 500) : ''");
  } catch {
    body = last;
  }
  throw new Error(`timed out waiting for ${label}; last=${last}; body=${body}`);
}

async function size(send, width) {
  await send("Emulation.setDeviceMetricsOverride", {
    width,
    height: 900,
    deviceScaleFactor: 1,
    mobile: width < 500,
  });
}

async function shot(send, name) {
  await new Promise((resolve) => setTimeout(resolve, 150));
  const image = await send("Page.captureScreenshot", { format: "png" });
  writeFileSync(`${ARTIFACTS}/${name}`, Buffer.from(image.result.data, "base64"));
}

const overlaySettled = `(() => { const panel = document.querySelector("[data-overlay='panel']"); if (!panel) return ""; const box = panel.getBoundingClientRect(); const busy = panel.getAnimations({ subtree: true }).some((animation) => animation.playState === "running"); return !busy && panel.getAttribute("data-state") === "open" && box.width > 200 && box.right <= window.innerWidth + 2 && box.left >= -2 ? "yes" : ""; })()`;

async function press(send, label) {
  if (typeof label === "string" && label.startsWith("Edit ")) {
    if ((await evalPage(send, "document.querySelector(\"[data-overlay='panel']\") ? 'yes' : ''")) !== "yes") {
      assert.equal(await pressLabel(send, evalPage, label), "yes");
      if ((await evalPage(send, "document.getElementById('task-title') ? 'yes' : ''")) === "yes") return "yes";
    }
    await waitFor(send, overlaySettled, "task detail");
    if ((await evalPage(send, "document.getElementById('task-title') ? 'yes' : ''")) === "yes") {
      await waitFor(send, overlaySettled, "edit settled");
      return "yes";
    }
    assert.equal(await pressLabel(send, evalPage, "Edit"), "yes");
    await waitFor(send, "document.getElementById('task-title') ? 'yes' : ''", "edit form");
    await waitFor(send, overlaySettled, "edit settled");
    return "yes";
  }
  return pressLabel(send, evalPage, label);
}

const fill = (fields) => `(() => {
  const set = (id, value) => {
    const el = document.getElementById(id);
    const desc = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), "value");
    desc.set.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
  };
  ${Object.entries(fields)
    .map(([id, value]) => `set(${JSON.stringify(id)}, ${JSON.stringify(value)});`)
    .join("\n")}
  return document.getElementById("task-title").value;
})()`;

async function gotoTasks(send, width) {
  await size(send, width);
  await send("Page.navigate", { url: `${base()}/tasks` });
  await waitFor(send, "document.querySelector(\"[data-ready='true'] h1\")?.textContent === 'Tasks' ? 'yes' : ''", "tasks");
}

test.after(async () => {
  await stopProcess(chrome);
  await stopProcess(child);
  await release();
});

test("editing a task works at phone and desktop widths", { timeout: 300000, skip }, async () => {
  mkdirSync(ARTIFACTS, { recursive: true });
  const cookie = await boot();
  const created = await fetch(`${base()}/api/tasks`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie: `joehub_session=${cookie}`, "idempotency-key": "edit-browser-1" },
    body: JSON.stringify({
      title: "Pack the sample box",
      notes: "A made-up note.",
      dueDate: "2026-11-20",
      priority: "High",
      status: "Doing",
      project: "Errands",
    }),
  });
  assert.equal(created.status, 201, await created.clone().text());
  const page = await openPage(cookie);
  const { send } = page;
  try {
    await gotoTasks(send, 390);
    await waitFor(send, "document.body.innerText.includes('Pack the sample box') ? 'yes' : ''", "seed 390");
    assert.equal(await press(send, "Edit Pack the sample box"), "yes");
    await waitFor(send, "document.querySelector(\"[role='dialog']\") ? 'yes' : ''", "edit sheet 390");
    const prefilled = await evalPage(
      send,
      `(() => ({
        title: document.getElementById("task-title").value,
        notes: document.getElementById("task-notes").value,
        due: document.getElementById("task-due").value,
        priority: document.getElementById("task-priority").value,
        status: document.getElementById("task-status").value,
        project: document.getElementById("task-project")?.getAttribute("data-value") ? document.querySelector("#task-project .truncate")?.textContent : "",
        done: [...document.querySelectorAll("#task-status option")].some((option) => option.textContent === "Done"),
        heading: document.querySelector("[role='dialog'] h2")?.textContent || "",
      }))()`,
    );
    assert.equal(prefilled.title, "Pack the sample box");
    assert.equal(prefilled.notes, "A made-up note.");
    assert.equal(prefilled.due, "2026-11-20");
    assert.equal(prefilled.priority, "High");
    assert.equal(prefilled.status, "Doing");
    assert.equal(prefilled.project, "Errands");
    assert.equal(prefilled.done, true);
    assert.equal(prefilled.heading, "Edit task");
    assert.ok((await evalPage(send, "document.documentElement.scrollWidth - document.documentElement.clientWidth")) <= 1);
    await shot(send, "tasks_edit_sheet_390.png");
    // TG: the fields sit in groups. Due and Priority are their own rows, each value in a right-hand well that
    // stays inside its row (iOS once drew the date field wider than its column), with the same height; Today
    // sits on the Due row, centered on its label. Delete is its own row, set apart below the groups.
    const fields = await evalPage(
      send,
      `(() => {
        const box = (el) => { const r = el.getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height }; };
        const due = document.getElementById("task-due");
        const priority = document.getElementById("task-priority");
        const today = document.querySelector("[data-due-today]");
        const label = document.querySelector("label[for='task-due']");
        const row = due.closest(".field-row");
        const groups = [...document.querySelectorAll("[role='dialog'] [data-field-group]")];
        const remove = document.querySelector("[role='dialog'] [data-delete-row]");
        const last = groups.filter((group) => !group.contains(remove)).pop();
        return JSON.stringify({
          due: box(due), priority: box(priority), column: box(row), today: box(today), label: box(label),
          groups: groups.map((group) => group.getAttribute("data-field-group")),
          sameGroup: due.closest("[data-field-group]") === priority.closest("[data-field-group]"),
          deleteText: remove ? remove.innerText.trim() : "",
          deleteGap: remove && last ? remove.getBoundingClientRect().top - last.getBoundingClientRect().bottom : -1,
          appearance: getComputedStyle(due).webkitAppearance || getComputedStyle(due).appearance,
        });
      })()`,
    );
    const geometry = JSON.parse(fields);
    assert.deepEqual(geometry.groups.slice(0, 3), ["what", "when", "where"], JSON.stringify(geometry));
    assert.equal(geometry.sameGroup, true);
    assert.ok(geometry.due.bottom <= geometry.priority.top, JSON.stringify(geometry));
    assert.ok(geometry.due.right <= geometry.column.right + 0.5 && geometry.due.left >= geometry.column.left - 0.5, JSON.stringify(geometry));
    assert.ok(Math.abs(geometry.due.right - geometry.priority.right) < 1 && Math.abs(geometry.due.height - geometry.priority.height) < 1, JSON.stringify(geometry));
    assert.ok(geometry.today.right <= geometry.due.left + 1 && Math.abs((geometry.today.top + geometry.today.bottom) / 2 - (geometry.label.top + geometry.label.bottom) / 2) < 3, JSON.stringify(geometry));
    assert.equal(geometry.deleteText, "Delete");
    assert.ok(geometry.deleteGap >= 24, JSON.stringify(geometry));
    assert.equal(geometry.appearance, "none");
    assert.equal(await press(send, "Today"), "yes");
    assert.equal(await evalPage(send, "document.getElementById('task-due').value"), detroitCalendarDate(Date.now()));

    assert.equal(
      await evalPage(
        send,
        fill({
          "task-title": "Pack the sample crate",
          "task-notes": "",
          "task-due": "",
          "task-priority": "",
          "task-status": "Blocked",
          "task-project": "",
        }),
      ),
      "Pack the sample crate",
    );
    assert.equal(await press(send, "Save"), "yes");
    await waitFor(
      send,
      "document.body.innerText.includes('Pack the sample crate') && !document.querySelector(\"[role='dialog']\") ? 'yes' : ''",
      "saved 390",
    );
    assert.equal(await evalPage(send, "document.body.innerText.includes('A made-up note.') ? 'yes' : 'no'"), "no");
    assert.equal(await evalPage(send, "document.body.innerText.includes('2026-11-20') ? 'yes' : 'no'"), "no");
    assert.equal(await evalPage(send, "document.body.innerText.includes('Blocked') ? 'yes' : 'no'"), "yes");
    await evalPage(send, "localStorage.removeItem('joehub.tasks.unfinished'); 'yes'");
    await send("Page.reload", { ignoreCache: true });
    await waitFor(
      send,
      "document.querySelector(\"[data-ready='true']\") && document.body.innerText.includes('Pack the sample crate') ? 'yes' : ''",
      "reload 390",
    );
    assert.ok((await evalPage(send, "document.documentElement.scrollWidth - document.documentElement.clientWidth")) <= 1);
    await shot(send, "tasks_edit_saved_390.png");

    assert.equal(await press(send, "Edit Pack the sample crate"), "yes");
    await waitFor(send, "document.getElementById('task-title') ? 'yes' : ''", "cancel sheet");
    // Measure once the sheet has finished sliding in; mid-slide the tap point can land on the scrim.
    // The panel can report open while its sheet is still parked off-screen, so also wait for the sheet itself.
    await waitFor(
      send,
      `(() => { const sheet = document.querySelector("[data-sheet]"); if (!sheet) return ""; const host = sheet.closest("[data-overlay]") || sheet; if (host.getAnimations({ subtree: true }).some((a) => a.playState === "running")) return ""; const r = sheet.getBoundingClientRect(); return r.left >= -1 && r.right <= window.innerWidth + 1 ? "yes" : ""; })()`,
      "cancel sheet on screen",
    );
    // An empty Due reads "None" in muted text, like Quantity, inside its well; the native field stays tappable
    // underneath. Notes starts at four rows and grows with its text up to a cap, then scrolls.
    const notesBox = `(() => { const n = document.getElementById("task-notes"); return JSON.stringify({ height: n.getBoundingClientRect().height, scroll: n.scrollHeight, client: n.clientHeight }); })()`;
    const emptyDue = JSON.parse(
      await evalPage(
        send,
        `(() => {
          const due = document.getElementById("task-due");
          const none = due.parentElement.querySelector("[data-due-empty]");
          const well = due.getBoundingClientRect();
          const mark = none ? none.getBoundingClientRect() : null;
          const hit = mark ? document.elementFromPoint(mark.left + 8, (mark.top + mark.bottom) / 2) : null;
          return JSON.stringify({
            due: due.value,
            text: none ? none.textContent.trim() : "",
            shown: !!none && getComputedStyle(none).display !== "none",
            muted: Boolean(none && none.classList.contains("text-muted") && getComputedStyle(none).color !== getComputedStyle(document.getElementById("task-title")).color),
            inside: !!mark && mark.left >= well.left - 0.5 && mark.right <= well.right + 0.5 && mark.top >= well.top - 0.5 && mark.bottom <= well.bottom + 0.5,
            tapsReachField: hit === due,
            // The native empty text (mm/dd/yyyy on desktop) is hidden under "None" while the field isn't focused.
            nativeHidden: getComputedStyle(due).color === "rgba(0, 0, 0, 0)",
          });
        })()`,
      ),
    );
    assert.equal(emptyDue.due, "");
    assert.equal(emptyDue.text, "None", JSON.stringify(emptyDue));
    assert.ok(emptyDue.shown && emptyDue.inside && emptyDue.tapsReachField && emptyDue.nativeHidden && emptyDue.muted, JSON.stringify(emptyDue));
    const emptyNotes = JSON.parse(await evalPage(send, notesBox));
    assert.ok(emptyNotes.height >= 100, `notes start at about four rows: ${JSON.stringify(emptyNotes)}`);
    await evalPage(send, fill({ "task-notes": Array.from({ length: 7 }, (_, i) => `Made-up line ${i + 1}`).join("\n") }));
    const grown = JSON.parse(await evalPage(send, notesBox));
    assert.ok(grown.height > emptyNotes.height + 40 && grown.scroll <= grown.client + 1, `notes grow with the text: ${JSON.stringify(grown)}`);
    await evalPage(send, fill({ "task-notes": Array.from({ length: 40 }, (_, i) => `Made-up line ${i + 1}`).join("\n") }));
    const capped = JSON.parse(await evalPage(send, notesBox));
    assert.ok(capped.height <= 241 && capped.scroll > capped.client, `notes stop growing at the cap: ${JSON.stringify(capped)}`);
    await evalPage(send, fill({ "task-due": "2026-11-21" }));
    assert.equal(await evalPage(send, "document.querySelector('[data-due-empty]') ? 'yes' : 'no'"), "no");
    assert.equal(await evalPage(send, fill({ "task-title": "Do not keep edit" })), "Do not keep edit");
    assert.equal(await press(send, "Cancel"), "yes");
    await waitFor(send, "document.getElementById('task-title') ? '' : 'closed'", "cancel closed");
    assert.equal(await evalPage(send, "document.body.innerText.includes('Do not keep edit') ? 'yes' : 'no'"), "no");
    assert.equal(await evalPage(send, "document.body.innerText.includes('Pack the sample crate') ? 'yes' : 'no'"), "yes");

    assert.equal(await press(send, "Edit Pack the sample crate"), "yes");
    await waitFor(send, "document.getElementById('task-title') ? 'yes' : ''", "escape sheet");
    assert.equal(await evalPage(send, fill({ "task-title": "Escape should not save" })), "Escape should not save");
    await evalPage(send, "document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); 'yes'");
    await waitFor(send, "document.getElementById('task-title') ? '' : 'closed'", "escape closed");
    assert.equal(await evalPage(send, "document.body.innerText.includes('Escape should not save') ? 'yes' : 'no'"), "no");

    assert.equal(await press(send, "Edit Pack the sample crate"), "yes");
    await waitFor(send, "document.getElementById('task-title') ? 'yes' : ''", "blank sheet");
    assert.equal(await evalPage(send, fill({ "task-title": "   " })), "   ");
    assert.equal(await press(send, "Save"), "yes");
    await waitFor(send, "document.getElementById('task-title-error')?.textContent.includes('Enter a title') ? 'yes' : ''", "blank title");
    assert.equal(await evalPage(send, "document.activeElement?.id === 'task-title' ? 'yes' : document.activeElement?.id || 'none'"), "yes");
    await shot(send, "tasks_edit_error_390.png");
    assert.equal(await press(send, "Cancel"), "yes");
    await waitFor(send, "document.getElementById('task-title') ? '' : 'closed'", "blank closed");

    assert.equal(await press(send, "Edit Pack the sample crate"), "yes");
    await waitFor(send, "document.getElementById('task-title') ? 'yes' : ''", "failed sheet");
    assert.equal(await evalPage(send, fill({ "task-title": "Should not stick" })), "Should not stick");
    await evalPage(
      send,
      `(() => {
        const orig = window.fetch.bind(window);
        window.fetch = (input, init) => {
          const method = (init && init.method) || "GET";
          if (String(method).toUpperCase() === "PATCH") return Promise.reject(new TypeError("Failed to fetch"));
          return orig(input, init);
        };
        return "armed";
      })()`,
    );
    assert.equal(await press(send, "Save"), "yes");
    await waitFor(
      send,
      "document.body.innerText.includes('Your changes are still here') && document.getElementById('task-title').value === 'Should not stick' ? 'yes' : ''",
      "failed save",
    );
    assert.equal(await press(send, "Cancel"), "yes");
    await waitFor(send, "document.body.innerText.includes('Pack the sample crate') && !document.body.innerText.includes('Should not stick') ? 'yes' : ''", "server copy");

    assert.equal(await press(send, "Edit Pack the sample crate"), "yes");
    await waitFor(send, "document.getElementById('task-title') ? 'yes' : ''", "missing sheet");
    await evalPage(
      send,
      `(() => {
        const orig = window.fetch.bind(window);
        window.fetch = (input, init) => {
          const url = typeof input === "string" ? input : (input && input.url) || "";
          const method = (init && init.method) || "GET";
          if (String(method).toUpperCase() === "PATCH") {
            return Promise.resolve(new Response(JSON.stringify({ detail: "This task is no longer here." }), { status: 404, headers: { "content-type": "application/json" } }));
          }
          return orig(input, init);
        };
        return "armed";
      })()`,
    );
    assert.equal(await evalPage(send, fill({ "task-title": "Gone title" })), "Gone title");
    assert.equal(await press(send, "Save"), "yes");
    await waitFor(send, "document.querySelector(\"[data-missing='true']\")?.textContent.includes('no longer here') ? 'yes' : ''", "missing");
    await waitFor(send, "document.body.innerText.includes('Pack the sample crate') ? 'yes' : ''", "list refreshed");

    await evalPage(
      send,
      `(() => {
        const orig = window.fetch.bind(window);
        window.fetch = (input, init) => {
          const url = typeof input === "string" ? input : (input && input.url) || "";
          const method = (init && init.method) || (input && input.method) || "GET";
          if (String(url).includes("/api/tasks") && String(method).toUpperCase() === "GET") {
            return Promise.reject(new TypeError("Failed to fetch"));
          }
          return orig(input, init);
        };
        window.dispatchEvent(new Event("focus"));
        return "armed";
      })()`,
    );
    await waitFor(send, "document.querySelector(\"[data-offline='true']\") ? 'yes' : ''", "offline");
    const offline = await evalPage(
      send,
      `(() => {
        const edit = document.querySelector("button[aria-label='Edit Pack the sample crate']");
        const add = [...document.querySelectorAll("button")].find((el) => (el.innerText || "").trim() === "Add a task" || el.getAttribute("aria-label") === "Add a task");
        return {
          editDisabled: Boolean(edit && edit.disabled),
          addDisabled: Boolean(add && add.disabled),
          dialog: Boolean(document.querySelector("[role='dialog']")),
          editOpacity: edit ? getComputedStyle(edit).opacity : "",
        };
      })()`,
    );
    assert.equal(offline.editDisabled, true);
    assert.equal(offline.addDisabled, true);
    assert.equal(offline.dialog, false);
    assert.ok(Number(offline.editOpacity) < 1);

    await gotoTasks(send, 1280);
    await waitFor(send, "document.body.innerText.includes('Pack the sample crate') ? 'yes' : ''", "seed 1280");
    assert.equal(await press(send, "Edit Pack the sample crate"), "yes");
    await waitFor(send, "document.getElementById('task-title')?.value === 'Pack the sample crate' ? 'yes' : ''", "edit sheet 1280");
    assert.ok((await evalPage(send, "document.documentElement.scrollWidth - document.documentElement.clientWidth")) <= 1);
    await shot(send, "tasks_edit_sheet_1280.png");
    assert.equal(await evalPage(send, fill({ "task-title": "Pack the sample trunk", "task-status": "To do" })), "Pack the sample trunk");
    assert.equal(await press(send, "Save"), "yes");
    await waitFor(
      send,
      "document.body.innerText.includes('Pack the sample trunk') && !document.querySelector(\"[role='dialog']\") ? 'yes' : ''",
      "saved 1280",
    );
    await shot(send, "tasks_edit_saved_1280.png");
    assert.equal(await press(send, "Edit Pack the sample trunk"), "yes");
    await waitFor(send, "document.getElementById('task-title') ? 'yes' : ''", "error sheet 1280");
    assert.equal(await evalPage(send, fill({ "task-title": "" })), "");
    assert.equal(await press(send, "Save"), "yes");
    await waitFor(send, "document.getElementById('task-title-error')?.textContent.includes('Enter a title') ? 'yes' : ''", "blank 1280");
    assert.equal(await evalPage(send, "document.activeElement?.id === 'task-title' ? 'yes' : document.activeElement?.id || 'none'"), "yes");
    await shot(send, "tasks_edit_error_1280.png");
    assert.equal(await evalPage(send, "document.body.innerText.includes('Pack the sample trunk') ? 'yes' : 'no'"), "yes");
    assert.equal(await evalPage(send, "[...document.querySelectorAll('#task-status option')].map((option) => option.value).join('|')"), "To do|Doing|Blocked|Done");
    assert.equal(await evalPage(send, fill({ "task-title": "Pack the sample trunk", "task-status": "Done" })), "Pack the sample trunk");
    assert.equal(await press(send, "Save"), "yes");
    await waitFor(
      send,
      "document.querySelector(\"[aria-label='Completed']\") && document.querySelector(\"[aria-label='Reopen Pack the sample trunk']\") && !document.querySelector(\"[role='dialog']\") ? 'yes' : ''",
      "done stays in Completed",
    );
  } finally {
    await page.close();
  }
});
