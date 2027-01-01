# H-02 — Durable Worker Scheduler

Status: implementation and emulator coverage on the staging branch; runtime activation is pending the H-08 runtime decision.

## Contract

1. `POST /api/uploads/submit` persists a durable job and returns its receipt. The existing in-process worker kick remains a latency optimization only; it is not the recovery guarantee.
2. A separate scheduler calls `POST /api/internal/durable-worker`. The route is registered before Firebase user authentication and accepts only a server-to-server bearer secret.
3. The secret is supplied through the runtime environment variable `DURABLE_WORKER_SECRET`; it must contain at least 32 characters. Missing/weak configuration returns HTTP 503. Invalid credentials return HTTP 401. Comparison uses `crypto.timingSafeEqual`.
4. The dispatcher scans the Firestore collection group `durableGradingQueue` for due `queued` / `retry_wait` jobs and expired `running` leases. It derives the workspace UID only from the queue document's parent path and runs a bounded worker cycle for each discovered workspace.
5. Existing transactional claims, heartbeat, lease expiry, fencing token, idempotent result write, retry/backoff, and dead-letter behavior remain authoritative. The dispatcher does not accept a UID, school ID, job ID, or payload from the HTTP caller.
6. Firestore collection-group indexes are declared for `status + availableAtMs` and `status + leaseUntilMs`.

## Scheduler

`.github/workflows/durable-worker-scheduler.yml` is configured for a five-minute schedule and manual dispatch. It calls the protected endpoint over HTTPS and never prints the secret.

Required GitHub repository configuration:
- Variable: `SISKOR_DURABLE_WORKER_URL` — base URL of the deployed Express API, without an API path.
- Secret: `DURABLE_WORKER_SECRET` — same high-entropy value configured as the Express runtime environment variable `DURABLE_WORKER_SECRET`.

The workflow must run from the repository's default branch for GitHub scheduled events to activate. The API URL must point to the actual deployed Express backend. Neither condition is assumed to be true by this branch-only implementation.

## Verification

- `scripts/test-durable-worker-dispatcher-emulator.ts` enqueues a job, discovers the workspace via collection-group query, executes the worker cycle with an isolated processor, and verifies the durable job reaches `completed`.
- Existing durable queue and worker tests continue to cover concurrent claims, lease recovery, stale fencing-token rejection, retry, idempotent result persistence, and completion.
- CI must pass before H-02 can be marked code/CI complete.

## Explicit limitation

This patch does not deploy Express, configure GitHub repository variables/secrets, or enable a scheduler against production. The audit establishes that the code now has an independent scheduled entry point and a scheduler definition. Actual guaranteed processing in the live environment remains contingent on H-08 identifying and approving the runtime, deploying this branch's backend, and configuring the two scheduler settings. No production, GAS, Firebase project configuration, or protected assessment module was changed.
