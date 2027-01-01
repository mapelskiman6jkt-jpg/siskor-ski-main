# Stage 4 — Durable queue primitives (partial implementation)

Date: 2026-12-31
Branch: `work/school-links-tenant-scale`

## Implemented on the development branch

New module: `server/durableQueueStore.ts`

- Idempotent enqueue receipt keyed by stable requestId and payload SHA-256.
- A reused requestId with a different payload hash returns conflict.
- An inconsistent idempotency/job record pair is rejected for operator review.
- Firestore transaction-based worker claim prevents two workers from claiming the same unexpired job.
- Lease owner and lease expiry support recovery after worker/server interruption.
- Heartbeat extends only the current owner's valid lease.
- A stale worker cannot commit after another worker reclaims the expired lease.
- Result hash makes repeated completion of the same result idempotent.
- Retry uses bounded exponential backoff with jitter; attempts are capped and then move to dead-letter status.

New emulator test: `scripts/test-durable-queue-emulator.ts`

Covers:
- repeated enqueue with same request ID and payload;
- conflict for same request ID with different payload;
- two workers racing to claim;
- lease ownership and heartbeat;
- reclaim after lease expiry;
- rejection of stale worker completion;
- idempotent result commit;
- retry delay and not-before claim behavior.

CI now runs the new test with Firestore Emulator.

## Critical integration boundary

These primitives are **not yet wired into the existing grading pipeline**. The current grading engine still depends on in-memory file buffers, parsed task units, rosters, link cache, and per-process worker state. Replacing only the queue's visible status would risk accepting a job whose actual work cannot be reconstructed after restart.

Therefore:
- Existing `POST /api/jobs/assignments` and `POST /api/assignments/grade` routes remain unchanged.
- No claim is made that submissions are now durable or that jobs automatically resume.
- Do not route student traffic to these primitives yet.

## Remaining Stage 4 gates

1. Select private object storage and establish bucket policy, lifecycle, and costs.
2. Add upload intent + signed upload authorization, immutable object key, content hash, and quota checks.
3. Add transactional finalize receipt; only return accepted after object verification and Firestore commit.
4. Persist a reconstructable grading work manifest (not raw file bytes in Firestore), including immutable roster/rubric/deadline snapshots and per-unit cursor.
5. Integrate durable queue claims/leases with the grading worker and make result writes idempotent.
6. Test interrupted uploads, duplicate finalization, worker crash/reclaim, retry exhaustion, and no duplicate student result.
7. Run staging integration and resource/load tests only after the above.

## Safety

No production Firebase/GAS data, live buckets, or secrets were changed. `main` was not modified. PR #11 remains draft and unmerged.
