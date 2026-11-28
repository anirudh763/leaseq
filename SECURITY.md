# Security policy

## Maintenance status

Public beta, maintained by one student; best effort. There is no support
agreement, no guaranteed response time and no bug bounty. leaseq is a
reference implementation at demo scale and is not meant for production use.

## Supported versions

Only the latest release and the `main` branch get fixes. `GET /healthz`
shows the running version.

| Version | Supported |
|---|---|
| 0.1.x | yes (best effort) |
| older commits | no |

## Security contact: reporting a vulnerability

Please report privately: on the repository page, open the **Security** tab
and choose **Report a vulnerability** (GitHub private vulnerability
reporting). Do not put details of a vulnerability in a public issue. Only if
that button is missing, open an issue titled "Security report, please contact
me" with no details, and I will reply with a private way to send them.

Include the commit or version (`GET /healthz` shows it), the request or
steps that show the problem, and what you expected to happen. Fixes get a
test that fails without them. See the [security reference](handbook/REFERENCE.md#security) for existing protections.

## In scope

- The HTTP API in `leaseq/api.py` and `leaseq/security.py`: bearer-token
  checks, the request body limit, input validation, error responses.
- Lease-token checks in `leaseq/queue.py` and `leaseq/schema.sql`: anything that
  lets a worker whose lease was re-issued or cancelled record a result, or
  that edits the append-only `job_events` log through the API.
- The dashboard (`leaseq/dashboard/`): script injection through job data,
  token leakage (the token must stay in page memory and the Authorization
  header only), the Content-Security-Policy.
- `docker-compose.yml`, the `Dockerfile` and `scripts/up.sh` as shipped: the
  token handling in `.env`, published ports, the container user.

## Request admission

The API uses in-memory token buckets per process. Defaults are 60,000 requests
per minute for authenticated clients and 120 per minute for unauthenticated
clients; health probes use a separate bounded 120-per-minute map. The API
returns `429` with `Retry-After` when a bucket is exhausted. Client identity
comes from the ASGI connection address; forwarded headers are ignored. These
limits reset on process restart and are not distributed quotas, tenant
isolation or a spending cap. They do not apply to static dashboard files.

## Out of scope

- Anything that needs the API token already: the token is one shared secret
  with full rights (see [limitations](handbook/REFERENCE.md#limitations)).
- Plain HTTP between client and API. leaseq does not serve TLS; put a reverse
  proxy in front of it if it is reached over a network.
- `LEASEQ_PUBLIC_READ=1` exposing job payloads: that is what it is documented to do.
- Distributed rate limiting and audit-log growth from wrong lease tokens.
  The API's local per-process rate buckets do not protect across replicas.
- A database superuser disabling the audit trigger.
- The demo worker kinds and `leaseq.demo`, which do no real work.
