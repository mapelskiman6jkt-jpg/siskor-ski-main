# Student Submission Readiness Gate Audit

Audit date: 2026-12-31  
Branch: `work/school-links-tenant-scale`  
Scope: static source inspection of `server.ts`, `server/schoolTenantService.ts`, `server/jobQueueManager.ts`, `server/workspaceStore.ts`, and the school invite pages. No production data or deployment was touched.

## Executive finding

**Not ready to distribute student task-submission links.** The current school invite flow is an account-membership invitation, not a student task-submission portal. It can enroll a Firebase-authenticated user into a school membership, but the inspected frontend does not provide a student task list, task-specific upload form, submission receipt, retry/resume flow, or student-facing submission status.

The main application API is protected by Firebase authentication, but the inspected main routes generally use `req.actorUid` and UID-scoped workspaces without resolving the user's active school membership or role. Therefore, the presence of a school invite does not yet make the existing gradebook, roster, rubric, assessment, or queue APIs school-tenant safe.

## Evidence from the current source

### 1. Existing invitation flow

- `server.ts` mounts `requireAuth` for `/api`, then registers `registerSchoolTenantRoutes`.
- `POST /api/school-tenant/invites` creates a school membership invite for role `teacher` or `student`.
- The invite uses a random token; only its SHA-256 hash is stored. The raw token is placed in the URL fragment.
- `POST /api/school-tenant/redeem` is used by `src/SchoolTenantPages.tsx` to establish school membership.
- `src/main.tsx` routes `/join/:uuid` and `/school-admin/invites`, while all other paths still route to the legacy `App`.
- This is a join/invitation route, not a task assignment or submission route.

### 2. Existing authenticated API route families

The following route families are currently mounted behind Firebase token authentication, but the route handlers inspected use `req.actorUid` and existing UID-scoped stores rather than a resolved `TenantContext` and school-role authorization:

- `/api/workspace/*`
- `/api/jobs/*`
- `/api/rubrics/*`
- `/api/question-bank/*`
- `/api/rosters/*`
- `/api/assignments/*`
- `/api/asas/*`
- `/api/assessments/*`
- `/api/export/*`
- `/api/ai-command`

Authentication proves the Firebase identity; it does not by itself prove active school membership, assigned class access, or student ownership of a record.

### 3. No student-facing task submission route found in the inspected server route list

The inspected `server.ts` route list contains teacher/workspace upload, grading, replacement, deletion, recalculation, and export endpoints. It does not expose a student-facing task flow with:
- published task lookup scoped to the student's active school/class;
- a server-issued task submission authorization;
- authenticated student upload or approved Drive/Canva link submission;
- duplicate-safe submission receipt and status;
- student-only view of their own submission;
- resumable upload / retry behavior;
- teacher review queue tied to the same submission record.

The existing `/api/jobs/assignments` endpoint is a teacher-side grading queue upload endpoint, not a student submission endpoint.

### 4. Concurrency and durability blockers

- `server/jobQueueManager.ts` keeps active workspace queue state in a process-local `Map`.
- It uses process-local worker scheduling and per-UID job concurrency limits. That does not coordinate multiple server instances.
- Queue task units can carry in-memory `Buffer` objects. In-memory uploads cannot be recovered after a process restart unless durable object storage references are persisted.
- Job snapshots are persisted, but a snapshot alone is not a durable work queue or a proof that unfinished units can resume safely.
- `server/workspaceStore.ts` uses a process-local `Map` for class write locks. It cannot prevent conflicting writes across multiple server instances.
- No verified load-test evidence for 5,000 concurrent active users was found in this source inspection.

## Five remaining readiness gates

| Gate | Work required | Exit criteria |
|---|---|---|
| 1. School identity and invitation foundation | Finish school provisioning and invite lifecycle tests; validate expiry, revocation, cross-school rejection, duplicate redemption, and inactive-school behavior. | Automated positive and negative tenant-isolation tests pass; no client-selected school identity is trusted. |
| 2. Tenant authorization and shared school data | Add server-side tenant context and role/class authorization to every relevant route; define shared school records versus private user records; implement compatibility reads/migration without breaking existing UID workspaces. | Every route has an explicit role/scope policy; teacher A and teacher B can access authorized shared school data; other schools and unauthorized classes are denied; existing legacy data remains intact. |
| 3. Student task and submission portal | Implement task publishing/assignment, student task page, task-specific submission endpoint, safe file/link validation, duplicate/idempotency protection, receipt, status, retry/resume, and teacher review linkage. | A real student account can only see assigned tasks and submit only for itself; repeated requests do not create duplicate submissions; teacher can verify received work and evidence. |
| 4. Durable ingestion and grading infrastructure | Store uploaded files in durable object storage; persist queue manifests and artifact references; add leases, distributed idempotency/locking, bounded concurrency, retry/backoff, dead-letter handling, and restart recovery. | Kill/restart and multi-instance tests show no accepted submission is lost or graded twice; backpressure and quotas are visible; no dependence on process memory for accepted work. |
| 5. Security, reliability, and load acceptance | Run automated route/tenant tests, file-security tests, browser/device tests, failure-injection tests, and staged load tests with realistic file sizes and AI quotas. Verify production configuration and monitoring only after approval. | Zero cross-school/student data leakage; no lost accepted submissions; measured throughput and latency meet an agreed target; operational alerts and recovery procedures are ready. |

## Capacity warning

A target of 5,000 simultaneous active users cannot be inferred from code review or a successful build. It must be measured under the intended hosting tier, Firestore/Storage quotas, file sizes, upload patterns, grading-provider limits, and worker count. The current in-memory queue and locks are blockers for a multi-instance high-concurrency deployment.

A safe rollout should begin with a controlled pilot and a measured concurrency target, then increase load in stages. Do not publish a mass student link until Gate 3 and Gate 4 are complete and Gate 5 passes.

## Current completion assessment

- School invitation and membership foundation: **partially implemented; requires automated verification and integration**.
- School-wide tenant authorization: **not complete**.
- Student task/submission portal: **not present in the inspected route/UI flow**.
- Durable multi-instance submission and grading queue: **not complete**.
- Load/security acceptance: **not evidenced**.

**Decision: NO-GO for student mass distribution at this time.** Keep the branch isolated. Do not merge or deploy this work to production until all five gates are satisfied and the owner explicitly approves deployment.
