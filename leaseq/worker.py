"""Worker: claim a job over HTTP, do the work, then record the side effect and
the completion in ONE database transaction guarded by the lease token.

    python -m leaseq.worker --api http://127.0.0.1:8000 --worker-id w1

The side effect here is a row in the `effects` table. Because it commits or
rolls back together with the fenced completion, a worker that is killed at any
point, or that finishes after its lease was re-issued, leaves no effect behind.
"""
import argparse
import os
import signal
import time
from collections.abc import Callable

import httpx
import psycopg

from . import db, queue


class LeaseLost(Exception):
    pass


class PermanentJobError(Exception):
    """Raise from a handler when retrying cannot help (for example, invalid input).

    The worker reports the attempt as failed with `permanent: true`, and the
    queue ends the job in 'dead' with a 'dead' audit row that records the
    reason, without using its remaining attempts. Any other exception is a
    normal failure: retried with backoff until max_attempts.
    """


HANDLER_KINDS = ("fail", "fail_first_n", "noop", "sleep", "word_count")


def handle(job: dict, api: httpx.Client, lease_seconds: float) -> dict:
    """Do the job's work. Job kinds are deliberately trivial:

    sleep  payload {"ms": n, "stall_ms": m}: work for n ms, heartbeating so the
           lease stays alive. On the first attempt only, also stall for m ms
           WITHOUT heartbeating; this simulates a paused or partitioned worker
           and is how the chaos test produces zombie workers.
    fail   always raises (exercises retry and dead-lettering).
    fail_first_n  payload {"n": k}: raises on attempts 1..k, succeeds after that
           (a deterministic retry for the compose smoke test).
    word_count  payload {"text": s}: returns {"words": N, "lines": M}. A small
           demo handler that does real, deterministic work on bounded input:
           text over WORD_COUNT_MAX_CHARS characters, or not a string, raises
           PermanentJobError: the job is dead after that one attempt, with the
           reason in its audit log, since the same input would fail again.
    other  no work.
    """
    payload = job["payload"]
    if job["kind"] == "word_count":
        return word_count(payload.get("text"))
    if job["kind"] == "noop":
        return {"worker": job["leased_by"]}
    if job["kind"] == "fail":
        raise RuntimeError(payload.get("error", "job kind 'fail' always fails"))
    if job["kind"] == "fail_first_n":
        if job["attempts"] <= int(payload.get("n", 1)):
            raise RuntimeError(f"fail_first_n: attempt {job['attempts']} fails on purpose")
        return {"worker": job["leased_by"]}
    if job["kind"] == "sleep":
        if job["attempts"] == 1 and payload.get("stall_ms"):
            time.sleep(payload["stall_ms"] / 1000)
        remaining = payload.get("ms", 0) / 1000
        while remaining > 0:
            step = min(remaining, lease_seconds / 3)
            time.sleep(step)
            remaining -= step
            if remaining > 0:
                r = api.post(f"/jobs/{job['id']}/heartbeat", json={
                    "lease_token": job["lease_token"], "lease_seconds": lease_seconds})
                if r.status_code == 409:
                    raise LeaseLost()
        return {"worker": job["leased_by"]}
    raise PermanentJobError(f"no handler is registered for kind {job['kind']!r}")


WORD_COUNT_MAX_CHARS = 10_000


def word_count(text) -> dict:
    if not isinstance(text, str):
        raise PermanentJobError("word_count: payload.text must be a string")
    if len(text) > WORD_COUNT_MAX_CHARS:
        raise PermanentJobError(f"word_count: payload.text has {len(text):,} characters; "
                         f"the limit is {WORD_COUNT_MAX_CHARS:,}")
    return {"words": len(text.split()), "lines": len(text.splitlines())}


def finish(conn: psycopg.Connection, job: dict, result: dict, worker_id: str,
           unfenced: bool = False) -> bool:
    """Completion + side effect, atomically. Returns False if the lease was lost."""
    with conn.transaction():
        if unfenced:
            _complete_without_token_check(conn, job, worker_id)
        elif queue.complete(conn, job["id"], job["lease_token"], result, worker_id) is None:
            return False      # the 'rejected' audit row still commits; no effect is written
        conn.execute("INSERT INTO effects (job_id, worker_id) VALUES (%s, %s)",
                     (job["id"], worker_id))
        return True


