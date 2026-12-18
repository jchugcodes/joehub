import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { acquireBrowserLock, reservePort, spawnLogged, startChrome, stopProcess, waitForChrome, waitForHttp } from "./support/harness.mjs";

let port = 0;
let cdp = 0;
const base = () => `http://127.0.0.1:${port}`;
const ROOT = fileURLToPath(new URL("..", import.meta.url));
const chromeBin = ["google-chrome", "google-chrome-stable"].find((bin) => spawnSync("which", [bin]).status === 0);

function measureSource() {
  return `(() => {
    const doc = document.documentElement;
    const nav = document.querySelector("nav[aria-label='Finance sections']");
    const scroller = nav ? nav.querySelector(":scope > div") : null;
    const hint = nav ? [...nav.children].find((el) => (el.textContent || "").includes("swipe")) : null;
    const primary = document.querySelector("nav[aria-label='Primary'] ul");
    const tabs = primary ? [...primary.querySelectorAll("a")] : [];
    const h1 = document.querySelector("h1");
    const goal = document.querySelector(".text-section");
    const root = getComputedStyle(doc).fontSize;
    return {
      overflow: doc.scrollWidth - doc.clientWidth,
      hintOutside: hint ? !scroller.contains(hint) && nav.contains(hint) : null,
      hintWidth: hint ? hint.getBoundingClientRect().width : 0,
      accountsFit: (() => {
        if (!scroller) return null;
        const link = [...scroller.querySelectorAll("a")].find((el) => (el.textContent || "").trim() === "Wealth");
        if (!link) return false;
        const box = link.getBoundingClientRect();
        const view = scroller.getBoundingClientRect();
        return scroller.scrollLeft <= 1 && box.left >= view.left - 1 && box.right <= view.right + 1;
      })(),
      contained: nav ? nav.dataset.tabs || "" : "",
      root,
      title: h1 ? parseFloat(getComputedStyle(h1).fontSize) : 0,
      selectedTab: scroller && scroller.querySelector("[aria-current='page']") ? parseFloat(getComputedStyle(scroller.querySelector("[aria-current='page']")).fontSize) : 0,
      goal: goal ? parseFloat(getComputedStyle(goal).fontSize) : 0,
      tabLabel: tabs[0] ? parseFloat(getComputedStyle(tabs[0]).fontSize) : 0,
      tabLabels: tabs.map((tab) => (tab.textContent || "").replace(/\\s+/g, " ").trim()),
      tabBoxes: tabs.map((tab) => {
        const box = tab.getBoundingClientRect();
        return { text: (tab.textContent || "").trim(), left: Math.round(box.left), right: Math.round(box.right), top: Math.round(box.top), bottom: Math.round(box.bottom) };
      }),
      tabsInside: tabs.every((tab) => {
        const box = tab.getBoundingClientRect();
        return box.width > 0 && box.left >= -1 && box.right <= window.innerWidth + 1 && box.bottom <= window.innerHeight + 1;
      }),
      tabOverflow: primary ? primary.scrollWidth - primary.clientWidth : 0,
    };
  })()`;
}

function extraOverflowCases() {
  const dir = fileURLToPath(new URL("./overflow-cases/", import.meta.url));
  try {
    return readdirSync(dir)
      .filter((name) => name.endsWith(".json"))
      .sort()
      .flatMap((name) => JSON.parse(readFileSync(new URL(`./overflow-cases/${name}`, import.meta.url), "utf8")));
  } catch (error) {
    if (error && error.code === "ENOENT") return [];
    throw error;
  }
}

