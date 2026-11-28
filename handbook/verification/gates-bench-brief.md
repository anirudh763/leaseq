# LeaseQ gate and recovery verification

November 28, 2026. Local macOS arm64 and Docker Desktop 29.8.1, with Python 3.13.1 and PostgreSQL 16.16.

## Commands

Use the existing Python requirements and browser tools. Start a disposable PostgreSQL server and provide its `LEASEQ_DATABASE_URL`, as printed by `scripts/dev_postgres.sh start` or through a loopback Docker port. `AXE_PATH` points to the installed axe-core script.

```sh
export AXE_PATH="$PWD/node_modules/axe-core/axe.min.js"
env -u LEASEQ_SANDBOX_ADMIN_URL python -m pytest -q -rs
LEASEQ_SANDBOX_ADMIN_URL="$OWNED_SANDBOX_ADMIN_DSN" \
  python -m pytest -q tests/test_sandbox.py tests/test_sandbox_runtime.py
node --test tests/e2e/*test.cjs
npm --prefix frontend run test:unit
npm --prefix frontend run build
python scripts/build_static_site.py
```

The opted-in URL must name the isolated `leaseq_sandbox_admin` database. The two real-runtime cases skip with instructions when it is absent. An explicitly supplied URL targeting the wrong database still fails. The full local run reported **262 passed, zero failures, and two skips** with that setting unset. It also used the repository’s disposable `LEASEQ_TEST_ENV_FILE` fixture for its application-role check on loopback port 55444. The opted-in sandbox suite reported **24 passed, zero failures or skips**.

For the operator’s optional demo, start the API with `LEASEQ_DEMO_DATABASE_URL` set to a separate owned database ending in `_demo` and a random local `LEASEQ_API_TOKEN`.

```sh
python -m uvicorn leaseq.api:app --host 127.0.0.1 --port 18766
BASE_URL=http://127.0.0.1:18766 ARTIFACT_DIR="$LOCAL_EVIDENCE" \
  node tests/e2e/local_demo.e2e.js
```

The operator demo passed its recovery and keyboard flows and 20 axe and overflow states. It exercised the real kill and replacement, stale completion, completion, enqueue, and dead-letter replay. It also checked three independent tabs, history and refresh, and a controlled outage followed by a real reset. This is separate from the four-worker sandbox below.

## Mutation checks

```sh
python tools/sabotage.py --report "$LOCAL_EVIDENCE/sabotage.json"
```

Run this on an isolated checkout and task-owned PostgreSQL. The tool temporarily edits files and restores them after each negative control. Local verification partitioned the same configured mutation list across four independent checkout/database pairs.

## Docker recovery evidence

The sandbox run used the checked-in `docker-compose.sandbox.yml` with the test-owned project name `leaseq-gates-sandbox`, an ephemeral password, and loopback port 18765.

```sh
LEASEQ_SANDBOX_PORT=18765 docker compose --project-name leaseq-gates-sandbox \
  -f docker-compose.sandbox.yml up --detach --build --wait --wait-timeout 120
BASE_URL=http://127.0.0.1:18765/console/ npm --prefix frontend run test:browser
BASE_URL=http://127.0.0.1:18765/console/ npm --prefix frontend run test:abuse
```

The sandbox browser test sent a real worker SIGKILL and waited for the killed job’s replacement attempt and exactly one persisted effect. The test also verified the separate stalled fixture’s stale-completion proof, duplicate-key behavior, dead-letter detail, evidence export, and owned cleanup. It passed 13 flow checkpoints and 12 axe states at 320, 768 and 1440 px, with zero unexpected browser errors. Four abuse-boundary checks passed. The README screenshot comes from the live sandbox’s Recovery route.

The separate authenticated operator stack used `docker-compose.yml` with an owned project and a test-only worker command override of `--lease-seconds 4`. This stack stores PostgreSQL data in a named volume. Against the local API:

1. Submit a 2.4-second sleep job and wait for the lease. Queue a second job and run `docker compose stop --timeout 10 worker` with the project’s files and name. The worker exited 0, committed the first job once, and left the second queued. `docker compose up -d --no-deps worker` resumed processing.
2. Submit a sleep job with `stall_ms: 12000` and wait for the first lease. Retain that token privately, then run `docker compose kill -s SIGKILL worker`. Docker recorded exit 137. PostgreSQL reported expiry using `lease_expires_at <= now()`, and `docker compose up -d --no-deps worker` started the replacement. The job completed on attempt two. A completion using the first token returned HTTP 409.
3. The audit order was `enqueued`, `claimed`, `claimed`, `completed`, `rejected`, with one effect. `docker compose stop worker app postgres` followed by `docker compose up -d --wait --wait-timeout 120 --scale demo=0` preserved the job, audit rows, and effect on the same volume.

The disposable sandbox discards its run database when stopped. Restart durability was checked on the operator stack’s named volume. Accessibility results cover automated browser checks. A human screen-reader pass remains open.

See [the benchmark](../../docs/bench/README.md) for the exact workload, local results, and claim query plans.
