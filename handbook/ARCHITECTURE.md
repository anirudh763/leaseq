# LeaseQ architecture

This is the architecture spine: the rules that keep separately built parts of LeaseQ consistent. It is derived from the code on `main` at `a1ae649`. Each `file:line` was checked against that commit. The older detail follows under [Reference detail](#reference-detail).

## Paradigm

LeaseQ is a **database-centred transactional queue with a thin HTTP shell**. PostgreSQL is the only source of truth for job state, lease ownership and time. `leaseq/queue.py` is the domain core: plain functions that each run one SQL transaction. `leaseq/api.py` is a FastAPI adapter around those functions. Workers, SDKs and the browser UIs are clients. The browser simulator is a separate in-memory model and is never a client of the queue.

| Layer | Lives in | May depend on |
|---|---|---|
| Schema and constraints | `leaseq/schema.sql` | nothing |
| Domain core | `leaseq/queue.py`, `leaseq/scheduling.py`, `leaseq/operations.py` | schema, `leaseq/db.py` |
| HTTP adapter and middleware | `leaseq/api.py`, `leaseq/security.py`, `leaseq/observability.py` | domain core |
| Bundled worker | `leaseq/worker.py` | HTTP API (claim and fail); domain core `queue.complete` over its own DB connection (finish) |
| SDK workers | `leaseq/sdk.py`, `sdks/node/` | HTTP API only |
| Operator dashboard | `leaseq/dashboard/` (vanilla JS) | HTTP API; simulator |
| Static site | `docs/`: the UI part is generated (AD-7); `hosting.md`, `cloudflared.example.yml` and `bench/` are maintained by hand | no default network peer. Three opt-in calls exist: a live API origin the person enters (AD-8), Supabase sync (`leaseq/dashboard/assets/sync.js:46`) and the waitlist POST when an endpoint is configured (`leaseq/dashboard/assets/interest.js:48`) |
| Recovery console | `frontend/` (React, built to `leaseq/console/`) and `leaseq/sandbox.py` with `leaseq/sandbox_runtime.py` | the sandbox gateway only |

## Boundaries and data flow

```mermaid
flowchart LR
  subgraph Browser
    Static["Static site docs/ (Vercel and GitHub Pages)"]
    Dash["Operator dashboard /dashboard/"]
    Sim["simulator.js: in-memory, virtual time"]
    Console["Recovery console /console/"]
  end
  subgraph Host["Operator host (Compose, loopback)"]
    API["FastAPI api.py + middleware"]
    Core["queue.py / scheduling.py"]
    W["worker.py"]
    SDK["sdk.py / sdks/node workers"]
    GW["sandbox.py gateway 127.0.0.1:8765"]
    RT["sandbox_runtime.py: 4 workers"]
  end
  PG[("PostgreSQL: jobs, job_events, effects, schedules")]
  SPG[("Per-run sandbox database")]
  Static --> Sim
  Dash --> Sim
  Dash -- "Bearer token, memory only" --> API
  SDK -- "Bearer token: claim, heartbeat, complete, fail" --> API
  W -- "claim, fail over HTTP" --> API
  W -- "finish(): effect + token-checked complete, one txn" --> PG
  API --> Core --> PG
  Console -- "run capability + X-LeaseQ-Sandbox" --> GW --> RT --> SPG
```

1. **Enqueue.** A producer posts `/jobs` with an `Idempotency-Key` header (`leaseq/api.py:253-256`). `queue.enqueue` inserts with `ON CONFLICT (idempotency_key) DO NOTHING` and returns the original job on a replay (`leaseq/queue.py:71`).
2. **Claim.** `queue.claim` selects one due queued row or one expired lease with `FOR UPDATE SKIP LOCKED`, ordered by priority and then id (`leaseq/queue.py:25-31`). It issues a fresh random lease token (`leaseq/queue.py:110-121`).
3. **Work and complete.** A worker heartbeats, then completes or fails with the token. Each write matches `state = 'leased' AND lease_token = %s` (`leaseq/queue.py:128-129`, `:151-153`, `:172`). A mismatch writes a `rejected` event and changes nothing.
4. **Observe.** Every transition appends to `job_events`. The table is append-only and enforced by a trigger (`leaseq/schema.sql:38-43`, `:133`). Counts may be up to five seconds old (`leaseq/queue.py:280`).
5. **Schedule.** The API's one-second loop dispatches at most ten due schedules under row locks (`leaseq/api.py:60-66`, `leaseq/scheduling.py:67-72`).

## Trust boundaries

| Boundary | Who is trusted | Enforced at |
|---|---|---|
| Internet to the static site | nobody: no default API, no secrets, no server. Outbound calls happen only after the person opts in: a live API origin, Supabase sync (`leaseq/dashboard/assets/sync.js:46`), or a waitlist endpoint (`leaseq/dashboard/assets/interest.js:48`, empty by default at `leaseq/dashboard/index.html:24`) | `scripts/build_static_site.py:64` sets `leaseq-api-base` to `none` |
| Operator to the HTTP API | holder of the one shared bearer token | `leaseq/security.py:61-62` (constant-time compare), `:83-106` (default-deny paths) |
| API to PostgreSQL | the API process and the bundled worker hold queue database credentials. The opt-in demo uses its own database (`LEASEQ_DEMO_DATABASE_URL`, `leaseq/api.py:67`). The sandbox holds an admin role that creates and drops run databases (`leaseq/sandbox_runtime.py:30`). | `leaseq/db.py:18-25`; `leaseq/worker.py:96-107` |
| SDK worker to the API | token holder, HTTP only, no DB access | `leaseq/sdk.py:103-105` |
| Browser to the sandbox gateway | loopback host and same Origin, plus a per-run capability | `leaseq/sandbox.py:45-65`, `:316` |
| Job payloads, results and errors | untrusted data from API clients | the dashboard renders them with `textContent` only, through the `el()` helper (`leaseq/dashboard/assets/app.js:118`) |

## Invariants

### AD-1: PostgreSQL owns state and time [ADOPTED]
- **Binds:** `queue.py`, `scheduling.py`, every worker and SDK.
- **Prevents:** lease decisions made against a worker's clock, and job state kept outside the database.
- **Rule:** Lease expiry and due-time checks use database `now()` in SQL (`leaseq/queue.py:27-28`). No client computes expiry. New job state is a column in `leaseq/schema.sql`, not process memory.

### AD-2: The lease token fences every worker write [ADOPTED]
- **Binds:** `queue.complete`, `queue.fail`, `queue.heartbeat`, and any new worker-side transition on a leased job.
- **Prevents:** a stale worker completing a job that was reclaimed (the "zombie completion").
- **Rule:** Every write a worker makes to a leased row matches the current `lease_token` (`leaseq/queue.py:129`, `:153`, `:172`). Only three paths may change a leased row without the token:
  - operator cancel (`leaseq/queue.py:368`);
  - reclaim of an expired lease inside `claim` (`leaseq/queue.py:105`, `:112`);
  - the `--unfenced` negative control in `scripts/chaos.py` (`leaseq/worker.py:112`), which exists to prove the fence is needed.

  Only the claimer receives the token. `PUBLIC` columns never include it (`leaseq/queue.py:19-21`). The schema keeps `state = 'leased'` equivalent to a non-null token and a non-null expiry (`leaseq/schema.sql:21-22`).

### AD-3: Each queue table has one owner [ADOPTED]
- **Binds:** `api.py`, `operations.py`, `worker.py`, `local_demo.py`, `sandbox_runtime.py`.
- **Prevents:** two mutation paths with different event, audit or idempotency rules.
- **Rule:**
  - **Owners.** `leaseq/queue.py` owns `jobs`, `job_events` and `worker_observations`. `leaseq/scheduling.py` owns `schedules` and its own occurrence insert into `jobs` (`leaseq/scheduling.py:77`). `operations.py` only reads.
  - **Append-only events.** `job_events` is append-only (`leaseq/schema.sql:38-43`).
  - **One exception.** `worker.finish` inserts into `effects` inside the token-checked transaction (`leaseq/worker.py:96-107`). `_complete_without_token_check` is a negative control for `scripts/chaos.py --unfenced` only (`leaseq/worker.py:109-114`).
  - **Disposable databases.** Scripts and tests that run on a throwaway or dedicated demo database may seed it, reset it or drop its schema, for example `leaseq/local_demo.py:113`. They never do so on the live queue.
  - **Reserved prefix.** The idempotency prefix `_leaseq_schedule/` belongs to the scheduler. Today only the HTTP layer rejects it (`leaseq/api.py:255`); see AUDIT F17.

### AD-4: Delivery is at least once [ADOPTED]
- **Binds:** handlers in `worker.py`, `sdk.py` and `sdks/node`.
- **Prevents:** handlers that assume exactly-once execution.
- **Rule:** Only effects written in the same PostgreSQL transaction as the token-checked completion are exactly-once. SDK workers complete over HTTP (`leaseq/sdk.py:103-105`), so all their effects are external. External effects carry their own idempotency key.

### AD-5: The HTTP API denies access by default [ADOPTED]
- **Binds:** every route added to `api.py` or `local_demo.py`.
- **Prevents:** a new route that ships unauthenticated.
- **Rule:** `security.access` returns `token` for every request (`leaseq/security.py:98-106`) except these:
  - GET and HEAD on `PRODUCT_PATHS`, which serve the shell without job data;
  - `OPEN_PATHS` and everything under `/dashboard`;
  - `/local-demo` for every method (`leaseq/security.py:102`). Here the route's own header checks replace the token (`leaseq/local_demo.py:170-185`); see AUDIT F16;
  - GET on `/jobs` and `/stats` when `LEASEQ_PUBLIC_READ=1` (`leaseq/security.py:104`).

  Adding to this list is an architecture change. Middleware order is fixed in `leaseq/api.py:88-94`: telemetry, then headers, rate limit, auth, and body cap. A body is never parsed before auth.

### AD-6: Every input is bounded [ADOPTED]
- **Binds:** API models, list endpoints, the dashboard, the simulator and the sandbox.
- **Prevents:** unbounded reads, bodies or loops.
- **Rule:** Bodies are capped at 64 KiB (`leaseq/security.py:15`). Page sizes are capped per endpoint: 100 for workers and schedules (`leaseq/api.py:428`), 200 for jobs and 500 for events (`leaseq/queue.py:220-221`). Lease tokens are at most 64 characters (`leaseq/api.py:192`). The simulator allows 10,000 characters of text and 100 jobs (`leaseq/dashboard/assets/simulator.js:4-6`). A sandbox run has 4 workers, 128 jobs and 600 seconds (`leaseq/sandbox_runtime.py:438`, `:562`, `:408-410`). A new input gets a cap at its boundary.

### AD-7: `leaseq/dashboard/` is the only UI source, and the UI in `docs/` is generated [ADOPTED]
- **Binds:** all dashboard and static-site changes.
- **Prevents:** the hosted site drifting from the served dashboard, and broken service-worker digests.
- **Rule:** Edit `leaseq/dashboard/`, then run `python scripts/build_static_site.py`, which copies the listed UI files from `SOURCE` to `OUTPUT` (`scripts/build_static_site.py:16-17`, `:47`). CI fails if `docs/` differs from the generated output (`.github/workflows/ci.yml:170-171`). Never edit a generated file in `docs/` by hand. Three files are maintained by hand and still served publicly: `docs/hosting.md`, `docs/cloudflared.example.yml` and `docs/bench/`. The dashboard stays framework-free, with no CDN and no build step.

### AD-8: The static deploy has no default API, and its UI must say so [ADOPTED from the AGENTS.md owner rules; the live site violates it, see AUDIT.md]
- **Binds:** `app.js` routes and chrome when `STATIC_API_DISABLED` (`leaseq/dashboard/assets/app.js:44`).
- **Prevents:** a public page that shows live-API states, links or controls that cannot work there.
- **Rule:** When `leaseq-api-base` is `none`, the page starts in the simulator with no API. A live API is opt-in: the person enters an origin, and only that origin persists (`leaseq/dashboard/assets/app.js:36-43`). Until then:
  - live-only routes and links are hidden or routed to the simulator;
  - the page shows no "API unreachable" state;
  - it links to no same-origin server path such as `/docs`, `/openapi.json` or `/settings?…`.

  `build_static_site.py` rewrites only the `index.html` link (`scripts/build_static_site.py:60-63`). Anything that `app.js` builds must check the flag itself.

### AD-9: The simulator never calls the API [ADOPTED; the live site violates the label rule, see AUDIT.md F7]
- **Binds:** `leaseq/dashboard/assets/simulator.js` and every view that renders simulator state.
- **Prevents:** synthetic results being mistaken for queue evidence, and simulator traffic reaching a live API.
- **Rule:** The simulator is an in-memory model with virtual time and no network calls (`leaseq/dashboard/assets/simulator.js:2`). Its screens carry one synthetic label. Today they carry several (`leaseq/dashboard/assets/app.js:778`, `:780`, `:872-873`). Simulator output is never sent to the API.

### AD-10: The API bearer token lives in page memory only [ADOPTED]
- **Binds:** dashboard auth code and any future UI.
- **Prevents:** tokens persisting in storage, cookies or URLs.
- **Rule:** The token is held in memory and sent only in `Authorization`. Forget and any 401 clear the token and all job state (`leaseq/dashboard/assets/app.js:356`). Startup removes the legacy `sessionStorage` key (`leaseq/dashboard/assets/app.js:279`). Only the API origin may persist (`leaseq/dashboard/assets/app.js:38`).

### AD-11: The recovery console is loopback-only and capability-gated [ADOPTED]
- **Binds:** `frontend/`, `leaseq/sandbox.py`, `leaseq/sandbox_runtime.py`.
- **Prevents:** exposing process-kill or database-allocation controls beyond the local machine.
- **Rule:** The gateway binds to `127.0.0.1` (`leaseq/sandbox.py:316`). It rejects non-loopback hosts and cross-origin requests, and it requires the `X-LeaseQ-Sandbox: 1` header on mutations (`leaseq/sandbox.py:45-65`). The React app builds into `leaseq/console/` under `/console/` (`frontend/vite.config.js:6-9`) and is served only by the gateway (`leaseq/sandbox.py:245-247`). The console is never deployed to the static host.

### AD-12: Deploy targets are fixed [ADOPTED]
- **Binds:** `vercel.json`, the GitHub Pages settings, `render.yaml`, `docker-compose*.yml`.
- **Prevents:** a second, unreviewed public surface, or paid resources created by accident.
- **Rule:**
  - The public surface is the static `docs/` folder only. Vercel serves it (`vercel.json:6`), and GitHub Pages also builds it from `main:/docs`.
  - The API and PostgreSQL run locally, with Compose publishing only on `127.0.0.1` (`docker-compose.yml:50`).
  - `render.yaml` is a manual template for paid resources with auto-deploy off (`render.yaml:1`, `:9`). It is not a live deployment.

## Conventions

| Concern | Convention |
|---|---|
| Errors | The API returns `{"detail": …}` with 401, 403, 404, 409, 413, 422, 429 or 503. A lease mismatch is 409 (`leaseq/api.py:219`). An oversized body is 413 (`leaseq/security.py:149`). Rate limits return 429 (`leaseq/observability.py:127`). A database outage on reads is 503 (`leaseq/api.py:352`). The local demo returns 403 for a non-loopback host (`leaseq/local_demo.py:176`). |
| Ids and time | Job ids are bigint. Times are `TIMESTAMPTZ` from the database. JSON carries ISO-8601 with a timezone. |
| Idempotency | Every client create takes an `Idempotency-Key` of up to 200 characters. A replay returns the original row. There are two exceptions, both of which use fixed sample keys: `POST /demo/jobs` (`leaseq/api.py:334`) and `POST /local-demo` (`leaseq/local_demo.py:142`). |
| UI copy | Follow the owner copy rule in `AGENTS.md`: concise labels, no narration, and only numbers that were measured. |
| Tests | A protection needs a failing test and an entry in `tools/sabotage.py`. A UI change keeps axe at 0 violations in light and dark. |

## Deferred

- **Multi-tenant identity.** One shared token is the model. Per-user auth waits for a hosted multi-tenant need.
- **Hosted API and database.** Cloud mapping (RDS, SQS, EventBridge) is only a proposal; see Reference detail. It waits for an owner cost decision.
- **Numeric fencing for external services.** This waits for a downstream that can store epochs.
- **Static-only route set.** Choosing which `#/` routes exist on the static deploy is left to the fix phase under AD-8.
- **Open question.** The DECISIONS.md row "Keep token persistence opt-in" (sessionStorage) contradicts the code and AD-10. The owner should retire that row.
- **Open question.** Two static hosts (Vercel and GitHub Pages) serve the same `docs/`. The owner should decide whether to keep both.

## Reference detail

The sections below predate the spine. Where they disagree with an AD above, the AD and the cited code take precedence.

### Existing queue

LeaseQ is a local reference queue built on FastAPI, psycopg and PostgreSQL. Claimers select due queued jobs or expired leases with `FOR UPDATE SKIP LOCKED`, update the claim count and random lease capability, and append a claim event in a transaction. PostgreSQL time governs lease comparisons. The queue uses `now()`, which is the transaction start time (`leaseq/queue.py:27-28`). Only `job_events.created_at` defaults to `clock_timestamp()` (`leaseq/schema.sql:35`). Concurrent workers avoid blocking on already-claimed rows.

Queued jobs may have priority -100..100 and an absolute timezone-aware
`run_after` or relative `delay_seconds`. Relative time is computed by
PostgreSQL. Eligible jobs order by priority descending, then id ascending, so
the default priority 0 remains FIFO. Claim requests may filter to 1..64 kinds;
omitting the filter preserves the API's all-kind behavior. Bundled and SDK
workers filter to their registered handlers, so unsupported queued kinds wait
for a matching worker instead of being silently completed.

The schema has a partial `jobs_priority_runnable` index for ordered ready
claims and `jobs_kind_queued_due` on `(kind, run_after)` for queued-kind/due
filtering. A local single-host benchmark at 10k, 100k and 1M small rows found
that the additional index changed rare, absent and far-future filtered plans
from scans and sorts to bitmap index plans; at 1M, measured claim p50/p95 fell
from 180–226/242–667 ms to 2.6–3.3/4.0–8.4 ms for those cases. It used about
7.1 MB per million rows in that dataset. This is a workload-specific local
measurement; write amplification, cold-cache behavior, other distributions,
multi-host contention and cloud capacity were not established. See the
[benchmark reference](REFERENCE.md#benchmark) for workload definitions and limits.

A random lease token is checked during completion, failure, and heartbeat. Reclaiming replaces the token and rejects stale queue writes. `attempts` is the monotonic claim count and remains monotonic on requeue; it is not a numeric fencing token enforced by an arbitrary external side-effect service. Delivery is at least once. A handler may run more than once after a crash or lease expiry.

Queue effects written through the worker's `finish()` helper and the token-checked completion are committed in one database transaction. External effects (email, payment, remote API) cannot join that transaction and may happen more than once; use a downstream idempotency key or a service integration designed for that system.

The authenticated core accepts JSON bodies up to 64 KiB (the operator may lower the cap), with a ten-second total body-read deadline. Job rows are read fresh; `/jobs`, `/stats` and `/metrics` share aggregate state counts cached per API process for up to five seconds. `/stats` publishes snapshot time and maximum age in response headers. Token buckets bound authenticated requests to 60,000/minute/address and public requests to 120/minute/address by default. Operators may configure the budgets. Health probes have a separate bounded 120/minute/address admission map. These are per-process controls, not global tenant or spending quotas.

The dashboard keeps the bearer token only in page memory and sends it only in
Authorization headers. Reloading forgets it. Startup clears any legacy
sessionStorage token without loading it. Forget and any 401 clear the token and
sensitive state. The token is not stored in browser storage, cookies or URLs.

Operator endpoints expose bounded observations: up to 100 worker reports,
including claim-time last-seen, actual valid heartbeat time and current
unexpired leases; and a cached 15-minute metrics window sampling at most 5,000
events/first claims. First-claim wait uses initial availability, excludes
historical rows whose availability is unknown, and returns null percentiles
when there are no samples. Sampling truncation is explicit. These are measured
database events, not process health or capacity estimates.

Bulk requeue/cancel accepts at most 100 IDs per request. The dashboard captures
up to 1,000 matching IDs in one filter snapshot, confirms once and sends
sequential batches. Outcomes are per item; a lost response leaves that batch
`uncertain` because some or all operations may have committed, and later
batches are `not_attempted`. The client does not retry an uncertain mutation
automatically.

Durable schedules store numeric five-field UTC cron state in PostgreSQL using
the pinned `croniter==7.0.0`. The API poller checks once per second and dispatches
at most ten due schedules under row locks, atomically inserting the occurrence
and advancing `next_run_at`. Missed slots coalesce to one occurrence; no
unbounded catch-up is attempted. Scheduling requires a running API poller, and
execution requires workers. Same-key schedule retries return the original
schedule; a new intent uses a fresh idempotency key.

### Real chaos console status

The sandbox gateway serves `/console/` and supervises one isolated run: a generated owned PostgreSQL database, an internal original API, four original worker subprocesses, at most 128 jobs, three extra fixed batches and a ten-minute monotonic deadline. It is bound to loopback; Docker publishes only `127.0.0.1`. Its private API token remains server-side. A separate run capability remains in browser memory. Mutation requests require the capability (except initial creation), same Origin, a custom header, a 64 KiB body cap and ten-second read deadline. The limiter admits ten mutations/minute/address with bounded state; authenticated owner cleanup has reserved admission after quota exhaustion.

Database connection strings are parsed and rebuilt with psycopg. The administrator database name is fixed, run names are generated, routing/service/passfile overrides are rejected, and connect/statement timeouts are bounded. Only registered live children can be killed. Selection locks a real leased row until its chosen process exits; the replacement uses the original worker. Shutdown/startup cancellation reaps owned processes. Unknown databases block new runs and require operator inspection; a name prefix alone never establishes ownership.

Snapshots use a read-only repeatable-read transaction. Recovery, stale-result and DLQ evidence are derived from real event/effect rows; missing observations remain inconclusive. Browser polling is single-flight, preserves last-good data on a clearly marked timeout and supports explicit retry. External stop/expiry clears the client's run data and capability.

### Proposed cloud mapping (not implemented)

```mermaid
flowchart LR
  Producer[Producer] --> API[Proposed API service]
  API -->|transactional enqueue| RDS[(Proposed RDS PostgreSQL Multi-AZ)]
  RDS -->|claim with SKIP LOCKED| Worker[Proposed worker service]
  Worker -->|token-checked completion and DB effects| RDS
  EventBridge[Proposed EventBridge schedule] --> SF[Proposed Step Functions workflow]
  SF -->|invoke bounded maintenance or recovery task| API
  API -. optional adapter, semantics to design .-> SQS[Proposed SQS integration]
  SQS -. visibility timeout redelivery; idempotency required .-> Worker
```

The diagram is a deployment concept only. SQS visibility timeout/redelivery does not replace LeaseQ's PostgreSQL lease or make a remote effect transactional. An adapter would need explicit acknowledgement, duplicate handling and failure semantics. RDS Multi-AZ, EventBridge and Step Functions are proposed AWS components; no AWS account, deployment, credentials or service integration exists. Availability-zone failover and recovery objectives require configuration and drills; the labels do not promise them.

### Time and durability

Use database time for lease expiry. A single local PostgreSQL data directory on one disk has no synchronous Multi-AZ replica. The [backup and restore guide](backup-restore.md) records a past successful restore. Verify proposed recovery targets through repeated restore and failover drills.

For a future persistent single-region deployment, initial planning targets are RPO at most 24 hours with daily backups and RTO at most 60 minutes after restore begins. Neither target has been validated for a deployed service. The disposable lab intentionally retains no run after reset; its data has no recovery guarantee.


### Direct operator UI (2026-11-15)

The vanilla HTML/CSS/JS dashboard is reused for the exact local paths `/`, `/leases`, `/dead-letter`
and `/system`. The backend serves the same shell on those four routes and on `/dashboard/`; it does
not expose job data through the shell. Other API routes retain their authorization. Source assets
use `/dashboard/assets/`; JavaScript file/help references resolve from the captured script URL so
the same code works on the generated static Pages copy. CSP retains `base-uri 'none'`.

```mermaid
flowchart LR
  A[Tab A: URL filters + memory-only token] --> UI[Vanilla dashboard]
  B[Tab B: independent URL and token] --> UI
  UI -->|authorized job reads and confirmed actions| API[Existing FastAPI API]
  UI -->|read-only service observations| Health[livez / readyz / api/system / metrics]
  API --> DB[(PostgreSQL jobs / leases / events)]
  Worker[Registered workers] --> API
  UI -. explicitly selected synthetic mode .-> Simulator[Tab-local deterministic model]
```

`/leases` reads `/workers`, `/operations/metrics`, `/schedules` and a bounded
`/jobs?state=leased&limit=100` list. Worker reports and heartbeat times are observations, not proof
that a process is alive. A lease expiry does not prove execution has stopped. The inspector exposes
queue records and existing job-event details; it does not invent PostgreSQL lock-introspection data.
The dead-letter route forces the dead-state filter at entry, then reuses the normal detail view and
server-protected requeue confirmation. Changing the state lane returns to the corresponding general
queue filter rather than relabeling non-dead jobs as dead letters.

The system route reads `/livez` and `/readyz` plus authenticated `/api/system` and `/metrics`, with
five-second request deadlines. Health does not stand in for queue outcomes. The `/api/system` scope
identifies HTTP-process observations and bounded database readiness; worker samples remain in
`/operations/metrics`. Raw Prometheus text is in a labeled, keyboard-accessible scroll region.
No historical graph or unmeasured throughput is added. Tokens, job payloads and results are not
included in this frontend's logs or metric labels.

Route titles, focused headings, navigation state and URL filters follow History API/popstate as well
as existing hash links. Sensitive job and system state is cleared by the existing auth-generation
boundary on token removal/rejection; stale responses from the previous generation are discarded.
Tabs share intended server mutations, while route/filter/token state remains in each page. Existing
local-profile synchronization behavior remains explicit and separate from API authority.

The generated static build has no API configured. The existing PWA remains scoped to `/dashboard/`
locally (or its static hosting directory); use its install/start link for prepared offline simulator
access. The four top-level live paths require the serving process and do not imply offline live
queue operations. Existing font assets/licenses remain; Plus Jakarta Sans and its SIL OFL are added
as local digest-pinned shell resources. No AWS service or queue algorithm is added by this UI work.