function readyExpression(path) {
  const laidOut = `(() => {
    const nav = document.querySelector("nav[aria-label='Primary']");
    const links = nav ? [...nav.querySelectorAll("a")] : [];
    if (links.length !== 5 || getComputedStyle(nav).position !== "fixed") return false;
    const boxes = links.map((link) => link.getBoundingClientRect());
    const tops = boxes.map((box) => box.top);
    const row = Math.max(...tops) - Math.min(...tops) < 2;
    const onScreen = boxes.every((box) => box.width > 8 && box.bottom <= window.innerHeight + 1 && box.top >= 0);
    return row && onScreen;
  })()`;
  const value = String(path);
  // A job address nobody made: the detail page answers "Not found" once the list has loaded.
  if (value.startsWith("/jobs/")) {
    return `document.querySelector("[data-job-phase='missing']") && ${laidOut} ? 'yes' : ''`;
  }
  if (value.startsWith("/jobs") && !value.includes("view=")) {
    return `document.querySelector("[aria-label='Jobs sections'] [data-hydrated='true']") && ${laidOut} ? 'yes' : ''`;
  }
  if (value.startsWith("/jobs") || value === "/finance" || value.startsWith("/finance/caps") || /\/goals\/[^/?]+/.test(value)) {
    return `document.querySelector('h1') && ${laidOut} ? 'yes' : ''`;
  }
  // Goals loads its list in the browser (FO, Dec 6), so wait for it to land before measuring.
  const landed = value === "/finance/goals" ? `document.querySelector("main[data-ready] [data-reveal='goals'], main[data-ready] [data-state]") && ` : "";
  return `${landed}document.querySelector("[aria-label='Finance sections'] [data-hydrated='true']") && ${laidOut} ? 'yes' : ''`;
}

