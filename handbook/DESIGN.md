# LeaseQ dispatch-console design

The dashboard (`leaseq/dashboard/`) is an **operations console** for a local
recovery/reference queue: plain HTML, CSS and JavaScript, no build step, no CDN,
no third-party code. The owner's evening instruction on 2026-11-13 replaces the
shared sidebar shell with an independent cobalt dispatch console. The command
header and wide jobs table serve repeated operator scans; the other four apps
have separate compositions. Atkinson and the existing interaction model stay.

Codex owns the design and dashboard review fixes while Claude is rate-limited.
The layout, contrast and functional checks must pass together before release.

## Signature pattern: operations console

- **State lanes** above the job table: All, Queued, Running, Retrying, Done,
  Dead. Each lane shows the server's real count (`GET /jobs` `counts`, at most
  5 s old per API process, with "Counts as of hh:mm:ss") and is a toggle button
  (`aria-pressed`) that filters the table. Unknown counts show "–", never a
  guessed 0.
- **Lease lifecycle timeline** on Job details: one item per audit event
  (enqueued, claimed with worker and lease length, failed with retry delay,
  completed, dead with the error, rejections of calls with stale lease tokens,
  operator requeue/cancel). Two derived items are labelled "Derived": a lease
  that expired (a claim with no report before the next claim) and "Current lease".
  Heartbeats are not in the audit log, and the page says so.
- **Why it is waiting**: a plain sentence computed from the job's state,
  `run_after` and `lease_expires_at` (ready for a worker, retry backoff until a
  time, running until a lease end, lease expired, dead after N of M attempts).
- **Protected actions**: Requeue and Cancel exist only with an accepted token;
  each opens a confirmation that names the job, its kind and the effect.
  Cancel is the danger style and focuses "Keep job".

## Tokens

| Token | Light (default) | Dark (opt-in) | Use |
|---|---|---|---|
| canvas | #ffffff | #111b2b | page background |
| surface | #ffffff | #17243a | panels, table, dialogs |
| rail | #f2f6fc | #1c2c45 | status strip, table head/foot, code |
| command | #174aa6 | #162e56 | compact desktop command header |
| command text | #ffffff | #edf3fd | header navigation and wordmark |
| command secondary | #e2ebff | #c1d3f3 | purpose and theme boundary |
| ink | #192b43 | #edf3fd | text |
| muted | #4b5e76 | #afc0d8 | secondary text |
| input boundary | #72839b | #869bbb | input and button borders |
| divider | #d8e1ed | #344969 | decorative lines only |
| primary (LeaseQ) | #174aa6 | #aecbff | primary button, links, current nav, focus |
| positive | #12633c | #62d394 | done (always with icon + word) |
| warning | #925400 | #f0b450 | retrying, disconnected notice edge |
| danger | #b42318 | #ff8a80 | dead, errors, Cancel confirm fill |

Measure the current rendered token pairs before release, including header links,
selected navigation, statuses and both themes. Normal text needs 4.5:1;
component boundaries and focus need 3:1. Old shared-shell contrast values are
not evidence for this palette.

**Theme**: light by default, including when the OS prefers dark and on first
visit. `ui.css` no longer has a `prefers-color-scheme` switch. Dark applies only
after "Use dark theme" (command header on desktop, Menu sheet on narrower screens);
`assets/theme.js` applies a remembered choice before first paint. The theme is
the only thing in `localStorage`, read and written inside try/catch.

Theme buttons name the next action ("Use dark theme" / "Use light theme");
`aria-pressed` reports the current mode (`true` means dark is active). Pause
buttons use the same convention for paused updates. The skip link focuses the
existing `<main>` without changing the hash route or its filters. Job-detail
polling reconciles existing nodes so unchanged reading targets remain stable;
operators can pause updates while reading.

## Type, spacing, shape

- Atkinson Hyperlegible (local woff2, SIL OFL 1.1), body/UI 16px/1.5, H1 30px/1.2.
- System monospace 14px only for worker ids, idempotency keys, JSON and commands.
- Spacing 4/8/16/24/32. Controls 44px minimum height, radius 7px.
- Panels: 1px divider border, no shadows, no gradients. Motion: none beyond
  state changes; `prefers-reduced-motion` turns transitions off.

## Layout and routes

- Desktop (>= 1000px): cobalt command header with wordmark, purpose, Jobs,
  Submit test job, Connection & API and theme control. A pale connection/status
  strip follows it. The jobs workspace spans up to 1536px with 32px gutters,
  large tabular lane counts and a full-width table. There is no permanent sidebar.
