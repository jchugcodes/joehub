import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { acquireBrowserLock, reservePort, spawnLogged, startChrome, stopProcess, waitForChrome, waitForHttp } from "./support/harness.mjs";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const chromeBin = ["google-chrome", "google-chrome-stable"].find((bin) => spawnSync("which", [bin]).status === 0);

function serverEnv(port, production) {
  return {
    PATH: process.env.PATH,
    HOME: process.env.HOME,
    LANG: "C.UTF-8",
    NODE_ENV: "development",
    JOEHUB_DEV_AUTH: "1",
    JOEHUB_SESSION_SECRET: "live-nav-test-secret-value",
    ...(production ? { NEXT_PUBLIC_VERCEL_ENV: "production" } : {}),
    PORT: String(port),
  };
}

async function boot(production) {
  const port = await reservePort();
  const started = spawnLogged(["node_modules/next/dist/bin/next", "dev", "-p", String(port)], {
    cwd: ROOT,
    env: serverEnv(port, production),
  });
  const base = `http://127.0.0.1:${port}`;
  await waitForHttp(`${base}${production ? "/tasks" : "/"}`, {
    child: started.child,
    log: started.log,
    accept: (response) => response.status === 200 && (response.headers.get("content-type") || "").includes("text/html"),
  });
  const logged = await fetch(`${base}/api/session/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ username: "synthetic", password: "synthetic", device_label: "live-nav" }),
  });
  if (logged.status !== 200) throw new Error(`login ${logged.status}`);
  const raw = (typeof logged.headers.getSetCookie === "function" ? logged.headers.getSetCookie() : []).find((row) => row.startsWith("joehub_session=")) || logged.headers.get("set-cookie") || "";
  const cookie = raw.split(";", 1)[0].slice("joehub_session=".length);
  return { port, base, child: started.child, log: started.log, cookie };
}

async function withPage(cdp, url, width, cookie = "") {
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
  if (cookie) {
    const cooked = await send("Network.setCookie", { name: "joehub_session", value: cookie, url, httpOnly: true });
    if (!cooked.result?.success) throw new Error("cookie was not set");
  }
  await send("Emulation.setDeviceMetricsOverride", { width, height: 844, deviceScaleFactor: 1, mobile: width < 500 });
  await send("Page.navigate", { url });
  let value = null;
  for (let i = 0; i < 40; i += 1) {
    const ready = await send("Runtime.evaluate", {
      expression: `(() => {
        const nav = document.querySelector("nav[aria-label='Primary']");
        const links = nav ? [...nav.querySelectorAll("a")] : [];
        if (!nav || links.length < 3) return null;
        const heights = links.map((link) => Math.round(link.getBoundingClientRect().height));
        if (heights.some((height) => height < 44)) return null;
        return {
          labels: links.map((link) => (link.textContent || "").replace(/\\s+/g, " ").trim()),
          heights: links.map((link) => Math.round(link.getBoundingClientRect().height)),
          icons: links.map((link) => link.querySelector("svg") ? 1 : 0),
          finance: [...document.querySelectorAll("nav[aria-label='Finance sections'] a")].map((link) => (link.textContent || "").trim()),
          fits: document.documentElement.scrollWidth <= document.documentElement.clientWidth && nav.scrollWidth <= nav.clientWidth + 1,
          title: (document.querySelector("h1") || {}).textContent || "",
          add: nav.querySelector("button[data-capture]") ? (nav.querySelector("button[data-capture]").getAttribute("aria-label") || "") : "",
          today: Boolean(document.querySelector("[data-today]")),
          example: document.body.innerText.includes("EXAMPLE DATA"),
          jobs: document.body.innerText.includes("JOBS"),
          journal: document.body.innerText.includes("JOURNAL"),
          net: (document.querySelector("[data-hero='safe']") || { getAttribute: () => "" }).getAttribute("data-safe-cents") || "",
          tabVisible: (() => {
            const row = document.querySelector("nav[aria-label='Finance sections'] .finance-tab-row");
            const tab = row ? row.querySelector("a[aria-current='page']") : null;
            if (!row || !tab) return false;
            const view = row.getBoundingClientRect();
            const box = tab.getBoundingClientRect();
            return box.width > 1 && box.left >= view.left - 1 && box.right <= view.right + 1;
          })(),
          active: (() => {
            const link = nav.querySelector("a[aria-current='page']");
            if (!link) return null;
            return { color: getComputedStyle(link).color, bg: getComputedStyle(link).backgroundColor, href: link.getAttribute("href") };
          })(),
        };
      })()`,
      returnByValue: true,
    });
    value = ready.result?.result?.value;
    const productionFinance = value && value.labels.join("|") === "Today|Finance|Jobs|Journal" && url.endsWith("/finance");
    const financePage = /\/finance(\/|$)/.test(url);
    const laidOut = value && value.labels.length > 0 && (financePage ? value.finance.length > 0 && value.tabVisible : true) && (url.endsWith("/grocery") ? value.title === "Grocery" : true);
    if (laidOut && !(productionFinance && !value.net)) break;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  ws.close();
  await fetch(`http://127.0.0.1:${cdp}/json/close/${created.id}`);
  return value;
}

test("production hides gated nav and preview shows the full bar", { skip: chromeBin ? false : "chrome is not installed" }, async () => {
  const release = await acquireBrowserLock();
  const cdp = await reservePort();
  const chrome = startChrome(chromeBin, cdp, mkdtempSync(`${tmpdir()}/chrome-live-nav-`));
  let server;
  try {
    await waitForChrome(cdp, chrome);
    server = await boot(false);
    const full = await withPage(cdp, `${server.base}/`, 390);
    // TD: one bar everywhere: Today, Finance, Add (a button, not a link), Jobs, Journal.
    assert.deepEqual(full.labels, ["Today", "Finance", "Jobs", "Journal"]);
    assert.equal(full.add, "Add");
    const previewFinance = await withPage(cdp, `${server.base}/finance`, 390);
    assert.deepEqual(previewFinance.finance, ["Now", "Plan", "Activity", "Wealth"]);
    await stopProcess(server.child);
    server = await boot(true);

    const home = await withPage(cdp, `${server.base}/`, 390, server.cookie);
    assert.deepEqual(home.labels, ["Today", "Finance", "Jobs", "Journal"]);
    assert.equal(home.add, "Add");
    assert.ok(home.heights.every((height) => height >= 44), JSON.stringify(home.heights));
    assert.ok(home.icons.every((count) => count === 1));
    assert.equal(home.today, true);
    assert.equal(home.active.href, "/");
    assert.equal(home.example, false);
    assert.equal(home.active.color, "rgb(168, 78, 0)");
    assert.match(home.active.bg, /rgba\(255,\s*122,\s*0,\s*0\.14\)/);
    const wide = await withPage(cdp, `${server.base}/`, 1280, server.cookie);
    assert.deepEqual(wide.labels, ["Today", "Finance", "Jobs", "Journal"]);
    assert.equal(wide.active.color, "rgb(168, 78, 0)");
    assert.match(wide.active.bg, /rgba\(255,\s*122,\s*0,\s*0\.14\)/);
    const grocery = await withPage(cdp, `${server.base}/grocery`, 390, server.cookie);
    assert.equal(grocery.title, "Grocery");
    assert.deepEqual(grocery.labels, ["Today", "Finance", "Jobs", "Journal"]);
    // Grocery keeps Today selected.
    assert.equal(grocery.active.href, "/");
    assert.equal(grocery.active.color, "rgb(168, 78, 0)");
    assert.match(grocery.active.bg, /rgba\(255,\s*122,\s*0,\s*0\.14\)/);
    const finance = await withPage(cdp, `${server.base}/finance`, 390, server.cookie);
    assert.deepEqual(finance.finance, ["Now", "Plan", "Activity", "Wealth"]);
    // Production lands on Finance Now with its Safe to spend number.
    assert.match(finance.net, /^-?\d+$/);
    assert.equal(finance.active.color, "rgb(168, 78, 0)");
    assert.match(finance.active.bg, /rgba\(255,\s*122,\s*0,\s*0\.14\)/);

    const spendingPage = await withPage(cdp, `${server.base}/finance/spending`, 390, server.cookie);
    assert.deepEqual(spendingPage.finance, ["Now", "Plan", "Activity", "Wealth"]);
    assert.equal(spendingPage.tabVisible, true);
    const authed = await fetch(`${server.base}/finance/spending`, { headers: { cookie: `joehub_session=${server.cookie}` }, redirect: "manual" });
    assert.equal(authed.status, 200);
    const anon = await fetch(`${server.base}/finance/spending`, { redirect: "manual" });
    if (anon.status >= 300 && anon.status < 400) {
      assert.notEqual(new URL(anon.headers.get("location"), server.base).pathname, "/");
    } else {
      assert.equal(anon.status, 200);
    }

    for (const path of ["/finance/goals", "/finance/goals/emergency-fund"]) {
      const response = await fetch(`${server.base}${path}`, { redirect: "manual" });
      if (response.status >= 300 && response.status < 400) {
        assert.notEqual(new URL(response.headers.get("location"), server.base).pathname, "/", path);
      } else {
        assert.equal(response.status, 200, path);
      }
    }
    const settings = await fetch(`${server.base}/more/settings`, { redirect: "manual" });
    assert.equal(settings.status, 200);
    // TD: Today (/) is live; gated pages send you to Today.
    const todayRead = await fetch(`${server.base}/`, { headers: { cookie: `joehub_session=${server.cookie}` }, redirect: "manual" });
    assert.equal(todayRead.status, 200);
    for (const path of ["/more", "/more/database", "/more/settings/extra", "/finance/debts", "/not-a-page"]) {
      const response = await fetch(`${server.base}${path}`, { redirect: "manual" });
      assert.equal(response.status, 307, path);
      assert.equal(new URL(response.headers.get("location"), server.base).pathname, "/", path);
    }
    // Jobs and Journal are live: five places, the active state follows /jobs, and no tab row overflows at 390 or desktop width.
    for (const width of [390, 1280]) {
      const jobsPage = await withPage(cdp, `${server.base}/jobs`, width, server.cookie);
      assert.deepEqual(jobsPage.labels, ["Today", "Finance", "Jobs", "Journal"], String(width));
      assert.ok(jobsPage.heights.every((height) => height >= 44), JSON.stringify(jobsPage.heights));
      assert.equal(jobsPage.active.color, "rgb(168, 78, 0)");
      assert.equal(jobsPage.fits, true, `nav fits at ${width}`);
    }
    const health = await fetch(`${server.base}/api/health`);
    assert.equal(health.status, 200);
    const login = await fetch(`${server.base}/api/auth/login`, { redirect: "manual" });
    const loginPath = login.headers.get("location") ? new URL(login.headers.get("location"), server.base).pathname : "";
    assert.notEqual(loginPath, "/");
  } finally {
    if (server) await stopProcess(server.child);
    await stopProcess(chrome);
    await release();
  }
});
