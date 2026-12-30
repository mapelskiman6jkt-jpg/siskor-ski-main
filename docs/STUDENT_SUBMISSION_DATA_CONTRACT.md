# Student Submission Data Contract and Activation Design

Date: 2026-12-31
Branch: `work/school-links-tenant-scale`
Status: design contract only. No student submission endpoint, Storage bucket, or production data migration is activated by this document.

## 1. Non-negotiable ownership rules

1. Firebase ID token is used only to establish the authenticated UID.
2. Server resolves the active school membership from `schoolMemberships/{uid}`; request bodies and query strings never establish school, role, class, or student identity.
3. A student membership must be bound to one server-owned roster identity before the student can read tasks or submit work. School membership alone is not enough.
4. A student can read only tasks assigned to the bound class and can read only their own submission receipts and evidence.
5. A teacher can read or grade submissions only for classes assigned to that teacher. School Admin can manage school-wide policy and assignments, subject to audit.
6. Legacy `workspaces/{uid}` data remains untouched until a separate, reviewed migration/compatibility plan is approved.

## 2. Student account activation prerequisite

Current invite redemption assigns a school and role, but does not bind a student UID to a roster student record or class. Therefore, the current student invite must not be treated as sufficient authorization to submit work.

Before student task access is enabled, add a one-time student activation flow:

- Authorized teacher/admin selects a roster record and issues a high-entropy, single-use activation code.
- Store only a cryptographic hash, with schoolId, classId, rosterStudentId, expiry, status, issuer UID, and use count.
- Student signs in and redeems the code. Server transaction verifies active school, code hash, expiry, unused status, and that the roster record is not already bound to a different UID.
- Server writes the immutable binding to the membership/profile record and consumes the code in the same transaction.
- Revoke/reset requires an authorized admin action, reason, and audit log. Never accept a client-supplied rosterStudentId as proof of identity.

Proposed membership extension:
```ts
{
  uid: string,
  schoolId: string,
  role: 'student',
  status: 'active',
  studentProfileId: string,
  classId: string,
  boundAt: Timestamp,
  activationCodeId: string
}
```

The roster record should hold a binding reference or a separate mapping should enforce uniqueness. Do not duplicate full student PII in authentication claims.

## 3. Firestore ownership model

Proposed paths (not yet created):

- `schools/{schoolId}/classes/{classId}`
- `schools/{schoolId}/tasks/{taskId}`
- `schools/{schoolId}/tasks/{taskId}/submissions/{submissionId}`
- `schools/{schoolId}/tasks/{taskId}/submissionKeys/{keyHash}`
- `schools/{schoolId}/studentActivations/{activationId}`
- `schools/{schoolId}/auditLogs/{eventId}`

Task document minimum fields:

```ts
{
  schoolId: string,
  classId: string,
  title: string,
  description?: string,
  status: 'draft' | 'published' | 'closed' | 'archived',
  opensAt: Timestamp,
  deadlineAt: Timestamp,
  allowedKinds: Array<'file' | 'url'>,
  allowedMimeTypes: string[],
  maxFileBytes: number,
  maxFiles: number,
  allowResubmission: boolean,
  createdBy: string,
  createdAt: Timestamp,
  updatedAt: Timestamp,
  version: number
}
```

Submission document minimum fields:

```ts
{
  schoolId: string,
  taskId: string,
  classId: string,
  studentProfileId: string,
  studentUid: string,
  status: 'accepted' | 'queued' | 'processing' | 'graded' |
          'needs_review' | 'retryable_error' | 'rejected',
  submittedAt: Timestamp,
  idempotencyKeyHash: string,
  attempt: number,
  sourceKind: 'file' | 'url',
  originalName?: string,
  mimeType?: string,
  byteSize?: number,
  storageObjectPath?: string,
  submittedUrl?: string,
  contentHash?: string,
  receiptCode: string,
  createdAt: Timestamp,
  updatedAt: Timestamp
}
```

The receipt returned to the student should expose only their own submission ID, receipt code, server timestamp, task label, and current status. Do not expose internal Storage paths, other students, grading prompts, rubric answer keys, or provider configuration.

## 4. File storage contract

Before file submission is implemented, confirm the exact Firebase Storage bucket and service-account permissions. The current Firebase Admin wrapper initializes Auth and Firestore but does not expose Storage. Do not guess a bucket name.

After bucket configuration is verified, store objects under a server-generated path such as:

`schools/{schoolId}/tasks/{taskId}/submissions/{submissionId}/{objectId}`

