# Stage 4 — Durability and submission-path audit

Date: 2026-12-31
Branch: `work/school-links-tenant-scale`
Scope: read-only audit of the existing upload, grading queue, and persistence paths.
Safety: no production writes, no live Firestore changes, no main-branch changes.

## Executive result

The current upload/grade path is **not durable enough to claim safe concurrent submission acceptance or multi-instance queue processing**. Do not enable school-student submission traffic or run a 5,000-concurrent-user test against this path yet.

## Verified findings

### 1. Uploads are held in process memory

In `server.ts`, Multer uses `memoryStorage()`, with a per-file limit of 100 MiB and up to 100 files. The same file parser is used by roster, assignment, and other upload endpoints. The configuration does not define a smaller aggregate request/file-count budget for the assignment endpoint.

Consequences:
- The theoretical per-request buffer allowance can be extremely large (up to 100 × 100 MiB before other request overhead).
- Concurrent uploads multiply memory pressure.
- A process restart or instance termination loses any unpersisted upload bytes.
- The current code has no private object-storage upload receipt or checksum-verified finalize protocol.

### 2. Queue execution is process-local

In `server/jobQueueManager.ts`, `workspaceQueues` is a module-level `Map`. Pump scheduling, active-worker counts, and per-workspace job state are held in memory. This coordinates only one running Node process.

Consequences:
- Two server instances can independently schedule work for the same workspace.
- There is no shared atomic worker claim or lease owner/expiry protocol in the grading queue.
- Local concurrency controls do not enforce a global limit across instances.

### 3. Persisted job documents are summaries, not resumable work records

`workspaceStore.ts` persists `GradingJobSummary` snapshots under `workspaces/{uid}/gradingJobs`. The snapshot does not include the remaining parsed units, source object references, roster/template snapshot, link cache, or worker cursor required to reconstruct a running job.

On hydration, `getWorkspaceJobsSnapshot` converts persisted `running`, `queued`, and `waiting_quota_reset` jobs to `cancelled`, with a restart message. It does not resume the job.

Consequences:
- The queue status is durable, but the work payload and execution cursor are not.
- A process restart can leave partially processed work cancelled rather than recovered.
- The current behavior is safer than silently replaying incomplete in-memory tasks, but it is not durable queue recovery.

### 4. Submission acceptance is not idempotent

The current `POST /api/jobs/assignments` route accepts multipart files and calls `enqueueAssignmentJobs`. The route does not require a client requestId/idempotency key and does not create an atomic idempotency record tied to a durable submission receipt.

The queue job ID is generated after parsing/partitioning; it is not a stable client retry key. A network timeout followed by a client retry can therefore enqueue the same logical upload more than once.

### 5. Destructive replacement happens before durable acceptance

In `enqueueAssignmentJobs`, when `replaceExisting` is true for a non-supplemental task, `clearSubmissionsForClasses` runs before file parsing and queue completion. If parsing/enqueue later fails, the earlier submissions may already have been cleared. This path requires a separate audited correction/versioning design before it can be used as a durable submission workflow.

### 6. Existing per-process locks are not distributed locks

The grading lock and queue worker state use process-local `Set`/`Map` structures. They do not coordinate between server instances and must not be treated as cross-instance concurrency guarantees.

## Required Stage 4 implementation gates

Do these in order, with emulator tests before any non-production integration:

1. Select and configure private object storage for binary files. Do not store large file bytes in Firestore. Define immutable object paths, content hash, size/type validation, retention, and access policy.
2. Implement upload-intent creation with server-derived tenant/actor scope, bounded quotas, short-lived signed upload authorization, and a stable client-generated requestId.
3. Implement finalize in a Firestore transaction. It must verify object existence, size, checksum, assignment ownership/status/deadline, and idempotency key. Same key + same payload returns the same receipt; same key + different payload returns conflict.
4. Return accepted status only after the finalize transaction commits. AI grading must be downstream and must not undo an accepted submission.
5. Implement durable queue documents with atomic claim, lease owner, lease expiry, heartbeat, bounded retry with exponential backoff and jitter, dead-letter state, and idempotent result commit.
6. Add emulator tests for concurrent finalize/replay, interrupted upload, object missing/hash mismatch, two workers racing to claim, lease expiry/reclaim, retry exhaustion, and duplicate grade commit.
7. Only then add a controlled staging integration test and measure resource use.

## Platform decision still required before binary implementation

The repository has Firebase Admin + Firestore, but no configured object-storage provider or private bucket lifecycle in the current implementation. Firestore alone is not the right place to store student binary uploads. Do not invent a bucket name or silently create production storage resources.

## Explicit non-claims

- This audit does not prove 5,000 concurrent users.
- This audit does not certify the current upload route for student submissions.
- No production Firebase, GAS, or live school data was modified.
