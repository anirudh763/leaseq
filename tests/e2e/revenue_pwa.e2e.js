const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { chromium } = require('playwright');

const root = path.resolve(__dirname, '../../docs');
const evidence = process.env.LEASEQ_EVIDENCE || path.resolve(__dirname, '../../artifacts/verification/post-restart/revenue-pwa');
const axeSource = fs.readFileSync(require.resolve('axe-core'), 'utf8');
const mime = { '.html':'text/html; charset=utf-8', '.js':'text/javascript; charset=utf-8', '.css':'text/css; charset=utf-8', '.webmanifest':'application/manifest+json', '.svg':'image/svg+xml', '.png':'image/png', '.woff2':'font/woff2', '.txt':'text/plain; charset=utf-8' };
let interestEndpoint = '';
let unavailablePort = 0;
let probePort = 0;
const rejectedLiveJobs = [];
const staticServer = http.createServer((req, res) => {
  const requestUrl = new URL(req.url, 'http://127.0.0.1');
  const pathname = decodeURIComponent(requestUrl.pathname);
  if(pathname==='/healthz'){res.writeHead(200,{'Content-Type':'application/json'}).end(JSON.stringify({ok:true,version:'fixture'}));return;}
  if(pathname==='/auth/check'){res.writeHead(200,{'Content-Type':'application/json'}).end(JSON.stringify({ok:true}));return;}
  if(pathname==='/jobs'&&req.method==='POST'){let raw='';req.on('data',chunk=>{raw+=chunk;if(raw.length>65536)req.destroy();});req.on('end',()=>{try{rejectedLiveJobs.push(JSON.parse(raw));}catch{}res.writeHead(503,{'Content-Type':'application/json'}).end(JSON.stringify({detail:'fixture intentionally unavailable'}));});return;}
  if(['/jobs','/workers'].includes(pathname)){res.writeHead(200,{'Content-Type':'application/json'}).end(JSON.stringify({ok:true,counts:{total:0,queued:0,leased:0,done:0,dead:0},items:[],workers:[]}));return;}
  const staticPath = pathname.startsWith('/leaseq/') ? pathname.slice('/leaseq'.length) : pathname;
  const file = path.resolve(root, `.${staticPath === '/' ? '/index.html' : staticPath}`);
  if (!file.startsWith(root + path.sep) && file !== path.join(root, 'index.html')) { res.writeHead(403).end(); return; }
  fs.readFile(file, (err, body) => { if (err) { res.writeHead(404).end(); return; }
    if(pathname==='/'&&requestUrl.searchParams.has('interest-test')) body=Buffer.from(body.toString().replace('<meta name="leaseq-waitlist-endpoint" content="">',`<meta name="leaseq-waitlist-endpoint" content="${interestEndpoint}">`));
    res.writeHead(200, { 'Content-Type': mime[path.extname(file)] || 'application/octet-stream', 'Cache-Control':'no-cache' }); res.end(body); });
});
const receiverBodies = [];
const receiver = http.createServer((req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Headers', 'content-type, accept');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  if (req.method === 'OPTIONS') { res.writeHead(204).end(); return; }
  let raw = ''; req.on('data', (chunk) => { raw += chunk; if (raw.length > 4096) req.destroy(); });
  req.on('end', () => { try { receiverBodies.push(JSON.parse(raw)); } catch {} res.writeHead(200, { 'Content-Type':'application/json' }).end(JSON.stringify({ accepted:true })); });
});
const probe = http.createServer((req,res)=>{res.setHeader('Access-Control-Allow-Origin','*');res.setHeader('Access-Control-Allow-Headers','authorization,content-type,accept');res.setHeader('Access-Control-Allow-Methods','GET,OPTIONS');if(req.method==='OPTIONS'){res.writeHead(204).end();return;}res.writeHead(401,{'Content-Type':'application/json'}).end('{"detail":"authentication required"}');});
const statusFixture=status=>http.createServer((req,res)=>{res.setHeader('Access-Control-Allow-Origin','*');res.setHeader('Access-Control-Allow-Headers','authorization,content-type,accept');res.setHeader('Access-Control-Allow-Methods','GET,OPTIONS');if(req.method==='OPTIONS'){res.writeHead(204).end();return;}res.writeHead(status,{'Content-Type':'application/json'}).end('{"detail":"fixture unavailable"}');});
const listen = (server) => new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server.address().port)));
const close = (server) => new Promise((resolve) => server.close(resolve));

