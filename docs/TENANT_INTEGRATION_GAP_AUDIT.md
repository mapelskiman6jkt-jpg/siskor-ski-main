# School Tenant Integration Gap Audit

Audit date: 2026-12-31
Branch: `work/school-links-tenant-scale`
Pull request: #11 (draft)

## Scope

Read-only inspection of the current school invitation implementation, authentication middleware, workspace storage, and frontend entry point. This document records integration gaps; it does not change production data or migrate any workspace.

## Confirmed current behavior

1. Firebase authentication middleware verifies the Firebase ID token and derives `req.actorUid` from the verified token.
2. School membership and invite records are stored separately in `schoolMemberships/{uid}`, `schools/{schoolId}`, and `schoolInvites/{inviteId}`.
3. School invitation routes enforce School Admin role for invite management and resolve the school from the server-owned membership record.
4. Existing grading workspace storage is still UID-scoped under `workspaces/{uid}`.
5. Main workspace and grading routes still pass the authenticated UID into workspace storage functions. They do not yet resolve an active school membership or enforce a school role.
6. The frontend entry point routes only `/join/:uuid` and `/school-admin/invites` to the new school tenant pages. Other routes still render the existing `App`.
7. The current `App` implementation still contains the legacy GAS production endpoint and the old session/token workflow. It is not yet the Firebase tenant-aware SISKOR workspace UI.

## Consequences

- School invitations and membership records are implemented, but this is not yet a complete school-shared workspace.
- Two teachers belonging to one school continue to have separate UID workspaces; they do not yet share class rosters, assessments, rubrics, or exports through a school tenant.
- A verified Firebase user without a school membership can still reach the existing UID-scoped API routes if the route only requires `requireAuth`. Authentication is not equivalent to school authorization.
- Changing the storage path directly from `workspaces/{uid}` to a school path would risk making existing data appear missing and could expose or overwrite data if role rules are not designed first.

## New tenant-context foundation (added after the initial audit)

A new module, `server/tenantContext.ts`, now provides `resolveTenantContext`, `requireTenantContext`, and `requireTenantRole`. It resolves the school and role from server-owned membership records and rejects inactive memberships, invalid roles, missing schools, and suspended schools. The middleware is deliberately not mounted on legacy workspace/grading routes yet; those routes still require a compatibility adapter and route-by-route migration. This module is foundation code, not proof that the full application is tenant-isolated.

## Safe implementation sequence

### Stage A — Define authorization and data ownership

Create a server-side tenant context resolved from `schoolMemberships/{uid}`. Define role permissions explicitly:
- `school_admin`: manage school configuration and authorized school-wide records.
- `teacher`: access only permitted teaching and assessment records within their active school.
- `student`: access only their own permitted student records and submissions.
- no active membership: deny school workspace routes.

Separate school-shared records (for example school classes, rosters, assignments, rubrics and assessments) from user-private records (drafts, personal settings, active UI session, and per-user job state).

### Stage B — Compatibility adapter, not a path replacement

Introduce a storage adapter that accepts a verified tenant context. Keep existing `workspaces/{uid}` reads available while the new school storage is introduced. Do not silently move, delete, or rewrite legacy records. Add explicit migration manifests and verification before any copy is considered complete.

### Stage C — Route-by-route enforcement

Migrate read/write endpoints in small groups. Every endpoint must check membership, role, school status, and resource ownership server-side. Client-supplied `schoolId`, UID, role, class ownership, or student identity must never be treated as authorization.

### Stage D — Frontend integration

Replace the legacy GAS/token session flow with Firebase-authenticated tenant-aware navigation only after the corresponding backend APIs and compatibility tests are ready. Keep the legacy production GAS endpoint unchanged until a separately approved cutover plan exists.

### Stage E — Concurrency and recovery

Before claiming high-concurrency readiness, replace process-local locks and in-memory job coordination with durable distributed coordination, idempotent writes, persistent upload references, restart recovery, and load tests. A target of 5,000 concurrent active users is not established by the current code or tests.

## Required acceptance tests

- User with no active membership cannot access school workspace routes.
- Teacher A and Teacher B in the same school can access only the records their roles permit.
- Student cannot read another student's records, submissions, or grades.
- Users from School A cannot read, update, delete, export, or enumerate School B records.
- Suspended school blocks all non-public school workspace operations.
- Legacy UID workspace data remains readable and unchanged during staged migration.
- Concurrent submissions do not overwrite one another; retries are idempotent.
- Process restart does not silently lose queued or unfinished grading work.

## Deployment boundary

This work remains on the feature branch and draft PR. No merge, production deployment, Firebase provisioning, or live-data migration is authorized by this audit.
