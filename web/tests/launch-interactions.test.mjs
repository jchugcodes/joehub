import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { LAUNCH } from "../lib/launch.mjs";
import { acquireBrowserLock, reservePort, spawnLogged, startChrome, stopProcess, waitForChrome, waitForHttp } from "./support/harness.mjs";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const chromeBin = ["google-chrome", "google-chrome-stable"].find((bin) => spawnSync("which", [bin]).status === 0);
const skip = chromeBin ? false : "google-chrome is not installed";

// Records, from the first byte of each document, when the launch screen is added, starts to leave, and is removed.
const WATCH = `(() => {
  window.__launch = { added: 0, out: null, gone: null };
  new MutationObserver((records) => {
    for (const record of records) {
      if (record.type === "attributes" && record.target.getAttribute("data-launch") === "out" && window.__launch.out == null) window.__launch.out = performance.now();
      for (const node of record.addedNodes || []) {
        if (node.nodeType === 1 && node.classList.contains("launch-screen")) window.__launch.added += 1;
      }
      for (const node of record.removedNodes || []) {
        if (node.nodeType === 1 && node.classList.contains("launch-screen") && window.__launch.gone == null) window.__launch.gone = performance.now();
      }
    }
  }).observe(document, { subtree: true, childList: true, attributes: true, attributeFilter: ["data-launch"] });
})();`;

function cookieValue(response) {
  const rows = typeof response.headers.getSetCookie === "function" ? response.headers.getSetCookie() : [];
  const raw = rows.find((row) => row.startsWith("joehub_session=")) || response.headers.get("set-cookie") || "";
  return raw.split(";", 1)[0].slice("joehub_session=".length);
}

function pngSize(bytes) {
  return [bytes.readUInt32BE(16), bytes.readUInt32BE(20)];
}

