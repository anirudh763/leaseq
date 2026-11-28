# Direct claim benchmark on local Docker

Measured November 28, 2026 on an Apple M1 Pro Mac with eight logical CPUs and 16 GiB RAM, running macOS 26.5.2 (25F84), arm64. Docker Desktop’s Linux VM reported eight CPUs and 7.75 GiB RAM. Docker Engine was 29.8.1 and Compose was v5.5.1. The PostgreSQL 16 image ran PostgreSQL 16.16 on aarch64, with `synchronous_commit=on`, `shared_buffers=128MB`, `work_mem=4MB`, and `effective_cache_size=4GB`. The client used Python 3.13.1 and psycopg 3.3.8 over the published loopback port. Other local containers and verification runs shared the host.

## Results

Each setting drained a fresh batch of 2,000 due `noop` jobs at priority 0. Each worker had its own database connection. Claims used the production Python queue function, including the claim audit event, and filtered to `noop`. Results are one run per worker count.

| Workers | Claims/s | Enqueue-to-claim p50 | p95 | p99 |
| ---: | ---: | ---: | ---: | ---: |
| 1 | 84.01 | 26,835.985 ms | 35,986.717 ms | 36,763.603 ms |
| 4 | 251.60 | 10,649.722 ms | 12,416.139 ms | 12,551.876 ms |
| 8 | 249.24 | 46,389.590 ms | 47,434.393 ms | 47,501.222 ms |

Throughput measures committed claims from a shared start barrier through drain. It excludes HTTP, job handlers, and completions. Latency measures each job’s queue residence from its PostgreSQL creation timestamp to its claim event. It includes the time spent preloading the batch before workers start. The percentiles describe this batch drain. These are local Docker measurements, with no production capacity claim. The highest observed throughput used 4 workers. Repeat the experiment and inspect database waits, CPU, connection use, and WAL before attributing the difference to a bottleneck.

## Query plans

[Raw measurements and both EXPLAIN plans](direct-claim.json) capture the same locking candidate query used by the worker. `EXPLAIN (ANALYZE, BUFFERS)` runs inside a rolled-back transaction after `ANALYZE jobs`.

- **Ready queue, 2,000 due rows.** PostgreSQL used `jobs_priority_runnable` and stopped after one eligible row. Execution time was 0.034 ms with `shared hit=4` at the top node.
- **Future backlog, 100,000 higher-priority rows due tomorrow plus one due row.** PostgreSQL chose a bitmap scan combining the queued kind/due and leased indexes, sorted the eligible set, and locked one row. Execution time was 0.100 ms with `shared hit=5` at the top node. `jobs_kind_queued_due` comes from the default schema.

## Reproduce

Use a disposable Docker PostgreSQL server. Install the existing pinned Python requirements in an activated virtual environment first. The script requires a dedicated administrator database on loopback, creates a uniquely named benchmark database, and drops that database on exit.

```sh
export PG_BENCH_PASSWORD="$(openssl rand -hex 24)"
docker run --detach --name leaseq-claim-bench-db --publish 127.0.0.1:55444:5432 \
  -e POSTGRES_USER=leaseq -e POSTGRES_DB=leaseq_bench_admin \
  -e POSTGRES_PASSWORD="$PG_BENCH_PASSWORD" postgres:16
docker exec leaseq-claim-bench-db pg_isready -U leaseq -d leaseq_bench_admin
export LEASEQ_BENCH_ADMIN_URL="postgresql://leaseq:${PG_BENCH_PASSWORD}@127.0.0.1:55444/leaseq_bench_admin"
python scripts/bench_claim.py --jobs 2000 --future 100000 --output docs/bench/direct-claim.json
docker rm -f leaseq-claim-bench-db
```

Wait for `pg_isready` to succeed before running the benchmark. The recorded run used the same image and port with the administrator database created using `docker exec leaseq-gates-test-db createdb -U leaseq leaseq_bench_admin`.
