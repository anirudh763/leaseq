# Live product audit (2026-12-02)

This audit covers the public site at <https://leaseq.vercel.app/>. It records evidence only; no product code changed. The live `assets/app.js` has the same SHA-256 as `docs/assets/app.js` on `main` at `a1ae649` (`1ab897bb…`), so every source line cited below is the code that is serving. `AD-n` refers to the invariants in [ARCHITECTURE.md](ARCHITECTURE.md#invariants).

## Method

The audit used Playwright 1.63.0 and axe-core 4.14.0 from the repo's existing `frontend/node_modules`, with headless Chromium. Nothing was installed and nothing was served locally. It ran in four passes:

1. **Load pass.** 24 URLs × {390, 1440} px × {light, dark}, for 96 page loads. Each load recorded console errors, HTTP status ≥ 400, failed requests, horizontal overflow, visible controls with their names and targets, `<h1>` and title, and the effective `data-theme`.
2. **axe pass.** WCAG 2.0/2.1/2.2 A and AA rules on 9 URLs × {320, 390, 1440} px × {light, dark}, for 54 runs.
3. **Link and header crawl.** Every rendered `href` and `src` on 13 screens, with all `<details>` opened: 28 unique URLs. A further 17 paths were requested raw to read status, MIME type and security headers.
4. **Behaviour pass.** This covered:
   - keyboard-only travel: Tab order, focus ring, skip link, Enter on the hero call to action, and the dialog opened and closed with Escape;
   - the full simulator flow;
   - empty, huge and malformed input;
   - malformed and old hashes;
   - reload and Back/Forward in the middle of a flow;
   - offline reload after the service worker installed;
   - `prefers-reduced-motion`.

"Dark" means the app's own opt-in theme (`localStorage['leaseq:theme:v1']='dark'`). Light is the default whatever the OS prefers.

**Not exercised:** the local profile (an email and password kept in the browser with PBKDF2), encrypted backup and restore, and Supabase sync. Their pages were loaded and axe-scanned, but no profile was created and no sync was attempted.

**What passed:**
- axe reported 0 violations in all 54 runs.
- Loads produced no console errors and no failed product assets.
- No page scrolled horizontally at 320, 390 or 1440 px. On Settings at 390 px, the wide `code` and `table` sit inside `overflow-x: auto` containers that scroll, so nothing is clipped.
- The skip link moves focus to `main#main`.
- The focus ring is a visible 2 px solid outline on every tab stop.
- Route changes move focus to the `<h1>`.
- The feedback dialog takes focus and returns it to its trigger on Escape.
- Offline reload works once the service worker is active, including the simulator.
- With reduced motion, 0 elements animate.
- MIME types are correct for HTML, JS, CSS, the manifest, PNG and TTF.
- `nosniff`, `Referrer-Policy`, HSTS and `frame-ancestors 'none'` are present on every response.

## Findings

