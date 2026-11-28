#!/usr/bin/env python3
"""Measure direct claims in a new database on a disposable local PostgreSQL server."""
import argparse
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
import json
import math
import os
from pathlib import Path
import threading
import time
from uuid import uuid4

import psycopg
from psycopg import sql
from psycopg.conninfo import conninfo_to_dict, make_conninfo

import harness  # adds the source checkout to the module path
from leaseq import db, queue


@contextmanager
def benchmark_database():
    config = conninfo_to_dict(os.environ.get("LEASEQ_BENCH_ADMIN_URL", ""))
    allowed = {"host", "port", "dbname", "user", "password"}
    if (config.get("host") != "127.0.0.1" or config.get("dbname") != "leaseq_bench_admin"
            or not {"user", "port"} <= config.keys() or config.keys() - allowed):
        raise SystemExit("Set LEASEQ_BENCH_ADMIN_URL to the disposable leaseq_bench_admin database on 127.0.0.1.")
    config.update(hostaddr="127.0.0.1", connect_timeout=5, options="-c statement_timeout=15000")
    admin_url = make_conninfo(**config)
    name = "leaseq_claim_bench_" + uuid4().hex
    with psycopg.connect(admin_url, autocommit=True) as admin:
        admin.execute(sql.SQL("CREATE DATABASE {}").format(sql.Identifier(name)))
        try:
            yield make_conninfo(admin_url, dbname=name)
        finally:
            admin.execute(sql.SQL("DROP DATABASE {}").format(sql.Identifier(name)))


def reset_schema(conn):
    # The benchmark creates this uniquely named database itself.
    conn.execute("DROP SCHEMA public CASCADE; CREATE SCHEMA public")
    db.apply_schema(conn)


def drain(url, worker, start):
    with db.connect(url) as conn:
        start.wait(timeout=15)
        deadline = time.perf_counter() + 120
        count = 0
        while time.perf_counter() < deadline:
            if queue.claim(conn, f"bench-{worker}", 300, ["noop"]) is None:
                return count, time.perf_counter()
            count += 1
        raise TimeoutError("The claim drain exceeded 120 seconds.")


def percentile(values, fraction):
    return round(values[math.ceil(fraction * len(values)) - 1], 3)


def measure(conn, url, workers, jobs):
    reset_schema(conn)
    for index in range(jobs):
        queue.enqueue(conn, "noop", {}, f"ready-{index}")
    conn.execute("ANALYZE jobs")
    begun = []
    start = threading.Barrier(workers + 1, action=lambda: begun.append(time.perf_counter()))
    with ThreadPoolExecutor(max_workers=workers) as pool:
        runs = [pool.submit(drain, url, index, start) for index in range(workers)]
        start.wait(timeout=15)
        results = [run.result() for run in runs]

    ages = conn.execute(
        "SELECT EXTRACT(EPOCH FROM (e.created_at - j.created_at)) * 1000 AS age "
        "FROM jobs j JOIN job_events e ON e.job_id = j.id AND e.event = 'claimed' "
        "WHERE j.state = 'leased' AND j.attempts = 1 ORDER BY age"
    ).fetchall()
    if sum(count for count, _ in results) != jobs or len(ages) != jobs:
        raise RuntimeError("The benchmark did not record exactly one claim per job.")
    values = [float(row["age"]) for row in ages]
    elapsed = max(ended for _, ended in results) - begun[0]
    return {
        "workers": workers,
        "jobs": jobs,
        "seconds": round(elapsed, 4),
        "claims_per_second": round(jobs / elapsed, 2),
        "enqueue_to_claim_ms": {f"p{q}": percentile(values, q / 100) for q in (50, 95, 99)},
        "claims_by_worker": [count for count, _ in results],
    }


def explain(conn, jobs, future):
    reset_schema(conn)
    conn.execute(
        "INSERT INTO jobs (kind, payload, idempotency_key, run_after, priority) "
        "SELECT 'noop', '{}'::jsonb, 'future-' || n, now() + interval '1 day', 100 "
        "FROM generate_series(1, %s) AS n",
        (future,),
    )
    conn.execute(
        "INSERT INTO jobs (kind, payload, idempotency_key) "
        "SELECT 'noop', '{}'::jsonb, 'ready-' || n FROM generate_series(1, %s) AS n",
        (jobs,),
    )
    conn.execute("ANALYZE jobs")
    query = queue.CLAIM_CANDIDATE_SQL.format(kind_filter=" AND kind = ANY(%s) ")
    # EXPLAIN ANALYZE takes the same row lock as the queue's candidate selection.
    # Roll it back as soon as the plan is captured.
    with conn.transaction(force_rollback=True):
        rows = conn.execute("EXPLAIN (ANALYZE, BUFFERS) " + query, (["noop"],)).fetchall()
    return {"ready_rows": jobs, "future_rows": future, "plan": [row["QUERY PLAN"] for row in rows]}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--jobs", type=int, default=2000)
    parser.add_argument("--future", type=int, default=100000)
    parser.add_argument("--output", type=Path, help="write JSON evidence to this path")
    args = parser.parse_args()
    if not 1 <= args.jobs <= 10000 or not 1 <= args.future <= 1000000:
        parser.error("use 1–10,000 ready jobs and 1–1,000,000 future rows")

    with benchmark_database() as url, db.connect(url) as conn:
        report = {
            "postgresql": conn.execute("SELECT version() AS version").fetchone()["version"],
            "settings": {
                name: conn.execute("SELECT current_setting(%s) AS value", (name,)).fetchone()["value"]
                for name in ("synchronous_commit", "shared_buffers", "work_mem", "effective_cache_size")
            },
            "measurements": [measure(conn, url, workers, args.jobs) for workers in (1, 4, 8)],
            "plans": {"ready": explain(conn, args.jobs, 0), "future_backlog": explain(conn, 1, args.future)},
        }
    output = json.dumps(report, indent=2) + "\n"
    if args.output:
        args.output.write_text(output)
    else:
        print(output, end="")


if __name__ == "__main__":
    main()