async function checkLanding(page, width, theme) {
  const landing = page.locator('#view .landing');
  const header = landing.locator('header');
  const hero = landing.locator('.hero');
  const heading = hero.getByRole('heading', { level: 1 });
  const logo = header.getByRole('link', { name: 'LeaseQ', exact: true });
  const headerSimulator = header.getByRole('link', { name: 'Open simulator', exact: true });
  const simulator = hero.getByRole('link', { name: 'Open simulator', exact: true });
  await heading.waitFor();

  const links = ['Features', 'Use cases', 'How it works', 'Docs'].map((name) =>
    header.getByRole('link', { name: new RegExp('^' + name + '$', 'i') }));
  const sections = [];
  for (const link of links) {
    const href = await link.getAttribute('href');
    assert.match(href, /^#[a-z][a-z0-9-]*$/, 'section links use native fragments');
    sections.push(href);
    assert.equal(await page.locator(href).isVisible(), true, `landing has a visible ${href} destination`);
  }
  for (const link of [logo, ...links, headerSimulator, simulator]) {
    assert.equal(await link.evaluate(node => node.tagName), 'A', 'landing navigation uses native links');
    assert.equal(await link.isVisible(), true, 'landing navigation is visible at every supported width');
  }
  const readme = hero.locator('a[href$="#try-it"]');
  assert.equal(await readme.isVisible(), true, 'the hero links to the README quick start');
  assert.match(await readme.getAttribute('href'), /^https:\/\/github\.com\/[^/]+\/leaseq#try-it$/i);
  assert.equal(await headerSimulator.getAttribute('href'), await simulator.getAttribute('href'));
  const heroText = await hero.innerText();
  assert.match(heroText, /PostgreSQL/i);
  assert.match(heroText, /\bjobs?\b/i);
  assert.match(heroText, /recover/i);
  assert.match(heroText, /\bworkers?\b/i);
  assert.match(heroText, /crash|dies?|fail/i);
  assert.doesNotMatch(await page.locator('body').innerText(), /\b(?:log in|sign in|sign up|create account|save to profile|other apps|portfolio)\b/i);
  assert.equal(await page.locator('[href*=".github.io"], meta[content*=".github.io"]').count(), 0);
  assert.equal(await landing.locator('a[href*="#/login"], a[href*="#/signup"]').count(), 0);
  assert.equal(await page.locator('#mode-label, #banner').filter({ visible: true }).count(), 0,
    'landing hides connection status at startup');
  const offlineNotice = page.locator('#pwa-status-text').filter({ hasText: /^Offline\b/i });
  assert.equal(await offlineNotice.isVisible(), false, 'landing has no offline notice on an online startup');
  assert.equal(await heading.evaluate(node => node === document.activeElement), false,
    'initial paint does not focus the hero heading');

  const layout = await page.evaluate((ids) => {
    const range = document.createRange();
    const brokenNavigationWords = [];
    for (const link of document.querySelectorAll('#view .landing header nav a')) {
      const text = link.firstChild;
      for (const word of text.textContent.matchAll(/\S+/g)) {
        range.setStart(text, word.index);
        range.setEnd(text, word.index + word[0].length);
        if (range.getClientRects().length > 1) brokenNavigationWords.push(word[0]);
      }
    }
    return {
      width: document.documentElement.clientWidth,
      scrollWidth: document.documentElement.scrollWidth,
      height: document.documentElement.scrollHeight,
      brokenNavigationWords,
      sections: ids.map(id => {
        const section = document.querySelector(id);
        const heading = section.querySelector('h2');
        return {
          id,
          alignment: getComputedStyle(heading).textAlign,
          items: Math.max(section.querySelectorAll('h3').length, section.querySelectorAll('li').length),
        };
      }),
    };
  }, sections);
  assert.equal(layout.width, width);
  assert.equal(layout.scrollWidth, width, `landing reflows at ${width}px`);
  assert.deepEqual(layout.brokenNavigationWords, [], `navigation labels fit at ${width}px`);
  for (const section of layout.sections) {
    assert.match(section.alignment, /^(?:start|left)$/);
    assert.ok(section.items <= 4, `${section.id} is compact`);
  }
  if (width === 1440) assert.ok(layout.height < 1800, `desktop landing is ${layout.height}px high`);

  if (theme === 'light') {
    await page.keyboard.press('Tab');
    assert.equal(await page.getByRole('link', { name: 'Skip to content' })
      .evaluate(node => node === document.activeElement), true, 'skip link receives first keyboard focus');
    const focusIndicators = [];
    for (let stop = 0; stop < 12; stop++) {
      await page.keyboard.press('Tab');
      const focus = await page.evaluate(() => {
        const node = document.activeElement;
        const style = getComputedStyle(node);
        return {
          label: (node.textContent || '').trim(),
          outline: parseFloat(style.outlineWidth) > 0 && style.outlineStyle !== 'none' && style.outlineColor !== 'rgba(0, 0, 0, 0)',
          shadow: style.boxShadow !== 'none',
        };
      });
      focusIndicators.push(focus);
      if (focus.label.toLowerCase() === 'features') break;
    }
    const focused = focusIndicators.at(-1);
    assert.equal(focused.label.toLowerCase(), 'features', JSON.stringify(focusIndicators));
    assert.ok(focused.outline || focused.shadow, 'the focused section link has a visible focus treatment');
    for (const [index, section] of sections.entries()) {
      if (index === 0) await page.keyboard.press('Enter');
      else await links[index].click();
      await page.waitForURL(url => url.hash === section);
      await page.waitForFunction(id => {
        const heading = document.querySelector(`${id} h2`);
        const box = heading.getBoundingClientRect();
        const hit = document.elementFromPoint(box.x + Math.min(20, box.width / 2), box.y + box.height / 2);
        const scrolls = document.documentElement.scrollHeight > innerHeight;
        return (!scrolls || scrollY > 0) && heading.contains(hit);
      }, section, { timeout: 4000 });
      assert.equal(await heading.isVisible(), true, 'native fragment navigation stays on the landing');
      await page.goBack();
      await page.waitForURL(url => !url.hash || url.hash === '#/');
      assert.equal(await heading.isVisible(), true, 'Back returns from the section to the landing');
    }
  }
  if (width === 1440 && theme === 'light') await simulator.press('Enter');
  else if (width < 640) await headerSimulator.click();
  else await simulator.click();
  await page.waitForURL(url => {
    const [route, query] = url.hash.split('?');
    const params = new URLSearchParams(query);
    // The hero link runs the sequence once, then drops run=1 so a reload keeps the simulation.
    return route === '#/app' && params.get('mode') === 'simulator' && !params.has('run');
  });
  await page.getByRole('heading', { name: 'Browser Simulator', exact: true }).waitFor();
  await page.locator('#simulator-status').getByText(/done; attempt 2 of 3/).waitFor();
  await page.locator('#simulator-state').getByText('5 words, 2 lines', { exact: true }).waitFor();
  const history = page.locator('#simulator-events');
  assert.match(await history.textContent(), /lease expired/i);
  assert.match(await history.textContent(), /worker-b takes over expired work from worker-a/i);
  assert.match(await history.textContent(), /completion from worker-a.*rejected/i);
  return layout;
}

(async () => {
  fs.mkdirSync(evidence, { recursive:true });
  const staticPort = await listen(staticServer);
  const receiverPort = await listen(receiver);
  const unavailableServer=http.createServer();unavailablePort=await listen(unavailableServer);await close(unavailableServer);
  probePort=await listen(probe);
  const unavailableApi=statusFixture(503),unavailableApiPort=await listen(unavailableApi);
  interestEndpoint = `http://127.0.0.1:${receiverPort}/interest`;
  const browser = await chromium.launch({ headless:true, ...(process.env.CHROME_PATH ? { executablePath:process.env.CHROME_PATH } : {}) });
  const report = { viewports:[], axe:[], apiRequests:[], interest:{}, pwa:{} };
  const errors = [];
  try {
    const base = `http://127.0.0.1:${staticPort}/`;
    const context = await browser.newContext({ acceptDownloads:true, serviceWorkers:'allow' });
    await context.addInitScript(() => { try { const sw=navigator.serviceWorker, original=sw.register.bind(sw); sw.register=(...args)=>original(...args).catch(error=>{window.__leaseqSwRegisterError=String(error);throw error;}); } catch {} });
    context.on('page', (page) => page.on('pageerror', (e) => errors.push(String(e))));
    const page = await context.newPage();
    page.on('pageerror', (e) => errors.push(String(e)));
    let expectedLiveFailure = false;
    page.on('console', (m) => { if (m.type() === 'error' && !(expectedLiveFailure && /Failed to load resource: net::ERR_CONNECTION_REFUSED/.test(m.text()))) errors.push(`console: ${m.text()}`); });
    page.on('requestfailed', (req) => { if (!(expectedLiveFailure && req.url().startsWith(`http://127.0.0.1:${unavailablePort}/`))) errors.push(`requestfailed: ${req.method()} ${req.url()} ${req.failure()?.errorText||''}`); });
    page.on('request', (req) => { if (/\/(?:healthz|jobs)(?:\/|\?|$)/.test(new URL(req.url()).pathname + new URL(req.url()).search)) report.apiRequests.push(req.url()); });
    for (const [width,height] of (process.env.LEASEQ_QUICK?[[1440,900]]:[[1440,900],[390,844],[412,915],[375,812],[320,720],[768,1024]])) {
      for (const theme of (process.env.LEASEQ_QUICK?['light']:['light','dark'])) {
        await page.setViewportSize({ width,height });
        const response = await page.goto(base, { waitUntil: 'networkidle' });
        if (!response) await page.reload({ waitUntil: 'networkidle' });
        await page.evaluate((themeName) => { localStorage.setItem('leaseq:theme:v1',themeName);document.documentElement.setAttribute('data-theme',themeName); },theme);
        await page.locator('#view .landing h1').waitFor();
        const landingShot=path.join(evidence,`revenue-landing-${width}-${theme}.png`);await page.screenshot({path:landingShot});await page.screenshot({path:landingShot.replace('.png','-full.png'),fullPage:true});
        await page.evaluate(axeSource);
        const landingAxe = await page.evaluate(async () => { const r=await axe.run(); const full=x=>x.map(v=>({id:v.id,impact:v.impact,description:v.description,help:v.help,nodes:v.nodes.map(n=>({target:n.target,html:n.html,summary:n.failureSummary,any:n.any.map(c=>c.message),all:n.all.map(c=>c.message),none:n.none.map(c=>c.message)}))})); return {violations:full(r.violations),incomplete:full(r.incomplete)}; });
        report.axe.push({route:'landing',width,height,theme,...landingAxe});
        assert.deepEqual(landingAxe.violations, [], `landing axe at ${width}px ${theme}`);
        const landing = await checkLanding(page, width, theme);
        const simulatorShot=path.join(evidence,`revenue-simulator-${width}-${theme}.png`);await page.screenshot({path:simulatorShot});await page.screenshot({path:simulatorShot.replace('.png','-full.png'),fullPage:true});
        const simAxe = await page.evaluate(async () => { const r=await axe.run(); const full=x=>x.map(v=>({id:v.id,impact:v.impact,description:v.description,help:v.help,nodes:v.nodes.map(n=>({target:n.target,html:n.html,summary:n.failureSummary,any:n.any.map(c=>c.message),all:n.all.map(c=>c.message),none:n.none.map(c=>c.message)}))})); return {violations:full(r.violations),incomplete:full(r.incomplete)}; });
        report.axe.push({route:'simulator',width,height,theme,...simAxe});
        assert.equal(simAxe.violations.filter(v=>['critical','serious'].includes(v.impact)).length,0,JSON.stringify(simAxe.violations));
        await page.getByLabel('Sample word-count job text').fill('alpha beta\ngamma');
        await page.locator('#simulator-reset').click();
        await page.waitForFunction(() => document.querySelector('#simulator-status')?.textContent === 'No simulated job has been enqueued.');
        const historySummary = page.getByText('Session event history', { exact: true });
        await historySummary.focus();
        await page.keyboard.press('Enter');
        await page.keyboard.press('Tab');
        assert.equal(await page.locator('#simulator-events').evaluate(list => list === document.activeElement),
          false, 'empty session history adds no Tab stop');
        await historySummary.press('Enter');
        for(const action of ['enqueue','claim-a','heartbeat','crash','advance','claim-b','stale','complete']) await page.locator(`[data-sim-action="${action}"]`).click();
        await page.getByText(/attempt 2 of 3; virtual clock 5000 ms/).waitFor();
        await page.locator('#simulator-state').getByText('3 words, 2 lines',{exact:true}).waitFor();
        const advanceClock = page.getByRole('button', { name: 'Advance virtual time 5 seconds' });
        for (let step = 0; step < 10; step++) await advanceClock.click();
        await historySummary.focus();
        await page.keyboard.press('Enter');
        await page.keyboard.press('Tab');
        const history = page.getByRole('list', { name: 'Session event history' });
        assert.equal(await history.evaluate(list => list === document.activeElement && list.scrollHeight > list.clientHeight),
          true, 'keyboard focus enters the expanded session event history');
        await page.keyboard.press('PageDown');
        await page.waitForFunction(() => document.querySelector('#simulator-events').scrollTop > 0);
        const historyViolations = await page.evaluate(async () =>
          (await axe.run({ runOnly: ['scrollable-region-focusable'] })).violations);
        assert.deepEqual(historyViolations, [], 'scrollable event history is reachable by keyboard');
        const overflow = await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth);
        assert.equal(overflow,false,`horizontal overflow ${width}/${theme}`);
        await page.goto(base+'#/app/connection',{waitUntil:'networkidle'});
        await page.getByRole('heading',{name:'Settings'}).waitFor();
        const settingsShot=path.join(evidence,`revenue-settings-${width}-${theme}.png`);await page.screenshot({path:settingsShot});await page.screenshot({path:settingsShot.replace('.png','-full.png'),fullPage:true});
        const settingsAxe=await page.evaluate(async()=>{const r=await axe.run();const full=x=>x.map(v=>({id:v.id,impact:v.impact,description:v.description,help:v.help,nodes:v.nodes.map(n=>({target:n.target,html:n.html,summary:n.failureSummary,any:n.any.map(c=>c.message),all:n.all.map(c=>c.message),none:n.none.map(c=>c.message)}))}));return{violations:full(r.violations),incomplete:full(r.incomplete)};});
        report.axe.push({route:'settings',width,height,theme,...settingsAxe});
        assert.equal(settingsAxe.violations.filter(v=>['critical','serious'].includes(v.impact)).length,0,JSON.stringify(settingsAxe.violations));
        assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>document.documentElement.clientWidth),false,`Settings overflow ${width}/${theme}`);
        report.viewports.push({width,height,theme,landing,overflow:false, simulator:'one-click recovery + manual steps + fenced stale rejection',settingsOverflow:false});
      }
    }
    assert.deepEqual(report.apiRequests, [], 'Browser Simulator must make no queue API calls.');

    for (const hash of ['#/login', '#/signup']) {
      await page.goto(base + hash, { waitUntil: 'networkidle' });
      await page.waitForURL(url => !url.hash || url.hash === '#/');
      await page.locator('#view .landing h1').waitFor();
      assert.equal(await page.locator('#profile-form').count(), 0, `${hash} resolves to the landing without an auth form`);
    }
    report.legacyAuthLinks = 2;

    // Deliberate no-endpoint behavior: with no endpoint there is nothing to
    // express interest to, so the control is not offered and nothing is sent.
    await page.goto(base + '#/app/connection', {waitUntil:'networkidle'});
    assert.equal(await page.getByRole('button',{name:'Express interest'}).count(),0);
    assert.equal(receiverBodies.length,0);
    report.interest.unconfigured='control hidden without an endpoint; no network';

    // Owned local receiver: only a positive JSON receipt is reported as received.
    const interestContext=await browser.newContext();const interestPage=await interestContext.newPage();
    interestPage.on('pageerror',(e)=>errors.push(String(e)));
    interestPage.on('requestfailed',(r)=>errors.push(`requestfailed: ${r.method()} ${r.url()} ${r.failure()?.errorText||''}`));
    await interestPage.goto(base + '?interest-test#/app/connection',{waitUntil:'networkidle'});
    await interestPage.getByRole('button',{name:'Express interest'}).click();
    await interestPage.locator('#interest-email').fill('receiver@example.test');
    await interestPage.locator('#interest-size').selectOption({label:'2–5'});
    await interestPage.locator('#interest-use').fill('Verify explicit local receipt');
    await interestPage.locator('#interest-save-draft').click();
    await interestPage.getByText(/Draft saved on this browser only/).waitFor();
    assert.equal(receiverBodies.length,0);
    await interestPage.locator('#interest-submit').click();
    await interestPage.getByText(/configured endpoint confirmed receipt/).waitFor({timeout:10000}).catch(async()=>{throw new Error(JSON.stringify({destination:await interestPage.locator('#interest-destination').textContent(),status:await interestPage.locator('#interest-status').textContent(),receiverBodies}));});
    assert.equal(receiverBodies.length,1);
    assert.deepEqual(Object.keys(receiverBodies[0]).sort(),['email','teamSize','useCase']);
    report.interest.localReceiver='1 request; explicit accepted:true acknowledgment; fields bounded and expected';
    await interestContext.close();

    // Manifest and scope are served from the same static app root.
    const manifest = await (await page.request.get(base+'manifest.webmanifest')).json();
    assert.equal(manifest.scope,'./'); assert.equal(manifest.theme_color,'#183b2b');
    await page.waitForFunction(() => !!navigator.serviceWorker?.controller, { timeout:15000 }).catch(async()=>{const details=await page.evaluate(async()=>({secure:isSecureContext,supported:'serviceWorker'in navigator,controller:!!navigator.serviceWorker?.controller,registrations:await navigator.serviceWorker?.getRegistrations().then(rs=>rs.map(r=>({scope:r.scope,active:r.active?.state,installing:r.installing?.state,waiting:r.waiting?.state}))),registerError:window.__leaseqSwRegisterError,status:document.querySelector('#pwa-status-text')?.textContent}));throw new Error(JSON.stringify({serviceWorker:details,errors}));});
    const readiness=await page.evaluate(async()=>await window.LeaseQPlatform.checkOfflineReadiness());
    assert.equal(readiness.ready,true,JSON.stringify(readiness));
    await context.setOffline(true);
    await page.goto(base + '#/app?mode=simulator', { waitUntil: 'domcontentloaded' });
    // Start this offline check from the default text: reload now keeps the
    // tab's simulation (AUDIT S6), and earlier steps changed its text.
    await page.evaluate(()=>sessionStorage.removeItem('leaseq:simulator:v1'));
    await page.reload({waitUntil:'domcontentloaded'});
    await page.getByRole('heading',{name:'Browser Simulator'}).waitFor();
    await page.getByRole('button',{name:'Run complete recovery sequence'}).click();
    await page.locator('#simulator-state').getByText('5 words, 2 lines',{exact:true}).waitFor();
    report.pwa={manifest:true,workerControlled:true,allPinnedAssetsReady:true,offlineSimulator:'usable from cache'};
    await context.setOffline(false);
    const prefixContext=await browser.newContext({serviceWorkers:'allow'});
    const prefixPage=await prefixContext.newPage();
    await prefixPage.goto(base+'leaseq/#/app?mode=simulator',{waitUntil:'networkidle'});
    await prefixPage.waitForFunction(()=>!!navigator.serviceWorker.controller);
    assert.equal(await prefixPage.evaluate(async()=>new URL((await navigator.serviceWorker.ready).scope).pathname),'/leaseq/');
    assert.equal(await prefixPage.evaluate(()=>LeaseQPlatform.appRoot.pathname),'/leaseq/');
    const prefixManifest=await (await prefixPage.request.get(base+'leaseq/manifest.webmanifest')).json();
    assert.deepEqual([prefixManifest.id,prefixManifest.scope,prefixManifest.start_url],['./','./','./#/']);
    assert.equal((await prefixPage.evaluate(()=>LeaseQPlatform.checkOfflineReadiness())).ready,true);
    await prefixContext.setOffline(true);
    await prefixPage.reload({waitUntil:'domcontentloaded'});
    await prefixPage.getByRole('heading',{name:'Browser Simulator'}).waitFor();
    await prefixPage.getByRole('button',{name:'Run complete recovery sequence'}).click();
    await prefixPage.locator('#simulator-state').getByText('5 words, 2 lines',{exact:true}).waitFor();
    report.pwa.pagesPrefix='/leaseq/ registration, relative manifest, complete pins and real offline simulator';
    await prefixContext.close();


    // Exercise the iOS install guide and share fallbacks with a mobile Safari
    // user-agent fixture. This is browser automation, not native-device proof.
    const iosContext=await browser.newContext({serviceWorkers:'allow',userAgent:'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1',isMobile:true,hasTouch:true,viewport:{width:390,height:844}});
    await iosContext.addInitScript(()=>window.addEventListener('beforeinstallprompt',event=>event.stopImmediatePropagation(),{capture:true}));
    const iosPage=await iosContext.newPage();await iosPage.goto(base+'#/app/connection',{waitUntil:'networkidle'});
    await iosPage.locator('[data-pwa-ios-guide]').first().waitFor({state:'visible',timeout:10000}).catch(async()=>{throw new Error(JSON.stringify(await iosPage.evaluate(()=>({ua:navigator.userAgent,platform:navigator.platform,standalone:navigator.standalone,secure:isSecureContext,buttons:[...document.querySelectorAll('[data-pwa-ios-guide]')].map(button=>({hidden:button.hidden,disabled:button.disabled})),displayMode:matchMedia('(display-mode: standalone)').matches}))));});
    await iosPage.screenshot({path:path.join(evidence,'pwa-ios-install-fallback.png')});
    await iosPage.locator('[data-pwa-ios-guide]').first().click();await iosPage.locator('#install-guide').waitFor();assert.equal(await iosPage.locator('#install-guide').evaluate(el=>el.open),true);
    assert.match(await iosPage.locator('#install-guide').innerText(),/Choose Add to Home Screen/);await iosPage.locator('#install-guide-close').click();
    assert.equal(await iosPage.locator('#install-guide').evaluate(el=>el.open),false);assert.equal(await iosPage.evaluate(()=>document.activeElement===document.querySelector('[data-pwa-ios-guide]')),true);
    await iosPage.goto(base+'#/app/jobs/123?mode=live',{waitUntil:'networkidle'});await iosPage.locator('#share-job').waitFor();
    await iosPage.evaluate(()=>{Object.defineProperty(navigator,'share',{configurable:true,value:undefined});Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:async(value)=>{window.__leaseqCopiedShare=value;}}});});
    const shareResult=await iosPage.evaluate(()=>window.LeaseQPlatformShareJob('123'));assert.equal(shareResult.copied,true);assert.match(await iosPage.locator('#share-job-status').textContent(),/Job link copied/);assert.match(await iosPage.evaluate(()=>window.__leaseqCopiedShare),/#\/jobs\/123$/);
    report.pwa.installGuide='iOS Safari fallback dialog and focus return verified in UA fixture';report.pwa.share='clipboard fallback verified with local stub';
    await iosContext.close();

    // Feedback copy failure must leave a reviewable local draft and send no
    // issue or telemetry request.
    await context.setOffline(false);
    const dismissStatus = page.locator('#pwa-status-close');
    if (await dismissStatus.isVisible()) await dismissStatus.click();
    await page.goto(base+'#/app/connection',{waitUntil:'networkidle'});
    await page.getByRole('button',{name:'Send feedback'}).click();await page.locator('#feedback-dialog').waitFor();
    await page.locator('#feedback-description-input').fill('PWA copy fallback check');await page.locator('#feedback-steps-input').fill('Open the local feedback dialog.');
    await page.evaluate(()=>Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:async()=>{throw new Error('clipboard denied');}}}));
    await page.locator('#feedback-copy').click();await page.getByText(/Clipboard unavailable/).waitFor();assert.match(await page.locator('#feedback-draft').inputValue(),/PWA copy fallback check/);
    await page.locator('#feedback-dialog').getByRole('button',{name:'Close'}).click();report.feedback='clipboard failure leaves reviewable draft; no send action performed';

    // Explicit Live API setup remains live when unavailable; it is never swapped for a fake success.
    await page.goto(base+'#/app/connection',{waitUntil:'networkidle'});
    await page.locator('#api-origin-input').fill(`http://127.0.0.1:${unavailablePort}`);
    expectedLiveFailure=true;
    await page.getByRole('button',{name:'Use Live API origin'}).click();
    await page.getByText(/No Live API answered/).waitFor({timeout:10000}).catch(()=>{});
    await page.waitForTimeout(3000);
    const modeLabel=await page.locator('#mode-label').textContent();
    assert.match(modeLabel,/Live API · unavailable/);
    assert.equal(await page.locator('#simulator-run-recovery').count(),0);
    report.liveFailure={mode:modeLabel,simulatorSubstitution:false};

    // Startup with an explicitly configured but unreachable service selects the
    // clearly labelled browser model. This is distinct from a failed mutation.
    const unreachableContext=await browser.newContext({serviceWorkers:'allow'}),unreachablePage=await unreachableContext.newPage();
    await unreachableContext.addInitScript(origin=>localStorage.setItem('leaseq:api-origin:v1',origin),`http://127.0.0.1:${unavailablePort}`);
    const unreachableRequests=[];unreachablePage.on('request',request=>{if(new URL(request.url()).port===String(unavailablePort))unreachableRequests.push(request.url());});
    await unreachablePage.goto(base+'#/app',{waitUntil:'networkidle'});
    await unreachablePage.getByRole('heading',{name:'Browser Simulator'}).waitFor({timeout:15000}).catch(async()=>{throw new Error(JSON.stringify({url:unreachablePage.url(),mode:await unreachablePage.locator('#mode-label').textContent(),banner:await unreachablePage.locator('#banner').textContent(),view:(await unreachablePage.locator('#view').innerText()).slice(0,500),failures:unreachableRequests}));});
    const fallbackMode=await unreachablePage.locator('#mode-label').textContent();assert.match(fallbackMode,/Browser Simulator/);
    await unreachablePage.getByRole('button',{name:'Run complete recovery sequence'}).click();
    await unreachablePage.locator('#simulator-status').getByText(/done; attempt 2 of 3/).waitFor();
    assert.equal(unreachableRequests.filter(url=>new URL(url).pathname==='/jobs').length,0);
    report.unreachableStartup={mode:fallbackMode,healthProbe:true,simulatorWorks:true,noQueueCalls:unreachableRequests.filter(url=>/\/(?:jobs|healthz)(?:\?|$)/.test(new URL(url).pathname)).length===1};
    assert.equal(report.unreachableStartup.noQueueCalls,true);
    await unreachableContext.close();

    // An HTTP 401 during first-load probing remains a live authorization error.
    const unauthorizedContext=await browser.newContext({serviceWorkers:'allow'}),unauthorizedPage=await unauthorizedContext.newPage();
    await unauthorizedContext.addInitScript(origin=>localStorage.setItem('leaseq:api-origin:v1',origin),`http://127.0.0.1:${probePort}`);
    await unauthorizedPage.goto(base+'#/app',{waitUntil:'networkidle'});
    await unauthorizedPage.getByText(/requires authorization/).waitFor({timeout:15000});
    const unauthorizedMode=await unauthorizedPage.locator('#mode-label').textContent();assert.match(unauthorizedMode,/Live API · authorization required/);
    assert.equal(await unauthorizedPage.locator('#simulator-run-recovery').count(),0);
    report.unauthorizedStartup={mode:unauthorizedMode,simulatorSubstitution:false};
    await unauthorizedContext.close();

    // An explicit simulator deep link survives configured health failures and reload.
    for (const [name,origin] of [['none',null],['401',`http://127.0.0.1:${probePort}`],['503',`http://127.0.0.1:${unavailableApiPort}`],['network',`http://127.0.0.1:${unavailablePort}`]]) {
      const explicitContext=await browser.newContext({serviceWorkers:'allow'}),explicitPage=await explicitContext.newPage();
      if(origin) await explicitContext.addInitScript(value=>localStorage.setItem('leaseq:api-origin:v1',value),origin);
      const healthResponse=name==='503'?explicitPage.waitForResponse(response=>response.status()===503&&new URL(response.url()).pathname==='/healthz',{timeout:10000}):null;
      await explicitPage.goto(base+'#/app?mode=simulator',{waitUntil:'networkidle'});
      if(healthResponse) assert.equal((await healthResponse).status(),503,'configured health probe must receive HTTP 503, not fail at CORS');
      await explicitPage.getByRole('heading',{name:'Browser Simulator'}).waitFor({timeout:10000});
      assert.match(await explicitPage.locator('#mode-label').textContent(),/Browser Simulator/);
      await explicitPage.reload({waitUntil:'networkidle'});
      await explicitPage.getByRole('heading',{name:'Browser Simulator'}).waitFor({timeout:10000});
      assert.match(await explicitPage.locator('#mode-label').textContent(),/Browser Simulator/);
      await explicitContext.close();
      report.explicitSimulatorFailures??={};report.explicitSimulatorFailures[name]='simulator deep link and reload preserved';
    }

    // Hold the health response until after the user changes mode in flight.
    const lateContext=await browser.newContext({serviceWorkers:'allow'}),latePage=await lateContext.newPage();
    await lateContext.addInitScript(value=>localStorage.setItem('leaseq:api-origin:v1',value),`http://127.0.0.1:${unavailableApiPort}`);
    let releaseHealth;const healthGate=new Promise(resolve=>{releaseHealth=resolve;});
    const healthRequest=lateContext.waitForEvent('request',{predicate:request=>new URL(request.url()).port===String(unavailableApiPort)&&new URL(request.url()).pathname==='/healthz',timeout:10000});
    await lateContext.route(`http://127.0.0.1:${unavailableApiPort}/healthz`,async route=>{await healthGate;await route.fulfill({status:503,headers:{'Access-Control-Allow-Origin':'*','Content-Type':'application/json'},body:'{"detail":"fixture unavailable"}'});});
    try {
      await latePage.goto(base+'#/app?mode=live',{waitUntil:'domcontentloaded'});
      await healthRequest;
      await latePage.evaluate(() => { location.hash = '#/connection'; });
      await latePage.locator('#mode-toggle').click();
      await latePage.getByRole('heading',{name:'Browser Simulator'}).waitFor();
      const lateResponse=latePage.waitForResponse(response=>response.status()===503&&new URL(response.url()).pathname==='/healthz',{timeout:10000});
      releaseHealth();
      const response=await lateResponse;assert.equal(response.status(),503);await response.finished();
      await latePage.waitForFunction(()=>!window.LeaseQGetUpdateState().inFlight,null,{timeout:10000});
      assert.match(await latePage.locator('#mode-label').textContent(),/Browser Simulator/);
      report.lateHealthResponse='held HTTP 503 released after simulator selection; request completed';
    } finally { releaseHealth(); await lateContext.close(); }

    // An accepted token followed by a failed POST is never rewritten as a
    // synthetic local completion or replayed into the browser model.
    const mutationContext=await browser.newContext({serviceWorkers:'allow'}),mutationPage=await mutationContext.newPage();
    await mutationPage.goto(base+'#/app/connection',{waitUntil:'networkidle'});
    await mutationPage.locator('#api-origin-input').fill(base.slice(0,-1));
    await mutationPage.getByRole('button',{name:'Use Live API origin'}).click();
    await mutationPage.waitForFunction(()=>document.querySelector('#mode-label')?.textContent.includes('connected endpoint')&&document.querySelector('#conn-status')?.textContent.includes('Reading without token'));
    await mutationPage.locator('#token-input').fill('leaseq-fixture-token-0001');
    await mutationPage.getByRole('button',{name:'Use token'}).click();
    await mutationPage.waitForFunction(()=>document.querySelector('#conn-status')?.textContent.includes('Connected with token'),{timeout:10000}).catch(async()=>{throw new Error(JSON.stringify({conn:await mutationPage.locator('#conn-status').textContent(),tokenError:await mutationPage.locator('#token-error').textContent(),tokenLength:await mutationPage.locator('#token-input').inputValue().then(v=>v.length),mode:await mutationPage.locator('#mode-label').textContent(),origin:await mutationPage.locator('#api-origin-input').inputValue()}));});
    await mutationPage.goto(base+'#/app/submit?mode=live',{waitUntil:'networkidle'});
    await mutationPage.getByLabel('Text to count').fill('this write will be refused');
    await mutationPage.getByRole('button',{name:'Submit job'}).click();
    await mutationPage.getByText(/API refused the job \(HTTP 503\)/).waitFor({timeout:10000}).catch(async()=>{throw new Error(JSON.stringify({mode:await mutationPage.locator('#mode-label').textContent(),status:await mutationPage.locator('#wc-error').textContent().catch(()=>''),tokenStatus:await mutationPage.locator('#conn-status').textContent(),submitDisabled:await mutationPage.locator('#submit-job').isDisabled().catch(()=>true),submitted:rejectedLiveJobs.length,view:(await mutationPage.locator('#view').innerText()).slice(0,500)}));});
    assert.equal(await mutationPage.locator('#simulator-run-recovery').count(),0);
    assert.equal(rejectedLiveJobs.length,1);
    report.failedMutation={httpStatus:503,mode:'Live API',simulatorSuccess:false,requests:rejectedLiveJobs.length};
    await mutationContext.close();

    assert.deepEqual(errors,[]);
    report.errors=errors;
    fs.writeFileSync(path.join(evidence,'revenue-pwa-results.json'),JSON.stringify(report,null,2)+'\n');
    console.log(JSON.stringify({viewports:report.viewports.length,axe:report.axe.length,interest:report.interest,pwa:report.pwa,liveFailure:report.liveFailure,explicitSimulatorFailures:report.explicitSimulatorFailures,lateHealthResponse:report.lateHealthResponse,errors}));
    await context.close();
  } finally { await browser.close(); await close(probe); await close(unavailableApi); await close(receiver); await close(staticServer); }
})().catch((error) => { console.error(error); process.exitCode=1; });
