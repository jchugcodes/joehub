import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { SKELETON_DELAY_MS, SKELETON_MIN_MS } from "../lib/skeleton-gate.mjs";
import { acquireBrowserLock, reservePort, spawnLogged, startChrome, stopProcess, waitForChrome, waitForHttp } from "./support/harness.mjs";
import { pinAsOfScript } from "./support/as-of.mjs";

// XL · Loading and depth, in a real browser: when a skeleton shows and for how long, that content
// arrives in one reveal per load, that reduced motion only fades, and that nothing blocks taps.

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const chromeBin = ["google-chrome", "google-chrome-stable"].find((bin) => spawnSync("which", [bin]).status === 0);
const skip = chromeBin ? false : "google-chrome is not installed";

// Runs in every document before the app. It records skeletons and reveals with their times, and it
// replays the API: once a response has been seen it can be served again after a set delay, so a
// "fast" and a "slow" load are exact instead of depending on the dev server's speed. The settings and
// the saved responses live in sessionStorage, so they hold even if the dev server reloads the page.
const PROBE = `(() => {
  const read = (key, fallback) => {
    try {
      const value = sessionStorage.getItem("xl." + key);
      return value == null ? fallback : JSON.parse(value);
    } catch {
      return fallback;
    }
  };
  const xl = { skeletons: [], errors: [], reveals: [], api: [], doc: performance.timeOrigin };
  window.__xl = xl;
  const real = window.fetch.bind(window);
  window.fetch = async (input, init) => {
    // Next's own reads pass a URL object, which has no .url.
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (!url.includes("/api/finance/")) return real(input, init);
    const started = performance.now();
    const cache = read("cache", {});
    if (read("replay", false) && cache[url] != null) {
      const delay = read("delay", 0);
      if (delay) await new Promise((resolve) => setTimeout(resolve, delay));
      xl.api.push({ url, started, done: performance.now() });
      if (read("fail", false)) return new Response(JSON.stringify({ detail: "unavailable" }), { status: 503, headers: { "content-type": "application/json" } });
      return new Response(cache[url], { status: 200, headers: { "content-type": "application/json" } });
    }
    const response = await real(input, init);
    if (response.ok) {
      const text = await response.clone().text();
      sessionStorage.setItem("xl.cache", JSON.stringify({ ...read("cache", {}), [url]: text }));
    }
    xl.api.push({ url, started, done: performance.now() });
    return response;
  };
  new MutationObserver((records) => {
    const now = performance.now();
    for (const record of records) {
      for (const node of record.addedNodes || []) {
        if (node.nodeType !== 1) continue;
        const bones = node.matches("[data-skeleton]") ? [node] : [...node.querySelectorAll("[data-skeleton]")];
        for (const bone of bones) xl.skeletons.push({ name: bone.getAttribute("data-skeleton"), added: now, removed: null, node: bone });
        const errors = node.matches("[data-state='error']") ? [node] : [...node.querySelectorAll("[data-state='error']")];
        for (const error of errors) xl.errors.push({ added: now, node: error, top: error.offsetTop });
      }
      for (const node of record.removedNodes || []) {
        if (node.nodeType !== 1) continue;
        for (const entry of xl.skeletons) if (entry.removed == null && (entry.node === node || node.contains(entry.node))) entry.removed = now;
      }
    }
  }).observe(document, { subtree: true, childList: true });
  document.addEventListener("animationstart", (event) => {
    if (event.target.classList && (event.target.classList.contains("reveal") || event.target.classList.contains("reveal-soft"))) {
      xl.reveals.push({ name: event.animationName, at: performance.now(), where: event.target.getAttribute("data-reveal") || "" });
    }
  }, true);
})();`;

