# LeaseQ

LeaseQ is a PostgreSQL job queue with a FastAPI interface for scheduling work and inspecting what happens when a worker loses its lease.

[Try the LeaseQ browser simulation](https://leaseq.vercel.app/)

![LeaseQ’s local recovery console showing a replacement lease and a rejected stale completion](assets/readme/recovery-1440.png)

## Try it

The public demo runs a word-count job using simulated workers and a virtual clock. For the actual PostgreSQL queue, start a fresh local stack from the repository root with Docker Compose and OpenSSL installed.

```sh
export LEASEQ_API_TOKEN="$(openssl rand -hex 24)"
export LEASEQ_APP_PASSWORD="$(openssl rand -hex 24)"
docker compose up --build
```

Open [the operator dashboard](http://127.0.0.1:8000/dashboard/) and enter the API token from your shell. You can submit a word-count job and watch a real worker pick it up. The [walkthrough](handbook/DEMO_WALKTHROUGH.md) shows how to recover work in the disposable local PostgreSQL sandbox using `python3 scripts/sandbox_up.py`.

For an existing Compose stack, run `scripts/up.sh` in a shell without the fresh exports above. It reuses the credentials in your existing `.env`.

## What it does

- Accepts scheduled jobs through an authenticated API and uses idempotency keys to handle repeat submissions.
- Assigns jobs to workers using time-limited leases. Another worker can claim work after a lease expires.
- Retries failures with backoff, moves exhausted jobs to the dead-letter queue, and lets operators inspect or replay them.
- Records claims, completions, rejections, and other state changes in job history so operators can reconstruct what happened.

## How it works

Workers claim ready rows in PostgreSQL with `FOR UPDATE SKIP LOCKED`. Every claim receives a lease token. Completion checks that token against the current lease. See the [architecture guide](handbook/ARCHITECTURE.md) for the API, worker, database and deployment boundaries.

## Evidence

- The local Docker benchmark observed [251.60 committed claims per second](docs/bench/README.md#results). It measured database claims without HTTP or job execution.
- The recorded local verification logged [262 passing tests and two intentional skips](handbook/verification/gates-bench-brief.md#commands). The run with the isolated database opted in passed [24 sandbox cases](handbook/verification/gates-bench-brief.md#commands).

## Limits

- Jobs can execute more than once. Handlers that call external services need their own idempotency.
- A shared operator token suits trusted operators. Hosted deployments need separate identity and access controls before admitting tenants.
- PostgreSQL is the coordination and storage boundary. The local throughput figure describes a single workload and machine.

## More

See the [handbook](handbook/README.md) for the API, operator routes, test procedures, and interview brief. For a self-managed backend, use the existing [hosting guide](docs/hosting.md), which covers deployment boundaries and recovery.

## How this was built

LeaseQ was built with AI assistance from Claude. The benchmark and recovery records include the commands used to gather the evidence.

The code is available under the [MIT License](LICENSE).