| ID | Sev | Finding | Evidence | AD |
|---|---|---|---|---|
| F1 | High | The status pill reads **"API unreachable"** on every app screen of the public site. That site has no API by design, so this is a false error state. | It appeared in 68 of 68 hash-route loads (17 `#/…` routes × 2 widths × 2 themes). The source is `leaseq/dashboard/assets/app.js:295` (`offline: "API unreachable"`). | AD-8 |
| F2 | High | Settings links to four same-origin server paths, and all four return **404**. | The crawl found `/docs` and `/openapi.json` → `404 text/plain` on both `#/settings` and `#/app/connection`. The profile links `/settings?profile=open` and `/settings?profile=create` return 404 only from `#/settings`, because `#/app/connection` builds hash links instead (`app.js:891`). The sources are `app.js:1939-1940` and `app.js:891-894`. The build fixes only the `index.html` copy of the OpenAPI link (`scripts/build_static_site.py:60-63`). | AD-8 |
| F3 | High | **Navigation goes nowhere.** The tabs Jobs, Leases, New job and Dead letter, plus the routes `#/submit`, `#/operations`, `#/dead-letter`, `#/jobs/1` and `#/app/*`, all render the same simulator. Only the document title changes, for example to "Failed Job Replay and Triage" or "Job 1". | On every one of these routes the `<h1>` is "Sample queue" and the controls are identical. The title text comes from `app.js:538-539`. | AD-8, AD-9 |
| F4 | High | **Dead calls to action on Overview, Workbench and Reports.** Overview says "Isolated PostgreSQL demo unavailable on this instance", and directly below it offers **"Open isolated PostgreSQL demo"**. That leads to Workbench, which also says it is unavailable. Reports defaults to an unavailable evidence source. Its select, labelled "Job", is empty, and two download buttons have nothing to download. The call to action is dead on a local API without the demo too, so the fix is to check whether the demo is actually available, not to check the static flag. | Seen in the rendered text and controls of `#/overview`, `#/workbench` and `#/reports`. The call to action is at `app.js:661`. | AD-8 |
| F5 | Medium | **All 11 simulator actions are enabled on an empty simulator.** "Fail current attempt" and "Simulate worker crash" give no visible status message. They only add an entry to the collapsed session history. | On a fresh `#/app?mode=simulator`, every action button was `disabled=false`. Clicking Crash, then Fail, moved "Session events" from 0 to 1 to 2 with no live-region text. Heartbeat and Replay do explain themselves. | AD-9 |
| F6 | Medium | **Reload resets the simulation, whether it is running or finished.** This is a missing feature, not a broken restore. The finished-run key written at `app.js:499-500` is read back only for importing into a profile (`app.js:897`, `:915`), not to restore the simulator. | In progress: `0/1/0/0` with token `lease-1` became `0/0/0/0` with `none`. Finished: `0/0/1/0` became `0/0/0/0`. | AD-9 |
| F7 | Medium | **Stacked synthetic labels and narration** go against the owner copy rule in `AGENTS.md`. One screen shows all of these: "SYNTHETIC DEMO", "Isolated demo", "Illustrative data only…", "LOCAL SIMULATION — NO POSTGRESQL WORKER", "Browser Simulator · local session only", a 40-word hint paragraph and an "Optional quick start" checklist. | Seen in the text of `#/app?mode=simulator`. The sources are `app.js:778`, `:780`, `:862` and `:872-873`. | AD-9 |
| F8 | Medium | `pages/cloud-sync.html` ignores the theme. It sets no `data-theme` and has a transparent body, so it stays light after the person picks dark. Every other page follows the theme. | axe-pass metadata at 320, 390 and 1440 px in dark showed `dt=null, bg=rgba(0,0,0,0)`. `privacy.html` showed `dt=dark, bg=rgb(23,33,27)`. | AD-7 |
| F9 | Low | The landing page title is **"LeaseQ – LeaseQ"**. | `document.title` on `/` at both widths and in both themes. The cause is `TITLES.landing` (`app.js:533`) combined with the suffix at `app.js:557`. | — |
| F10 | Low | A live region reads as run-on text to a screen reader: "Browser Simulator · local session onlyConfigure Live API". The label and the button text have no separator between them. | The text of `[aria-live]` after a run. | AD-9 |
| F11 | Low | Duplicate and inconsistent links. The app header has two "LeaseQ" brand links with different targets (`#/overview` and `#/jobs`). The landing page has two "Open simulator" links to the same target, which costs two Tab stops. The Workbench tab uses `/#/workbench` while every other link uses `#/…`. | The control lists and keyboard trace of the load pass. | — |
| F12 | Low | Default-path probes return 404. `/favicon.ico` and `/robots.txt` are missing. The page links an SVG icon at `/dashboard/assets/…` in the source, which the build rewrites to `./`. | The header crawl showed `404` for both. Some crawlers and older browsers request these paths anyway. | AD-12 |
| F13 | Low | The static host sends only `frame-ancestors` as CSP, with no `script-src` or `default-src`, and the pages carry no CSP `<meta>`. The local API sends a full policy (`default-src 'none'`, hashed `script-src`, `base-uri 'none'`). | Every Vercel response carries `content-security-policy: frame-ancestors 'none'` (`vercel.json`). The local policy is `DASHBOARD_CSP` (`leaseq/security.py:191-193`). | AD-12 |
| F14 | Info | The same `docs/` is live on two hosts: Vercel (Production) and GitHub Pages (`main:/docs`, legacy build). Both serve the same `assets/app.js` today, but they can drift if one fails to deploy. | `gh api …/deployments` shows `Production`, `Preview` and `github-pages` at `a1ae649`. `https://anirudh763.github.io/leaseq/` returned 200, and its `assets/app.js` SHA-256 matches Vercel's (`1ab897bb…`). | AD-12 |
| F15 | Info | Documentation drift: `handbook/DECISIONS.md` still says "Keep token persistence opt-in (sessionStorage)". The code keeps the token in memory only and deletes the legacy key. The previous ARCHITECTURE.md also cited `clock_timestamp()` for leases; the spine corrects this to `now()`. | `app.js:17-18` and `app.js:279`; `leaseq/queue.py:27-28`. | AD-10, AD-1 |
| F16 | Low | This was found in a code review for the spine, not on the live site. `/local-demo` is exempt from the bearer token for every method (`leaseq/security.py:102`). Mutations, including a reset that runs `DROP SCHEMA` on the dedicated demo database (`leaseq/local_demo.py:113`), are guarded only by request headers and a rate limit: a loopback `Host`, a matching `Origin`, and not `Sec-Fetch-Site: cross-site` (`leaseq/local_demo.py:170-185`). A non-browser client can set those headers if the API is reachable. The route is enabled only when `LEASEQ_DEMO_DATABASE_URL` is set. | Code review only. | AD-5 |
| F17 | Low | This was found in a code review for the spine. The scheduler inserts jobs directly with the reserved key prefix `_leaseq_schedule/`, and only the HTTP layer rejects that prefix. If any other in-process caller of `queue.enqueue` used a matching key, `ON CONFLICT DO NOTHING` would drop the scheduled run without a trace. | `leaseq/scheduling.py:75-80`, `leaseq/api.py:255`. | AD-3 |
| F18 | Medium | **"Express interest" opens a form that cannot submit anywhere.** The dialog states "Destination: not configured; no remote enrollment is available", yet it still offers "Submit interest" and "Save draft". | Seen on `#/settings` at 390 px: clicking the button opened the dialog with that text. The source is `leaseq/dashboard/assets/interest.js:7-21`. | AD-8 |
| F19 | Medium | **The "Leases" tab opens a screen titled "Workers".** | The `TITLES` map gives `operations: "Workers"` (`app.js:533`), and the tab labelled Leases links to `#/operations`. | AD-8 |
| F20 | Medium | **Empty text is enqueued silently.** With the job text cleared, "Enqueue sample job" creates a job (`1/0/0/0`) and gives no message. | Behaviour pass and edge-case table. | AD-6, AD-9 |
| F21 | Info | Three hand-kept files in `docs/` are served publicly, alongside the generated UI and the Supabase SQL: `hosting.md`, `cloudflared.example.yml` and `bench/`. None of them is in the build list (`scripts/build_static_site.py:47`). | `200 text/markdown` for `/hosting.md` and `/bench/README.md`, `200 text/yaml` for `/cloudflared.example.yml`, `200 application/json` for `/bench/direct-claim.json`, and `200 application/x-sql` for `/supabase-leaseq-workspaces.sql`. | AD-7, AD-12 |

