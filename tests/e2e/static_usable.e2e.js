// Static-site usability checks for the public build in docs/ (handbook/AUDIT.md
// F1-F11, F18-F20 and the edge-case table). Serves docs/ on 127.0.0.1:$PORT.
// Run after `python scripts/build_static_site.py`.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { chromium } = require('playwright');

const root = path.resolve(__dirname, '../../docs');
const PORT = Number(process.env.PORT || 4471);
const mime = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.webmanifest': 'application/manifest+json', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.txt': 'text/plain; charset=utf-8', '.md': 'text/markdown; charset=utf-8', '.sql': 'text/plain; charset=utf-8', '.json': 'application/json' };
const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1');
  // A configured-origin fixture: healthy API without the isolated demo.
  if (url.pathname === '/healthz') { res.writeHead(200, { 'Content-Type': 'application/json' }).end('{"ok":true,"version":"fixture"}'); return; }
  if (['/jobs', '/workers', '/stats'].includes(url.pathname)) { res.writeHead(401, { 'Content-Type': 'application/json' }).end('{"detail":"authentication required"}'); return; }
  const file = path.resolve(root, '.' + (url.pathname === '/' ? '/index.html' : decodeURIComponent(url.pathname)));
  if (!file.startsWith(root + path.sep)) { res.writeHead(403).end(); return; }
  fs.readFile(file, (err, body) => {
    if (err) { res.writeHead(404).end(); return; }
    // Same headers as vercel.json.
    res.writeHead(200, { 'Content-Type': mime[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'strict-origin-when-cross-origin', 'Content-Security-Policy': "frame-ancestors 'none'" }).end(body);
  });
});

const results = [];
async function check(name, fn) {
  try { await fn(); results.push({ name, ok: true }); }
  catch (error) { results.push({ name, ok: false, error: String(error.message || error).slice(0, 600) }); }
}