async function openPage(cdp) {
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
  const evaluate = async (expression) => {
    const result = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
    if (result.result?.exceptionDetails) throw new Error(JSON.stringify(result.result.exceptionDetails));
    return result.result?.result?.value;
  };
  const waitFor = async (expression, label, timeoutMs = 30000) => {
    const deadline = Date.now() + timeoutMs;
    let last = "";
    while (Date.now() < deadline) {
      try {
        const value = await evaluate(expression);
        last = value == null ? "" : String(value);
        if (value) return value;
      } catch (error) {
        last = error instanceof Error ? error.message.slice(0, 160) : "error";
      }
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    throw new Error(`timed out waiting for ${label}; last=${last}`);
  };
  await send("Page.enable");
  await send("Network.enable");
  await send("Runtime.enable");
  await send("Page.addScriptToEvaluateOnNewDocument", { source: WATCH });
  return {
    send,
    evaluate,
    waitFor,
    async close() {
      ws.close();
      await fetch(`http://127.0.0.1:${cdp}/json/close/${created.id}`);
    },
  };
}

test("the launch screen is the first frame, hands off, never sticks, and stays out of client navigation", { timeout: 300000, skip }, async () => {
  const release = await acquireBrowserLock();
  const port = await reservePort();
  const cdp = await reservePort();
  const base = `http://127.0.0.1:${port}`;
  let child = null;
  let chrome = null;
  try {
    const started = spawnLogged(["node_modules/next/dist/bin/next", "dev", "-H", "127.0.0.1", "-p", String(port)], {
      cwd: ROOT,
      env: {
        PATH: process.env.PATH,
        HOME: process.env.HOME || "/tmp",
        TMPDIR: process.env.TMPDIR || "/tmp",
        LANG: "C.UTF-8",
        NODE_ENV: "development",
        JOEHUB_DEV_AUTH: "1",
        JOEHUB_SESSION_SECRET: "launch-browser-secret-value",
        JOEHUB_SCREENSHOTS: "1",
        // Production nav, so the gate would send any path it sees to Today (/).
        NEXT_PUBLIC_VERCEL_ENV: "production",
        // next.config.ts stamps the version from these, as on a Vercel build.
        VERCEL_GIT_COMMIT_MESSAGE: "Add a quiet About section to Settings (#91)",
        VERCEL_GIT_COMMIT_SHA: "abcdef1234567890",
      },
    });
    child = started.child;
    await waitForHttp(`${base}/tasks`, { child, log: started.log, accept: (response) => response.status === 200 });
    await waitForHttp(`${base}/grocery`, { child, log: started.log, accept: (response) => response.status === 200 });
    await waitForHttp(`${base}/signin`, { child, log: started.log, accept: (response) => response.status === 200 });

    // Server-rendered: the launch screen and its version are in the HTML, ahead of the app.
    const html = await fetch(`${base}/tasks`).then((response) => response.text());
    const head = html.slice(0, html.indexOf("<body"));
    const body = html.slice(html.indexOf("<body"));
    // The first element in <body> after Next's hidden metadata holder.
    assert.match(body, /^<body[^>]*>(?:<div hidden="">.*?<\/div>)?<div class="launch-screen" data-launch="on" aria-hidden="true">/s);
    assert.match(body, /<p class="launch-version">joehub <!-- -->v0\.91<\/p>/);
    assert.ok(body.indexOf("launch-screen") < body.indexOf("Loading joehub"));
    assert.match(head, /<script id="joehub-prepaint">\(function\(\)\{/);
    assert.match(head, /<link rel="manifest" href="\/manifest\.webmanifest"/);
    assert.match(head, /<link rel="icon" href="\/icon\.svg\?[0-9a-f]+" type="image\/svg\+xml" sizes="any"/);
    assert.match(head, /<link rel="icon" href="\/favicon\.ico"/);
    assert.match(head, /<link rel="apple-touch-icon" href="\/apple-icon\.png\?[0-9a-f]+" type="image\/png" sizes="180x180"/);
    assert.doesNotMatch(html, /mobile-web-app-capable/);

    // Icons and the manifest load with no cookie, even with the production gate on.
    const manifestResponse = await fetch(`${base}/manifest.webmanifest`, { redirect: "manual" });
    assert.equal(manifestResponse.status, 200);
    const manifest = await manifestResponse.json();
    assert.equal(manifest.display, "browser");
    assert.equal(manifest.name, "joehub");
    assert.deepEqual(
      manifest.icons.map((icon) => `${icon.sizes} ${icon.purpose}`).sort(),
      ["192x192 any", "192x192 maskable", "512x512 any", "512x512 maskable"],
    );
    for (const icon of manifest.icons) {
      const response = await fetch(`${base}${icon.src}`, { redirect: "manual" });
      assert.equal(response.status, 200, icon.src);
      assert.equal(response.headers.get("content-type"), "image/png");
      assert.deepEqual(pngSize(Buffer.from(await response.arrayBuffer())), icon.sizes.split("x").map(Number));
    }
    const apple = await fetch(`${base}/apple-icon.png`, { redirect: "manual" });
    assert.equal(apple.status, 200);
    assert.deepEqual(pngSize(Buffer.from(await apple.arrayBuffer())), [180, 180]);
    for (const [path, type] of [["/icon.svg", "image/svg+xml"], ["/favicon.ico", "image/x-icon"]]) {
      const response = await fetch(`${base}${path}`, { redirect: "manual" });
      assert.equal(response.status, 200, path);
      assert.equal(response.headers.get("content-type"), type, path);
    }
    // Crafted paths that only start like an icon or the manifest still meet the gate, which in production
    // sends anything outside the live pages to Today (/). Only the exact file names skip it.
    for (const path of ["/icon.svg.html", "/icon.svgx", "/favicon.icox", "/faviconXico", "/apple-icon.png.json", "/manifest.webmanifest/x", "/brand/icon-192.pngx", "/brand/other.png", "/brandx", "/_next/staticx"]) {
      const response = await fetch(`${base}${path}`, { redirect: "manual" });
      assert.equal(response.status, 307, path);
      assert.equal(new URL(response.headers.get("location"), base).pathname, "/", path);
    }

    chrome = startChrome(chromeBin, cdp, mkdtempSync(`${tmpdir()}/chrome-launch-`));
    await waitForChrome(cdp, chrome);
    const logged = await fetch(`${base}/api/session/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ username: "synthetic", password: "synthetic", device_label: "launch-browser" }),
    });
    assert.equal(logged.status, 200);
    const cookie = cookieValue(logged);
    const page = await openPage(cdp);
    try {
      await page.send("Network.setCookie", { name: "joehub_session", value: cookie, url: `${base}/`, httpOnly: true });
      await page.send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });

      // With none of the app's JavaScript, the first frame is the launch screen in the saved theme,
      // and the CSS fallback still takes it away.
      await page.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: "dark" }] });
      await page.send("Network.setBlockedURLs", { urls: ["*/_next/static/chunks/*"] });
      await page.send("Page.navigate", { url: `${base}/tasks` });
      await page.waitFor("document.querySelector('.launch-screen') && document.readyState !== 'loading' ? 'yes' : ''", "static launch");
      const first = JSON.parse(await page.evaluate(`(() => {
        const el = document.querySelector(".launch-screen");
        const style = getComputedStyle(el);
        const rect = el.getBoundingClientRect();
        return JSON.stringify({ dark: document.documentElement.classList.contains("dark"), bg: style.backgroundColor, visibility: style.visibility, opacity: style.opacity, covers: rect.width >= innerWidth && rect.height >= innerHeight, version: el.innerText.trim(), at: performance.now() });
      })()`));
      assert.equal(first.dark, true);
      assert.equal(first.bg, "rgb(14, 19, 16)");
      assert.equal(first.visibility, "visible");
      assert.equal(first.opacity, "1");
      assert.equal(first.covers, true);
      assert.equal(first.version, "joehub v0.91");
      assert.ok(first.at < LAUNCH.fallbackMs, `checked at ${first.at}ms`);
      // While it is up, a tap lands on the launch screen, not on the Finance tab hidden under it.
      const tab = JSON.parse(await page.evaluate(`(() => {
        const link = document.querySelector("nav[aria-label='Primary'] a[href='/finance']");
        const rect = link.getBoundingClientRect();
        const x = rect.left + rect.width / 2;
        const y = rect.top + rect.height / 2;
        const top = document.elementFromPoint(x, y);
        return JSON.stringify({ x, y, launch: Boolean(top && top.closest(".launch-screen")), events: getComputedStyle(document.querySelector(".launch-screen")).pointerEvents });
      })()`));
      assert.deepEqual({ launch: tab.launch, events: tab.events }, { launch: true, events: "auto" });
      const tap = async () => {
        await page.send("Input.dispatchMouseEvent", { type: "mousePressed", x: tab.x, y: tab.y, button: "left", clickCount: 1 });
        await page.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: tab.x, y: tab.y, button: "left", clickCount: 1 });
      };
      await tap();
      await new Promise((resolve) => setTimeout(resolve, 500));
      assert.equal(await page.evaluate("location.pathname"), "/tasks", "the tap did not pass through");
      await page.waitFor("getComputedStyle(document.querySelector('.launch-screen')).visibility === 'hidden' ? 'yes' : ''", "fallback hide", LAUNCH.fallbackMs + 4000);
      const hiddenAt = await page.evaluate("performance.now()");
      assert.ok(hiddenAt >= LAUNCH.fallbackMs, `hid at ${hiddenAt}ms`);
      // The CSS fallback releases taps along with hiding it: the same tap now reaches the tab, a plain
      // link without JavaScript, and the full load it starts comes from a joehub page, so the next
      // document skips the launch screen from its first frame.
      await tap();
      await page.waitFor("location.pathname === '/finance' && document.readyState !== 'loading' ? 'yes' : ''", "tap after the fallback");
      const followed = JSON.parse(await page.evaluate(`(() => {
        const el = document.querySelector(".launch-screen");
        return JSON.stringify({ skip: document.documentElement.dataset.launch, display: el ? getComputedStyle(el).display : "gone", referrer: document.referrer.startsWith(location.origin + "/") });
      })()`));
      assert.deepEqual(followed, { skip: "skip", display: "none", referrer: true });
      await page.send("Network.setBlockedURLs", { urls: [] });
      await page.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: "light" }] });

      // A cold load with JavaScript: it fades once Tasks is ready, then leaves the DOM.
      await page.send("Page.navigate", { url: `${base}/tasks` });
      await page.waitFor("window.__launch && window.__launch.gone != null && document.querySelector(\"[data-ready='true'] h1\")?.textContent === 'Tasks' ? 'yes' : ''", "launch removed", 30000);
      const cold = JSON.parse(await page.evaluate("JSON.stringify(window.__launch)"));
      assert.equal(cold.added, 1);
      assert.ok(cold.out >= LAUNCH.minMs, `left at ${cold.out}ms`);
      assert.ok(cold.gone - cold.out >= LAUNCH.fadeMs - 20, `faded for ${cold.gone - cold.out}ms`);
      assert.equal(await page.evaluate("document.querySelector('.launch-screen') ? 'there' : 'gone'"), "gone");

      // Client navigation keeps the root layout, so the launch screen never comes back.
      await page.evaluate("document.querySelector(\"nav[aria-label='Primary'] a[href='/journal']\").click()");
      await page.waitFor("location.pathname === '/journal' && document.querySelector('h1') ? 'yes' : ''", "journal");
      await new Promise((resolve) => setTimeout(resolve, 600));
      const navigated = JSON.parse(await page.evaluate("JSON.stringify({ ...window.__launch, now: document.querySelectorAll('.launch-screen').length })"));
      assert.equal(navigated.added, 1);
      assert.equal(navigated.now, 0);
      // TD: Tasks is one tap in from Today: Today's hero opens it.
      await page.evaluate("document.querySelector(\"nav[aria-label='Primary'] a[href='/']\").click()");
      await page.waitFor("location.pathname === '/' && document.querySelector('[data-hero] button') ? 'yes' : ''", "today");
      await page.evaluate("(document.querySelector(\"[data-hero] button[aria-label='All tasks']\") || [...document.querySelectorAll('[data-hero] button')].find((button) => button.textContent.includes('See tasks'))).click()");
      await page.waitFor("location.pathname === '/tasks' && document.querySelector(\"[data-ready='true'] h1\")?.textContent === 'Tasks' ? 'yes' : ''", "back to tasks");
      assert.equal(await page.evaluate("String(window.__launch.added) + ':' + document.querySelectorAll('.launch-screen').length"), "1:0");

      // A same-origin full reload (as Caps Save does with window.location.assign) skips the launch screen:
      // it is hidden from the first frame, never fades, and is removed.
      await page.evaluate("window.location.assign('/grocery')");
      await page.waitFor("location.pathname === '/grocery' && window.__launch && document.readyState !== 'loading' ? 'yes' : ''", "same-origin reload");
      const reload = JSON.parse(await page.evaluate(`(() => {
        const el = document.querySelector(".launch-screen");
        return JSON.stringify({ skip: document.documentElement.dataset.launch, display: el ? getComputedStyle(el).display : "gone" });
      })()`));
      assert.deepEqual(reload, { skip: "skip", display: reload.display === "gone" ? "gone" : "none" });
      await page.waitFor("document.querySelector(\"[data-ready='true'] h1\")?.textContent === 'Grocery' && !document.querySelector('.launch-screen') ? 'yes' : ''", "grocery after reload");
      assert.equal(await page.evaluate("String(window.__launch.out)"), "null", "it never faded: it was never shown");

      // A sign-in error is never covered: the pre-paint script skips the launch screen.
      await page.send("Page.navigate", { url: `${base}/signin?e=expired` });
      await page.waitFor("document.readyState !== 'loading' ? 'yes' : ''", "signin");
      const signin = JSON.parse(await page.evaluate(`(() => {
        const el = document.querySelector(".launch-screen");
        return JSON.stringify({ skip: document.documentElement.dataset.launch, shown: el ? getComputedStyle(el).display !== "none" : false });
      })()`));
      assert.deepEqual(signin, { skip: "skip", shown: false });
      await page.waitFor("document.body.innerText.includes('Sign in') && !document.querySelector('.launch-screen') ? 'yes' : ''", "signin message");
    } finally {
      await page.close();
    }
  } finally {
    await stopProcess(chrome);
    await stopProcess(child);
    await release();
  }
});