function cookieValue(response) {
  const rows = typeof response.headers.getSetCookie === "function" ? response.headers.getSetCookie() : [];
  const raw = rows.find((row) => row.startsWith("joehub_session=")) || response.headers.get("set-cookie") || "";
  return raw.split(";", 1)[0].slice("joehub_session=".length);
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
      await new Promise((resolve) => setTimeout(resolve, 40));
    }
    throw new Error(`timed out waiting for ${label}; last=${last}`);
  };
  await send("Page.enable");
  await send("Runtime.enable");
  // The ledger is November 2026: pin Finance to it so the test does not depend on today.
  await send("Page.addScriptToEvaluateOnNewDocument", { source: pinAsOfScript() });
  await send("Page.addScriptToEvaluateOnNewDocument", { source: PROBE });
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

// A client-side switch to another Finance tab, the way a tap does it, timed from the tap.
async function switchTab(page, href) {
  return page.evaluate(`(() => {
    window.__xl.skeletons = [];
    window.__xl.reveals = [];
    window.__xl.api = [];
    window.__xl.errors = [];
    // Finance's four names, or the quiet row under Plan and Wealth; from Now, Bills opens from the hero's legend (FV).
    const link = document.querySelector("nav[aria-label='Finance sections'] a[href='${href}'], nav[aria-label$=' screens'] a[href='${href}']");
    if (link) link.click();
    else if ("${href}" === "/finance/bills") document.querySelector('[data-legend="Bills first"]').click();
    else throw new Error("no way to ${href}");
    return "yes";
  })()`);
}

// A full page load of Finance Now. Screens keep their last list in memory for the rest of a page load (XL), so a
// tab switch back to a screen already visited never shows its skeleton; a fresh page starts that memory empty.
async function fresh(page, base) {
  await page.evaluate("window.__stale = true");
  await page.send("Page.navigate", { url: `${base}/finance` });
  await page.waitFor("!window.__stale && !document.querySelector('.launch-screen') && document.querySelector('[data-reveal=\"now\"]') ? 'yes' : ''", "fresh overview", 60000);
}

const settings = (page, values) =>
  page.evaluate(`(() => { const values = ${JSON.stringify(values)}; for (const [key, value] of Object.entries(values)) sessionStorage.setItem("xl." + key, JSON.stringify(value)); return "yes"; })()`);

// An in-page probe that waits on animation frames. If the dev server reloads the page under it, the
// probe's context is gone and it returns nothing, so it runs again in the new page.
async function probe(page, expression) {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const value = await page.evaluate(expression);
    if (typeof value === "string") return JSON.parse(value);
  }
  throw new Error("the probe never returned");
}

const record = (page) => page.evaluate(`JSON.stringify({ doc: window.__xl.doc, errors: window.__xl.errors.map(({ added, top, node }) => ({ added, top, now: node.isConnected ? node.offsetTop : null })), skeletons: window.__xl.skeletons.map(({ name, added, removed }) => ({ name, added, removed })), reveals: window.__xl.reveals, api: window.__xl.api })`).then(JSON.parse);