(async () => {
  await new Promise((resolve) => server.listen(PORT, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${PORT}/`;
  const axeSource = fs.readFileSync(require.resolve('axe-core'), 'utf8');
  const browser = await chromium.launch({ headless: true });
  const errors = [];
  // apiFixture: this context talks to the fixture API, whose 401/404/503 answers the browser logs as resource errors.
  const fresh = async (options = {}, apiFixture = false) => {
    const context = await browser.newContext({ serviceWorkers: 'block', viewport: { width: 1440, height: 900 }, ...options });
    const page = await context.newPage();
    page.on('pageerror', (e) => errors.push(String(e)));
    page.on('console', (m) => { if (m.type() === 'error' && !(apiFixture && /^Failed to load resource: the server responded with a status of (?:401|404|503)/.test(m.text()))) errors.push(`console: ${m.text()}`); });
    return { context, page };
  };
  const open = async (page, hash) => { await page.goto(base + hash, { waitUntil: 'networkidle' }); await page.waitForTimeout(150); };
  const SIM = '#/app?mode=simulator';
  try {
    const { context, page } = await fresh();

    await check('F1: status reads Simulator, never "API unreachable", without an API', async () => {
      for (const hash of [SIM, '#/settings', '#/app/connection']) {
        await open(page, hash);
        assert.equal((await page.locator('#conn-status').innerText()).trim(), 'Simulator', hash);
        assert.doesNotMatch(await page.locator('body').innerText(), /API unreachable/, hash);
      }
    });

    await check('F2: every same-origin link on Settings resolves', async () => {
      for (const hash of ['#/settings', '#/app/connection', '#/settings?profile=open']) {
        await open(page, hash);
        await page.evaluate(() => document.querySelectorAll('details').forEach((d) => { d.open = true; }));
        const hrefs = await page.$$eval('a[href]', (links) => links.map((a) => a.href));
        for (const href of hrefs) {
          const url = new URL(href);
          if (url.origin !== new URL(base).origin || url.hash) continue;
          const status = (await page.request.get(href)).status();
          assert.equal(status, 200, `${hash} links to ${href} (${status})`);
        }
      }
    });

    await check('F2: profile links stay on the static page', async () => {
      await open(page, '#/settings');
      for (const name of ['Open local profile', 'Create local profile']) {
        assert.match(await page.getByRole('link', { name }).getAttribute('href'), /^#\/settings\?profile=(?:open|create)$/);
      }
    });

    await check('F3/F19: navigation shows only screens that work without an API', async () => {
      await open(page, SIM);
      const nav = await page.locator('#rail [data-nav] a').filter({ visible: true }).allInnerTexts();
      assert.deepEqual(nav.map((t) => t.trim()), ['Simulator', 'Settings']);
      assert.equal(await page.locator('#rail .wordmark a').getAttribute('href'), '#/');
      assert.equal(await page.locator('#crumbs a').first().getAttribute('href'), '#/');
      assert.equal(await page.locator('.workbench-tabs').count(), 0, 'no tab strip that re-renders the same screen');
    });

    await check('F3: live-only routes open the simulator with a matching title', async () => {
      for (const hash of ['#/overview', '#/workbench', '#/reports', '#/system', '#/jobs', '#/jobs/1', '#/submit', '#/operations', '#/dead-letter', '#/app', '#/app/jobs/5', '#/app/operations']) {
        await open(page, hash);
        assert.equal(new URL(page.url()).hash, SIM, hash);
        assert.equal(await page.locator('#view h1').innerText(), 'Browser Simulator', hash);
        assert.equal(await page.title(), 'Browser Simulator – LeaseQ', hash);
      }
    });

    await check('F3: Back returns to the previous screen after a redirect', async () => {
      await open(page, '#/settings');
      await page.goto(base + '#/reports'); await page.waitForURL((u) => u.hash === SIM);
      await page.goBack(); await page.waitForURL((u) => u.hash === '#/settings');
      assert.equal(await page.locator('#view h1').innerText(), 'Settings');
    });

    await check('F18: no "Express interest" without a configured endpoint', async () => {
      await open(page, '#/settings');
      assert.equal(await page.getByRole('button', { name: 'Express interest' }).count(), 0);
    });

    await check('F7: one synthetic label and no fixture numbers', async () => {
      await open(page, SIM);
      const text = await page.locator('#view').innerText();
      for (const banned of [/SYNTHETIC DEMO/i, /LOCAL SIMULATION/i, /Illustrative data only/i, /Optional quick start/i, /Sample Job 1042/i, /Alert delivery preview/i]) assert.doesNotMatch(text, banned);
      assert.equal(await page.getByRole('heading', { name: 'Browser Simulator', exact: true }).count(), 1);
    });

    await check('F10: the live region holds only the mode label', async () => {
      assert.equal(await page.locator('.mode-indicator').getAttribute('aria-live'), null);
      assert.equal(await page.locator('#mode-label').getAttribute('aria-live'), 'polite');
    });

    await check('F5: only valid steps are enabled, and each step reports what it did', async () => {
      await open(page, SIM);
      await page.locator('#simulator-reset').click();
      const enabled = async () => (await page.$$eval('[data-sim-action]', (b) => b.filter((x) => !x.disabled).map((x) => x.dataset.simAction))).sort();
      assert.deepEqual(await enabled(), ['advance', 'batch', 'enqueue']);
      await page.locator('[data-sim-action="enqueue"]').click();
      assert.match(await page.locator('#simulator-last').innerText(), /Job 1 enqueued/);
      assert.deepEqual(await enabled(), ['advance', 'batch', 'claim-a', 'claim-b', 'enqueue']);
      await page.locator('[data-sim-action="claim-a"]').click();
      await page.locator('[data-sim-action="crash"]').click();
      assert.match(await page.locator('#simulator-last').innerText(), /worker-a stopped/);
    });

    await check('F20: empty text is refused with a message', async () => {
      await open(page, SIM);
      await page.locator('#simulator-reset').click();
      await page.getByLabel('Sample word-count job text').fill('   ');
      await page.locator('[data-sim-action="enqueue"]').click();
      assert.match(await page.locator('#simulator-error').innerText(), /Enter text/);
      assert.equal(await page.locator('#simulator-jobs tbody tr').count(), 0);
    });

    await check('S14: job table and dead-letter list with replay', async () => {
      await open(page, SIM);
      await page.locator('#simulator-reset').click();
      await page.getByLabel('Sample word-count job text').fill('one two');
      await page.locator('[data-sim-action="enqueue"]').click();
      for (let i = 0; i < 3; i++) {
        await page.locator('[data-sim-action="claim-a"]').click();
        await page.locator('[data-sim-action="fail"]').click();
        for (let s = 0; s < 6; s++) if (i < 2) await page.locator('[data-sim-action="advance"]').click();
      }
      const table = page.getByRole('table', { name: 'Jobs' });
      const headers = (await table.locator('thead th').allInnerTexts()).map((t) => t.trim());
      assert.deepEqual(headers, ['Job', 'State', 'Attempts', 'Owner', 'Lease expires', 'Last error']);
      const row = (await table.locator('tbody tr').first().locator('td, th').allInnerTexts()).map((t) => t.trim());
      assert.deepEqual(row, ['1', 'dead', '3 of 3', '—', '—', 'simulated handler failure']);
      const dead = page.getByRole('list', { name: 'Dead letter' });
      assert.equal(await dead.locator('li').count(), 1);
      await dead.getByRole('button', { name: 'Replay job 1' }).click();
      assert.equal(await dead.locator('li').count(), 0);
      assert.match(await page.locator('#simulator-dead-empty').innerText(), /No dead jobs/);
      assert.equal((await table.locator('tbody tr').first().locator('td').nth(0).innerText()).trim(), 'queued');
    });

    await check('F6: reload keeps a running simulation', async () => {
      await open(page, SIM);
      await page.locator('#simulator-reset').click();
      await page.locator('[data-sim-action="enqueue"]').click();
      await page.locator('[data-sim-action="claim-a"]').click();
      await page.reload({ waitUntil: 'networkidle' });
      const row = (await page.locator('#simulator-jobs tbody tr').first().locator('td, th').allInnerTexts()).map((t) => t.trim());
      assert.deepEqual(row.slice(0, 4), ['1', 'leased', '1 of 3', 'worker-a']);
      await page.locator('[data-sim-action="complete"]').click();
      assert.match(await page.locator('#simulator-last').innerText(), /completed|done/i);
    });

    await check('F6: homepage link, then a second job leased to worker-b, survives reload and Back/Forward', async () => {
      const c = await fresh();
      const rows = () => c.page.$$eval('#simulator-jobs tbody tr', (trs) => trs.map((tr) => [...tr.cells].map((td) => td.textContent.trim())));
      await open(c.page, '');
      await c.page.locator('.hero').getByRole('link', { name: 'Open simulator', exact: true }).click();
      await c.page.locator('#simulator-status').getByText(/done; attempt 2 of 3/).waitFor({ timeout: 5000 });
      assert.equal(new URL(c.page.url()).hash, SIM, 'run=1 is dropped after it runs');
      await c.page.locator('[data-sim-action="enqueue"]').click();
      await c.page.locator('[data-sim-action="claim-b"]').click();
      const before = await rows();
      assert.deepEqual(before.map((r) => r.slice(0, 4)), [['2', 'leased', '1 of 3', 'worker-b'], ['1', 'done', '2 of 3', '—']]);
      await c.page.reload({ waitUntil: 'networkidle' });
      assert.deepEqual(await rows(), before, 'reload keeps both rows');
      await c.page.getByRole('link', { name: 'Settings', exact: true }).first().click();
      await c.page.waitForURL((u) => u.hash === '#/settings');
      await c.page.goBack(); await c.page.waitForURL((u) => u.hash === SIM);
      assert.deepEqual(await rows(), before, 'Back keeps both rows');
      await c.page.goForward(); await c.page.waitForURL((u) => u.hash === '#/settings');
      await c.page.goto(base + SIM, { waitUntil: 'networkidle' });
      assert.deepEqual(await rows(), before, 'a direct link keeps both rows');
      await c.context.close();
    });

    await check('focus after Enter on Claim, Fail and Replay stays on a visible control, and Tab moves on', async () => {
      const c = await fresh();
      await open(c.page, SIM);
      const where = () => c.page.evaluate(() => { const a = document.activeElement; const r = a.getBoundingClientRect(); return { tag: a.tagName, id: a.id, action: a.dataset.simAction || a.dataset.simReplay || '', disabled: !!a.disabled, visible: r.width > 0 && r.height > 0 }; });
      const press = async (selector, label) => {
        await c.page.locator(selector).focus(); await c.page.keyboard.press('Enter');
        const after = await where();
        assert.equal(after.tag, 'BUTTON', `${label}: ${JSON.stringify(after)}`);
        assert.equal(after.disabled, false, label); assert.equal(after.visible, true, label);
        await c.page.keyboard.press('Tab');
        const next = await where();
        assert.notEqual(next.tag, 'BODY', `${label}: Tab from ${JSON.stringify(after)}`); assert.equal(next.visible, true, `${label}: Tab target visible`);
        return after;
      };
      await c.page.locator('[data-sim-action="enqueue"]').click();
      for (let i = 0; i < 3; i++) {
        const afterClaim = await press('[data-sim-action="claim-a"]', 'Claim');
        assert.ok(afterClaim.action, 'Claim leaves focus on a simulator step');
        await press('[data-sim-action="fail"]', 'Fail');
        if (i < 2) for (let s = 0; s < 6; s++) await c.page.locator('[data-sim-action="advance"]').click();
      }
      await press('[data-sim-replay="1"]', 'Replay');
      await c.context.close();
    });

    await check('mode=live without an API shows one honest state', async () => {
      await open(page, '#/app?mode=live');
      assert.equal((await page.locator('#conn-status').innerText()).trim(), 'No API');
      await page.getByRole('heading', { name: 'No API on this site' }).waitFor({ timeout: 5000 });
      assert.doesNotMatch(await page.locator('body').innerText(), /API unreachable|tries again|Trying again|retries every/);
      assert.equal(await page.locator('.workbench-tabs').count(), 0);
    });

    await check('mode=live without an API renders no live shell (jobs and overview)', async () => {
      await open(page, '#/app?mode=live');
      assert.equal(await page.locator('#refresh-jobs').count(), 0, 'no dead Refresh button');
      assert.doesNotMatch(await page.locator('#view').innerText(), /Jobs appear here when the API answers again/);
      await open(page, '#/overview?mode=live');
      assert.equal(new URL(page.url()).hash, '#/overview?mode=live');
      await page.getByRole('heading', { name: 'No API on this site' }).waitFor({ timeout: 5000 });
      assert.equal(await page.getByRole('link', { name: 'Open isolated PostgreSQL demo' }).count(), 0);
    });

    await check('a corrected origin updates pill, API address and nav in place, matching a reload', async () => {
      const c = await fresh({}, true);
      const api = 'http://127.0.0.1:4603';
      await c.context.route(api + '/**', (route) => {
        const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*', 'Access-Control-Allow-Methods': 'GET,POST,OPTIONS', 'Content-Type': 'application/json' };
        if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
        const ok = ['/healthz', '/livez', '/readyz'].includes(new URL(route.request().url()).pathname);
        return route.fulfill({ status: ok ? 200 : 401, headers: cors, body: ok ? '{"ok":true,"version":"stub"}' : '{"detail":"authentication required"}' });
      });
      await open(c.page, '#/settings');
      const state = async () => ({
        pill: (await c.page.locator('#conn-status').innerText()).trim(),
        address: (await c.page.locator('dt', { hasText: 'API address' }).locator('xpath=following-sibling::dd[1]').innerText()).trim(),
        nav: (await c.page.locator('#rail [data-nav] a').filter({ visible: true }).allInnerTexts()).map((t) => t.trim()),
      });
      await c.page.locator('#api-origin-input').fill(api);
      await c.page.getByRole('button', { name: 'Use Live API origin' }).click();
      await c.page.waitForFunction(() => localStorage.getItem('leaseq:api-origin:v1'), null, { timeout: 10000 });
      await c.page.waitForFunction(() => !/Checking/.test(document.querySelector('#conn-status').textContent), null, { timeout: 10000 });
      const inPlace = await state();
      assert.equal(inPlace.address, api);
      assert.deepEqual(inPlace.nav, ['Overview', 'Workbench', 'Reports', 'Settings']);
      assert.ok(!['No API', 'Simulator', 'API unreachable'].includes(inPlace.pill), JSON.stringify(inPlace));
      await c.page.reload({ waitUntil: 'networkidle' });
      await c.page.waitForFunction(() => !/Checking/.test(document.querySelector('#conn-status').textContent), null, { timeout: 10000 });
      assert.deepEqual(await state(), inPlace, 'no reload needed');
      await c.context.close();
    });

    for (const how of ['resubmitting the same origin', 'Refresh health']) {
      await check(`an origin that was unhealthy recovers by ${how}, without a reload`, async () => {
        const c = await fresh({}, true);
        const api = 'http://127.0.0.1:4604';
        let healthy = false;
        await c.context.route(api + '/**', (route) => {
          const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*', 'Access-Control-Allow-Methods': 'GET,POST,OPTIONS', 'Content-Type': 'application/json' };
          if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
          const health = ['/healthz', '/livez', '/readyz'].includes(new URL(route.request().url()).pathname);
          if (!healthy) return route.fulfill({ status: 503, headers: cors, body: '{"detail":"fixture unavailable"}' });
          return route.fulfill({ status: health ? 200 : 401, headers: cors, body: health ? '{"ok":true,"status":"ok","version":"stub"}' : '{"detail":"authentication required"}' });
        });
        const pill = () => c.page.locator('#conn-status').innerText().then((t) => t.trim());
        await open(c.page, '#/settings');
        await c.page.locator('#api-origin-input').fill(api);
        await c.page.getByRole('button', { name: 'Use Live API origin' }).click();
        await c.page.waitForFunction(() => document.querySelector('#conn-status').textContent.includes('API unreachable'), null, { timeout: 10000 });
        healthy = true;
        if (how === 'Refresh health') { await c.page.getByRole('button', { name: 'Refresh health' }).focus(); await c.page.keyboard.press('Enter'); }
        else { await c.page.locator('#api-origin-input').fill(api); await c.page.getByRole('button', { name: 'Use Live API origin' }).click(); }
        await c.page.waitForFunction(() => !/API unreachable|Checking/.test(document.querySelector('#conn-status').textContent), null, { timeout: 10000 });
        if (how === 'Refresh health') {
          await c.page.locator('#system-health').getByText(/HTTP 200/).first().waitFor({ timeout: 10000 });
          assert.equal(await c.page.evaluate(() => document.activeElement?.textContent?.trim()), 'Refresh health', 'keyboard focus stays on Refresh health after the recheck');
        }
        assert.equal(await pill(), 'Not connected');
        const text = await c.page.locator('#view').innerText();
        assert.doesNotMatch(text, /does not answer/, 'status text agrees with the health checks');
        await c.page.locator('#system-health').getByText(/HTTP 200/).first().waitFor({ timeout: 10000 });
        assert.deepEqual((await c.page.locator('#rail [data-nav] a').filter({ visible: true }).allInnerTexts()).map((t) => t.trim()), ['Overview', 'Workbench', 'Reports', 'Settings']);
        await c.context.close();
      });
    }

    await check('an origin that was unhealthy at reload recovers by Refresh health, without another reload', async () => {
      const c = await fresh({}, true);
      const api = 'http://127.0.0.1:4608';
      let healthy = false;
      await c.context.route(api + '/**', (route) => {
        const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*', 'Access-Control-Allow-Methods': 'GET,POST,OPTIONS', 'Content-Type': 'application/json' };
        if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
        const health = ['/healthz', '/livez', '/readyz'].includes(new URL(route.request().url()).pathname);
        if (!healthy) return route.fulfill({ status: 503, headers: cors, body: '{"detail":"fixture unavailable"}' });
        return route.fulfill({ status: health ? 200 : 401, headers: cors, body: health ? '{"ok":true,"status":"ok","version":"stub"}' : '{"detail":"authentication required"}' });
      });
      await open(c.page, '#/settings');
      await c.page.locator('#api-origin-input').fill(api);
      await c.page.getByRole('button', { name: 'Use Live API origin' }).click();
      await c.page.waitForFunction(() => document.querySelector('#conn-status').textContent.includes('API unreachable'), null, { timeout: 10000 });
      await c.page.reload({ waitUntil: 'networkidle' });
      await c.page.waitForFunction(() => !/Checking/.test(document.querySelector('#conn-status').textContent), null, { timeout: 10000 });
      healthy = true;
      await c.page.getByRole('button', { name: 'Refresh health' }).focus();
      await c.page.keyboard.press('Enter');
      await c.page.waitForFunction(() => !/API unreachable|Checking|Simulator/.test(document.querySelector('#conn-status').textContent), null, { timeout: 10000 });
      await c.page.locator('#system-health').getByText(/HTTP 200/).first().waitFor({ timeout: 10000 });
      assert.equal((await c.page.locator('#conn-status').innerText()).trim(), 'Not connected');
      assert.equal(await c.page.evaluate(() => document.activeElement?.textContent?.trim()), 'Refresh health', 'keyboard focus stays on Refresh health after the recheck');
      await c.context.close();
    });

    await check('a manual Simulator choice survives a reload and the status pill says Simulator', async () => {
      const c = await fresh({}, true);
      const api = 'http://127.0.0.1:4609';
      await c.context.route(api + '/**', (route) => {
        const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*', 'Access-Control-Allow-Methods': 'GET,POST,OPTIONS', 'Content-Type': 'application/json' };
        if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
        const health = ['/healthz', '/livez', '/readyz'].includes(new URL(route.request().url()).pathname);
        return route.fulfill({ status: health ? 200 : 401, headers: cors, body: health ? '{"ok":true,"status":"ok","version":"stub"}' : '{"detail":"authentication required"}' });
      });
      await open(c.page, '#/settings');
      await c.page.locator('#api-origin-input').fill(api);
      await c.page.getByRole('button', { name: 'Use Live API origin' }).click();
      await c.page.waitForFunction(() => !/Checking/.test(document.querySelector('#conn-status').textContent), null, { timeout: 10000 });
      await c.page.getByRole('button', { name: 'Switch to Browser Simulator' }).click();
      await c.page.waitForURL((u) => u.hash === SIM);
      await c.page.reload({ waitUntil: 'networkidle' });
      // The successful health probe has settled once its version is shown.
      await c.page.waitForFunction(() => document.querySelector('#version').textContent.includes('stub'), null, { timeout: 10000 });
      await c.page.waitForTimeout(300);
      assert.match(await c.page.locator('#mode-label').innerText(), /Browser Simulator/);
      assert.equal((await c.page.locator('#conn-status').innerText()).trim(), 'Simulator', 'the pill names the active mode, not a check that never runs');
      await c.context.close();
    });

    await check('a 401 during a slow Refresh health still clears a Submit draft being typed', async () => {
      const c = await fresh({}, true);
      const api = 'http://127.0.0.1:4607';
      let slow = false, reject = false;
      await c.context.route(api + '/**', async (route) => {
        const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*', 'Access-Control-Allow-Methods': 'GET,POST,OPTIONS', 'Content-Type': 'application/json' };
        if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
        const p = new URL(route.request().url()).pathname;
        if (['/healthz', '/livez', '/readyz'].includes(p)) {
          if (slow && p === '/healthz') await new Promise((r) => setTimeout(r, 3500));
          return route.fulfill({ status: 200, headers: cors, body: '{"ok":true,"status":"ok","version":"stub"}' });
        }
        if (reject) return route.fulfill({ status: 401, headers: cors, body: '{"detail":"authentication required"}' });
        if (p === '/auth/check') return route.fulfill({ status: 200, headers: cors, body: '{"ok":true}' });
        if (p === '/jobs') return route.fulfill({ status: 200, headers: cors, body: '{"jobs":[],"items":[],"next_cursor":null}' });
        return route.fulfill({ status: 200, headers: cors, body: '{}' });
      });
      await open(c.page, '#/settings');
      await c.page.locator('#api-origin-input').fill(api);
      await c.page.getByRole('button', { name: 'Use Live API origin' }).click();
      await c.page.locator('#system-health').getByText(/HTTP 200/).first().waitFor({ timeout: 10000 });
      await c.page.locator('#token-input').fill('fixture-token-0123456789');
      await c.page.locator('#token-input').press('Enter');
      await c.page.waitForFunction(() => !document.querySelector('#token-input'), null, { timeout: 10000 }).catch(() => {});
      slow = true;
      await c.page.getByRole('button', { name: 'Refresh health' }).click();
      await c.page.evaluate(() => { location.hash = '#/submit'; });
      const draft = c.page.locator('#wc-text');
      await draft.waitFor({ timeout: 5000 });
      await draft.fill('PRIVATE_SUBMIT_DRAFT');
      reject = true;
      // Enter in the job key submits while /healthz is still pending; POST /jobs answers 401.
      await c.page.locator('#job-key').fill('PRIVATE_JOB_KEY');
      await c.page.locator('#job-key').press('Enter');
      await c.page.waitForFunction(() => /rejected the API token/.test(document.body.innerText), null, { timeout: 15000 });
      await c.page.waitForFunction(() => !/Checking/.test(document.querySelector('#conn-status').textContent), null, { timeout: 15000 });
      await c.page.waitForTimeout(500);
      const left = await c.page.evaluate(() => [...document.querySelectorAll('#view input, #view textarea')].map((n) => n.value).filter((v) => /PRIVATE_(SUBMIT_DRAFT|JOB_KEY)/.test(v)));
      assert.deepEqual(left, [], 'a 401 clears the private draft even while a recheck is running');
      await c.context.close();
    });

    await check('a slow Refresh health does not pull focus back from a field the user moved to', async () => {
      const c = await fresh({}, true);
      const api = 'http://127.0.0.1:4606';
      let slow = false;
      await c.context.route(api + '/**', async (route) => {
        const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*', 'Access-Control-Allow-Methods': 'GET,POST,OPTIONS', 'Content-Type': 'application/json' };
        if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
        const health = ['/healthz', '/livez', '/readyz'].includes(new URL(route.request().url()).pathname);
        if (slow) await new Promise((r) => setTimeout(r, 2500));
        return route.fulfill({ status: health ? 200 : 401, headers: cors, body: health ? '{"ok":true,"status":"ok","version":"stub"}' : '{"detail":"authentication required"}' });
      });
      await open(c.page, '#/settings');
      await c.page.locator('#api-origin-input').fill(api);
      await c.page.getByRole('button', { name: 'Use Live API origin' }).click();
      await c.page.locator('#system-health').getByText(/HTTP 200/).first().waitFor({ timeout: 10000 });
      slow = true;
      await c.page.getByRole('button', { name: 'Refresh health' }).focus();
      await c.page.keyboard.press('Enter');
      await c.page.locator('#api-origin-input').focus();
      await c.page.evaluate(() => document.querySelector('#api-origin-input').setSelectionRange(7, 7));
      await c.page.keyboard.type('x');
      await c.page.waitForFunction(() => !/Checking/.test(document.querySelector('#conn-status').textContent), null, { timeout: 15000 });
      await c.page.locator('#system-health').getByText(/HTTP 200/).first().waitFor({ timeout: 15000 });
      await c.page.waitForTimeout(300);
      assert.equal(await c.page.evaluate(() => document.activeElement?.id), 'api-origin-input', 'focus stays where the user moved it');
      const typed = await c.page.locator('#api-origin-input').inputValue();
      assert.ok(typed.length === api.length + 1 && typed.includes('x'), `the recheck kept what the user typed: ${typed}`);
      assert.deepEqual(await c.page.evaluate(() => { const i = document.querySelector('#api-origin-input'); return [i.value.indexOf('x'), i.selectionStart, i.selectionEnd]; }), [7, 8, 8], 'the recheck kept the caret where the user was typing');
      await c.context.close();
    });

    await check('clearing the origin also clears its banner', async () => {
      const c = await fresh({}, true);
      const api = 'http://127.0.0.1:4605';
      await c.context.route(api + '/**', (route) => {
        const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*', 'Content-Type': 'application/json' };
        const health = ['/healthz', '/livez', '/readyz'].includes(new URL(route.request().url()).pathname);
        return route.fulfill({ status: health ? 200 : 401, headers: cors, body: health ? '{"ok":true}' : '{"detail":"authentication required"}' });
      });
      await open(c.page, '#/settings');
      await c.page.locator('#api-origin-input').fill(api);
      await c.page.getByRole('button', { name: 'Use Live API origin' }).click();
      await c.page.locator('#banner').waitFor({ state: 'visible', timeout: 10000 });
      await c.page.locator('#api-origin-input').fill('');
      await c.page.getByRole('button', { name: 'Use Live API origin' }).click();
      await c.page.waitForFunction(() => !localStorage.getItem('leaseq:api-origin:v1'));
      assert.equal(await c.page.locator('#banner').isVisible(), false);
      await c.context.close();
    });

    await check('job detail with no API has no auto-refresh text or Pause button', async () => {
      await open(page, '#/app/jobs/123?mode=live');
      await page.locator('#share-job').waitFor();
      assert.doesNotMatch(await page.locator('#view').innerText(), /refresh automatically/);
      assert.equal(await page.locator('#detail-pause').count(), 0);
    });

    await check('Settings does not describe the static host as an API', async () => {
      await open(page, '#/settings');
      const text = await page.locator('#view').innerText();
      assert.doesNotMatch(text, /The API does not answer/);
      assert.doesNotMatch(text, new RegExp(`curl[^\n]*127\\.0\\.0\\.1:${PORT}`));
    });

    await check('API origin: plain messages for empty, abc and wrong scheme, then recovery when corrected', async () => {
      const c = await fresh({}, true);
      await open(c.page, '#/settings');
      const submit = async (value) => { await c.page.locator('#api-origin-input').fill(value); await c.page.getByRole('button', { name: 'Use Live API origin' }).click(); return c.page.locator('#api-origin-error').innerText(); };
      assert.match(await submit(''), /Enter an API origin/);
      const abc = await submit('abc'); assert.match(abc, /full origin/); assert.doesNotMatch(abc, /construct/);
      assert.match(await submit('ftp://example.test'), /HTTPS/);
      assert.match(await submit('http://example.test'), /HTTPS/);
      assert.equal(await c.page.evaluate(() => localStorage.getItem('leaseq:api-origin:v1')), null, 'invalid origins are not stored');
      await submit(base.slice(0, -1));
      await c.page.waitForFunction(() => document.querySelector('#api-origin-error').textContent === '' && localStorage.getItem('leaseq:api-origin:v1'), null, { timeout: 10000 });
      assert.equal(await c.page.locator('#api-origin-error').innerText(), '', 'a valid origin leaves no error');
      await open(c.page, '#/app?mode=live');
      await c.page.waitForFunction(() => /Live API/.test(document.querySelector('#mode-label')?.textContent || ''), null, { timeout: 10000 });
      assert.notEqual((await c.page.locator('#conn-status').innerText()).trim(), 'No API');
      assert.equal(await c.page.getByRole('heading', { name: 'No API on this site' }).count(), 0);
      await c.context.close();
    });

    await check('not found leads home', async () => {
      await open(page, '#/nope');
      assert.equal(await page.getByRole('link', { name: 'Go to Home' }).getAttribute('href'), '#/');
    });

    await check('F9: landing title is LeaseQ', async () => {
      await open(page, '');
      assert.equal(await page.title(), 'LeaseQ');
    });

    await check('edge: invalid job ids, unknown hashes and old auth links', async () => {
      await open(page, '#/nope'); assert.equal(await page.locator('#view h1').innerText(), 'Not found');
      await open(page, '#jobs'); assert.equal(await page.locator('#view h1').innerText(), 'Not found');
      await open(page, '#/login'); await page.waitForURL((u) => !u.hash || u.hash === '#/'); await page.locator('#view .landing h1').waitFor();
      await open(page, '#/app?mode=bogus'); assert.equal(await page.locator('#view h1').innerText(), 'Browser Simulator');
    });

    await check('edge: huge text is capped and batch input is validated', async () => {
      await open(page, SIM);
      await page.getByLabel('Sample word-count job text').fill('x'.repeat(12000));
      assert.equal((await page.getByLabel('Sample word-count job text').inputValue()).length, 10000);
      const batch = page.locator('#simulator-batch-size');
      await batch.click({ clickCount: 3 }); await page.keyboard.type('abc');
      await page.locator('[data-sim-action="batch"]').click();
      assert.match(await page.locator('#simulator-error').innerText(), /1 to 10/);
      await batch.fill('999'); await page.locator('[data-sim-action="batch"]').click();
      assert.match(await page.locator('#simulator-error').innerText(), /1 to 10/);
    });

    await check('edge: reload and Back/Forward keep the route', async () => {
      await open(page, SIM); await page.reload({ waitUntil: 'networkidle' });
      assert.equal(await page.locator('#view h1').innerText(), 'Browser Simulator');
      await open(page, '#/settings'); await page.goBack(); await page.waitForURL((u) => u.hash === SIM);
      await page.goForward(); await page.waitForURL((u) => u.hash === '#/settings');
      assert.equal(await page.locator('#view h1').innerText(), 'Settings');
    });

    await check('edge: keyboard reaches Run from the page heading', async () => {
      await open(page, SIM);
      await page.locator('#view h1').focus();
      let found = false;
      for (let i = 0; i < 40 && !found; i++) { await page.keyboard.press('Tab'); found = await page.evaluate(() => document.activeElement.id === 'simulator-run-recovery'); }
      assert.ok(found, 'Run is reachable by Tab');
      await page.keyboard.press('Enter');
      await page.locator('#simulator-status').getByText(/done; attempt 2 of 3/).waitFor({ timeout: 5000 });
    });

    await check('S3b: the Overview call to action follows demo capability', async () => {
      const c = await fresh();
      await c.context.addInitScript((origin) => localStorage.setItem('leaseq:api-origin:v1', origin), base.slice(0, -1));
      await open(c.page, '#/overview');
      await c.page.locator('#overview-status').getByText(/unavailable on this instance/).waitFor({ timeout: 5000 });
      assert.equal(await c.page.getByRole('link', { name: 'Open isolated PostgreSQL demo' }).count(), 0);
      assert.equal(await c.page.getByRole('link', { name: 'Open browser simulator' }).getAttribute('href'), SIM);
      await c.context.close();
    });

    await check('S8: cloud-sync page follows the dark theme', async () => {
      const c = await fresh();
      await c.context.addInitScript(() => localStorage.setItem('leaseq:theme:v1', 'dark'));
      await open(c.page, 'pages/cloud-sync.html');
      assert.equal(await c.page.evaluate(() => document.documentElement.dataset.theme), 'dark');
      assert.notEqual(await c.page.evaluate(() => getComputedStyle(document.body).backgroundColor), 'rgba(0, 0, 0, 0)');
      await c.context.close();
    });

    for (const theme of ['light', 'dark']) for (const width of [320, 1440]) {
      await check(`axe, overflow and motion: ${theme} ${width}px`, async () => {
        const c = await fresh({ viewport: { width, height: 800 }, reducedMotion: 'reduce' });
        await c.context.addInitScript((t) => localStorage.setItem('leaseq:theme:v1', t), theme);
        for (const hash of [SIM, '#/settings']) {
          await open(c.page, hash);
          await c.page.evaluate(axeSource);
          const violations = await c.page.evaluate(async () => (await axe.run()).violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`));
          assert.deepEqual(violations, [], `${hash} ${theme} ${width}`);
          assert.equal(await c.page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth), true, `${hash} overflow at ${width}`);
        }
        await c.context.close();
      });
    }
    await context.close();
  } finally {
    await browser.close();
    server.close();
  }
  const failed = results.filter((r) => !r.ok);
  if (errors.length) failed.push({ name: 'no page errors', ok: false, error: errors.join('\n').slice(0, 600) });
  console.log(JSON.stringify({ total: results.length, passed: results.length - results.filter((r) => !r.ok).length, failed: failed.length, results: failed.length ? failed : undefined }));
  if (failed.length) process.exitCode = 1;
})().catch((error) => { console.error(error); process.exitCode = 1; server.close(); });