Probes of `/leases`, `/dead-letter`, `/settings`, `/dashboard/`, `/docs` and `/openapi.json` by direct path return the Vercel 404 page. That is expected on static hosting. It counts as a finding (F2) only because the product itself links to some of these paths.

## Deployment today

| Surface | How | Source of truth |
|---|---|---|
| <https://leaseq.vercel.app/> | Vercel Git integration on `main`. No build: it serves `docs/` as is. | `vercel.json:6`. The headers come from `vercel.json`. |
| <https://anirudh763.github.io/leaseq/> | GitHub Pages, legacy build, from `main:/docs`. | Repository Pages settings. |
| API, worker and PostgreSQL | Local only: Docker Compose, bound to `127.0.0.1`. | `docker-compose.yml:50`. |
| Render | Manual template for paid resources, with auto-deploy off. Not deployed. | `render.yaml:1`, `:9`. |
| Recovery console | Local sandbox gateway only. | `leaseq/sandbox.py:316`. |

This matches AD-7, AD-11 and AD-12. CI regenerates `docs/` and fails on any diff (`.github/workflows/ci.yml:170-171`). However, nothing checks the live URL after a deploy. Refresh on a hash route works because every app route is a `#/` fragment. A refresh on any non-hash path returns a 404.

## User council

The BMAD party-mode scripts (`_bmad/`) are not installed in this repo, so the council was run by hand. Four personas each walked the real live app through the Playwright passes above. They are simulated users reading recorded evidence, **not a human study**.

