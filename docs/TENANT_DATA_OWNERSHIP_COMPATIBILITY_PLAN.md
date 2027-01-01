# School Tenant Data Ownership and Compatibility Plan

Status: design-only; no runtime storage path changed.
Branch: work/school-links-tenant-scale

## 1. Purpose and safety boundary

The school membership and invite foundation does not yet make the existing SISKOR workspace school-shared. Existing application stores are primarily keyed by Firebase UID. This document defines the ownership boundary and a safe compatibility sequence before any route is moved to school-scoped storage.

This change is intentionally documentation-only. It does not:
- move, copy, rename, or delete Firestore documents;
- change existing API routes or grading behavior;
- mount tenant middleware on legacy routes;
- alter Firebase security rules or production configuration;
- merge the branch or deploy the application.

## 2. Current confirmed storage behavior

| Data area | Current observed storage | Current isolation |
|---|---|---|
| Core workspace | `workspaces/{uid}` and subcollections | Per Firebase UID |
| Class rosters | `workspaces/{uid}/rosters` | Per Firebase UID |
| Assessments and student records | `workspaces/{uid}/assessments` and nested student/submission/audit collections | Per Firebase UID |
| Upload reports | `workspaces/{uid}/uploadReports` | Per Firebase UID |
| Rubrics | `workspaces/{uid}/rubrics` | Per Firebase UID |
| Question bank | `workspaces/{uid}/questionBank` | Per Firebase UID |
| Grading job snapshots | Workspace/UID-scoped job storage, with in-memory worker state | Per Firebase UID; worker state is not durable |
| School membership | `schoolMemberships/{uid}` | One membership record per UID |
| School registry | `schools/{schoolId}` | School record |
| School invitations | `schoolInvites/{inviteId}` | School-bound invite record |
| School audit events | `schools/{schoolId}/auditLogs/{eventId}` | School-scoped audit trail |

The existing workspace stores accept an actor UID and derive their Firestore paths from that UID. They do not yet resolve a school tenant for their reads and writes.

## 3. Proposed ownership model

### 3.1 School-shared data

These records should become school-owned only after explicit migration and authorization work:

- registered classes and their canonical identifiers;
- official class rosters and student membership/identity mapping;
- school-wide assignments and assignment configuration;
- school-wide rubrics and rubric versions;
- question-bank items explicitly shared with the school;
- assessment definitions and published assessment results, subject to role-based access;
- school-level import/report metadata needed by authorized staff;
- school-level audit events.

Suggested future namespace (not implemented):

`schools/{schoolId}/classes/{classId}`
`schools/{schoolId}/classes/{classId}/roster/{studentId}`
`schools/{schoolId}/assignments/{assignmentId}`
`schools/{schoolId}/rubrics/{rubricId}`
`schools/{schoolId}/questionBank/{questionId}`
`schools/{schoolId}/assessments/{assessmentId}`

The final schema must be agreed against existing types and workflows before creating production records.

### 3.2 Private user data

These should remain UID-owned unless a specific feature requires otherwise:

- personal settings and preferences;
- personal Google OAuth connection and encrypted credentials;
- personal drafts and temporary uploads;
- private job/session state and personal activity;
- user-specific interface state and notifications.

Suggested future namespace (not implemented):

`users/{uid}/preferences/{documentId}`
`users/{uid}/integrations/{provider}`
`users/{uid}/drafts/{draftId}`

### 3.3 Student work and grades

Student submissions and grades require a deliberate split:
- submission ownership must be bound to a verified school, class, assignment, and student membership;
- a student must not read or alter another student's submission;
- teachers may access only classes/assessments authorized within their school;
- school admins may manage school-level configuration but should not gain unrestricted access to private user integrations;
- immutable grading evidence, rubric version snapshots, deadline evidence, and audit history must remain attached to the assessment record.

Do not infer a student's school or class from a client-provided schoolId, class name, display name, or URL. Resolve membership and resource ownership server-side.

## 4. Compatibility adapter requirements

A future adapter must not simply replace UID with schoolId in existing path strings. It must:

