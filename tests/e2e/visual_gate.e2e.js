// Root visual gate for the light rebuild (rebuild.md "Root visual gate").
// Run through tests/test_dashboard_e2e.py::test_root_visual_gate, which starts a
// real API (reads need the token: no LEASEQ_PUBLIC_READ) plus one worker process,
// seeds jobs and passes:
//   BASE_URL, API_TOKEN, AXE_PATH, EXPECTED (JSON: {dead, done, marker})
// Every check is recorded by name and the run continues after a failure, so the
// last stdout line reports exactly which checks pass and which fail.
"use strict";
const assert = require("node:assert/strict");
const { chromium } = require("playwright");

const BASE = process.env.BASE_URL;
const TOKEN = process.env.API_TOKEN;
const AXE = process.env.AXE_PATH;
const EXP = JSON.parse(process.env.EXPECTED);
const DASH = `${BASE}/dashboard/`;
const CSP = "default-src 'none'; script-src 'self' 'sha256-TylxQ3NofijM/bkWwvZ/bL4FFfJZgBv577FoVddVMnk='; style-src 'self'; font-src 'self'; " +
  "img-src 'self'; manifest-src 'self'; connect-src 'self' https: http://localhost http://127.0.0.1; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

const EXPECTED_401 = /^Failed to load resource: the server responded with a status of 401 \(Unauthorized\)$/;
const results = [];
const axe = {};
async function check(name, fn) {
  try {
    await fn();
    results.push({ name, ok: true });
  } catch (e) {
    results.push({ name, ok: false, error: String(e && e.message ? e.message : e).slice(0, 400) });
  }
}

const SCREENS = [
  { route: "#/jobs", h1: /^Jobs$/ },
  { route: `#/jobs/${EXP.dead}`, h1: new RegExp(`^Job ${EXP.dead}$`) },
  { route: "#/submit", h1: /^New job$/ },
  { route: "#/connection", h1: /^Settings$/ },
];

async function newPage(browser, opts = {}) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, bypassCSP: true,
                                         colorScheme: "dark", ...opts });
  const page = await ctx.newPage();
  page.errors = [];
  page.on("pageerror", (e) => page.errors.push(String(e)));
  // The one expected browser message: the 401 that tells a token-less page this
  // server needs the token (its real disconnected state). Anything else fails.
  page.on("console", (m) => {
    if (m.type() === "error" && !EXPECTED_401.test(m.text())) page.errors.push(m.text());
  });
  page.setDefaultTimeout(8000);
  return page;
}

// The theme button sits in the rail (desktop) or in the Menu sheet (narrower).
async function themeButton(page, name) {
  const menu = page.getByRole("button", { name: "Menu", exact: true });
  if (await menu.isVisible()) {
    await menu.click();
    return page.getByRole("dialog", { name: "Menu" }).getByRole("button", { name });
  }
  return page.getByRole("button", { name }).first();
}
async function waitH1(page, re) {
  await page.waitForFunction((src) => {
    const h = document.querySelector("main h1");
    return h && new RegExp(src).test(h.textContent.trim());
  }, re.source);
}

// Enter the token on the Connection screen (it is kept in memory only).
async function connect(page) {
  await page.goto(`${DASH}#/connection`);
  await waitH1(page, /^Settings$/);
  await page.getByLabel("API token", { exact: true }).fill(TOKEN);
  await page.getByRole("button", { name: "Use token" }).click();
  await page.getByRole("button", { name: "Forget token" }).first().waitFor();
}

// In-app navigation (hash change, same document, token kept in memory).
async function go(page, route, re) {
  await page.evaluate((r) => { window.location.hash = r; }, route);
  await waitH1(page, re);
}