- **Phone visitor (390 px, first visit).** "The hero is clear and one tap opens the simulator. Then I'm told the API is unreachable, and there are four labels saying 'demo'. I'm not sure what I broke. The tabs all show the same screen, so I stopped exploring."
- **Daily expert.** "Every queue tool I use (Sidekiq, Bull Board) lists the jobs by state. Here I only see the current job, and the Dead letter tab opens the same screen. I go straight to the simulator. Eleven buttons are all live on an empty queue, and two of them silently do nothing. I reloaded in the middle of a run and lost it. The landing has two 'Open simulator' links, and the header has two 'LeaseQ' links that go to different places."
- **Keyboard and screen-reader user.** "The skip link, focus ring, focus on the heading and Escape on the dialog all work. It takes 8 Tabs to reach Run. The live region reads 'local session onlyConfigure Live API' as one word. The tab titles announce 'Failed Job Replay and Triage', but the page is the simulator."
- **Maintainer and reviewer.** "Four Settings links 404, and the build already patches one of them. That means static mode is handled by string-replace instead of the `STATIC_API_DISABLED` flag. Two hosts serve the same folder, and nothing smoke-tests either one after deploy. DECISIONS.md contradicts the code about the token."

### How users can use this conveniently (ranked)

1. **C1.** Show one honest state on the public site: "Simulator" (or "No API configured"), never "API unreachable". (F1)
2. **C2.** Make every visible tab and link go somewhere different, or hide it. (F3, F2, F4, F18)
3. **C3.** Show one synthetic label instead of five, and move method notes into a disclosure. (F7, F10)
4. **C4.** Enable only the simulator actions that are valid right now, and make each one say what it did. (F5)
5. **C5.** Keep the simulation, running or finished, across reload. (F6)
6. **C6.** Cut duplicate tab stops and give the brand link one target. (F11, F9)
7. **C7.** Make every page follow the chosen theme. (F8)
8. **C9.** See every simulated job, with its state, attempts, owner, lease expiry and last error, plus a dead-letter list with replay, the way Sidekiq, Bull Board, Temporal and SQS consoles list items by state. Today the simulator shows only one current job. (F3)
9. **C10.** Tell me when my input is empty or invalid. (F20)
10. **C8.** Give maintainers a live smoke check after each deploy, and one host or a stated reason for two. (F12, F13, F14)

## Edge cases the fix phase must test

| Case | What the live app does now |
|---|---|
| Empty simulator text, then enqueue | It accepts the input and enqueues a job (`1/0/0/0`) with no message. |
| Huge text (12,000 characters typed) | `maxlength=10000` truncates the input to 10,000 with no message. Enqueue still works. |
| Batch size 999 | It refuses, with "Choose a batch size from 1 to 10." Counts are unchanged. |
| Batch size "abc" (typed from the keyboard) | The number field stays empty. Enqueue batch then shows "Choose a batch size from 1 to 10." |
| `#/jobs/abc`, `#/jobs/0`, `#/jobs/99999999999999999999999` | Each shows "Invalid job ID", titled "Invalid job ID – LeaseQ". |
| `#/app?mode=bogus` | It falls back to the simulator ("Jobs – LeaseQ"). |
| `#jobs` (no slash), `#/landing` | "Not found", with a link to `#/jobs`. |
| Old hashes `#/login`, `#/signup` | They show the landing page silently. |
| `#/app/jobs/5` | The title says "Job 5", but the simulator renders (F3). |
| Refresh on a `#/…` route | The route is kept, because hash routing needs no server. |
| Direct paths `/leases`, `/settings` | Vercel 404 page. |
| Reload in the middle of a flow, or after it finishes | The simulator state is lost in both cases (F6). |
| Back and Forward between simulator and Settings | Both work. URL and `<h1>` match each time. |
| Offline after first visit | The landing and the simulator both reload from the service worker. |
| 320 px | No horizontal scroll and 0 axe violations, on all 9 axe URLs in both themes. |
| Dark mode | Applied on all pages except `cloud-sync.html` (F8). |
| Reduced motion | 0 animated elements. |
| Keyboard only | Tested at 1440 px in light: the skip link, Tab order, Enter on the hero, Enter on Run, and the feedback dialog with Escape. At 390 px, the Tab order and the solid focus ring on the first 9 stops are the same. It takes 8 Tabs from the hero to Run, and focus lands on the `<h1>`. The other simulator actions were clicked with the mouse, not the keyboard. |