1. Require a verified Firebase actor UID.
2. Resolve active membership and active school from server-owned Firestore records.
3. Enforce role and resource-level authorization on every operation.
4. Explicitly identify the resource owner and schema version.
5. Support legacy UID-owned records during a controlled transition.
6. Never fall back from a denied school resource to another UID's data.
7. Preserve existing UID data until migration has been verified and accepted.
8. Make migration idempotent and resumable, with per-record source/target checksums or equivalent integrity evidence.
9. Keep an auditable mapping from legacy document IDs to new school-scoped IDs.
10. Reject ambiguous ownership rather than guessing.

A compatibility read may consult a legacy record only when the authenticated UID is its owner. A write must have an explicit target owner; silent dual writes are prohibited until consistency and rollback behavior are tested.

## 5. Route migration sequence

Recommended order:

1. Inventory every route and every Firestore path it reads/writes.
2. Define role matrix for school_admin, teacher, and student.
3. Add resource ownership fields and versioned schemas in tests/fixtures.
4. Build pure path/ownership resolver functions with unit tests.
5. Add a compatibility service that can read existing UID records without modifying them.
6. Add isolated school-scoped APIs behind explicit routes.
7. Test cross-school and cross-user denial, legacy read compatibility, and concurrent writes.
8. Migrate one resource family at a time using dry-run manifests and integrity checks.
9. Switch the relevant UI only after API tests pass.
10. Retain rollback/read-only access to legacy records until acceptance is complete.

Do not mount `requireTenantContext` globally on legacy workspace routes. That would reject existing accounts without memberships and could break existing workflows before data migration is ready.

## 6. Required authorization matrix (to finalize)

| Operation | School admin | Teacher | Student |
|---|---:|---:|---:|
| View own school profile | Yes | Yes | Yes |
| Manage school invites | Yes | No | No |
| Manage school classes/rosters | Yes | Explicitly assigned scope | No |
| Manage school-wide rubric | Yes | Permission-controlled | No |
| Create/manage assignments | Yes | Assigned classes | No |
| Submit own assigned work | No | No | Yes |
| Read own submission/result | Permission-controlled | Assigned class scope | Own records only |
| Read another student's private work | No by default | Only assigned assessment need | No |
| Manage another user's integration credentials | No | No | No |

This matrix is a starting point, not a claim that all corresponding product features are implemented. Final permissions must be reflected in server-side tests.

## 7. Acceptance tests before any migration

- A user without active school membership cannot access school-scoped APIs.
- A suspended school blocks school-scoped reads and writes.
- A teacher from School A cannot read or mutate School B resources by changing IDs in URL/body.
- A student cannot read or mutate another student's submissions by changing IDs.
- Client-supplied schoolId/role is ignored or rejected.
- Existing UID-owned workspace data remains readable by its owner during transition.
- A migration dry run makes no writes.
- Re-running an approved migration does not duplicate or overwrite newer target data.
- Concurrent updates use server-enforced versions/transactions and produce an explicit conflict when appropriate.
- Audit records identify actor UID, school ID, resource, action, timestamp, and outcome without storing invite secrets or credentials.

## 8. Scale and reliability boundary

Tenant isolation alone does not establish capacity for 5,000 concurrent active users. Before claiming that capacity, the application needs:
- durable job queue and restart recovery;
- distributed leases/locks rather than process-local locks;
- idempotent submission and grading operations;
- durable object storage references for uploaded files;
- bounded worker concurrency and quota-aware backpressure;
- load tests for simultaneous login, uploads, submissions, grading, and exports;
- monitoring for Firestore reads/writes, queue age, failures, retries, and API latency.

The existing in-memory grading worker state must not be treated as durable. A school-scoped data migration must not be combined with a queue rewrite in one untested change.

## 9. Current implementation status

Implemented earlier on this branch:
- school membership and school registry foundation;
- school-bound invitation creation, listing, regeneration, revocation, and redemption;
- server-side tenant context resolver and role middleware foundation.

Not yet implemented:
- tenant-aware compatibility storage adapter;
- school-shared classes, rosters, assignments, rubrics, question bank, and assessments;
- route-by-route tenant authorization for legacy workspace APIs;
- student-specific resource authorization;
- durable queue and distributed locking;
- verified migration tooling and load-test evidence.

No production data has been migrated by this plan.
