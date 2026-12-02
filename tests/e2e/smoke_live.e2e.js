// Read-only smoke test for a deployed static site (handbook/AUDIT.md S9).
// Usage: BASE_URL=https://leaseq.vercel.app node tests/e2e/smoke_live.e2e.js
// It sends only GET requests and drives the in-browser simulator; it never
// enters an API origin, token, profile or interest form.
const assert = require('node:assert/strict');
const { chromium } = require('playwright');

const base = process.env.BASE_URL;
if (!base) { console.error('Set BASE_URL, for example BASE_URL=https://leaseq.vercel.app'); process.exit(2); }
const root = base.endsWith('/') ? base : base + '/';

const files = [
  ['', /^text\/html/], ['manifest.webmanifest', /^application\/manifest\+json/], ['sw.js', /javascript/],
  ['assets/app.js', /javascript/], ['assets/simulator.js', /javascript/], ['assets/app.css', /^text\/css/],
  ['pages/privacy.html', /^text\/html/], ['pages/cloud-sync.html', /^text\/html/],
];

(async () => {
  const results = [];
  const check = async (name, fn) => { try { await fn(); results.push({ name, ok: true }); } catch (e) { results.push({ name, ok: false, error: String(e.message || e).slice(0, 400) }); } };
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  try {
    for (const [file, type] of files) {
      await check(`GET /${file}`, async () => {
        const response = await page.request.get(root + file);
        assert.equal(response.status(), 200);
        assert.match(response.headers()['content-type'] || '', type);
        assert.equal(response.headers()['x-content-type-options'], 'nosniff');
      });
    }
    await check('landing renders', async () => {
      await page.goto(root, { waitUntil: 'networkidle' });
      await page.locator('#view .landing h1').waitFor({ timeout: 15000 });
    });
    await check('simulator runs the recovery sequence', async () => {
      await page.goto(root + '#/app?mode=simulator', { waitUntil: 'networkidle' });
      await page.getByRole('heading', { name: 'Browser Simulator', exact: true }).waitFor({ timeout: 15000 });
      assert.equal((await page.locator('#conn-status').innerText()).trim(), 'Simulator');
      await page.getByRole('button', { name: 'Run complete recovery sequence' }).click();
      await page.locator('#simulator-status').getByText(/done; attempt 2 of 3/).waitFor({ timeout: 15000 });
    });
    await check('settings loads', async () => {
      await page.goto(root + '#/settings', { waitUntil: 'networkidle' });
      assert.equal(await page.locator('#view h1').innerText(), 'Settings');
    });
    await check('no page errors', async () => assert.deepEqual(errors, []));
  } finally { await browser.close(); }
  const failed = results.filter((r) => !r.ok);
  console.log(JSON.stringify({ base: root, total: results.length, passed: results.length - failed.length, failed: failed.length, results: failed.length ? failed : undefined }));
  if (failed.length) process.exitCode = 1;
})().catch((error) => { console.error(error); process.exitCode = 1; });
