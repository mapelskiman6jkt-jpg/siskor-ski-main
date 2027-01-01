# Durable Grading Queue — Design and Migration Plan

## Status

Design-only follow-up. This document records the verified current implementation and defines a safe migration contract. It does not change runtime queue behavior, Firestore data, uploaded files, or production deployment.

## Verified current behavior

- `InternalGradingJob.remainingUnits` is held in process memory as `QueueUnitTask[]`.
- A `QueueUnitTask` contains an `ExtractedAssignmentUnit`; that unit can contain a Node.js `Buffer` for uploaded images/PDFs, or a URL, plus student/class hints and timestamp evidence.
- `serializeJobSummary()` persists only the user-facing summary. It does not serialize remaining tasks, source buffers, worker leases, or per-task durable state.
- Worker execution removes a task from `remainingUnits` before evaluation. A successful item is saved with `saveSingleStudentSubmissionRealtime()`. A non-quota error attempts to save an `empty_not_verified` result. Quota exhaustion puts the current task back in the in-memory queue.
- On hydration after restart, persisted jobs in `running`, `queued`, or `waiting_quota_reset` are converted to `cancelled`; `remainingUnits` is initialized empty.
- Uploaded file bytes are parsed into units before the job is queued. The queue currently has no durable object-storage reference for each source file or extracted binary unit.
- The class write lock is an in-process map. It does not coordinate multiple server instances.
- The workspace assessment store persists completed submission results in Firestore. This is not equivalent to durable task intake or durable retry state.

## Required architecture

### 1. Durable intake before acknowledging queue acceptance

1. Assign an immutable `jobId`, `taskId`, `sourceArtifactId`, and request idempotency key at intake.
2. Upload each original file to private object storage (Firebase Storage / Google Cloud Storage) before acknowledging acceptance.
3. Record object path, content type, byte size, SHA-256 checksum, original filename, uploader UID, school/workspace ID, and upload timestamp in a Firestore artifact manifest.
4. Parse from the stored object. Each extracted unit must refer to a durable artifact object and a stable byte range or derived-object path; never depend on a process-local Buffer for restart recovery.
5. Create job and task manifests in Firestore before returning a successful queued response. If object upload or manifest creation fails, return a clear intake failure and do not claim the task was queued.

### 2. Firestore data model

Suggested hierarchy (names are provisional and must be reconciled with the final school-tenant data model):

- `workspaces/{uid}/gradingJobs/{jobId}`
  - immutable owner/workspace reference, class, rubric snapshot/version, counts, lifecycle status, timestamps, schema version, intake idempotency key.
- `workspaces/{uid}/gradingJobs/{jobId}/tasks/{taskId}`
  - task status, artifact reference, parsed unit metadata, student/class mapping evidence, timestamp candidates, attempt count, next retry time, lease owner/token/expiry, last error code, result submission ID.
- `workspaces/{uid}/gradingArtifacts/{artifactId}`
  - private storage object path, checksum, size, MIME type, owner/workspace, retention and lifecycle metadata.
- `workspaces/{uid}/gradingJobs/{jobId}/events/{eventId}`
  - append-only audit events for accepted, claimed, retried, completed, dead-lettered, cancelled, and recovered transitions.

Do not place file bytes or base64 payloads in Firestore documents. Keep documents comfortably below Firestore document-size limits and use bounded task batches.

### 3. Task lifecycle

Use explicit states:

`accepted -> queued -> leased -> processing -> completed`

Retryable failure:

`processing -> retry_wait -> queued`

Permanent or exhausted failure:

`processing -> dead_letter`

Cancellation:

`queued/retry_wait -> cancelled`

A worker must claim a task transactionally only when it is eligible and its prior lease is absent or expired. Claim writes a fresh random lease token, worker ID, lease expiry, and increments attempt count. Completion must verify the same lease token so an expired worker cannot overwrite a newer worker's result.

### 4. Idempotency and duplicate-grade prevention

- Intake idempotency: same authenticated owner + same idempotency key returns the original job and does not create duplicate tasks.
- Task idempotency: stable task ID derived from job ID and extracted-unit identity; never derive it from a mutable display filename alone.
- Result idempotency: persist a task completion marker and submission result with a transaction or equivalent compare-and-set guard. Replaying a completed task must return its stored result, not grade and append a second submission.
- Submission identity must preserve existing replacement/supplemental semantics. Do not silently change how replacement submissions are identified.
- Result persistence and task completion must be designed as one recoverable operation. If separate writes are unavoidable, use a durable outbox/reconciliation state so a crash between writes is repairable.

