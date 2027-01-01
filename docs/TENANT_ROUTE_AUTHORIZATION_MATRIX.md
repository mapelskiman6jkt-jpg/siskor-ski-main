# API Tenant Authorization Matrix

Audit date: 2026-12-31  
Branch: `work/school-links-tenant-scale`  
Status: design/audit only. No route middleware was changed by this document.

## Authentication versus authorization

The current `requireAuth` middleware validates a Firebase ID token and derives `req.actorUid` from its decoded UID. That is identity authentication. A school-scoped endpoint must additionally resolve the active membership and school status from server-owned Firestore records, then enforce role and class assignment. A client-provided `schoolId`, `className`, `studentKey`, or role is never proof of permission.

The current `requireTenantContext` and `requireTenantRole` helpers exist. The school tenant invitation and roster-import review routes are mounted behind these checks; the legacy workspace, grading, rubric, roster and export routes remain UID-workspace scoped. Do not apply tenant middleware globally until the legacy-to-school data compatibility layer is ready.

## Current route inventory

All routes below are currently behind `requireAuth` except the health endpoint and the Google OAuth callback, which are deliberately registered before the global API authentication middleware.

| Route | Current purpose | Required future authorization | Migration note |
|---|---|---|---|
| `GET /api/health` | Service health/config status | Public but disclose no secrets or sensitive configuration | Branch update now removes Gemini configuration counts/rotation stats from the public response; verify through CI and production-like smoke test before release |
| `GET /api/integrations/google/callback` | OAuth callback | Public callback with single-use, short-lived state bound to UID | Keep callback exception; validate state and redirect allowlist |
| `GET /api/integrations/google/connect` | Start integration | Active teacher/admin membership and owner UID | Integration credentials remain user-private |
| `GET /api/integrations/google/status` | Read integration status | Owner UID; school admin must not automatically see credentials | Keep user-private |
| `DELETE /api/integrations/google` | Remove integration | Owner UID, explicit confirmation | Keep user-private |
| `GET /api/workspace/bootstrap` | Load legacy workspace | Legacy owner during transition; new school app needs role-scoped school bootstrap | Do not switch to school path until adapter exists |
| `GET /api/workspace/assessments/:className/students/:studentKey` | Read student assessment | Teacher assigned to class; student self-only endpoint must be separate | Current UID workspace scope is not class authorization |
| `DELETE /api/workspace/classes/:classId` | Delete class data | School admin or authorized class owner; destructive operation needs audit/version check | Never allow a student |
| `DELETE /api/workspace/reports/:reportId` | Delete upload report/reset data | Authorized teacher/admin for affected class; audited | Verify report belongs to same school/class before mutation |
| `GET /api/jobs` | List grading jobs | Job owner; school teacher sees only authorized school/class jobs | User-private job view plus durable school job state |
| `POST /api/jobs/assignments` | Upload teacher grading batch | Teacher/admin for selected classes; enforce file and batch limits | Not a student submission endpoint |
| `POST /api/jobs/:jobId/cancel` | Cancel grading job | Job owner or authorized school admin; verify job school/class | Prevent cross-tenant job ID access |
| `DELETE /api/jobs/completed` | Clear completed jobs | Owner; school-level clear requires admin and explicit scope | No student access |
| `GET /api/rubrics`, `GET /api/rubrics/:rubricId` | Read rubrics | Teacher/admin for school-published rubrics; private drafts owner-only | Separate published rubric from draft |
| `POST /api/rubrics`, `PUT /api/rubrics/:rubricId`, `DELETE /api/rubrics/:rubricId` | Manage rubrics | Teacher author or school admin per policy; all writes audited | Do not expose answer/marking keys to students unless explicitly released |
| `GET /api/question-bank`, `GET /api/question-bank/:questionId` | Read question bank | Teacher/admin; students only released question payload, never answer keys | Must split student projection from teacher record |
| `POST /api/question-bank`, `PUT /api/question-bank/:questionId`, `DELETE /api/question-bank/:questionId`, `POST /api/question-bank/import` | Manage/import question bank | Teacher/admin with school scope; audit import and mutations | No student write access |
| `POST /api/rosters/upload`, `POST /api/rosters/replace/:reportId` | Upload/replace class roster | Teacher/admin authorized for school; roster assignment policy required | Student PII; strict class scope |
| `POST /api/assignments/report/:reportId/replace` | Replace grading assignment source | Teacher/admin authorized for affected class | Confirm report-to-school binding |
| `POST /api/assignments/grade` | Grade assignments | Teacher/admin assigned to class | Teacher workflow, not student submission |
| `POST /api/asas/upload`, `POST /api/asas/replace/:reportId` | Upload/replace ASAS grades | Teacher/admin authorized for class; audited | High-impact grade mutation |
| `POST /api/assessments/:className/students/:studentKey/submissions/:submissionId/replace` | Replace student submission evidence | Assigned teacher/admin; student replacement must be a separate self-only operation with policy/deadline checks | Current route is teacher-side |
| `DELETE /api/assessments/:className/students/:studentKey/submissions/:submissionId` | Delete student submission | Assigned teacher/admin, reason and audit; never student | Destructive grade evidence action |
| `POST /api/assessments/recalculate` | Recalculate grades | Assigned teacher/admin; validate all target records server-side and use optimistic concurrency/idempotency | Do not trust client-provided score fields |
| `POST /api/ai-command` | AI command over workspace | Teacher/admin with explicit allowed command set and class scope | Deny destructive/grade changes without confirmation/audit |
| `POST /api/assessments/unmatched/assign` | Match unmatched submission | Assigned teacher/admin; target student must be in same school/class | Cross-class/cross-school negative tests |
| `POST /api/export/file`, `POST /api/export/docx`, `POST /api/export/all-zip` | Export grades/evidence | Teacher/admin for requested school/class scope; student only own permitted result | Server must derive and validate scope, not trust client filters |
| `GET /api/school-tenant/me` | Current membership | Authenticated user; returns only own membership and school metadata | Existing implementation |
| `POST /api/school-tenant/invites`, `GET /api/school-tenant/invites`, `POST /api/school-tenant/invites/:inviteId/regenerate`, `POST /api/school-tenant/invites/:inviteId/revoke` | Manage invitations | Active school admin only; server-resolved school ID | Existing implementation checks school admin |
| `POST /api/school-tenant/redeem` | Redeem invite | Authenticated user; token, invite status, school status, max uses validated transactionally | Existing implementation |
| `POST /api/school-roster/preview` | Read-only roster validation preview | Active School Admin; school resolved from verified membership | Does not write canonical records |
| `POST /api/school-roster/imports`, `GET /api/school-roster/imports`, `GET /api/school-roster/imports/:importId` | Create/list/read pending review snapshots | Active School Admin; import document scoped to server-resolved school | Snapshot only; no canonical roster writes |
| `POST /api/school-roster/imports/:importId/corrections` | Correct class/student values in pending snapshot | Active School Admin; pending status; expected revision; server-side revalidation | Original preview and correction revisions retained in school-scoped history; audit logged |
| `POST /api/school-roster/imports/:importId/decision` | Approve or reject roster review snapshot | Active School Admin; approval requires clean revalidated preview; rejection requires reason | Decision only; does not create canonical classes/students or activation codes |