Requirements:

- Validate MIME type by inspecting file content, not only client filename or Content-Type.
- Enforce size/count limits before accepting a submission.
- Generate object IDs server-side; sanitize display filenames separately.
- Keep objects private; do not create public download URLs.
- Persist object metadata and hash in Firestore.
- Verify Storage object ownership against the submission document before reads/deletes.
- Clean up orphaned uploads using a scheduled reconciler; never delete an accepted object merely because a client retry timed out.

## 5. Submission endpoint contract

Proposed routes (not active):

- `GET /api/student/tasks`: list only published tasks assigned to the server-bound class and within permitted visibility dates.
- `GET /api/student/tasks/:taskId`: return the student's permitted task projection.
- `POST /api/student/tasks/:taskId/submissions`: accept one file or an allowed URL; require idempotency key.
- `GET /api/student/submissions/:submissionId`: owner-only receipt/status.
- `POST /api/student/submissions/:submissionId/retry`: owner-only retry of the same logical submission.
- `GET /api/teacher/tasks/:taskId/submissions`: teacher/admin class-scoped, paginated listing.
- `GET /api/teacher/submissions/:submissionId`: teacher/admin class-scoped evidence access with audit.

The server derives UID, schoolId, classId, and studentProfileId from verified context and membership binding. It rejects any conflicting client-supplied identity fields.

## 6. Idempotency and receipt semantics

- Require a cryptographically random client idempotency key per logical submission.
- Store only a hash of the key under the task scope.
- A retry with the same key and same content hash returns the original receipt; it must not create another accepted submission.
- Reuse of the same key with different content returns HTTP 409.
- A new key is allowed only when task policy allows resubmission; prior submissions remain auditable.
- The server issues a receipt only after the durable Firestore record and private object reference are committed. If object upload succeeds but Firestore commit fails, mark/clean the orphan safely; do not tell the student that the submission was accepted.
- Return explicit states: accepted, processing, graded, needs_review, retryable_error, rejected. Never convert transient infrastructure errors into a fake accepted state.

## 7. Deadline and resubmission enforcement

- Use server time in Asia/Jakarta for deadline decisions, not device time.
- Persist the exact server-received timestamp.
- Reject late submissions with a clear status and policy reason; do not silently backdate.
- Date-only, malformed, or ambiguous deadlines must be rejected at task publication until normalized to an explicit timestamp and timezone.
- If a teacher manually grants an exception, require reason, actor UID, timestamp, and audit record.

## 8. Durable processing handoff

The submission API must not call Gemini grading synchronously. It should:

1. Commit accepted submission metadata and durable artifact references.
2. Create a durable queue/outbox record in the same Firestore transaction where possible.
3. Return the immutable receipt.
4. Let workers claim work using leases and fencing/version tokens.
5. Recover expired leases after process restart.
6. Use bounded retries with backoff and a dead-letter state.
7. Preserve original evidence even when parsing/grading fails.
8. Make grading idempotent by submission ID + grading version.

The existing in-memory queue in `server/jobQueueManager.ts` is not a substitute for this contract and must not be used as the only durable record of student submissions.

## 9. Required tests before enabling student links

- Student without membership -> 403.
- Student with school membership but no roster binding -> 403.
- Student A requests Student B's task/submission -> denied.
- Student submits to a task from another school or class -> denied.
- Teacher from another school or unassigned class -> denied.
- Suspended school, revoked activation, closed task, and expired deadline -> denied.
- Forged schoolId/classId/studentProfileId/UID in body -> ignored or rejected.
- Duplicate idempotency key + same content -> same receipt.
- Duplicate idempotency key + different content -> 409.
- File MIME spoofing, oversized file, too many files, malicious filename -> rejected.
- Worker restart after durable acceptance -> submission remains recoverable.
- Storage upload succeeds but Firestore write fails -> no false receipt; orphan reconciliation succeeds.
- Concurrent submissions at the configured target load -> no duplicate receipt, cross-tenant access, or lost accepted work.

## 10. Release gate

Do not distribute student submission links until all of the following are true:

- Student UID-to-roster/class binding exists and is tested.
- Storage bucket and private object permissions are verified.
- Tenant authorization is enforced on every student/teacher route.
- Durable queue/outbox and recovery are implemented.
- Deadline and idempotency behavior pass automated tests.
- Security negative tests pass.
- Load tests pass at the agreed concurrency and payload size.
- Backup/restore and orphan cleanup are tested.
- Existing legacy workspace and grading regression tests pass.
