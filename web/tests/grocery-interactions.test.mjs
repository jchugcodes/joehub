import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { acquireBrowserLock, reservePort, spawnLogged, startChrome, stopProcess, waitForChrome, waitForHttp } from "./support/harness.mjs";
import { controlFinder, pointerClick, pressLabel } from "./support/pointer.mjs";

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
      JOEHUB_SESSION_SECRET: "grocery-browser-secret-value",
    },
  });
  child = started.child;
  await waitForHttp(`${base()}/grocery`, {
    child,
    log: started.log,
    accept: (response) => response.status === 200 && (response.headers.get("content-type") || "").includes("text/html"),
  });
  chrome = startChrome(chromeBin, cdp, `/tmp/chrome-grocery-${process.pid}`);
  await waitForChrome(cdp, chrome);
  const logged = await fetch(`${base()}/api/session/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ username: "synthetic", password: "synthetic", device_label: "grocery-browser" }),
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
  await send("Page.addScriptToEvaluateOnNewDocument", {
    source: `(() => {
      const orig = EventTarget.prototype.addEventListener;
      EventTarget.prototype.addEventListener = function (type, listener, options) {
        if (type === "online") {
          window.__joehubIgnoredOnline = (window.__joehubIgnoredOnline || 0) + 1;
          return;
        }
        return orig.call(this, type, listener, options);
      };
    })();`,
  });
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
    body = await evalPage(send, "document.body ? document.body.innerText.slice(0, 500) : ''");
  } catch {
    body = last;
  }
  throw new Error(`timed out waiting for ${label}; last=${last}; body=${body}`);
}

async function size(send, width, height = 844) {
  await send("Emulation.setDeviceMetricsOverride", {
    width,
    height,
    deviceScaleFactor: 1,
    mobile: width < 500,
  });
  const onGrocery = await evalPage(send, "document.querySelector('[data-layout]') ? 'yes' : ''");
  if (onGrocery) {
    await waitFor(send, `document.querySelector("[data-layout='${width >= 1024 ? "panel" : "sheet"}']") ? 'yes' : ''`, `layout ${width}`);
  }
}

async function shot(send, name) {
  await new Promise((resolve) => setTimeout(resolve, 150));
  const image = await send("Page.captureScreenshot", { format: "png" });
  mkdirSync(ARTIFACTS, { recursive: true });
  writeFileSync(`${ARTIFACTS}/${name}`, Buffer.from(image.result.data, "base64"));
}

async function press(send, label, scope) {
  if (typeof label === "string" && label.startsWith("Edit ") && !scope) {
    if ((await evalPage(send, "document.querySelector(\"[data-overlay='panel']\") ? 'yes' : ''")) !== "yes") {
      await pressLabel(send, evalPage, label, scope);
      if ((await evalPage(send, "document.getElementById('grocery-name') ? 'yes' : ''")) === "yes") return "yes";
    }
    const settled = `(() => { const panel = document.querySelector("[data-overlay='panel']"); if (!panel) return ""; const busy = panel.getAnimations({ subtree: true }).some((animation) => animation.playState === "running"); return !busy && panel.getAttribute("data-state") === "open" ? "yes" : ""; })()`;
    const openBy = Date.now() + 8000;
    while (Date.now() < openBy && (await evalPage(send, settled)) !== "yes") await new Promise((resolve) => setTimeout(resolve, 50));
    if ((await evalPage(send, "document.getElementById('grocery-name') ? 'yes' : ''")) === "yes") return "yes";
    await pressLabel(send, evalPage, "Edit");
    const formBy = Date.now() + 8000;
    while (Date.now() < formBy && (await evalPage(send, "document.getElementById('grocery-name') ? 'yes' : ''")) !== "yes") await new Promise((resolve) => setTimeout(resolve, 50));
    const idleBy = Date.now() + 8000;
    while (Date.now() < idleBy && (await evalPage(send, settled)) !== "yes") await new Promise((resolve) => setTimeout(resolve, 50));
    return "yes";
  }
  return pressLabel(send, evalPage, label, scope);
}

function fill(id, value) {
  return `(() => {
    const el = document.getElementById(${JSON.stringify(id)});
    if (!el) return "";
    const set = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), "value").set;
    set.call(el, ${JSON.stringify(value)});
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
    return "yes";
  })()`;
}

function clickBox(send, selector) {
  return pointerClick(send, evalPage, `document.querySelector(${JSON.stringify(selector)})`);
}

async function gotoGrocery(send, width, height = 844) {
  await size(send, width, height);
  await send("Page.navigate", { url: `${base()}/grocery` });
  await waitFor(send, "document.querySelector(\"[data-ready='true'] h1\")?.textContent === 'Grocery' ? 'yes' : ''", "grocery");
}

test("grocery add, validation, cancel, reload, and offline reconnect", { timeout: 240000, skip }, async () => {
  const cookie = await boot();
  const page = await openPage(cookie);
  const { send } = page;
  const auth = { cookie: `joehub_session=${cookie}`, "content-type": "application/json" };
  try {
    await gotoGrocery(send, 390);
    const titlePaint = await evalPage(
      send,
      `(() => {
        const h1 = document.querySelector("h1");
        const theme = document.querySelector("[data-theme]");
        const title = getComputedStyle(h1);
        const ink = getComputedStyle(theme);
        const readable = title.color === ink.color && title.color !== ink.backgroundColor;
        const sized = Math.round(parseFloat(title.fontSize)) === 24;
        return readable && sized ? "yes" : JSON.stringify({ color: title.color, ink: ink.color, bg: ink.backgroundColor, size: title.fontSize });
      })()`,
    );
    assert.equal(titlePaint, "yes");
    await waitFor(send, "document.body.innerText.includes('No items') && document.querySelector('[data-empty-icon]') ? 'yes' : ''", "empty");
    assert.equal(
      await evalPage(
        send,
        "document.querySelector(\"button[aria-label='Add an item']\") ? 'round' : ([...document.querySelectorAll('button')].some((el) => (el.innerText || '').trim() === 'Add an item') ? 'wide' : 'missing')",
      ),
      // TG2: Add is the round plus in the header at every width, empty list included.
      "round",
    );
    const nav = await evalPage(
      send,
      `(() => {
        const links = [...document.querySelectorAll("nav[aria-label='Primary'] a")];
        return {
          labels: links.map((link) => link.innerText.replace(/\\s+/g, " ").trim()),
          home: links.find((link) => link.innerText.includes("Today"))?.getAttribute("aria-current") || "",
          jobs: links.find((link) => link.innerText.includes("Jobs"))?.getAttribute("aria-current") || "",
          font: getComputedStyle(document.querySelector("h1")).fontFamily,
          outfit: getComputedStyle(document.documentElement).getPropertyValue("--font-outfit").trim(),
          body: getComputedStyle(document.body).fontFamily,
        };
      })()`,
    );
    // TD: the bar is Today, Finance, Add (a button, not a link), Jobs, Journal; Grocery keeps Today selected.
    assert.deepEqual(nav.labels.map((label) => label.split(" ").pop()), ["Today", "Finance", "Jobs", "Journal"]);
    assert.equal(nav.home, "page");
    assert.equal(nav.jobs, "");
    const outfitName = nav.outfit.replaceAll(/['"]/g, "").trim();
    assert.ok(outfitName.length > 0, JSON.stringify(nav));
    assert.ok(nav.font.toLowerCase().includes(outfitName.toLowerCase()), JSON.stringify(nav));
    assert.notEqual(nav.font, nav.body, JSON.stringify(nav));
    assert.equal(await evalPage(send, "document.querySelector(\"[role='checkbox'], input[type=checkbox]\") ? 'yes' : 'no'"), "no");
    await shot(send, "grocery_g02_390.png");
    await gotoGrocery(send, 1280);
    await waitFor(send, "document.body.innerText.includes('No items') && document.body.innerText.includes('Select an item') ? 'yes' : ''", "empty desktop");
    await shot(send, "grocery_g02_1280.png");

    await gotoGrocery(send, 390, 685);
    assert.equal(await press(send, "Add an item"), "yes");
    await waitFor(send, "document.querySelector('#grocery-name') ? 'yes' : ''", "add sheet");
    const focused = await evalPage(send, "document.activeElement?.id || ''");
    assert.equal(focused, "grocery-name");
    await clickBox(send, "#grocery-quantity");
    await waitFor(send, "(document.getElementById('grocery-name-error')?.textContent || '').trim() === 'Enter a name.' ? 'yes' : ''", "blank name");
    assert.equal(await evalPage(send, "[...document.querySelectorAll('button')].find((el) => (el.innerText || '').trim() === 'Save')?.disabled === false ? 'yes' : 'no'"), "yes");
    assert.equal(await press(send, "Save"), "yes");
    assert.equal(await evalPage(send, "document.activeElement?.id || ''"), "grocery-name");
    await shot(send, "grocery_blank_name_390.png");
    const footer = await evalPage(
      send,
      `(() => {
        const button = [...document.querySelectorAll("button")].find((el) => (el.innerText || "").trim() === "Save");
        const box = button.getBoundingClientRect();
        const nav = document.querySelector("nav[aria-label='Primary']");
        const navTop = nav ? nav.getBoundingClientRect().top : window.innerHeight;
        return box.top >= 0 && box.bottom <= navTop + 1 && box.height >= 44 ? "yes" : JSON.stringify({ top: box.top, bottom: box.bottom, height: box.height, navTop, inner: window.innerHeight });
      })()`,
    );
    assert.equal(footer, "yes");
    assert.equal(await evalPage(send, fill("grocery-name", "Apples")), "yes");
    assert.equal(await evalPage(send, fill("grocery-quantity", "-1")), "yes");
    await waitFor(send, "[...document.querySelectorAll('button')].find((el) => (el.innerText || '').trim() === 'Save')?.disabled === false ? 'yes' : ''", "save enabled");
    assert.equal(await press(send, "Save"), "yes");
    await waitFor(send, "document.getElementById('grocery-quantity-error')?.textContent === 'Enter a valid quantity.' ? 'yes' : ''", "bad quantity");
    assert.equal(await press(send, "Cancel"), "yes");
    await waitFor(send, "!document.querySelector('[role=dialog]') && document.body.innerText.includes('No items') ? 'yes' : ''", "cancel empty");
    const listed = await fetch(`${base()}/api/grocery`, { headers: { cookie: auth.cookie } });
    assert.deepEqual(await listed.json(), []);

    const samples = [
      { name: "Bananas", quantity: "6", section: "Produce" },
      { name: "Organic gluten-free rolled oats, family size", quantity: "1 bag", section: "Produce" },
      { name: "Oat milk", quantity: "1 carton", section: "Dairy", notes: "Barista style if they have it" },
      { name: "Eggs", quantity: "1 dozen", section: "Dairy" },
      { name: "Paper towels", quantity: "2" },
    ];
    for (const sample of samples) {
      const created = await fetch(`${base()}/api/grocery`, { method: "POST", headers: auth, body: JSON.stringify(sample) });
      assert.equal(created.status, 201);
    }
    await gotoGrocery(send, 390);
    await waitFor(send, "document.body.innerText.includes('Paper towels') ? 'yes' : ''", "seeded list");
    // The list arrives with a small rise (XL). Mid-rise, a fractional transform reads a 44px box as 43.99998px,
    // so measure the tap targets once the list has settled.
    await waitFor(send, "document.querySelector('[data-reveal]')?.getAnimations().some((animation) => animation.playState === 'running') ? '' : 'yes'", "seeded list settled");
    const sections = await evalPage(send, "[...document.querySelectorAll('section h2 span:first-child')].map((el) => el.textContent).join('|')");
    assert.equal(sections, "Produce|Dairy|No section");
    const wrapped = await evalPage(
      send,
      `(() => {
        const row = [...document.querySelectorAll("[data-item-name]")].find((el) => el.textContent.includes("Organic gluten-free"));
        return row && row.scrollWidth <= row.clientWidth + 1 && document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1 ? "yes" : "no";
      })()`,
    );
    assert.equal(wrapped, "yes");
    // TG2: the section is the heading, so a row shows its quantity on the right.
    assert.match(await evalPage(send, "document.querySelector(\"section[aria-label='Produce']\")?.innerText || ''"), /Bananas\s+6/);
    assert.match(await evalPage(send, "document.body.innerText"), /Barista style if they have it/);
    assert.equal(await evalPage(send, "document.body.innerText.includes('2') && !document.body.innerText.includes('2 ·') ? 'yes' : 'no'"), "yes");
    const checks = await evalPage(
      send,
      `(() => {
        const boxes = [...document.querySelectorAll("[role='checkbox']")];
        const size = boxes.every((box) => {
          const rect = box.getBoundingClientRect();
          return rect.width >= 44 && rect.height >= 44;
        });
        return boxes.length === 5 && size && boxes.every((box) => box.getAttribute("aria-checked") === "false") && !document.body.innerText.includes("Remove checked") && !document.querySelector("[data-clear-checked]") ? "yes" : "no";
      })()`,
    );
    assert.equal(checks, "yes");
    await shot(send, "grocery_g01_390.png");
    const phoneAdd = await evalPage(
      send,
      `(() => {
        const round = document.querySelector("button[aria-label='Add an item']");
        const pill = [...document.querySelectorAll("button")].find((el) => (el.innerText || "").trim() === "Add an item");
        const box = round ? round.getBoundingClientRect() : null;
        // TG2: the round plus sits in the header, not floating over the list.
        return round && !pill && getComputedStyle(round).position !== "fixed" && round.closest("header") && box.width >= 44 && Math.abs(box.width - box.height) < 2 ? "yes" : "no";
      })()`,
    );
    assert.equal(phoneAdd, "yes");
    await gotoGrocery(send, 1280);
    await waitFor(send, "document.body.innerText.includes('Select an item') && document.body.innerText.includes('Bananas') ? 'yes' : ''", "desktop list");
    const desktopAdd = await evalPage(
      send,
      `(() => {
        // TG2: the same round plus in the header, at the top of the list column (not the side panel).
        const round = document.querySelector("button[aria-label='Add an item']");
        const pill = [...document.querySelectorAll("button")].find((el) => (el.innerText || "").trim() === "Add an item");
        if (!round || pill) return "no";
        const box = round.getBoundingClientRect();
        const style = getComputedStyle(round);
        const inColumn = style.position !== "fixed" && box.height >= 44 && box.width < 280 && box.left < window.innerWidth * 0.6 && Boolean(round.closest("header"));
        return inColumn ? "yes" : JSON.stringify({ left: box.left, width: box.width, height: box.height, position: style.position });
      })()`,
    );
    assert.equal(desktopAdd, "yes");
    await shot(send, "grocery_g09_1280.png");

    await gotoGrocery(send, 390);
    assert.equal(await press(send, "Add an item"), "yes");
    await waitFor(send, "document.querySelector('#grocery-name') ? 'yes' : ''", "sheet over list");
    const suggestions = await evalPage(send, "[...document.querySelectorAll('#grocery-section option')].map((el) => el.value).filter(Boolean).join('|')");
    assert.equal(suggestions, "Produce|Dairy");
    await shot(send, "grocery_g03_390.png");
    assert.equal(await evalPage(send, fill("grocery-name", "Oat milk")), "yes");
    await waitFor(send, "document.getElementById('grocery-duplicate')?.textContent === 'Oat milk is already on the list' ? 'yes' : ''", "duplicate hint");
    assert.equal(await evalPage(send, "[...document.querySelectorAll('button')].find((el) => (el.innerText || '').trim() === 'Save')?.disabled === false ? 'yes' : 'no'"), "yes");
    assert.equal(await press(send, "Cancel"), "yes");
    await send("Page.reload", { ignoreCache: true });
    await waitFor(send, "document.body.innerText.includes('Oat milk') ? 'yes' : ''", "reloaded");
    assert.equal(await evalPage(send, "(document.body.innerText.match(/Oat milk/g) || []).length === 1 ? 'yes' : 'no'"), "yes");

    await gotoGrocery(send, 1280);
    assert.equal(await press(send, "Add an item"), "yes");
    await waitFor(send, "document.querySelector(\"[data-layout='panel'] [role='dialog']\") ? 'yes' : ''", "desktop add");
    const headerSave = await evalPage(
      send,
      `(() => {
        const dialog = document.querySelector("[role='dialog']");
        const save = [...dialog.querySelectorAll("button")].find((el) => (el.innerText || "").trim() === "Save");
        const box = save.getBoundingClientRect();
        const title = dialog.querySelector("h2")?.getBoundingClientRect();
        return box.top < 120 && Math.abs(box.top - title.top) < 40 ? "yes" : "no";
      })()`,
    );
    assert.equal(headerSave, "yes");
    await shot(send, "grocery_g10_1280.png");
    assert.equal(await press(send, "Cancel"), "yes");

    async function devtoolsOffline() {
      await send("Network.emulateNetworkConditions", { offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0 });
      const started = Date.now();
      let banner = "";
      while (Date.now() - started < 1500) {
        banner = await evalPage(send, "document.querySelector(\"[data-link='offline']\") ? 'yes' : ''");
        if (banner) return;
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      await evalPage(send, "window.dispatchEvent(new Event('focus')); 'yes'");
    }

    async function firstItemTop() {
      const value = await evalPage(
        send,
        `(() => {
          const row = document.querySelector("section li");
          if (!row) return "";
          return String(Math.round(row.getBoundingClientRect().top));
        })()`,
      );
      assert.match(String(value), /^\d+$/);
      return Number(value);
    }

    async function bannerCycle(width, offlineName, reconnectName, backName) {
      await gotoGrocery(send, width);
      await waitFor(send, "document.body.innerText.includes('Bananas') ? 'yes' : ''", `list ${width}`);
      // The list arrives with a small rise (XL); measure it once it has settled.
      await waitFor(send, "document.querySelector('[data-reveal]')?.getAnimations().some((animation) => animation.playState === 'running') ? '' : 'yes'", `list settled ${width}`);
      const rowBefore = await firstItemTop();
      await devtoolsOffline();
      await waitFor(send, "document.querySelector(\"[data-link='offline']\")?.textContent.includes('Offline') && document.querySelector(\"[data-link='offline']\")?.textContent.includes('Last updated') ? 'yes' : ''", `offline ${width}`);
      assert.equal(await evalPage(send, "document.body.innerText.includes('Bananas') ? 'yes' : 'no'"), "yes");
      assert.equal(await evalPage(send, "document.querySelector(\"[data-link='offline']\")?.textContent.includes('America/Detroit') && !document.querySelector(\"[data-link='offline']\")?.textContent.includes('read-only') ? 'yes' : 'no'"), "yes");
      const add = await evalPage(
        send,
        `(() => {
          const node = [...document.querySelectorAll("button")].find((el) => (el.innerText || "").trim() === "Add an item" || el.getAttribute("aria-label") === "Add an item");
          return node && node.disabled ? "yes" : "no";
        })()`,
      );
      assert.equal(add, "yes");
      assert.equal(await firstItemTop(), rowBefore);
      await shot(send, offlineName);
      await evalPage(
        send,
        `(() => {
          const orig = window.fetch;
          window.fetch = (input, init) => {
            const url = String(input && input.url ? input.url : input);
            if (url.includes("/api/health")) return new Promise((resolve) => setTimeout(() => resolve(orig(input, init)), 2500));
            return orig(input, init);
          };
          return "yes";
        })()`,
      );
      await send("Network.emulateNetworkConditions", { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
      await waitFor(send, "document.querySelector(\"[data-link='reconnecting']\")?.textContent.trim() === 'Reconnecting…' ? 'yes' : ''", `reconnecting ${width}`, 20000);
      await shot(send, reconnectName);
      await waitFor(send, "document.querySelector(\"[data-link='back']\")?.innerText.includes('Back online') ? 'yes' : ''", `back ${width}`, 20000);
      assert.equal(await evalPage(send, "document.body.innerText.includes('Bananas') ? 'yes' : 'no'"), "yes");
      await shot(send, backName);
      if (width === 1280) {
        assert.equal(await press(send, "Dismiss"), "yes");
        await waitFor(send, "!document.querySelector('[data-link]') ? 'yes' : ''", "dismissed");
      } else {
        await waitFor(send, "!document.querySelector('[data-link]') ? 'yes' : ''", "auto dismiss", 5000);
      }
      assert.equal(await evalPage(send, "[...document.querySelectorAll('button')].find((el) => el.getAttribute('aria-label') === 'Add an item' || (el.innerText || '').trim() === 'Add an item')?.disabled === false ? 'yes' : 'no'"), "yes");
    }

    await bannerCycle(390, "grocery_g07_390.png", "grocery_g08_reconnecting_390.png", "grocery_g08_back_390.png");
    await bannerCycle(1280, "grocery_g07_1280.png", "grocery_g08_reconnecting_1280.png", "grocery_g08_back_1280.png");
    assert.equal(await evalPage(send, "typeof window.__joehubIgnoredOnline === 'number' ? 'yes' : 'no'"), "yes");

    await gotoGrocery(send, 390);
    assert.equal(await press(send, "Add an item"), "yes");
    await waitFor(send, "document.querySelector('#grocery-name') ? 'yes' : ''", "enter sheet");
    await clickBox(send, "#grocery-name");
    assert.equal(await evalPage(send, fill("grocery-name", "Lemons")), "yes");
    await waitFor(send, "[...document.querySelectorAll('button')].find((el) => (el.innerText || '').trim() === 'Save')?.disabled === false ? 'yes' : ''", "lemons save");
    assert.equal(await evalPage(send, "document.getElementById('grocery-form').requestSubmit(); 'yes'"), "yes");
    await waitFor(send, "!document.querySelector('[role=dialog]') && document.body.innerText.includes('Lemons') ? 'yes' : ''", "enter saved", 20000);
    await send("Page.reload", { ignoreCache: true });
    await waitFor(send, "document.body.innerText.includes('Lemons') && document.body.innerText.includes('Produce') ? 'yes' : ''", "lemons held");

    await gotoGrocery(send, 1280);
    assert.equal(await press(send, "Add an item"), "yes");
    await waitFor(send, "document.querySelector('#grocery-name') ? 'yes' : ''", "double sheet");
    assert.equal(await evalPage(send, fill("grocery-name", "Limes")), "yes");
    assert.equal(await evalPage(send, fill("grocery-section", "Produce")), "yes");
    assert.equal(await pointerClick(send, evalPage, controlFinder("Save"), 2), "yes");
    await waitFor(send, "!document.querySelector('[role=dialog]') && document.body.innerText.includes('Limes') ? 'yes' : ''", "one lime", 20000);
    const after = await fetch(`${base()}/api/grocery`, { headers: { cookie: auth.cookie } });
    const names = (await after.json()).map((item) => item.name);
    assert.equal(names.filter((name) => name === "Limes").length, 1);
    assert.equal(names.filter((name) => name === "Lemons").length, 1);

    await send("Page.navigate", { url: `${base()}/finance` });
    await waitFor(
      send,
      "location.pathname.startsWith('/finance') && document.body.classList.contains('font-sans') && document.body.querySelector('.finance-type') ? 'yes' : ''",
      "finance route",
    );
    await evalPage(send, "document.fonts.ready.then(() => 'ready')");
    const financeFontExpression = `(() => {
        const outfit = getComputedStyle(document.documentElement).getPropertyValue("--font-outfit");
        const body = getComputedStyle(document.body).fontFamily;
        return { outfit, body, grocery: document.querySelector(".grocery-type") ? "yes" : "no", tasks: document.querySelector(".tasks-type") ? "yes" : "no" };
      })()`;
    const fontBy = Date.now() + 3000;
    let financeFont = await evalPage(send, financeFontExpression);
    while (Date.now() < fontBy && !(/DM Sans|__DM_Sans/i.test(financeFont?.body || "") && !/Outfit/i.test(financeFont?.body || ""))) {
      await new Promise((resolve) => setTimeout(resolve, 100));
      financeFont = await evalPage(send, financeFontExpression);
    }
    assert.equal(financeFont.grocery, "no");
    assert.equal(financeFont.tasks, "no");
    assert.match(financeFont.body, /DM Sans|__DM_Sans/i, JSON.stringify(financeFont));
    assert.doesNotMatch(financeFont.body, /Outfit/i, JSON.stringify(financeFont));
  } finally {
    await page.close();
    await stopProcess(chrome);
    await stopProcess(child);
    await release();
    chrome = null;
    child = null;
  }
});

test("grocery edit, cancel, delete, and a failed save leave the item", { timeout: 240000, skip }, async () => {
  const cookie = await boot();
  const page = await openPage(cookie);
  const { send } = page;
  const auth = { cookie: `joehub_session=${cookie}`, "content-type": "application/json" };
  const milk = { name: "Oat milk", quantity: "1 carton", section: "Dairy", notes: "Barista style if they have it" };
  try {
    const created = await fetch(`${base()}/api/grocery`, { method: "POST", headers: auth, body: JSON.stringify(milk) });
    assert.equal(created.status, 201);
    const bananas = await fetch(`${base()}/api/grocery`, { method: "POST", headers: auth, body: JSON.stringify({ name: "Bananas", quantity: "6", section: "Produce" }) });
    assert.equal(bananas.status, 201);
    const id = (await created.json()).id;

    await gotoGrocery(send, 390);
    await waitFor(send, "document.body.innerText.includes('Oat milk') ? 'yes' : ''", "list");
    assert.equal(await press(send, "Edit Oat milk"), "yes");
    await waitFor(send, "document.querySelector('[role=dialog] h2')?.textContent === 'Edit item' ? 'yes' : ''", "edit sheet");
    const prefilled = await evalPage(
      send,
      `(() => ({
        name: document.getElementById("grocery-name")?.value,
        quantity: document.getElementById("grocery-quantity")?.value,
        section: document.getElementById("grocery-section")?.value,
        notes: document.getElementById("grocery-notes")?.value,
        hint: document.getElementById("grocery-duplicate") ? "yes" : "no",
        suggestions: [...document.querySelectorAll("#grocery-section option")].map((el) => el.value).filter(Boolean).join("|"),
      }))()`,
    );
    assert.deepEqual(
      { name: prefilled.name, quantity: prefilled.quantity, section: prefilled.section, notes: prefilled.notes, hint: prefilled.hint },
      { name: "Oat milk", quantity: "1 carton", section: "Dairy", notes: "Barista style if they have it", hint: "no" },
    );
    assert.equal(prefilled.suggestions, "Dairy|Produce");
    await shot(send, "grocery_g04_390.png");

    assert.equal(await evalPage(send, fill("grocery-name", "Whole milk")), "yes");
    assert.equal(await evalPage(send, fill("grocery-quantity", "")), "yes");
    assert.equal(await press(send, "Cancel"), "yes");
    await waitFor(send, "!document.getElementById('grocery-name') ? 'yes' : ''", "cancelled");
    await send("Page.reload", { ignoreCache: true });
    await waitFor(send, "/1 carton/.test(document.querySelector(\"section[aria-label='Dairy']\")?.innerText || '') && document.body.innerText.includes('Barista style if they have it') ? 'yes' : ''", "cancel restored");
    assert.equal(await evalPage(send, "document.body.innerText.includes('Whole milk') ? 'yes' : 'no'"), "no");

    assert.equal(await press(send, "Edit Oat milk"), "yes");
    await waitFor(send, "document.getElementById('grocery-name')?.value === 'Oat milk' ? 'yes' : ''", "reopened");
    assert.equal(await evalPage(send, fill("grocery-quantity", "-2 bags")), "yes");
    assert.equal(await press(send, "Save"), "yes");
    await waitFor(send, "document.getElementById('grocery-quantity-error')?.textContent === 'Enter a valid quantity.' ? 'yes' : ''", "edit quantity");
    assert.equal(await evalPage(send, fill("grocery-name", "")), "yes");
    assert.equal(await evalPage(send, "[...document.querySelectorAll('button')].find((el) => (el.innerText || '').trim() === 'Save')?.disabled === false ? 'yes' : 'no'"), "yes");
    assert.equal(await press(send, "Save"), "yes");
    await waitFor(send, "(document.getElementById('grocery-name-error')?.textContent || '').trim() === 'Enter a name.' ? 'yes' : ''", "blank edit name");
    assert.equal(await evalPage(send, "document.activeElement?.id || ''"), "grocery-name");
    assert.equal(await evalPage(send, fill("grocery-name", "Oat milk")), "yes");
    assert.equal(await evalPage(send, fill("grocery-quantity", "")), "yes");
    assert.equal(await evalPage(send, fill("grocery-notes", "")), "yes");
    assert.equal(await evalPage(send, fill("grocery-section", "Produce")), "yes");
    assert.equal(await press(send, "Save"), "yes");
    await waitFor(send, "!document.querySelector('[role=dialog]') && !document.body.innerText.includes('1 carton') && !document.body.innerText.includes('Barista') ? 'yes' : ''", "cleared fields", 20000);
    await send("Page.reload", { ignoreCache: true });
    await waitFor(send, "document.body.innerText.includes('Oat milk') && !document.body.innerText.includes('Barista') ? 'yes' : ''", "edits held");
    const stored = await fetch(`${base()}/api/grocery/${id}`, { headers: { cookie: auth.cookie } });
    const saved = await stored.json();
    assert.equal(saved.name, "Oat milk");
    assert.equal(saved.section, "Produce");
    assert.equal(saved.quantity, undefined);
    assert.equal(saved.notes, undefined);

    assert.equal(await press(send, "Edit Oat milk"), "yes");
    await waitFor(send, "document.querySelector('[role=dialog] h2')?.textContent === 'Edit item' ? 'yes' : ''", "edit again");
    assert.equal(await evalPage(send, fill("grocery-name", "Lost milk")), "yes");
    await evalPage(
      send,
      `(() => {
        const orig = window.fetch;
        window.fetch = (input, init) => {
          const url = String(input && input.url ? input.url : input);
          const method = String((init && init.method) || (input && input.method) || "GET").toUpperCase();
          if (method === "PATCH" && url.includes("/api/grocery/")) {
            window.fetch = orig;
            return Promise.resolve(new Response(JSON.stringify({ detail: "unavailable" }), { status: 500, headers: { "content-type": "application/json" } }));
          }
          return orig(input, init);
        };
        return "yes";
      })()`,
    );
    assert.equal(await press(send, "Save"), "yes");
    await waitFor(send, "document.body.innerText.includes('Couldn\\'t save these edits.') ? 'yes' : ''", "save failed");
    assert.equal(await evalPage(send, "document.getElementById('grocery-name')?.value"), "Lost milk");
    const unchanged = await fetch(`${base()}/api/grocery/${id}`, { headers: { cookie: auth.cookie } });
    assert.equal((await unchanged.json()).name, "Oat milk");
    assert.equal(await press(send, "Cancel"), "yes");

    assert.equal(await press(send, "Edit Oat milk"), "yes");
    assert.equal(await evalPage(send, "document.body.innerText.includes('Delete this item?') ? 'yes' : 'no'"), "no");
    assert.equal(await press(send, "Delete"), "yes");
    await waitFor(send, "(() => { const legacy = document.getElementById('grocery-delete-dialog'); if (legacy) return legacy.innerText.includes('Delete this item?') && legacy.innerText.includes('Oat milk') && legacy.innerText.includes(\"This can't be undone.\") ? 'yes' : ''; const shared = document.querySelector(\"[role='alertdialog']\"); return shared?.querySelector('h2')?.textContent === 'Delete this item?' ? 'yes' : ''; })()", "confirm");
    await shot(send, "grocery_g04_delete_390.png");
    await evalPage(send, "document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); 'yes'");
    await waitFor(send, "!document.querySelector(\"[role='alertdialog']\") && document.querySelector('[role=dialog] h2')?.textContent === 'Edit item' ? 'yes' : ''", "escape confirm");
    assert.equal(await press(send, "Delete"), "yes");
    await waitFor(send, "document.querySelector(\"[role='alertdialog'] h2\")?.textContent === 'Delete this item?' ? 'yes' : ''", "confirm again");
    assert.equal(await press(send, "Cancel", "document.getElementById('grocery-delete-dialog') || document.querySelector(\"[role='alertdialog']\")"), "yes");
    await waitFor(send, "!document.querySelector(\"[role='alertdialog']\") ? 'yes' : ''", "cancel confirm");
    assert.equal(await press(send, "Delete"), "yes");
    await waitFor(send, "document.querySelector(\"[role='alertdialog'] h2\")?.textContent === 'Delete this item?' ? 'yes' : ''", "confirm delete");
    await evalPage(
      send,
      `(() => {
        const orig = window.fetch;
        window.fetch = (input, init) => {
          const url = String(input && input.url ? input.url : input);
          const method = String((init && init.method) || (input && input.method) || "GET").toUpperCase();
          if (method === "DELETE" && url.includes("/api/grocery/")) {
            window.fetch = orig;
            return Promise.resolve(new Response(JSON.stringify({ detail: "unavailable" }), { status: 500, headers: { "content-type": "application/json" } }));
          }
          return orig(input, init);
        };
        return "yes";
      })()`,
    );
    assert.equal(await press(send, "Delete", "document.getElementById('grocery-delete-dialog') || document.querySelector(\"[role='alertdialog']\")"), "yes");
    await waitFor(send, "document.body.innerText.includes('Couldn\\'t delete this item.') && document.querySelector(\"[role='alertdialog']\") ? 'yes' : ''", "delete failed");
    assert.equal((await (await fetch(`${base()}/api/grocery/${id}`, { headers: { cookie: auth.cookie } })).json()).name, "Oat milk");
    assert.equal(await press(send, "Delete", "document.getElementById('grocery-delete-dialog') || document.querySelector(\"[role='alertdialog']\")"), "yes");
    await waitFor(send, "!document.querySelector('[role=dialog]') && !document.body.innerText.includes('Oat milk') && document.body.innerText.includes('Bananas') ? 'yes' : ''", "deleted", 20000);
    await send("Page.reload", { ignoreCache: true });
    await waitFor(send, "document.body.innerText.includes('Bananas') && !document.body.innerText.includes('Oat milk') ? 'yes' : ''", "delete held");

    const again = await fetch(`${base()}/api/grocery`, { method: "POST", headers: auth, body: JSON.stringify(milk) });
    assert.equal(again.status, 201);
    await gotoGrocery(send, 390);
    await waitFor(send, "document.body.innerText.includes('Oat milk') ? 'yes' : ''", "restored item");
    await send("Network.emulateNetworkConditions", { offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0 });
    await evalPage(send, "window.dispatchEvent(new Event('focus')); 'yes'");
    await waitFor(send, "document.querySelector(\"[data-link='offline']\") ? 'yes' : ''", "offline edit");
    assert.equal(
      await evalPage(
        send,
        `(() => {
          const node = [...document.querySelectorAll("button")].find((el) => el.getAttribute("aria-label") === "Edit Oat milk");
          return node && node.disabled ? "yes" : "no";
        })()`,
      ),
      "yes",
    );
    await send("Network.emulateNetworkConditions", { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
    await evalPage(send, "window.dispatchEvent(new Event('focus')); 'yes'");
    await waitFor(send, "!document.querySelector('[data-link]') && document.body.innerText.includes('Oat milk') ? 'yes' : ''", "back for desktop", 20000);

    await gotoGrocery(send, 1280);
    assert.equal(await press(send, "Edit Oat milk"), "yes");
    await waitFor(send, "document.querySelector(\"[data-layout='panel'] [role='dialog'] h2\")?.textContent === 'Edit item' ? 'yes' : ''", "desktop edit");
    const header = await evalPage(
      send,
      `(() => {
        const dialog = document.querySelector("[role='dialog']");
        const labels = [...dialog.querySelectorAll("button")].map((el) => (el.innerText || "").trim()).filter(Boolean);
        return labels.join("|");
      })()`,
    );
    assert.match(header, /Delete/);
    assert.match(header, /Cancel/);
    assert.match(header, /Save/);
    await shot(send, "grocery_g04_1280.png");
    assert.equal(await press(send, "Cancel"), "yes");
  } finally {
    await page.close();
    await stopProcess(chrome);
    await stopProcess(child);
    await release();
    chrome = null;
    child = null;
  }
});

test("grocery check and uncheck hold, and an offline attempt queues nothing", { timeout: 240000, skip }, async () => {
  const cookie = await boot();
  const page = await openPage(cookie);
  const { send } = page;
  const auth = { cookie: `joehub_session=${cookie}`, "content-type": "application/json" };
  const samples = [
    { name: "Bananas", quantity: "6", section: "Produce" },
    { name: "Organic gluten-free rolled oats, family size", quantity: "1 bag", section: "Produce" },
    { name: "Oat milk", quantity: "1 carton", section: "Dairy", notes: "Barista style if they have it" },
    { name: "Eggs", quantity: "1 dozen", section: "Dairy" },
    { name: "Paper towels", quantity: "2" },
    { name: "Sourdough", quantity: "1 loaf", section: "Bakery" },
    { name: "Sparkling water", quantity: "8 cans" },
  ];
  try {
    const ids = {};
    for (const sample of samples) {
      const created = await fetch(`${base()}/api/grocery`, { method: "POST", headers: auth, body: JSON.stringify(sample) });
      assert.equal(created.status, 201);
      ids[sample.name] = (await created.json()).id;
    }
    await gotoGrocery(send, 390);
    await waitFor(send, "document.body.innerText.includes('Sparkling water') ? 'yes' : ''", "full list");
    assert.equal(await press(send, "Check Sourdough"), "yes");
    await waitFor(send, "document.querySelector(\"[aria-label='Uncheck Sourdough']\")?.getAttribute('aria-checked') === 'true' ? 'yes' : ''", "sourdough checked");
    assert.equal(await press(send, "Check Sparkling water"), "yes");
    await waitFor(send, "document.querySelector(\"[aria-label='Uncheck Sparkling water']\") ? 'yes' : ''", "water checked");
    const grouped = await evalPage(send, "[...document.querySelectorAll('section h2 span:first-child')].map((el) => el.textContent).join('|')");
    // TG2: a checked item stays in its own section, struck through, so nothing jumps under the thumb.
    assert.equal(grouped, "Produce|Dairy|Bakery|No section");
    assert.equal(await evalPage(send, "document.querySelector(\"section[aria-label='Bakery'] [aria-label='Uncheck Sourdough']\") ? 'yes' : 'no'"), "yes");
    const struck = await evalPage(
      send,
      `(() => {
        const name = [...document.querySelectorAll("[data-item-name]")].find((el) => el.textContent === "Sourdough");
        return name && getComputedStyle(name).textDecorationLine.includes("line-through") ? "yes" : "no";
      })()`,
    );
    assert.equal(struck, "yes");
    assert.equal(await evalPage(send, "/2\\s+in the cart/.test(document.body.innerText) && document.body.innerText.includes('Clear 2') ? 'yes' : 'no'"), "yes");
    await size(send, 390, 1180);
    await evalPage(send, "document.querySelector(\"section[aria-label='Bakery']\")?.scrollIntoView({ block: 'end' }); 'yes'");
    await shot(send, "grocery_g05_390.png");
    await size(send, 390, 844);
    await send("Page.reload", { ignoreCache: true });
    await waitFor(send, "document.querySelector(\"[aria-label='Uncheck Sourdough']\")?.getAttribute('aria-checked') === 'true' ? 'yes' : ''", "check held");
    assert.equal(await evalPage(send, "[...document.querySelectorAll('section h2 span:first-child')].map((el) => el.textContent).join('|')"), "Produce|Dairy|Bakery|No section");
    assert.equal(await press(send, "Uncheck Sourdough"), "yes");
    await waitFor(send, "document.querySelector(\"[aria-label='Check Sourdough']\")?.getAttribute('aria-checked') === 'false' ? 'yes' : ''", "sourdough back");
    await send("Page.reload", { ignoreCache: true });
    await waitFor(send, "document.body.innerText.includes('Bakery') && document.querySelector(\"[aria-label='Check Sourdough']\") ? 'yes' : ''", "uncheck held");
    assert.equal(await press(send, "Check Sourdough"), "yes");
    await waitFor(send, "document.querySelector(\"[aria-label='Uncheck Sourdough']\") ? 'yes' : ''", "rechecked");
    await gotoGrocery(send, 1280);
    await waitFor(send, "document.querySelector(\"[aria-label='Uncheck Sourdough']\") && document.body.innerText.includes('Sourdough') ? 'yes' : ''", "desktop checked");
    assert.equal(await evalPage(send, "/2\\s+in the cart/.test(document.body.innerText) && document.body.innerText.includes('Clear 2') ? 'yes' : 'no'"), "yes");
    await size(send, 1280, 1100);
    await shot(send, "grocery_g05_1280.png");
    await size(send, 1280, 844);

    await gotoGrocery(send, 390);
    await waitFor(send, "document.querySelector(\"[aria-label='Check Bananas']\") ? 'yes' : ''", "bananas box");
    await evalPage(
      send,
      `(() => {
        const orig = window.fetch;
        window.__checkPosts = 0;
        window.fetch = (input, init) => {
          const url = String(input && input.url ? input.url : input);
          const method = String((init && init.method) || (input && input.method) || "GET").toUpperCase();
          if (method === "POST" && (url.includes("/check") || url.includes("/uncheck"))) window.__checkPosts += 1;
          return orig(input, init);
        };
        return "yes";
      })()`,
    );
    await send("Network.emulateNetworkConditions", { offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0 });
    await evalPage(send, "window.dispatchEvent(new Event('focus')); 'yes'");
    await waitFor(send, "document.querySelector(\"[data-link='offline']\") ? 'yes' : ''", "offline list");
    const posts = await evalPage(send, "window.__checkPosts");
    assert.equal(await press(send, "Check Bananas"), "yes");
    await waitFor(send, "document.querySelector(\"[data-check-notice='true']\")?.textContent.trim() === \"Can't check off offline\" ? 'yes' : ''", "offline notice");
    assert.equal(await evalPage(send, "document.querySelector(\"[aria-label='Check Bananas']\")?.getAttribute('aria-checked')"), "false");
    assert.equal(await evalPage(send, "window.__checkPosts"), posts);
    await shot(send, "grocery_g07_notice_390.png");
    const stored = await fetch(`${base()}/api/grocery/${ids.Bananas}`, { headers: { cookie: auth.cookie } });
    assert.equal((await stored.json()).checked, false);
    await send("Network.emulateNetworkConditions", { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
    await evalPage(send, "window.dispatchEvent(new Event('focus')); 'yes'");
    await waitFor(send, "document.querySelector(\"[data-link='back'], [data-link='live']\") || !document.querySelector('[data-link]') ? 'yes' : ''", "online again", 20000);
    await waitFor(send, "document.querySelector(\"[aria-label='Check Bananas']\")?.getAttribute('aria-checked') === 'false' ? 'yes' : ''", "still unchecked");
    assert.equal(await evalPage(send, "window.__checkPosts"), posts);
    assert.equal((await (await fetch(`${base()}/api/grocery/${ids.Bananas}`, { headers: { cookie: auth.cookie } })).json()).checked, false);
  } finally {
    await page.close();
    await stopProcess(chrome);
    await stopProcess(child);
    await release();
    chrome = null;
    child = null;
  }
});

test("grocery clear removes only checked items after confirmation", { timeout: 240000, skip }, async () => {
  const cookie = await boot();
  const page = await openPage(cookie);
  const { send } = page;
  const auth = { cookie: `joehub_session=${cookie}`, "content-type": "application/json" };
  const samples = [
    { name: "Bananas", quantity: "6", section: "Produce" },
    { name: "Organic gluten-free rolled oats, family size", quantity: "1 bag", section: "Produce" },
    { name: "Oat milk", quantity: "1 carton", section: "Dairy", notes: "Barista style if they have it" },
    { name: "Eggs", quantity: "1 dozen", section: "Dairy" },
    { name: "Paper towels", quantity: "2" },
    { name: "Sourdough", quantity: "1 loaf", section: "Bakery" },
    { name: "Sparkling water", quantity: "8 cans" },
  ];
  try {
    const ids = {};
    for (const sample of samples) {
      const created = await fetch(`${base()}/api/grocery`, { method: "POST", headers: auth, body: JSON.stringify(sample) });
      assert.equal(created.status, 201);
      ids[sample.name] = (await created.json()).id;
    }
    assert.equal((await fetch(`${base()}/api/grocery/${ids.Sourdough}/check`, { method: "POST", headers: auth })).status, 200);
    assert.equal((await fetch(`${base()}/api/grocery/${ids["Sparkling water"]}/check`, { method: "POST", headers: auth })).status, 200);
    await gotoGrocery(send, 390, 1180);
    await waitFor(send, "/2\\s+in the cart/.test(document.body.innerText) && document.body.innerText.includes('Sparkling water') ? 'yes' : ''", "bar");
    await shot(send, "grocery_g05_390.png");
    assert.equal(await press(send, "Clear 2"), "yes");
    await waitFor(send, "document.getElementById('grocery-clear-dialog')?.innerText.includes('Remove 2 checked items?') && document.getElementById('grocery-clear-dialog')?.innerText.includes('Sourdough and Sparkling water') && document.getElementById('grocery-clear-dialog')?.innerText.includes(\"This can't be undone.\") ? 'yes' : ''", "confirm");
    await shot(send, "grocery_g06_390.png");
    await evalPage(send, "document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); 'yes'");
    await waitFor(send, "!document.getElementById('grocery-clear-dialog') && document.body.innerText.includes('Sourdough') ? 'yes' : ''", "escape");
    assert.equal(await press(send, "Clear 2"), "yes");
    await waitFor(send, "document.getElementById('grocery-clear-dialog') ? 'yes' : ''", "confirm again");
    assert.equal(await press(send, "Cancel", "document.getElementById('grocery-clear-dialog')"), "yes");
    await waitFor(send, "!document.getElementById('grocery-clear-dialog') ? 'yes' : ''", "cancel clear");
    assert.equal((await (await fetch(`${base()}/api/grocery`, { headers: { cookie: auth.cookie } })).json()).length, 7);
    assert.equal(await press(send, "Clear 2"), "yes");
    await waitFor(send, "document.getElementById('grocery-clear-dialog') ? 'yes' : ''", "confirm fail");
    await evalPage(
      send,
      `(() => {
        const orig = window.fetch;
        window.fetch = (input, init) => {
          const url = String(input && input.url ? input.url : input);
          const method = String((init && init.method) || (input && input.method) || "GET").toUpperCase();
          if (method === "POST" && url.includes("/clear-checked")) {
            window.fetch = orig;
            return Promise.resolve(new Response(JSON.stringify({ detail: "unavailable" }), { status: 500, headers: { "content-type": "application/json" } }));
          }
          return orig(input, init);
        };
        return "yes";
      })()`,
    );
    assert.equal(await press(send, "Remove checked", "document.getElementById('grocery-clear-dialog')"), "yes");
    await waitFor(send, "document.getElementById('grocery-clear-dialog')?.innerText.includes('Couldn\\'t remove checked items.') ? 'yes' : ''", "clear failed");
    assert.equal((await (await fetch(`${base()}/api/grocery`, { headers: { cookie: auth.cookie } })).json()).length, 7);
    assert.equal(await press(send, "Remove checked", "document.getElementById('grocery-clear-dialog')"), "yes");
    await waitFor(send, "!document.getElementById('grocery-clear-dialog') && !document.body.innerText.includes('Sourdough') && document.body.innerText.includes('Bananas') ? 'yes' : ''", "cleared", 20000);
    await send("Page.reload", { ignoreCache: true });
    await waitFor(send, "document.body.innerText.includes('Bananas') && !document.body.innerText.includes('Sourdough') && !document.body.innerText.includes('Sparkling water') ? 'yes' : ''", "clear held");
    const listed = await (await fetch(`${base()}/api/grocery`, { headers: { cookie: auth.cookie } })).json();
    assert.equal(listed.length, 5);
    assert.equal(listed.some((item) => item.checked), false);

    for (const item of listed) {
      assert.equal((await fetch(`${base()}/api/grocery/${item.id}/check`, { method: "POST", headers: auth })).status, 200);
    }
    await gotoGrocery(send, 390);
    await waitFor(send, "/5\\s+in the cart/.test(document.body.innerText) ? 'yes' : ''", "all checked");
    assert.equal(await press(send, "Clear 5"), "yes");
    await waitFor(send, "document.getElementById('grocery-clear-dialog')?.innerText.includes('Remove 5 checked items?') && document.getElementById('grocery-clear-dialog')?.innerText.includes('Bananas') && document.getElementById('grocery-clear-dialog')?.innerText.includes(\"This can't be undone.\") ? 'yes' : ''", "clear all");
    assert.equal(await press(send, "Remove checked", "document.getElementById('grocery-clear-dialog')"), "yes");
    await waitFor(send, "document.body.innerText.includes('No items') ? 'yes' : ''", "empty after clear", 20000);
    await shot(send, "grocery_g02_cleared_390.png");
    await send("Page.reload", { ignoreCache: true });
    await waitFor(send, "document.body.innerText.includes('No items') ? 'yes' : ''", "empty held");

    for (const sample of samples) {
      const created = await fetch(`${base()}/api/grocery`, { method: "POST", headers: auth, body: JSON.stringify(sample) });
      assert.equal(created.status, 201);
      if (sample.name === "Sourdough" || sample.name === "Sparkling water") {
        const id = (await created.json()).id;
        assert.equal((await fetch(`${base()}/api/grocery/${id}/check`, { method: "POST", headers: auth })).status, 200);
      }
    }
    await gotoGrocery(send, 1280, 900);
    await waitFor(send, "/2\\s+in the cart/.test(document.body.innerText) ? 'yes' : ''", "desktop bar");
    await shot(send, "grocery_g05_1280.png");
    assert.equal(await press(send, "Clear 2"), "yes");
    await waitFor(send, "document.getElementById('grocery-clear-dialog')?.innerText.includes('Sourdough and Sparkling water. This can\\'t be undone.') ? 'yes' : ''", "desktop confirm");
    await shot(send, "grocery_g06_1280.png");
    assert.equal(await press(send, "Cancel", "document.getElementById('grocery-clear-dialog')"), "yes");

    await gotoGrocery(send, 390);
    await waitFor(send, "/2\\s+in the cart/.test(document.body.innerText) ? 'yes' : ''", "offline bar");
    await evalPage(
      send,
      `(() => {
        const orig = window.fetch;
        window.__clearPosts = 0;
        window.fetch = (input, init) => {
          const url = String(input && input.url ? input.url : input);
          const method = String((init && init.method) || (input && input.method) || "GET").toUpperCase();
          if (method === "POST" && url.includes("/clear-checked")) window.__clearPosts += 1;
          return orig(input, init);
        };
        return "yes";
      })()`,
    );
    await send("Network.emulateNetworkConditions", { offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0 });
    await evalPage(send, "window.dispatchEvent(new Event('focus')); 'yes'");
    await waitFor(send, "document.querySelector(\"[data-link='offline']\") ? 'yes' : ''", "offline clear");
    assert.equal(await press(send, "Clear 2"), "yes");
    await waitFor(send, "document.querySelector(\"[data-check-notice='true']\")?.textContent.trim() === \"Can't check off offline\" ? 'yes' : ''", "clear notice");
    assert.equal(await evalPage(send, "document.getElementById('grocery-clear-dialog') ? 'yes' : 'no'"), "no");
    assert.equal(await evalPage(send, "window.__clearPosts"), 0);
    assert.equal((await (await fetch(`${base()}/api/grocery`, { headers: { cookie: auth.cookie } })).json()).filter((item) => item.checked).length, 2);
  } finally {
    await page.close();
    await stopProcess(chrome);
    await stopProcess(child);
    await release();
    chrome = null;
    child = null;
  }
});
