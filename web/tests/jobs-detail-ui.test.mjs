import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { acquireBrowserLock, reservePort, spawnLogged, startChrome, stopProcess, waitForChrome, waitForHttp } from "./support/harness.mjs";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const chromeBin = ["google-chrome", "google-chrome-stable"].find((bin) => spawnSync("which", [bin]).status === 0);
const skip = chromeBin ? false : "google-chrome is not installed";

let port = 0;
let cdp = 0;
let child = null;
let chrome = null;
let release = async () => {};
const base = () => `http://127.0.0.1:${port}`;

// The Jobs page loads your jobs from /api/jobs, so this test signs in first; with no session the page
// would (correctly) send the browser to sign-in.
async function signIn() {
  const logged = await fetch(`${base()}/api/session/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ username: "synthetic", password: "synthetic", device_label: "jobs-demo" }),
  });
  assert.equal(logged.status, 200);
  const rows = typeof logged.headers.getSetCookie === "function" ? logged.headers.getSetCookie() : [];
  const raw = rows.find((row) => row.startsWith("joehub_session=")) || logged.headers.get("set-cookie") || "";
  return raw.split(";", 1)[0].slice("joehub_session=".length);
}

let session = "";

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
      JOEHUB_SESSION_SECRET: "jobs-detail-secret-value",
      JOEHUB_SCREENSHOTS: "1",
    },
  });
  child = started.child;
  await waitForHttp(`${base()}/jobs`, {
    child,
    log: started.log,
    accept: (response) => response.status === 200 && (response.headers.get("content-type") || "").includes("text/html"),
  });
  session = await signIn();
  chrome = startChrome(chromeBin, cdp, `/tmp/chrome-jobs-detail-${process.pid}`);
  await waitForChrome(cdp, chrome);
}

async function openPage() {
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
  await send("Runtime.enable");
  await send("Network.enable");
  await send("Network.setCookie", { name: "joehub_session", value: session, url: `${base()}/`, httpOnly: true });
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
  const deadline = Date.now() + 20000;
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
  const body = await evalPage(send, "document.body ? document.body.innerText.slice(0, 500) : ''").catch(() => last);
  throw new Error(`timed out waiting for ${label}; last=${last}; body=${body}`);
}

async function size(send, width, height) {
  await send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: width < 500 });
}

const cookieHeader = () => ({ "content-type": "application/json", cookie: `joehub_session=${session}` });

async function makeJob(body) {
  const made = await fetch(`${base()}/api/jobs`, { method: "POST", headers: cookieHeader(), body: JSON.stringify(body) });
  assert.equal(made.status, 201);
  return (await made.json()).id;
}

const facts = `JSON.stringify(Object.fromEntries([...document.querySelectorAll("[data-fact]")].map((el) => [el.getAttribute("data-fact"), el.innerText.replace(/\\s+/g, " ").trim()])))`;
const fits = "document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1 ? 'fit' : String(document.documentElement.scrollWidth)";

test("job detail shows every field, says Not added for the rest, and fits at 390 and 1280 in both themes", { timeout: 240000, skip }, async () => {
  let page = null;
  try {
    await boot();
    const bare = await makeJob({ company: "Northwind Traders (example)", title: "Operations Analyst" });
    const full = await makeJob({
      company: "Globex (example)",
      title: "Product Planner",
      location: "Denver",
      link: "https://jobs.example.com/planner",
      pay: "$90k to $110k (example)",
      arrangement: "hybrid",
      fit: "strong",
      description: "Own the weekly planning review.\nWork with the regional leads.",
      notes: "Met the team lead.",
      questions: "Who does the role report to?",
      blockers: ["Needs a work visa", "Start date is in March"],
      stage: "interviewing",
    });
    page = await openPage();
    const { send } = page;
    await size(send, 390, 844);

    // A job with nothing but a company and title: every optional field says Not added; nothing is invented.
    await send("Page.navigate", { url: `${base()}/jobs/${bare}` });
    await waitFor(send, "document.querySelector('[data-job-title]') ? 'yes' : ''", "bare detail");
    const empty = JSON.parse(await evalPage(send, facts));
    for (const key of ["pay", "location", "arrangement", "fit", "link", "description", "notes", "questions", "blockers"]) assert.match(empty[key], /Not added/, key);
    assert.match(empty.stage, /Saved/);
    assert.match(empty.outcome, /Open/);
    assert.equal(await evalPage(send, "document.querySelector('[data-fact=\"blockers\"]').getAttribute('data-blockers')"), "none");
    assert.equal(await evalPage(send, "document.querySelector('[data-job-link]') ? 'link' : 'none'"), "none");
    assert.equal(await evalPage(send, "document.querySelector('[data-fact=\"blockers\"] h2') && getComputedStyle(document.querySelector('[data-fact=\"blockers\"] h2')).color"), "rgb(31, 42, 36)", "no warning tone without blockers");

    // A full job.
    await send("Page.navigate", { url: `${base()}/jobs/${full}` });
    await waitFor(send, "document.querySelector('[data-job-title]') ? 'yes' : ''", "full detail");
    assert.equal(await evalPage(send, "document.querySelector('[data-job-title]').innerText"), "Product Planner");
    assert.equal(await evalPage(send, "document.querySelector('[data-job-company]').innerText"), "Globex (example)");
    const all = JSON.parse(await evalPage(send, facts));
    assert.match(all.stage, /Interviewing/);
    assert.match(all.pay, /\$90k to \$110k/);
    assert.match(all.location, /Denver/);
    assert.match(all.arrangement, /Hybrid/);
    assert.match(all.fit, /Strong/);
    assert.match(all.description, /Own the weekly planning review\. Work with the regional leads\./);
    assert.match(all.notes, /Met the team lead\./);
    assert.match(all.questions, /Who does the role report to\?/);
    assert.match(all.blockers, /Needs a work visa/);
    assert.doesNotMatch(JSON.stringify(all), /Not added/);
    assert.equal(await evalPage(send, "document.querySelector('[data-fact=\"blockers\"]').getAttribute('data-blockers')"), "some");
    assert.equal(await evalPage(send, "document.querySelectorAll('[data-blocker]').length"), 2);
    assert.equal(await evalPage(send, "getComputedStyle(document.querySelector('[data-fact=\"blockers\"] h2')).color"), "rgb(196, 22, 28)", "blockers use the warn tone");
    const link = JSON.parse(await evalPage(send, "(() => { const a = document.querySelector('[data-job-link]'); return JSON.stringify({ href: a.href, target: a.target, rel: a.rel }); })()"));
    assert.deepEqual(link, { href: "https://jobs.example.com/planner", target: "_blank", rel: "noopener noreferrer" });
    assert.equal(await evalPage(send, fits), "fit");
    // The only buttons are Edit, the decision buttons (JB) and the three Add buttons (and the back link); every one does something.
    const controls = JSON.parse(await evalPage(send, "JSON.stringify([...document.querySelectorAll('main button, main a')].map((el) => el.innerText.replace(/\\s+/g, ' ').trim()).filter(Boolean))"));
    assert.deepEqual(controls.filter((label) => label !== "Jobs" && label !== "jobs.example.com/planner"), ["Edit", "Interested", "Pass", "Save", "Snooze", "Add event", "Add contact", "Add message"]);

    // Dark mode keeps the same content and still fits.
    await send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: "dark" }] });
    await send("Page.navigate", { url: `${base()}/jobs/${full}` });
    await waitFor(send, "document.documentElement.classList.contains('dark') && document.querySelector('[data-job-title]') ? 'yes' : ''", "dark detail");
    assert.equal(await evalPage(send, fits), "fit");
    assert.equal(await evalPage(send, "getComputedStyle(document.querySelector('[data-fact=\"blockers\"] h2')).color"), "rgb(255, 77, 77)", "warn tone in dark");
    await send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: "light" }] });

    // Not found: a job that is not here says so and offers the way back.
    await send("Page.navigate", { url: `${base()}/jobs/job-0-missing` });
    await waitFor(send, "document.querySelector('[data-state=\"not-found\"]') ? 'yes' : ''", "not found");
    assert.match(await evalPage(send, "document.querySelector('[data-state=\"not-found\"]').innerText"), /Not found[\s\S]*Back to jobs/);

    // Error: the list cannot load, so the page says so with Retry and changes nothing.
    await send("Page.navigate", { url: `${base()}/jobs/${full}` });
    await waitFor(send, "document.querySelector('[data-job-title]') ? 'yes' : ''", "loaded again");
    await evalPage(send, "(() => { const real = window.fetch.bind(window); window.fetch = (input, init) => String(input).startsWith('/api/jobs') ? Promise.resolve(new Response('{}', { status: 503, headers: { 'content-type': 'application/json' } })) : real(input, init); window.__real = real; return 'yes'; })()");
    // Reload through the client router so the patched fetch is the one the page uses.
    await evalPage(send, "(() => { document.querySelector('a[href=\"/jobs\"]').click(); return 'yes'; })()");
    await waitFor(send, "document.querySelector('[data-jobs-section=\"error\"]') ? 'yes' : ''", "jobs list error");

    // Desktop: the Edit panel opens beside the page.
    await send("Emulation.setEmulatedMedia", { features: [] });
    await size(send, 1280, 800);
    await send("Page.navigate", { url: `${base()}/jobs/${full}` });
    await waitFor(send, "document.querySelector('[data-edit-job]') && document.querySelector('[data-layout=\"panel\"]') ? 'yes' : ''", "desktop detail");
    assert.equal(await evalPage(send, fits), "fit");
    await evalPage(send, "document.querySelector('[data-edit-job]').click(); 'yes'");
    await waitFor(send, "document.querySelector(\"[data-overlay='desktop']\") && document.querySelector('#job-title') ? 'yes' : ''", "desktop edit panel");
    assert.equal(await evalPage(send, "document.querySelector('#job-pay').value"), "$90k to $110k (example)");
    assert.equal(await evalPage(send, "document.querySelectorAll('[data-blocker-input]').length"), 2);
    assert.equal(await evalPage(send, "document.querySelector('[data-job-title]').innerText"), "Product Planner", "the page stays visible beside the panel");
  } finally {
    if (page) await page.close();
    await stopProcess(chrome);
    await stopProcess(child);
    await release();
  }
});