test("skeletons wait, then hold their minimum; content arrives in one reveal per load; reduced motion only fades", { timeout: 300000, skip }, async () => {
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
        JOEHUB_SESSION_SECRET: "loading-browser-secret-value",
        JOEHUB_SCREENSHOTS: "1",
        NEXT_PUBLIC_VERCEL_ENV: "production",
      },
    });
    child = started.child;
    for (const path of ["/finance", "/finance/spending", "/finance/bills"]) {
      await waitForHttp(`${base}${path}`, { child, log: started.log, accept: (response) => response.status === 200 });
    }
    chrome = startChrome(chromeBin, cdp, mkdtempSync(`${tmpdir()}/chrome-loading-`));
    await waitForChrome(cdp, chrome);
    const logged = await fetch(`${base}/api/session/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ username: "synthetic", password: "synthetic", device_label: "loading-browser" }),
    });
    assert.equal(logged.status, 200);
    const cookie = cookieValue(logged);
    const page = await openPage(cdp);
    try {
      await page.send("Network.enable");
      await page.send("Network.setCookie", { name: "joehub_session", value: cookie, url: `${base}/`, httpOnly: true });
      await page.send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
      await page.send("Page.navigate", { url: `${base}/finance` });
      await page.waitFor("!document.querySelector('.launch-screen') && document.querySelector('[data-reveal=\"now\"]') ? 'yes' : ''", "overview");

      // Prime the replay: visit Spending and Bills once with real responses, then come back.
      await switchTab(page, "/finance/spending");
      await page.waitFor("document.querySelector('[data-reveal=\"spending\"]') ? 'yes' : ''", "spending primed", 60000);
      await switchTab(page, "/finance/bills");
      await page.waitFor("document.querySelector('[data-reveal=\"bills\"]') ? 'yes' : ''", "bills primed", 60000);
      await switchTab(page, "/finance/accounts");
      await page.waitFor("document.querySelector('[data-reveal=\"accounts\"]') ? 'yes' : ''", "accounts primed", 60000);
      await switchTab(page, "/finance");
      await page.waitFor("document.querySelector('[data-reveal=\"now\"]') ? 'yes' : ''", "back to overview");
      await settings(page, { replay: true });
      await fresh(page, base);

      // 1. A fast load (data at once) never shows a skeleton: the content simply arrives, in one reveal.
      await settings(page, { delay: 0 });
      await switchTab(page, "/finance/spending");
      await page.waitFor("document.querySelector('[data-reveal=\"spending\"]') ? 'yes' : ''", "fast spending");
      await new Promise((resolve) => setTimeout(resolve, 700));
      const fast = await record(page);
      // Measured from the screen's first request (its mount), which is when its gate starts.
      const fastStart = Math.min(...fast.api.map((call) => call.started));
      assert.ok(fast.api.length >= 2 && fast.api.every((call) => call.done - fastStart < SKELETON_DELAY_MS - 40), JSON.stringify(fast.api));
      assert.deepEqual(fast.skeletons, [], "no skeleton flash on a fast load");
      assert.deepEqual([...new Set(fast.reveals.map((entry) => entry.name))], ["reveal-in"]);
      assert.ok(fast.reveals.some((entry) => entry.where === "spending"), JSON.stringify(fast.reveals));

      // 1b. Back to a tab already visited in this page load: the list it showed is there in the same frame the
      //     screen mounts (never the header alone), with no skeleton, while a refresh goes out behind it.
      await switchTab(page, "/finance");
      await page.waitFor("document.querySelector('[data-reveal=\"now\"]') ? 'yes' : ''", "overview before the return");
      await settings(page, { delay: 900 });
      await page.evaluate("window.__xl.skeletons = []; window.__xl.api = []; window.__xl.errors = []; 'yes'");
      await page.waitFor("document.querySelector(\"nav[aria-label='Finance sections'] a[href='/finance/spending']\") && document.querySelector('[data-reveal=\"now\"]') ? 'yes' : ''", "spending tab");
      const back = await probe(page, `new Promise((resolve) => {
        const link = document.querySelector("nav[aria-label='Finance sections'] a[href='/finance/spending']");
        if (!link) {
          resolve(JSON.stringify({ path: location.pathname, nolink: true }));
          return;
        }
        link.click();
        const started = performance.now();
        let left = null;
        const tick = () => {
          const now = performance.now();
          if (left == null && !document.querySelector('[data-reveal="now"]')) left = now;
          const list = document.querySelector('[data-reveal="spending"]');
          if (left != null) resolve(JSON.stringify({ sameFrame: Boolean(list), bones: document.querySelectorAll("[data-skeleton]").length }));
          else if (now - started > 20000) resolve(JSON.stringify({ missing: true }));
          else requestAnimationFrame(tick);
        };
        tick();
      })`);
      assert.deepEqual(back, { sameFrame: true, bones: 0 }, "the kept list shows as the screen mounts");
      await page.waitFor("window.__xl.api.some((call) => call.url.includes('/api/finance/spending/month')) ? 'yes' : ''", "background refresh of the kept list", 10000);
      const returned = await record(page);
      assert.deepEqual(returned.skeletons, [], "no skeleton on a return");
      assert.deepEqual(returned.errors, []);
      // A failed refresh keeps the kept list up rather than an error.
      await switchTab(page, "/finance/bills");
      await page.waitFor("document.querySelector('[data-reveal=\"bills\"]') ? 'yes' : ''", "bills for the failed refresh");
      await settings(page, { delay: 0, fail: true });
      await switchTab(page, "/finance/spending");
      await page.waitFor("window.__xl.api.some((call) => call.url.includes('/api/finance/buckets')) ? 'yes' : ''", "failed refresh", 10000);
      await new Promise((resolve) => setTimeout(resolve, 300));
      const kept = await record(page);
      assert.equal(await page.evaluate("document.querySelector('[data-reveal=\"spending\"]') && !document.querySelector(\"[data-state='error']\") ? 'kept' : 'lost'"), "kept");
      assert.deepEqual(kept.skeletons, []);
      await settings(page, { fail: false });

      // 2. Data that lands just after the delay: the skeleton appears no sooner than 180ms after the tap
      //    and stays its full minimum, though the data is already here; then content arrives at once.
      //    A first visit in this page load: the fresh page starts with nothing kept.
      await fresh(page, base);
      await settings(page, { delay: 120 });
      await switchTab(page, "/finance/spending");
      await page.waitFor("document.querySelector('[data-reveal=\"spending\"]') ? 'yes' : ''", "held spending");
      await new Promise((resolve) => setTimeout(resolve, 600));
      const held = await record(page);
      assert.equal(held.skeletons.length, 1, JSON.stringify(held));
      const [bones] = held.skeletons;
      assert.equal(bones.name, "spending");
      const dataAt = Math.max(...held.api.map((call) => call.done));
      const heldStart = Math.min(...held.api.map((call) => call.started));
      assert.ok(bones.added - heldStart >= SKELETON_DELAY_MS - 10, `skeleton ${Math.round(bones.added - heldStart)}ms after the screen started loading`);
      assert.ok(dataAt - heldStart > SKELETON_DELAY_MS, "the data landed after the skeleton was due");
      assert.ok(dataAt < bones.removed - 100, `data at ${Math.round(dataAt - held.tap)}ms, skeleton left at ${Math.round(bones.removed - held.tap)}ms`);
      assert.ok(bones.removed - bones.added >= SKELETON_MIN_MS - 20, `skeleton up for ${Math.round(bones.removed - bones.added)}ms`);
      assert.ok(bones.removed - bones.added < SKELETON_MIN_MS + 150, `no longer than the minimum: ${Math.round(bones.removed - bones.added)}ms`);
      const heldReveals = held.reveals.filter((entry) => entry.name === "reveal-in");
      assert.ok(heldReveals.length >= 1);
      for (const entry of heldReveals) assert.ok(Math.abs(entry.at - bones.removed) < 60, `reveal ${Math.round(entry.at - bones.removed)}ms from the skeleton leaving`);

      // 3. A slow load: the skeleton has been up long enough, so content follows the data with no extra hold.
      await fresh(page, base);
      await settings(page, { delay: 900 });
      await switchTab(page, "/finance/bills");
      await page.waitFor("document.querySelector('[data-reveal=\"bills\"]') ? 'yes' : ''", "slow bills");
      await new Promise((resolve) => setTimeout(resolve, 400));
      const slow = await record(page);
      assert.equal(slow.skeletons.length, 1, JSON.stringify(slow.skeletons));
      const slowData = Math.max(...slow.api.map((call) => call.done));
      assert.ok(slowData - slow.skeletons[0].added > SKELETON_MIN_MS, "the skeleton was up past its minimum before the data");
      assert.ok(slow.skeletons[0].removed - slowData < 80, `content ${Math.round(slow.skeletons[0].removed - slowData)}ms after the data`);
      assert.ok(slow.reveals.filter((entry) => entry.name === "reveal-in").length >= 1);

      // 3b. A load that fails while its skeleton is up: the skeleton keeps its minimum, then the error with
      //     Retry takes its place in the same frame, never under it, and stays put. Retry loads again.
      //     Each is a first visit in a fresh page, so nothing kept from earlier stands in for the load.
      for (const [href, name] of [["/finance/spending", "spending"], ["/finance/bills", "bills"], ["/finance/accounts", "accounts"]]) {
        await fresh(page, base);
        await settings(page, { delay: 300, fail: true });
        await switchTab(page, href);
        await page.waitFor("document.querySelector(\"[data-state='error'] button\") ? 'yes' : ''", `${name} error`);
        await new Promise((resolve) => setTimeout(resolve, 400));
        const failed = await record(page);
        assert.equal(failed.skeletons.length, 1, `${name}: ${JSON.stringify(failed)}`);
        assert.equal(failed.errors.length, 1, `${name}: ${JSON.stringify(failed)}`);
        const [bone] = failed.skeletons;
        const [error] = failed.errors;
        assert.ok(bone.removed - bone.added >= SKELETON_MIN_MS - 20, `${name} skeleton up ${Math.round(bone.removed - bone.added)}ms`);
        assert.ok(Math.abs(error.added - bone.removed) < 1, `${name}: the error replaced the skeleton in one frame (${Math.round(error.added - bone.removed)}ms)`);
        assert.equal(error.now, error.top, `${name}: the error did not move after it appeared`);
        await settings(page, { delay: 0, fail: false });
        await page.evaluate("document.querySelector(\"[data-state='error'] button\").click()");
        await page.waitFor(`document.querySelector('[data-reveal="${name}"]') && !document.querySelector("[data-state='error']") ? 'yes' : ''`, `${name} retried`);
        // Let the retried screen's reveal play out here, so it never lands in the next step's count.
        await new Promise((resolve) => setTimeout(resolve, 500));
      }

      // 4. Once per load: Now paints from its saved snapshot, then refreshes in the background.
      //    The refresh replaces the figures in place and never plays the reveal again.
      await settings(page, { delay: 0, replay: false });
      await switchTab(page, "/finance");
      await page.waitFor("document.querySelector('[data-reveal=\"now\"]') ? 'yes' : ''", "overview from snapshot");
      await new Promise((resolve) => setTimeout(resolve, 500));
      const first = await record(page);
      const batch = first.reveals.filter((entry) => entry.name === "reveal-in");
      assert.equal(batch.length, 1, JSON.stringify(first.reveals));
      // Nothing blocks input while it arrives: a row is the top element under its own center.
      await page.evaluate("window.__xl.reveals = []; window.__xl.api = []");
      await page.evaluate("window.dispatchEvent(new Event('online'))");
      await page.waitFor("window.__xl.api.some((call) => call.url.includes('/api/finance/overview')) ? 'yes' : ''", "background refresh");
      await new Promise((resolve) => setTimeout(resolve, 700));
      const again = await record(page);
      assert.deepEqual(again.reveals.filter((entry) => entry.name === "reveal-in"), [], "a refresh does not replay the reveal");

      // 5. Taps work during a reveal and while a panel slides in: checked on the frames where they move.
      await switchTab(page, "/finance/spending");
      const during = await probe(page, `new Promise((resolve) => {
        const started = performance.now();
        const tick = () => {
          const box = document.querySelector('[data-reveal="spending"]');
          const link = box && box.querySelector("a[href*='cat=']");
          if (link) {
            const running = box.getAnimations().some((animation) => animation.playState === "running");
            const rect = link.getBoundingClientRect();
            const top = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
            resolve(JSON.stringify({ running, hit: Boolean(top && link.contains(top)) }));
          } else if (performance.now() - started > 20000) resolve(JSON.stringify({ missing: true }));
          else requestAnimationFrame(tick);
        };
        tick();
      })`);
      assert.deepEqual(during, { running: true, hit: true });
      await switchTab(page, "/finance");
      await page.waitFor("document.querySelector('[data-reveal=\"now\"]') ? 'yes' : ''", "overview for the panel");
      const sliding = await probe(page, `new Promise((resolve) => {
        document.querySelector('[data-hero] button[aria-label="Open forecast"]').click();
        const started = performance.now();
        const tick = () => {
          const panel = document.querySelector("[data-overlay='panel']");
          const control = panel && panel.querySelector("[aria-label='Close']");
          if (panel && control && panel.getAttribute("data-state") === "open") {
            const moving = Math.abs(new DOMMatrix(getComputedStyle(panel).transform).m41);
            const rect = control.getBoundingClientRect();
            if (moving > 1 && rect.left >= 0 && rect.right <= innerWidth) {
              const top = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
              resolve(JSON.stringify({ moving: true, hit: Boolean(top && control.contains(top)), scrim: getComputedStyle(document.querySelector("[data-overlay='scrim']")).backgroundColor }));
              return;
            }
          }
          if (performance.now() - started > 5000) resolve(JSON.stringify({ missing: true }));
          else requestAnimationFrame(tick);
        };
        tick();
      })`);
      assert.equal(sliding.moving, true, JSON.stringify(sliding));
      assert.equal(sliding.hit, true, JSON.stringify(sliding));
      assert.match(sliding.scrim, /rgba\(16, 22, 18, 0\.38\)/);
      await page.waitFor("document.querySelector(\"[data-overlay='panel'][data-state='open']\") ? 'yes' : ''", "panel open");
      await page.evaluate("document.querySelector(\"[data-overlay='panel'] [aria-label='Close']\").click()");
      await page.waitFor("document.querySelector(\"[data-overlay='panel']\") ? '' : 'closed'", "panel closed");

      // 6. Reduced motion: the reveal and the skeleton only fade, the shimmer rests, and panels fade in place.
      await page.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
      await fresh(page, base);
      await settings(page, { replay: true, delay: 400 });
      await switchTab(page, "/finance/spending");
      const still = JSON.parse(await page.waitFor(`(() => {
        const bone = document.querySelector("[data-skeleton] .skeleton-bone");
        if (!bone) return "";
        const shimmer = getComputedStyle(bone, "::after");
        const fades = document.querySelector("[data-skeleton]").getAnimations().map((animation) => animation.animationName);
        return JSON.stringify({ display: shimmer.display, name: shimmer.animationName, fades });
      })()`, "reduced skeleton"));
      assert.deepEqual(still, { display: "none", name: "none", fades: ["fade-in"] });
      await page.waitFor("document.querySelector('[data-reveal=\"spending\"]') ? 'yes' : ''", "reduced spending");
      const calm = JSON.parse(await page.evaluate(`(() => {
        const box = document.querySelector('[data-reveal="spending"]');
        const style = getComputedStyle(box);
        return JSON.stringify({ name: style.animationName, duration: style.animationDuration });
      })()`));
      assert.deepEqual(calm, { name: "fade-in", duration: "0.12s" });
      await new Promise((resolve) => setTimeout(resolve, 300));
      const reducedReveals = (await record(page)).reveals;
      assert.ok(reducedReveals.length >= 1, JSON.stringify(await record(page)));
      assert.ok(reducedReveals.every((entry) => entry.name === "fade-in"), JSON.stringify(reducedReveals));
      await switchTab(page, "/finance");
      await page.waitFor("document.querySelector('[data-reveal=\"now\"]') ? 'yes' : ''", "reduced overview");
      await page.evaluate("document.querySelector('[data-hero] button[aria-label=\"Open forecast\"]').click()");
      const panel = JSON.parse(await page.waitFor(`(() => {
        const node = document.querySelector("[data-overlay='panel'][data-state='open']");
        return node ? JSON.stringify({ motion: node.getAttribute("data-motion"), transform: getComputedStyle(node).transform }) : "";
      })()`, "reduced panel"));
      assert.deepEqual(panel, { motion: "fade", transform: "none" });
    } finally {
      await page.close();
    }
  } finally {
    await stopProcess(chrome);
    await stopProcess(child);
    await release();
  }
});
