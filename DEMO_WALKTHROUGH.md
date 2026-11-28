# LeaseQ in 90 seconds

Start the disposable Compose sandbox from the repository root.

```sh
python3 scripts/sandbox_up.py
```

Open the printed [local console](http://127.0.0.1:8765/console/). Wait for Docker startup before recording. For a timed walkthrough, open Recovery after starting a run and wait for the **Stale Completion** check to pass. Then add a batch when you are ready to demonstrate the kill.

| Time | Show | Say |
| --- | --- | --- |
| 0–15 s | Show the live run in Jobs and point to the four workers. | “FastAPI and real workers are running against a disposable PostgreSQL database. This queue can retry work if a worker dies mid-job.” |
| 15–35 s | Open **Recovery**. Select **Check duplicate key**, then **Add fixed batch** and **Kill random leased worker** when it becomes enabled. Note the job ID. | “The key returns the same job. This button sends SIGKILL to a worker registered to this run, then starts a replacement.” |
| 35–65 s | Return to **Jobs** and open the killed worker’s job after it completes. Show its claim history and committed effect count. In **Recovery**, show the stale-completion check from the deliberately stalled fixture. | “PostgreSQL’s clock determines expiry. The replacement gets a fresh lease token. A separate stalled fixture proves the old token is rejected when it eventually tries to write.” |
| 65–90 s | Open **Dead letters** to show the poison sample. Return to Jobs, download **Evidence JSON**, and select **Stop run** when done. | “Repeated failures stop at the attempt budget. The exported history is evidence from this run. External effects still need idempotency.” |

If the kill button is temporarily unavailable, wait for a leased job or use **Add batch** in Jobs, then return to Recovery. Stop the Compose project with `python3 scripts/sandbox_up.py --stop`.

## Amazon Solutions Architect discussion

- Start from the customer problem. A restart should preserve queued work and let operators distinguish a retry from a committed result.
- Explain the scope of the guarantee. Claim ordering, one conditional state change, and a same-database effect are visible in PostgreSQL. Delivery is at least once.
- Tell the failure story using the evidence. Show the two claim events, the rejected stale write, and the one recorded effect. Discuss when a transactional outbox or downstream idempotency key is needed.
- Discuss scaling using measurements. The [local Docker benchmark](docs/bench/README.md) compares worker counts and query plans. For an AWS design discussion, name the database metrics and failure drills needed before choosing an instance size or introducing a managed queue.

The [public GitHub Pages demo](https://anirudh763.github.io/leaseq/) uses virtual workers and time. The local sandbox runs the real processes. Its database is intentionally discarded when the run stops. The separate operator Compose stack uses a named PostgreSQL volume for restart durability.
