# LeaseQ interview brief

LeaseQ runs background jobs through FastAPI and PostgreSQL. A worker receives a time-limited lease. When a worker disappears, a replacement can reclaim the job and commit its result under a new lease token.

## Walk the code

| Topic | What to explain | Where |
| --- | --- | --- |
| Storage | `jobs` holds current state, `job_events` is the append-only audit history, and `effects` records the bundled worker’s committed database effect. `worker_observations` and `schedules` hold worker observations and recurring work. | [leaseq/schema.sql:3](../leaseq/schema.sql#L3), [leaseq/schema.sql:26](../leaseq/schema.sql#L26), [leaseq/schema.sql:48](../leaseq/schema.sql#L48) |
| Claim | A transaction selects a due queued job or an expired leased job. It sorts by priority descending then ID ascending. `FOR UPDATE SKIP LOCKED` allows other claimers to take an eligible row while this one is locked. The attempt, random token, expiry, and claim event are written in the same transaction. | [leaseq/queue.py:25](../leaseq/queue.py#L25), [leaseq/queue.py:82](../leaseq/queue.py#L82) |
| Time | PostgreSQL `now()` decides eligibility and sets the lease deadline. A fast or slow worker clock cannot move that deadline. A heartbeat extends it with the same database clock. | [leaseq/queue.py:25](../leaseq/queue.py#L25), [leaseq/queue.py:114](../leaseq/queue.py#L114), [leaseq/queue.py:125](../leaseq/queue.py#L125) |
| Execution | Work can execute again after a crash or after a lease expires. The random token is checked when committing queue state. A completed job and the sample worker’s effect can commit atomically because both are in PostgreSQL. | [leaseq/queue.py:139](../leaseq/queue.py#L139), [leaseq/worker.py:96](../leaseq/worker.py#L96), [tests/test_sandbox_runtime.py:35](../tests/test_sandbox_runtime.py#L35) |
| Lease token | Claiming replaces the token. Completion and heartbeat UPDATEs check it. Failure checks it under a row lock before updating. An expired lease can still complete if nobody has reclaimed the row. The token cannot order or protect independent writes to an external service. | [leaseq/queue.py:125](../leaseq/queue.py#L125), [leaseq/queue.py:139](../leaseq/queue.py#L139), [leaseq/queue.py:162](../leaseq/queue.py#L162), [tests/test_api.py:175](../tests/test_api.py#L175) |
| Producer idempotency | The unique key identifies the original job. Repeating the key with a different valid body returns the original job unchanged with HTTP 200. A fresh insert returns 201. Downstream effects need their own idempotency strategy. | [leaseq/schema.sql:17](../leaseq/schema.sql#L17), [leaseq/queue.py:52](../leaseq/queue.py#L52), [leaseq/api.py:253](../leaseq/api.py#L253) |
| Worker completion | The worker claims over HTTP and completes directly on PostgreSQL, in an outer transaction that includes the effect insert. A lost completion connection can retry the same result and token once without rerunning the handler. | [leaseq/worker.py:96](../leaseq/worker.py#L96), [leaseq/worker.py:135](../leaseq/worker.py#L135), [leaseq/worker.py:161](../leaseq/worker.py#L161) |
| Retry | Capped exponential backoff uses a fixed formula without jitter. Same-age failures can retry together. A permanent failure or a spent attempt budget puts the job in the dead-letter state. | [leaseq/queue.py:38](../leaseq/queue.py#L38), [leaseq/queue.py:162](../leaseq/queue.py#L162) |
| Scaling | All claim writes, audit events, completions and sample effects share one PostgreSQL primary. Measure queue age, throughput, worker utilization, lock waits, DB connections, write and WAL pressure, and query plans for due rows in a future backlog before adding consumers. Add workers when handlers are saturated and the database has headroom. | [leaseq/schema.sql:93](../leaseq/schema.sql#L93), [scripts/bench_claim.py](../scripts/bench_claim.py), [Docker benchmark](../docs/bench/README.md) |

## Discuss the trade-offs

- **Why allow expired-but-unreclaimed completion?** Claim and completion compete for the same row. If completion commits first, the row becomes done. If claim commits first, the old token fails the conditional write. This keeps a finished result when authority has yet to change.
- **What if the handler sends an email?** A worker can send it, crash, and send it again after a retry. Use a stable request key with a provider that deduplicates, or persist an outbox record in the transaction and make the sender idempotent.
- **Why random lease tokens?** The queue only needs equality against the current owner. A monotonic fencing counter would help when a downstream resource can remember and reject older epochs. It would also require specifying ordering per resource and preventing token reuse across recovery.
- **How much confidence does the demo give?** It exercises actual process death, replacement, recorded effects, and audit history on the tested stack. It leaves host failover, data loss, and workload capacity as separate questions. The benchmark uses direct Python-to-PostgreSQL claims and synthetic data.

## Design exercise

Add bounded jitter to retries. Pick a distribution that reduces synchronized load while honoring the backoff cap, inject randomness for deterministic tests, and document how the added jitter changes the earliest and latest next attempt. Keep the database clock as the source for `run_after` and preserve the existing dead-letter path.

[Practice the 90-second demo](DEMO_WALKTHROUGH.md).