## Fix plan

The plan was shaped with the brainstorming method, run without a live owner, so its choices are recorded as the author's calls. The supervisor's review revised the ranking.

**Approaches considered:**

- **A (chosen).** Gate live-only tabs on the existing `STATIC_API_DISABLED` flag inside `leaseq/dashboard/assets/app.js`, then regenerate `docs/`. This is one source with no fork (AD-7). Gate the two controls that are dead locally too on **capability**, not the flag: the Overview demo call to action (`app.js:661`) appears only when the demo is available, and "Express interest" appears only when `leaseq-waitlist-endpoint` (`index.html:24`) is set.
- **B.** Build a separate simulator-only static entry. This would fork the UI, which AD-7 rules out.
- **C.** Keep the routes and add explanatory notices. This adds prose, which the owner copy rule rules out, and the dead controls would remain.

Each slice ships with a test that fails first, `python scripts/build_static_site.py`, and axe at 0 in light and dark.

**Must fix (in order)**

| Slice | Change | Fixes | Council | AD |
|---|---|---|---|---|
| S1 | When `STATIC_API_DISABLED` is set and no origin is entered, the status pill says "Simulator", never "API unreachable". | F1 | C1 | AD-8 |
| S2 | When the flag is set, replace the `/docs` and `/openapi.json` links with the REFERENCE.md link, and build profile links as hash routes. | F2 | C2 | AD-8, AD-7 |
| S3 | When the flag is set, live-only routes and tabs (Overview, Workbench, Reports, Health) are hidden. Their hashes open the simulator, and its title matches its content. The simulator's own tabs map to its own views (S14). | F3, F4, F19 | C2 | AD-8, AD-9 |
| S3b | Capability gating: show the Overview demo call to action only when the demo is available, and show "Express interest" only when an endpoint is configured. | F4, F18 | C2 | AD-8 |
| S14 | A simulator **job table** and **dead-letter list**, fed from the model already used for the report (`app.js:836`). Each row shows state, attempts, owner, lease expiry and last error. Dead rows have a Replay action. | F3 | C9 | AD-9 |
| S5 | Enable only the simulator actions that are valid in the current state. Every action, including an empty-text enqueue, gives a status message. | F5, F20 | C4, C10 | AD-9, AD-6 |

**Should fix**

| Slice | Change | Fixes | Council | AD |
|---|---|---|---|---|
| S4 | Show one synthetic label. Move the method notes and quick start into a disclosure. Separate the live-region parts. | F7, F10 | C3 | AD-9 |
| S9 | Add `tests/e2e/smoke_live.e2e.js`, a live smoke test that uses the existing Playwright, takes `BASE_URL` from the environment, and adds no dependency. | F12–F14 | C8 | AD-12 |
| S6 | **Feature:** keep the simulator state across reload in `sessionStorage`, within the existing size bound. | F6 | C5 | AD-9, AD-6 |
| S7 | Give the landing title as "LeaseQ" only. Keep one brand link target and one hero call to action. Use a single `#/` link form. | F9, F11 | C6 | — |
| S8 | Load `theme.js` in `pages/cloud-sync.html`. | F8 | C7 | AD-7 |
| S10 | Deploy hygiene, which the owner decides: one static host, `favicon.ico` and `robots.txt`, a CSP in `vercel.json`, and whether the hand-kept `docs/` files stay public. | F12–F14, F21 | C8 | AD-12 |
| S11 | Update the DECISIONS.md token row to match AD-10. | F15 | — | AD-10 |

**Owner only**

| Slice | Change | Fixes | Council | AD |
|---|---|---|---|---|
| S12 | Require the bearer token for non-GET `/local-demo`, or document the header-only guard in AD-5. Add a sabotage entry either way. | F16 | — | AD-5 |
| S13 | Move the reserved-prefix check into `queue.enqueue`, or route scheduler inserts through it. This is a core change and needs the chaos run. | F17 | — | AD-3 |

**Out of scope:** any further change to queue semantics, the HTTP API or the sandbox. S12 and S13 wait for the owner.