## Student submission API that must be designed separately

The student experience must not reuse teacher upload/grade endpoints. A new route family should be added only after tenant storage and authorization are ready:

| Proposed route | Required checks |
|---|---|
| `GET /api/student/tasks` | Resolve student membership from token; return only published tasks assigned to that student's class/identity |
| `GET /api/student/tasks/:taskId` | Task belongs to active school and is assigned to the authenticated student/class |
| `POST /api/student/tasks/:taskId/submissions` | Authenticated student; task open; file/link validation; idempotency key; immutable receipt; server-derived student ID |
| `GET /api/student/submissions/:submissionId` | Submission owner UID/student record only; do not accept arbitrary student key as authority |
| `POST /api/student/submissions/:submissionId/retry` | Same owner and same logical submission; safe retry without duplicate record |
| `GET /api/teacher/tasks/:taskId/submissions` | Teacher assigned to class or school admin; paginated, school-scoped |
| `GET /api/teacher/submissions/:submissionId` | Teacher assigned to submission's class; audit access to student evidence |

The precise schema and URL contract must be agreed before implementation. These are proposed route names, not active endpoints.

## Required negative tests for every migrated route

1. No bearer token -> 401.
2. Valid Firebase token but no active school membership -> 403.
3. Suspended/inactive school -> 403.
4. Teacher from another school requests the resource ID -> 404/403 without leaking whether foreign records exist.
5. Teacher from same school but unassigned class -> 403.
6. Student requests another student's record -> 404/403.
7. Student attempts teacher/admin mutation -> 403.
8. Client sends forged `schoolId`, `uid`, role, class or student identity -> ignored/rejected; server resolves ownership.
9. Revoked/expired invitation cannot create membership.
10. Retry with same idempotency key returns the same logical receipt and does not duplicate accepted work.

## Rollout sequence

1. Add route-level policy and negative tests without changing legacy route behavior.
2. Introduce a tenant-aware service boundary and resource ownership mapping.
3. Migrate read routes for one resource family and test cross-school access.
4. Migrate writes with transactions, audit, optimistic concurrency and idempotency.
5. Add student submission routes separately from teacher grading routes.
6. Add durable upload/queue artifacts before enabling mass submission.
7. Enable the new route family only after security and load acceptance gates pass.