### 5. Restart recovery

At process startup and periodically:
- Find queued tasks and tasks whose leases have expired.
- Requeue expired leased/processing tasks only if no durable completed result exists.
- Verify the source artifact exists and its checksum matches before retrying.
- Rehydrate roster/template/rubric using versioned durable references or immutable snapshots, not stale in-memory objects.
- Recover quota-waiting tasks without marking them completed or cancelled.
- Keep completed tasks terminal and never grade them again.
- Emit audit events and metrics for every recovery action.

### 6. Multi-instance coordination

- In-memory maps may remain as performance caches only; they cannot be the source of truth for queue ownership, class locking, or task completion.
- Use Firestore transactions/leases for distributed task claims.
- Replace or supplement the in-process class write lock with a distributed per-class concurrency strategy. Prefer task-level idempotent writes and transactions over a long-held distributed lock.
- Enforce workspace/school authorization on every job, task, artifact, and result operation. A UID or school ID supplied by the browser is not authoritative.

### 7. Retry policy and operational controls

- Retry transient network, storage, and provider failures with exponential backoff and jitter.
- Treat quota cooldown as a retryable state with a persisted `nextAttemptAt`; do not spin workers every minute across all tasks.
- Distinguish invalid source, unreadable work, provider quota, provider transient error, permanent parse failure, and internal error.
- Add bounded attempts, dead-letter review, manual retry, cancellation, and retention cleanup.
- Never convert an infrastructure failure into a score of zero. Preserve `null` / needs-review semantics for unverified work.

## Safe implementation sequence

1. Add artifact storage adapter and configuration checks; test upload, download, checksum, access isolation, and cleanup in a non-production environment.
2. Add durable job/task manifest repository and unit tests. Do not switch workers yet.
3. Add idempotent task claim/lease/completion primitives and transaction tests.
4. Add a shadow-write mode that writes manifests while the existing queue remains authoritative; compare counts and checksums without grading twice.
5. Add a controlled feature flag for a single test workspace. Verify crash/restart, lease expiry, quota pause/resume, duplicate requests, cancellation, and partial failures.
6. Migrate worker execution only after all recovery tests pass. Keep a rollback switch and preserve existing result records.
7. Run concurrency/load tests with recorded infrastructure limits and metrics before making capacity claims.

## Required acceptance tests

- Server termination after intake but before first task: every task remains queued after restart.
- Termination after claim but before grading: expired lease is recovered once.
- Termination after grading but before result persistence: retry produces one durable result.
- Termination after result persistence but before task completion marker: reconciliation recognizes the result and does not append a duplicate.
- Two workers race to claim one task: exactly one valid lease wins.
- Old worker completes after lease expiry: stale lease token is rejected.
- Quota exhaustion and recovery: tasks remain pending and resume without duplicate grades.
- Missing/corrupt source artifact: task becomes a visible review/dead-letter item; no fabricated score.
- Cross-workspace artifact/job/task access: denied.
- Repeated intake request with same idempotency key: one job only.
- Cancellation during active work: no new tasks claimed; already committed results remain intact.
- Multi-instance class writes: no lost updates or duplicate submissions.

## Scale validation

No fixed concurrent-user capacity is asserted by this design. Before claiming support for 5,000 concurrent users, run staged load tests (for example 100, 500, 1,000, then higher) against the actual deployment and record:
- accepted submissions per second and queue growth/drain rate;
- p50/p95/p99 intake and result-save latency;
- HTTP error and retry rates;
- Firestore transaction contention, reads/writes, and quota;
- object-storage throughput and failures;
- worker CPU/memory and provider concurrency/quota;
- duplicate result count, lost-task count, and recovery time after forced restart.

A test is not passed unless accepted task count equals completed + queued + retry_wait + processing + dead_letter + cancelled, with every terminal result reconciled and no unexplained missing task.

## Explicit non-goals of this document

- No changes to existing grading rubric, deadline logic, similarity scoring, parsers, exports, or protected modules.
- No production Firebase/GAS changes, no schema migration, and no deployment.
- No claim that the current queue is durable or that the application is ready for 5,000 concurrent users.