async function axeViolations(page) {
  await page.addScriptTag({ path: AXE });
  return page.evaluate(async () => {
    const r = await window.axe.run(document, {
      runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa", "best-practice"] },
    });
    return r.violations.map((v) => ({ id: v.id, nodes: v.nodes.map((n) => n.target.join(" ")).slice(0, 5) }));
  });
}
function contrastRatio(foreground, background) {
  const luminance = (value) => {
    const rgb = value.match(/[\d.]+/g).slice(0, 3).map(Number).map((channel) => {
      const normalized = channel / 255;
      return normalized <= 0.04045 ? normalized / 12.92 : ((normalized + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2];
  };
  const values = [luminance(foreground), luminance(background)].sort((a, b) => b - a);
  return (values[0] + 0.05) / (values[1] + 0.05);
}

(async () => {
  const browser = await chromium.launch(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {});
  try {
    // ---- 1. no page overflow at 320 / 768 / 1440 on every primary screen ------------
    for (const width of [320, 768, 1440]) {
      const page = await newPage(browser, { viewport: { width, height: 900 } });
      try { await connect(page); } catch (e) { /* recorded by the checks below */ }
      for (const s of SCREENS) {
        await check(`overflow ${width}px ${s.route}`, async () => {
          await go(page, s.route, s.h1);
          await page.waitForTimeout(150);
          const { sw, iw } = await page.evaluate(() => ({ sw: document.scrollingElement.scrollWidth, iw: innerWidth }));
          assert.ok(sw <= iw, `page is ${sw}px wide at ${iw}px`);
        });
      }
      await check(`wide job table scrolls inside a labelled region at ${width}px`, async () => {
        await go(page, "#/jobs", /^Jobs$/);
        const region = page.getByRole("region", { name: /job table/i });
        assert.equal(await region.count(), 1);
        assert.ok(await region.locator("table").count() === 1);
      });
      await page.context().close();
    }

    // ---- 2. mobile Menu sheet: opens, Escape closes, focus returns -------------------
    await check("mobile Menu opens, Escape closes it and focus returns to Menu", async () => {
      const page = await newPage(browser, { viewport: { width: 375, height: 800 } });
      await page.goto(`${DASH}#/jobs`);
      await waitH1(page, /^Jobs$/);
      const menu = page.getByRole("button", { name: "Menu", exact: true });
      await menu.click();
      const sheet = page.getByRole("dialog", { name: "Menu" });
      await sheet.waitFor({ state: "visible" });
      assert.ok(await sheet.getByRole("link", { name: "Workbench", exact: true }).isVisible());
      assert.ok(await page.evaluate(() => document.activeElement.closest("dialog") !== null),
                "focus is not inside the open sheet");
      await page.keyboard.press("Escape");
      await sheet.waitFor({ state: "hidden" });
      assert.equal(await page.evaluate(() => document.activeElement.getAttribute("aria-label") ||
                                             document.activeElement.textContent.trim()), "Menu");
      // A link in the sheet navigates and closes the sheet.
      await menu.click();
      await sheet.getByRole("link", { name: "Settings" }).click();
      await waitH1(page, /^Settings$/);
      await sheet.waitFor({ state: "hidden" });
      await page.context().close();
    });
    await check("desktop shows the four-link sidebar beside the workspace", async () => {
      const page = await newPage(browser, { viewport: { width: 1440, height: 900 } });
      await page.goto(`${DASH}#/jobs`);
      await waitH1(page, /^Jobs$/);
      const rail = page.getByRole("navigation", { name: "Main" }).first();
      assert.ok(await rail.isVisible());
      const header = await page.locator(".rail").boundingBox();
      const workspace = await page.locator("main").boundingBox();
      assert.equal(Math.round(header.width), 220);
      assert.equal(Math.round(header.height), 900);
      assert.ok(workspace.x >= header.x + header.width);
      assert.equal(await page.getByRole("banner").count(), 1, "one page banner landmark");
      assert.equal(await page.getByRole("complementary", { name: "LeaseQ commands" }).count(), 1);
      assert.equal(await page.getByRole("button", { name: "Menu", exact: true }).isVisible(), false);
      assert.equal(await rail.getByRole("link", { name: "Workbench" }).getAttribute("aria-current"), "page");
      await page.context().close();
    });

    // ---- 3. route focus lands on the H1, title follows --------------------------------
    await check("route change moves focus to the H1 and sets the title", async () => {
      const page = await newPage(browser);
      await connect(page);
      await go(page, "#/jobs", /^Jobs$/);
      await page.getByRole("navigation", { name: "Queue workflow" }).getByRole("link", { name: "New job", exact: true }).click();
      await waitH1(page, /^New job$/);
      const f = await page.evaluate(() => ({ tag: document.activeElement.tagName, text: document.activeElement.textContent.trim() }));
      assert.deepEqual(f, { tag: "H1", text: "New job" });
      assert.equal(await page.title(), "New job – LeaseQ");
      await go(page, "#/jobs", /^Jobs$/);
      await page.getByRole("link", { name: `Job ${EXP.dead}`, exact: true }).click();
      await waitH1(page, new RegExp(`^Job ${EXP.dead}$`));
      assert.equal(await page.evaluate(() => document.activeElement.tagName), "H1");
      assert.equal(await page.title(), `Job ${EXP.dead} – LeaseQ`);
      assert.deepEqual(page.errors, []);
      await page.context().close();
    });

    // ---- 4. Back/Forward and deep links restore screen and state ----------------------
    await check("Back/Forward restore Jobs filters and the selected job", async () => {
      const page = await newPage(browser);
      await connect(page);
      await go(page, "#/jobs?state=dead", /^Jobs$/);
      await page.getByLabel("Kind").fill("fail");
      await page.getByRole("button", { name: "Apply filters" }).click();
      await page.waitForURL(/kind=fail/);
      await page.getByRole("link", { name: `Job ${EXP.dead}`, exact: true }).click();
      await waitH1(page, new RegExp(`^Job ${EXP.dead}$`));
      await page.goBack();
      await waitH1(page, /^Jobs$/);
      assert.equal(await page.getByLabel("Kind").inputValue(), "fail");
      assert.equal(await page.getByRole("button", { name: /^Dead\b/ }).getAttribute("aria-pressed"), "true");
      await page.goForward();
      await waitH1(page, new RegExp(`^Job ${EXP.dead}$`));
      await page.context().close();
    });
    await check("Submit text survives navigating away and browser Back", async () => {
      const page = await newPage(browser);
      await connect(page);
      await go(page, "#/submit", /^New job$/);
      await page.getByLabel("Text to count").fill("draft kept across routes");
      await page.getByRole("navigation", { name: "Queue workflow" }).getByRole("link", { name: "Jobs", exact: true }).click();
      await waitH1(page, /^Jobs$/);
      await page.goBack();
      await waitH1(page, /^New job$/);
      assert.equal(await page.getByLabel("Text to count").inputValue(), "draft kept across routes");
      await page.context().close();
    });
    await check("deep links load directly; unknown route is a real Not found", async () => {
      const page = await newPage(browser);
      await page.goto(`${DASH}#/jobs/${EXP.dead}`);
      await waitH1(page, new RegExp(`^Job ${EXP.dead}$`));
      // Fresh page: no token in memory, so the screen says so and points to Connection.
      assert.ok(await page.getByRole("link", { name: /Settings/ }).first().isVisible());
      await page.goto(`${DASH}#/nope`);
      await waitH1(page, /^Not found$/);
      assert.ok(await page.locator("main").getByRole("link", { name: /Jobs/ }).first().isVisible());
      await page.context().close();
    });
    await check("old shared links (?job=, ?state=) map to the new routes", async () => {
      const page = await newPage(browser);
      await page.goto(`${DASH}?job=${EXP.dead}`);
      await waitH1(page, new RegExp(`^Job ${EXP.dead}$`));
      assert.match(page.url(), new RegExp(`#/jobs/${EXP.dead}$`));
      await page.goto(`${DASH}?state=dead&kind=fail`);
      await waitH1(page, /^Jobs$/);
      assert.match(page.url(), /#\/jobs\?state=dead&kind=fail$/);
      await page.context().close();
    });

    // ---- 5. axe: every primary screen, light and dark, 1280 and 320 --------------------
    for (const [width, theme] of [[1280, "light"], [320, "light"], [1280, "dark"], [320, "dark"]]) {
      const page = await newPage(browser, { viewport: { width, height: 900 } });
      await check(`axe 0 violations, ${theme} ${width}px`, async () => {
        if (theme === "dark") {
          await page.goto(`${DASH}#/jobs`);
          await waitH1(page, /^Jobs$/);
          // Disconnected state, before the token is entered.
          await (await themeButton(page, "Use dark theme")).click();
        }
        await page.goto(`${DASH}#/jobs`);
        await waitH1(page, /^Jobs$/);
        await page.getByText("Not connected").first().waitFor();
        axe[`${theme}-${width}-jobs-disconnected`] = await axeViolations(page);
        await connect(page);
        for (const s of SCREENS) {
          await go(page, s.route, s.h1);
          await page.waitForTimeout(400);
          axe[`${theme}-${width}-${s.route}`] = await axeViolations(page);
        }
        const n = Object.entries(axe).filter(([k]) => k.startsWith(`${theme}-${width}-`))
          .reduce((t, [, v]) => t + v.length, 0);
        assert.equal(n, 0, JSON.stringify(Object.fromEntries(Object.entries(axe).filter(([k, v]) => k.startsWith(`${theme}-${width}-`) && v.length))));
        assert.deepEqual(page.errors, []);
      });
      await page.context().close();
    }

    // ---- 6. light by default, even when the OS prefers dark ---------------------------
    await check("default is light under colorScheme dark; dark only after the toggle", async () => {
      const page = await newPage(browser, { colorScheme: "dark" });
      await page.goto(`${DASH}#/jobs`);
      await waitH1(page, /^Jobs$/);
      const bg = () => page.evaluate(() => getComputedStyle(document.body).backgroundColor);
      assert.equal(await bg(), "rgb(250, 248, 242)");
      await (await themeButton(page, "Use dark theme")).click();
      assert.equal(await bg(), "rgb(23, 33, 27)");
      await page.reload();
      await waitH1(page, /^Jobs$/);
      assert.equal(await bg(), "rgb(23, 33, 27)", "dark choice not remembered");
      await (await themeButton(page, "Use light theme")).click();
      assert.equal(await bg(), "rgb(250, 248, 242)");
      await page.context().close();
    });

    await check("mobile Menu controls keep contrast in light and dark themes", async () => {
      const page = await newPage(browser, { viewport: { width: 320, height: 900 } });
      await page.goto(`${DASH}#/jobs`);
      await waitH1(page, /^Jobs$/);
      await page.getByRole("button", { name: "Menu", exact: true }).click();
      const menu = page.getByRole("dialog", { name: "Menu" });
      await menu.waitFor();
      const inspect = async (theme) => {
        const colors = await page.evaluate(() => ["#menu-close", "#menu-sheet [data-theme-toggle]"].map((selector) => {
          const style = getComputedStyle(document.querySelector(selector));
          return { selector, foreground: style.color, background: style.backgroundColor };
        }));
        for (const item of colors) {
          const ratio = contrastRatio(item.foreground, item.background);
          assert.ok(ratio >= 4.5, `${theme} ${item.selector}: ${item.foreground} on ${item.background} is ${ratio.toFixed(2)}:1`);
        }
        const violations = await axeViolations(page);
        assert.deepEqual(violations, [], `${theme} menu axe violations`);
        axe[`menu-${theme}-320`] = violations;
      };
      await inspect("light");
      await menu.getByRole("button", { name: "Use dark theme" }).click();
      await inspect("dark");
      await menu.getByRole("button", { name: "Close menu" }).click();
      await page.context().close();
    });

    // ---- 7. console, CSP, noscript ------------------------------------------------------
    await check("authored CSP enforced: no unsafe-inline, violations or console errors", async () => {
      const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
      await ctx.addInitScript(() => {
        window.__csp = [];
        document.addEventListener("securitypolicyviolation", (e) => window.__csp.push(e.violatedDirective));
      });
      const page = await ctx.newPage();
      const errors = [];
      page.on("pageerror", (e) => errors.push(String(e)));
      page.on("console", (m) => { if (m.type() === "error" && !EXPECTED_401.test(m.text())) errors.push(m.text()); });
      const res = await page.goto(`${DASH}#/connection`);
      assert.equal(res.headers()["content-security-policy"], CSP);
      assert.doesNotMatch(res.headers()["content-security-policy"], /unsafe-inline|unsafe-eval|\*/);
      await waitH1(page, /^Settings$/);
      await page.getByLabel("API token", { exact: true }).fill(TOKEN);
      await page.getByRole("button", { name: "Use token" }).click();
      await page.getByRole("button", { name: "Forget token" }).first().waitFor();
      for (const s of SCREENS) await go(page, s.route, s.h1);
      await page.waitForTimeout(500);
      assert.deepEqual(await page.evaluate(() => window.__csp), []);
      assert.deepEqual(errors, []);
      await ctx.close();
    });
    await check("JavaScript off: noscript message is shown", async () => {
      const ctx = await browser.newContext({ javaScriptEnabled: false });
      const page = await ctx.newPage();
      await page.goto(DASH);
      assert.equal(await page.locator(".noscript").isVisible(), true);
      assert.match(await page.locator(".noscript").innerText(), /needs JavaScript/);
      await ctx.close();
    });

    // ---- 8. Forget / 401 clear every sensitive view, including cached details ---------
    const markerInDom = (page) => page.evaluate((m) => document.documentElement.innerHTML.includes(m), EXP.marker);
    await check("after Forget token, Back to a job route cannot reveal the cached payload", async () => {
      const page = await newPage(browser);
      await connect(page);
      await go(page, `#/jobs/${EXP.dead}`, new RegExp(`^Job ${EXP.dead}$`));
      await page.locator("#payload").filter({ hasText: EXP.marker }).waitFor();
      await page.getByRole("navigation", { name: "Queue workflow" }).getByRole("link", { name: "Jobs", exact: true }).click();
      await waitH1(page, /^Jobs$/);
      await page.getByRole("button", { name: "Forget token" }).first().click();
      await page.goBack();
      await waitH1(page, new RegExp(`^Job ${EXP.dead}$`));
      await page.waitForTimeout(2500);                    // a poll, too
      assert.equal(await markerInDom(page), false, "stale payload shown after Forget");
      assert.ok(await page.getByText("Not connected").first().isVisible());
      await page.context().close();
    });
    await check("after a 401, a route change cannot reveal the cached payload", async () => {
      const page = await newPage(browser);
      await connect(page);
      await go(page, `#/jobs/${EXP.dead}`, new RegExp(`^Job ${EXP.dead}$`));
      await page.locator("#payload").filter({ hasText: EXP.marker }).waitFor();
      await go(page, "#/jobs", /^Jobs$/);
      await page.route("**/jobs?*", (r) => r.fulfill({ status: 401, contentType: "application/json",
        body: '{"detail":"missing or invalid bearer token"}' }));
      await page.getByRole("alert").filter({ hasText: /token/i }).waitFor();
      await page.unroute("**/jobs?*");
      await go(page, `#/jobs/${EXP.dead}`, new RegExp(`^Job ${EXP.dead}$`));
      await page.waitForTimeout(2500);
      assert.equal(await markerInDom(page), false, "stale payload shown after 401");
      assert.equal(await page.evaluate(() => ({ l: localStorage.length, s: Object.keys(sessionStorage).filter(key => key !== "leaseq:pwa:v1:ready-notice" || sessionStorage.getItem(key) !== "1").length, cookie: document.cookie }))
        .then((x) => x.l > 0 || x.s > 0 || x.cookie !== ""), false, "unexpected stored state after authentication failure");
      await page.context().close();
    });

    // ---- 8b. operations console: state lanes, lifecycle timeline, protected actions --
    await check("state lanes show the API's real counts and filter the table", async () => {
      const page = await newPage(browser);
      await connect(page);
      await go(page, "#/jobs", /^Jobs$/);
      const api = await (await page.request.get(`${BASE}/jobs?limit=1`, { headers: { Authorization: `Bearer ${TOKEN}` } })).json();
      await page.waitForFunction(() => /^[0-9]+$/.test((document.querySelector('[data-count="dead"]') || {}).textContent || ""));
      const lanes = await page.$$eval("[data-count]", (els) => Object.fromEntries(els.map((e) => [e.dataset.count, Number(e.textContent)])));
      for (const k of ["queued", "leased", "retrying", "done", "dead"]) assert.equal(lanes[k], api.counts[k], k);
      assert.equal(lanes.all, api.counts.total);
      const dead = page.getByRole("button", { name: /^Dead\b/ });
      await dead.click();
      assert.equal(await dead.getAttribute("aria-pressed"), "true");
      await page.waitForURL(/state=dead/);
      await page.waitForFunction((n) => document.querySelectorAll("#rows [data-job]").length === n, api.counts.dead);
      await page.context().close();
    });
    await check("job details shows the lease lifecycle timeline and names the job and effect before requeue", async () => {
      const page = await newPage(browser);
      const posts = [];
      page.on("request", (r) => { if (r.method() === "POST" && /requeue|cancel/.test(r.url())) posts.push(r.url()); });
      await connect(page);
      await go(page, `#/jobs/${EXP.dead}`, new RegExp(`^Job ${EXP.dead}$`));
      const tl = page.getByRole("list", { name: "Timeline" });
      await tl.getByText("Dead").first().waitFor();
      const steps = await tl.locator("[data-step]").evaluateAll((els) => els.map((e) => e.dataset.step));
      assert.deepEqual(steps, ["enqueued", "claimed", "dead"]);
      await page.getByRole("button", { name: "Requeue job" }).click();
      const dlg = page.getByRole("dialog", { name: `Requeue job ${EXP.dead}?` });
      await dlg.waitFor();
      assert.match(await dlg.innerText(), /3 more attempts/);
      await dlg.getByRole("button", { name: "Keep as dead" }).click();
      await page.waitForTimeout(300);
      assert.deepEqual(posts, []);
      await page.context().close();
    });

    // ---- 9. New job: bounded word_count through the real handler ---------------
    await check("New job runs word_count through a worker and shows the real result", async () => {
      const page = await newPage(browser);
      await connect(page);
      await go(page, "#/submit", /^New job$/);
      await page.getByRole("button", { name: "Submit job" }).click();
      await page.getByText(/Enter some text/).waitFor();
      assert.equal(await page.getByLabel("Text to count").getAttribute("aria-invalid"), "true");
      assert.match(await page.locator("#wc-hint").innerText(), /up to 10,000 characters/);
      // Public-domain sample: Pride and Prejudice, chapter 1 (Project Gutenberg #1342).
      await page.getByRole("button", { name: "Load sample text" }).click();
      await page.waitForFunction(() => document.getElementById("wc-text").value.startsWith("Chapter 1"));
      assert.match(await page.locator("#submit-form").innerText(), /Pride and Prejudice/);
      await page.getByRole("button", { name: "Submit job" }).click();
      const out = page.locator("#submit-result");
      await out.filter({ hasText: /849 words/ }).waitFor({ timeout: 30000 });
      assert.match(await out.innerText(), /114 lines/);
      const link = out.getByRole("link", { name: /Open job \d+/ });
      await link.click();
      await waitH1(page, /^Job \d+$/);
      await page.locator("#result").filter({ hasText: '"words": 849' }).waitFor();
      assert.deepEqual(page.errors, []);
      await page.context().close();
    });
    await check("Forget and 401 clear the Submit draft across route history", async () => {
      for (const loss of ["forget", "401"]) {
        const page = await newPage(browser);
        await connect(page);
        await go(page, "#/submit", /^New job$/);
        await page.getByLabel("Text to count").fill(`private-draft-${loss}`);
        if (loss === "forget") await page.getByRole("button", { name: "Forget token" }).first().click();
        else {
          await page.route("**/auth/check", (r) => r.fulfill({ status: 401, contentType: "application/json",
            body: '{"detail":"missing or invalid bearer token"}' }));
          await page.getByRole("alert").filter({ hasText: /rejected the API token/ }).waitFor();
        }
        assert.equal(await page.getByLabel("Text to count").inputValue(), "");
        await go(page, "#/jobs", /^Jobs$/);
        await page.goBack();
        await waitH1(page, /^New job$/);
        assert.equal(await page.getByLabel("Text to count").inputValue(), "");
        await page.context().close();
      }
    });
    await check("closed and unauthorized confirmation dialogs retain no job metadata", async () => {
      const page = await newPage(browser);
      await connect(page);
      await go(page, `#/jobs/${EXP.dead}`, new RegExp(`^Job ${EXP.dead}$`));
      await page.getByRole("button", { name: "Requeue job" }).click();
      await page.getByRole("button", { name: "Keep as dead" }).click();
      await page.waitForFunction(() => document.getElementById("confirm-text").textContent === "");
      await page.getByRole("button", { name: "Requeue job" }).click();
      await page.route(`**/jobs/${EXP.dead}*`, (r) => r.fulfill({ status: 401, contentType: "application/json",
        body: '{"detail":"missing or invalid bearer token"}' }));
      await page.waitForFunction(() => !document.getElementById("confirm-dialog").open);
      assert.equal(await page.locator("#confirm-text").textContent(), "");
      assert.equal(await page.locator("#confirm-title").textContent(), "Confirm");
      assert.equal(await markerInDom(page), false);
      await page.context().close();
    });
    await check("an action response received after Forget cannot restore job messages or data", async () => {
      const page = await newPage(browser);
      await connect(page);
      await go(page, `#/jobs/${EXP.dead}`, new RegExp(`^Job ${EXP.dead}$`));
      let release;
      const held = new Promise((resolve) => { release = resolve; });
      let requested;
      const started = new Promise((resolve) => { requested = resolve; });
      await page.route(`**/jobs/${EXP.dead}/requeue`, async (r) => {
        requested();
        await held;
        await r.fulfill({ status: 200, contentType: "application/json", body: "{}" });
      });
      await page.getByRole("button", { name: "Requeue job" }).click();
      await page.locator("#confirm-yes").click();
      await started;
      await page.getByRole("button", { name: "Forget token" }).first().click();
      release();
      await page.waitForTimeout(200);
      assert.doesNotMatch(await page.locator("#status").textContent(), /Job \d+ requeued/);
      assert.equal(await page.locator("#confirm-text").textContent(), "");
      assert.equal(await markerInDom(page), false);
      await page.context().close();
    });
    await check("Submit retries an ambiguous commit once with the same body and key", async () => {
      // Service workers are blocked here only: Playwright's page.route() does not see requests a
      // service worker handles, and this page's worker activates while the form is submitted.
      const page = await newPage(browser, { serviceWorkers: "block" });
      await connect(page);
      await go(page, "#/submit", /^New job$/);
      const auth = { headers: { Authorization: `Bearer ${TOKEN}` } };
      const wordCountIds = async () => {
        const r = await page.request.get(`${BASE}/jobs?kind=word_count&limit=200`, auth);
        assert.equal(r.status(), 200);
        return (await r.json()).jobs.map((j) => j.id);
      };
      const before = new Set(await wordCountIds());
      const attempts = [];
      let intercepted = 0;
      let committed;
      const firstCommitted = new Promise((resolve) => { committed = resolve; });
      await page.route("**/jobs", async (route) => {
        if (route.request().method() !== "POST") return route.continue();
        intercepted += 1;
        const response = await route.fetch();
        attempts.push({ key: route.request().headers()["idempotency-key"],
                        body: route.request().postData(), status: response.status(), job: await response.json() });
        if (attempts.length === 1) { committed(attempts[0]); return route.abort("connectionreset"); }
        await route.fulfill({ response });
      });
      await page.getByLabel("Text to count").fill("one two three");
      await page.locator("#submit-form").evaluate((form) => {
        form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
        form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
      });
      // The server committed the first request before the browser saw it fail. If the request
      // skipped the route, the page shows a result instead: say so rather than time out.
      const first = await Promise.race([firstCommitted, page.locator("#submit-result").filter({ hasText: /\S/ }).waitFor()
        .then(() => "the submit bypassed the route and showed a result", () => "no committed response arrived")]);
      assert.equal(typeof first, "object", `${first} (${intercepted} intercepted)`);
      assert.equal(first.status, 201);
      await page.locator("#wc-error").filter({ hasText: /Retry with the same idempotency key/ }).waitFor();
      assert.equal(attempts.length, 1, "a second submit was sent while the first was pending");
      assert.equal(intercepted, 1, "a second submit was sent while the first was pending");
      const retryRequest = page.waitForRequest((r) => r.method() === "POST" && new URL(r.url()).pathname === "/jobs");
      await page.getByRole("button", { name: "Submit job" }).click();
      const retry = await retryRequest;
      assert.equal(retry.headers()["idempotency-key"], first.key);
      assert.equal(retry.postData(), first.body);
      await page.locator("#submit-result").filter({ hasText: /3 words/ }).waitFor({ timeout: 30000 });
      assert.equal(attempts.length, 2);
      assert.equal(attempts[0].status, 201);
      assert.equal(attempts[1].status, 200);
      assert.equal(attempts[0].key, attempts[1].key);
      assert.equal(attempts[0].body, attempts[1].body);
      assert.equal(attempts[0].job.id, attempts[1].job.id);
      const persisted = (await wordCountIds()).filter((id) => !before.has(id));
      assert.deepEqual(persisted, [attempts[0].job.id], "the ambiguous submit and its retry persisted exactly one job");
      await page.getByLabel("Text to count").fill("four five");
      await page.getByRole("button", { name: "Submit job" }).click();
      await page.locator("#submit-result").filter({ hasText: /2 words/ }).waitFor({ timeout: 30000 });
      assert.equal(attempts.length, 3);
      assert.equal(attempts[2].status, 201);
      assert.notEqual(attempts[2].key, attempts[1].key);
      assert.notEqual(attempts[2].job.id, attempts[1].job.id);
      await page.context().close();
    });
  } catch (e) {
    results.push({ name: "harness", ok: false, error: String(e && e.stack ? e.stack : e).slice(0, 600) });
  } finally {
    await browser.close();
    const failed = results.filter((r) => !r.ok);
    const axeTotal = Object.values(axe).reduce((n, v) => n + v.length, 0);
    console.log(JSON.stringify({ total: results.length, passed: results.length - failed.length,
                                 failed: failed.length, axe_scans: Object.keys(axe).length,
                                 axe_total: axeTotal, results }));
    if (failed.length) process.exitCode = 1;
  }
})();