test("finance tabs do not widen the page", { timeout: 180000, skip: chromeBin ? false : "google-chrome is not installed" }, async () => {
  const release = await acquireBrowserLock();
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
      JOEHUB_SESSION_SECRET: "overflow-test-secret-value",
    },
  });
  const child = started.child;
  const chrome = startChrome(chromeBin, cdp, `/tmp/chrome-overflow-test-${process.pid}`);
  try {
    await waitForHttp(`${base()}/finance/goals`, {
      child,
      log: started.log,
      accept: (response) => response.status === 200 && (response.headers.get("content-type") || "").includes("text/html"),
    });
    await waitForChrome(cdp, chrome);
    // Signed in, so screens that load their data in the browser (Goals) show it rather than an error.
    const logged = await fetch(`${base()}/api/session/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ username: "synthetic", password: "synthetic", device_label: "overflow" }),
    });
    const setCookies = typeof logged.headers.getSetCookie === "function" ? logged.headers.getSetCookie() : [];
    const session = (setCookies.find((row) => row.startsWith("joehub_session=")) || "").split(";", 1)[0].slice("joehub_session=".length);
    const cases = [
      ["/finance/goals", 320, 700, false],
      ["/finance/accounts", 320, 700, false],
      ["/finance", 320, 700, false],
      ["/finance/goals", 390, 844, false],
      ["/finance/goals", 390, 900, true],
      ["/finance", 390, 900, true],
    ].concat(extraOverflowCases());
    for (const [path, width, height, enlarge] of cases) {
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
      if (session) await send("Network.setCookie", { name: "joehub_session", value: session, url: `${base()}/`, httpOnly: true });
      await send("Page.navigate", { url: `${base()}${path}` });
      await send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: true });
      let laidOut = false;
      for (let i = 0; i < 50; i++) {
        const ready = await send("Runtime.evaluate", {
          expression: readyExpression(path),
          returnByValue: true,
        });
        if (ready.result?.result?.value === "yes") {
          laidOut = true;
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 200));
      }
      assert.equal(laidOut, true, `${path} at ${width} was measured before the primary nav finished laying out`);
      if (enlarge) {
        await send("Runtime.evaluate", {
          expression: "document.documentElement.style.fontSize = '200%'; new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))",
          awaitPromise: true,
        });
      }
      const measured = await send("Runtime.evaluate", { expression: measureSource(), returnByValue: true });
      const value = measured.result?.result?.value;
      assert.ok(value, `no measurement for ${path} at ${width}`);
      assert.ok(value.overflow <= 1, `${path} at ${width}${enlarge ? " text 200%" : ""} overflows by ${value.overflow}px`);
      assert.deepEqual(value.tabLabels, ["Home", "Finance", "Jobs", "Journal", "More"], JSON.stringify(value.tabLabels));
      assert.equal(value.tabsInside, true, `a primary tab is clipped on ${path} at ${width} enlarge=${enlarge} ${JSON.stringify(value.tabBoxes)} inner check`);
      assert.ok(value.tabOverflow <= 1, `primary nav overflows by ${value.tabOverflow}px`);
      if (path === "/finance/goals") {
        // FV: Finance's four names are the page title.
        assert.equal(value.contained, "title", `served an old tab row ${JSON.stringify(value)}`);
        assert.notEqual(value.hintOutside, false);
        assert.equal(value.hintWidth, 0, "swipe hint still reserves width inside the 390 column");
        if (enlarge) {
          assert.ok(Math.abs(value.selectedTab - 44) < 0.6, `Finance title tab computed ${value.selectedTab}px, root ${value.root}`);
          assert.ok(Math.abs(value.goal - 34) < 0.6, `goal title computed ${value.goal}px`);
          assert.ok(Math.abs(value.tabLabel - 21) < 0.6, `tab label computed ${value.tabLabel}px`);
        } else if (width === 390) {
          assert.equal(value.accountsFit, true, "Wealth is cut off at 390px");
          assert.ok(Math.abs(value.selectedTab - 22) < 0.6, `Finance title tab computed ${value.selectedTab}px at normal size`);
          const fontReport = await send("Runtime.evaluate", {
            expression: `(() => {
              const heading = document.querySelector("[aria-label='Finance sections'] [aria-current='page']");
              const style = getComputedStyle(heading);
              const family = style.fontFamily.split(",")[0].trim().replace(/^['"]|['"]$/g, "");
              return document.fonts.ready.then(() => ({
                family: style.fontFamily,
                weight: style.fontWeight,
                optical: style.fontOpticalSizing,
                size: style.fontSize,
                loaded: document.fonts.check(style.fontWeight + " " + style.fontSize + " \\"" + family + "\\""),
                faces: [...document.fonts].filter((face) => /outfit/i.test(face.family)).map((face) => face.family + " " + face.weight + " " + face.status),
              }));
            })()`,
            awaitPromise: true,
            returnByValue: true,
          });
          const font = fontReport.result?.result?.value;
          assert.equal(font.loaded, true, `Outfit did not load ${JSON.stringify(font)}`);
          assert.match(font.family, /Outfit|__Outfit/i, JSON.stringify(font));
          assert.equal(font.optical, "none", JSON.stringify(font));
          await send("DOM.enable");
          await send("CSS.enable");
          const documentNode = await send("DOM.getDocument", { depth: 0 });
          const heading = await send("DOM.querySelector", { nodeId: documentNode.result.root.nodeId, selector: "[aria-label='Finance sections'] [aria-current='page'] .finance-tab-label" });
          const platform = await send("CSS.getPlatformFontsForNode", { nodeId: heading.result.nodeId });
          const names = (platform.result?.fonts || []).map((item) => item.familyName);
          assert.ok(names.some((name) => /Outfit/i.test(name)), `platform fonts ${JSON.stringify(platform.result?.fonts)}`);
          console.log("FONT", JSON.stringify({ ...font, platform: names }));
        }
        await send("Emulation.setFocusEmulationEnabled", { enabled: true });
        await send("Runtime.evaluate", {
          expression: "document.querySelector(\"[aria-label='Finance sections'] a\").focus()",
        });
        const expected = ["Now", "Plan", "Activity", "Wealth"];
        for (let step = 0; step < expected.length; step += 1) {
          if (step > 0) {
            await send("Input.dispatchKeyEvent", {
              type: "keyDown",
              key: "Tab",
              code: "Tab",
              windowsVirtualKeyCode: 9,
              nativeVirtualKeyCode: 9,
            });
            await send("Input.dispatchKeyEvent", {
              type: "keyUp",
              key: "Tab",
              code: "Tab",
              windowsVirtualKeyCode: 9,
              nativeVirtualKeyCode: 9,
            });
          }
          const focused = await send("Runtime.evaluate", {
            expression: `(() => {
              const el = document.activeElement;
              const scroller = document.querySelector("[aria-label='Finance sections'] > div");
              const box = el.getBoundingClientRect();
              const view = scroller.getBoundingClientRect();
              const doc = document.documentElement;
              return {
                text: (el.textContent || "").trim(),
                inScroller: box.width > 0 && box.left >= view.left - 2 && box.right <= view.right + 2,
                inPage: box.left >= -2 && box.right <= window.innerWidth + 2,
                pageOverflow: doc.scrollWidth - doc.clientWidth,
              };
            })()`,
            returnByValue: true,
          });
          const link = focused.result?.result?.value;
          assert.equal(link.text, expected[step], `Tab did not reach ${expected[step]} ${JSON.stringify(link)}`);
          assert.equal(link.inScroller, true, `keyboard focus on ${link?.text} is outside the tab scroller ${JSON.stringify(link)}`);
          assert.equal(link.inPage, true, `keyboard focus on ${link?.text} is outside the page`);
          assert.ok(link.pageOverflow <= 1, `keyboard focus on ${link?.text} widened the page`);
        }
      }
      if (path === "/jobs") {
        const jobsNav = await send("Runtime.evaluate", {
          expression: `(() => {
            const nav = document.querySelector("[aria-label='Jobs sections']");
            const scroller = nav ? nav.querySelector(":scope > div") : null;
            const hint = nav ? [...nav.children].find((el) => (el.textContent || "").includes("swipe")) : null;
            return {
              contained: nav ? nav.dataset.tabs || "" : "",
              hintOutside: hint ? !scroller.contains(hint) && nav.contains(hint) : false,
            };
          })()`,
          returnByValue: true,
        });
        const jobs = jobsNav.result?.result?.value;
        assert.equal(jobs.contained, "contained");
        assert.equal(jobs.hintOutside, true);
        await send("Emulation.setFocusEmulationEnabled", { enabled: true });
        await send("Runtime.evaluate", {
          expression: "document.querySelector(\"[aria-label='Jobs sections'] a\").focus()",
        });
        const expectedJobs = ["Overview", "Board", "List"];
        for (let step = 0; step < expectedJobs.length; step += 1) {
          if (step > 0) {
            await send("Input.dispatchKeyEvent", { type: "keyDown", key: "Tab", code: "Tab", windowsVirtualKeyCode: 9, nativeVirtualKeyCode: 9 });
            await send("Input.dispatchKeyEvent", { type: "keyUp", key: "Tab", code: "Tab", windowsVirtualKeyCode: 9, nativeVirtualKeyCode: 9 });
          }
          const focused = await send("Runtime.evaluate", {
            expression: `(() => {
              const el = document.activeElement;
              const scroller = document.querySelector("[aria-label='Jobs sections'] > div");
              const box = el.getBoundingClientRect();
              const view = scroller.getBoundingClientRect();
              const doc = document.documentElement;
              return {
                text: (el.textContent || "").trim(),
                inScroller: box.width > 0 && box.left >= view.left - 2 && box.right <= view.right + 2,
                inPage: box.left >= -2 && box.right <= window.innerWidth + 2,
                pageOverflow: doc.scrollWidth - doc.clientWidth,
              };
            })()`,
            returnByValue: true,
          });
          const link = focused.result?.result?.value;
          assert.equal(link.text, expectedJobs[step], `Tab did not reach ${expectedJobs[step]} ${JSON.stringify(link)}`);
          assert.equal(link.inScroller, true, `keyboard focus on ${link?.text} is outside the jobs tab scroller ${JSON.stringify(link)}`);
          assert.equal(link.inPage, true, `keyboard focus on ${link?.text} is outside the page`);
          assert.ok(link.pageOverflow <= 1, `keyboard focus on ${link?.text} widened the page`);
        }
      }
      ws.close();
      await fetch(`http://127.0.0.1:${cdp}/json/close/${created.id}`);
    }
  } finally {
    await stopProcess(chrome);
    await stopProcess(child);
    await release();
  }
});