def _complete_without_token_check(conn, job, worker_id):
    """NEGATIVE CONTROL for the chaos test only (--unfenced). This is the bug the
    lease token exists to prevent: it lets a zombie worker complete a job again."""
    conn.execute("UPDATE jobs SET state = 'done', lease_token = NULL, "
                 "lease_expires_at = NULL, updated_at = now() WHERE id = %s", (job["id"],))
    queue._event(conn, job["id"], "completed", job["attempts"], worker_id, {"unfenced": True})


MAX_ERROR_CHARS = 4000      # the API rejects longer error strings


def report_failure(api: httpx.Client, job: dict, exc: Exception) -> httpx.Response:
    """Tell the API this attempt failed. Only PermanentJobError asks for no retry;
    for anything else the request is exactly what it always was."""
    body = {"lease_token": job["lease_token"], "error": repr(exc)[:MAX_ERROR_CHARS]}
    if isinstance(exc, PermanentJobError):
        body["permanent"] = True
    return api.post(f"/jobs/{job['id']}/fail", json=body)


def api_client(api_url: str, token: str | None = None) -> httpx.Client:
    """HTTP client for the API, sending the bearer token when there is one."""
    headers = {"Authorization": f"Bearer {token}"} if token else {}
    return httpx.Client(base_url=api_url, timeout=10, headers=headers)


def run(api_url: str, worker_id: str, lease_seconds: float, poll_seconds: float,
        unfenced: bool = False, token: str | None = None,
        kinds: tuple[str, ...] = HANDLER_KINDS,
        should_stop: Callable[[], bool] | None = None) -> None:
    with api_client(api_url, token) as api:
        conn = db.connect()
        try:
            while should_stop is None or not should_stop():
                try:
                    r = api.post("/jobs/claim", json={"worker_id": worker_id,
                                                      "lease_seconds": lease_seconds,
                                                      "kinds": list(kinds)})
                    if r.status_code == 204:
                        time.sleep(poll_seconds)
                        continue
                    if r.status_code == 401:
                        raise SystemExit("the API rejected the token: set LEASEQ_API_TOKEN to the API's token")
                    r.raise_for_status()
                    job = r.json()
                    try:
                        result = handle(job, api, lease_seconds)
                    except LeaseLost:
                        continue
                    except Exception as exc:    # the job failed, not the worker: report it
                        report_failure(api, job, exc)
                        continue
                    try:
                        finish(conn, job, result, worker_id, unfenced)
                    except psycopg.OperationalError:
                        if unfenced:
                            raise
                        conn.close()
                        conn = db.connect()
                        finish(conn, job, result, worker_id, unfenced)
                except httpx.HTTPError:
                    time.sleep(poll_seconds)    # API unreachable; whatever we held will expire
                except psycopg.OperationalError:
                    time.sleep(poll_seconds)    # database connection dropped; reconnect
                    try:
                        conn = db.connect()
                    except psycopg.OperationalError:
                        pass
        finally:
            conn.close()


def main() -> None:
    p = argparse.ArgumentParser(description="leaseq worker")
    p.add_argument("--api", default="http://127.0.0.1:8000")
    p.add_argument("--worker-id", required=True)
    p.add_argument("--lease-seconds", type=float, default=30)
    p.add_argument("--poll-seconds", type=float, default=0.2)
    p.add_argument("--unfenced", action="store_true",
                   help="negative control for the chaos test: skip the lease-token check")
    a = p.parse_args()
    # The token comes from the environment only, never the command line, so it
    # does not show up in `ps` output or shell history.
    stopping = False

    def request_stop(_signum, _frame):
        nonlocal stopping
        stopping = True

    # A signal stops the next poll. The current handler keeps its ordinary
    # heartbeat, completion, and failure behavior until it returns.
    signal.signal(signal.SIGTERM, request_stop)
    run(a.api, a.worker_id, a.lease_seconds, a.poll_seconds, a.unfenced,
        os.environ.get("LEASEQ_API_TOKEN"), should_stop=lambda: stopping)


if __name__ == "__main__":
    main()