- Below 1000px: no desktop command header; a labelled **Menu** button opens a modal sheet
  (`<dialog>`: focus stays inside, Escape closes, focus returns to Menu).
- Below 600px: 16px gutter; lanes in 2 columns; header wraps.
- Hash routes: `#/jobs[?state=&kind=&worker=]`, `#/jobs/<id>`, `#/submit`,
  `#/connection`; anything else is a "Not found" screen with a link to Jobs.
  Old links `?job=N` and `?state=…&kind=…&worker=…` are rewritten to these.
- Every route change sets `document.title` ("Screen – LeaseQ"), renders one H1
  and moves focus to it. Back/Forward restore the screen, the filters (they are
  in the URL) and the Submit text (kept in page memory).
- Wide tables scroll inside their own labelled region; the page never scrolls
  sideways at 320px.
- Links and controls have a 44px minimum target in both dimensions, including
  numeric job links, breadcrumbs and source/licence links.

## States

- Not connected (401 without a token) and API unreachable are real states with
  their own notice that links to Connection & API. The 401 banner is rebuilt
  only when its text changes (stable live region).
- Loading, empty (with "Load sample jobs" when a token is set), filtered-empty
  (with Clear filters), job not found.
- **Sensitive data**: Forget token and any 401 drop the job list, every cached
  job (payload, result, events) and the Submit result at once; screens render
  only from that state, so Back to a job route cannot show a stale payload, and
  answers to requests sent before the clear are ignored.
- Request failures identify the endpoint and actual failing HTTP status. Late
  failures from an earlier token or route cannot overwrite the current screen.
- Submit shows its 10,000-character limit and live count. Longer pasted text
  remains editable and survives route history; validation prevents submission
  without silently discarding characters.
- Anonymous connection probes use `GET /jobs?limit=1`, whose counts use the
  existing five-second cache. Authenticated probes use `GET /auth/check`.
- Cancel marks a job dead and revokes its lease. Previously claimed work may
  still run; rejecting its completion cannot undo external effects.

## Do and don't

- Do render every API value with `textContent`; never `innerHTML`.
- Do pair every status colour with an icon and a word.
- Don't add fake accounts, monitoring graphs, invented numbers, logos,
  illustrations or marketing copy. Every number on screen comes from the API.
- Don't store the token anywhere but page memory.

## Known gaps

- A manual screen-reader pass has not been run; checks are automated (axe-core)
  plus keyboard-only Playwright flows.
- The timeline cannot show heartbeats, because the queue does not log them.


## November 16 navigation review

UI/UX Pro Max matches an automation operations dashboard with Minimalism & Swiss Style: keep the existing warm #faf8f2 canvas, emerald #17613e actions, charcoal #242c27 text, locally bundled Plus Jakarta Sans, tabular job/time values, and 4/8/16/24/32 spacing. Keep actual lease state, expiry and crash recovery primary. Account, cross-app and installation actions have a separate labelled utility strip rather than competing with the connection row. Job submission and Settings remain available with unchanged routes. The existing native mobile dialog still traps focus; Escape within a disclosure closes it first and returns focus to its summary. Global overflow clipping was removed so responsive checks measure the actual layout. Tests cover real queue recovery and five widths including 375 and 1024, in addition to the 320px gate.


## Canonical workspaces — November 16

The owner's canonical navigation brief supersedes the horizontal dispatch shell: a dense 220px emerald desktop sidebar contains Overview, Workbench, Reports and Settings. Below 1000px the existing native modal drawer provides these same four links, with expanded state, keyboard containment, Escape and focus return. Warm canvas, emerald actions, local Plus Jakarta Sans and tabular queue values remain.

`/` and `/overview` share observed instance/demo status and a short quick start. `/workbench` uses contextual tabs for the isolated real PostgreSQL demo, authorized jobs, leases, submission and dead letter. `/reports` reads the selected actual demo/API job and bounded audit events; JSON and Markdown evidence omit payloads, results and credentials, and make no persisted-run claim. `/settings` collects API/token configuration, local profiles/backups/sync, browser simulation access, installation and real service diagnostics. Meaningful legacy hash paths and `/leases`, `/dead-letter`, `/system` remain available. Only exact HTML paths are public; API authorization remains unchanged.

Canonical navigation uses browser history within the tab. Workbench draft state stays in page memory, and unauthorized editor tabs do not run repeated 401 probes that would clear unsent drafts. Server-rejected or forgotten tokens retain the existing sensitive-state clearing behavior.
