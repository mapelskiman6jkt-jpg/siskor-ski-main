# SISKOR-SKI — Tenant Implementation & Security Test Plan

Status: **DESIGN / NOT IMPLEMENTED**  
Branch: `audit/gas-feature-preservation`  
Scope: additive school tenant, membership, role, class authorization, migration safety, and runtime tests.  
Non-goals: no merge to main, no production deployment, no destructive migration, no removal of existing features.

## 1. Baseline facts verified from repository

- Express API is protected by Firebase authentication middleware after OAuth callback and public health route.
- Current server principal is Firebase UID; current stores are personal-workspace scoped.
- Firestore rules are default-deny and server uses Admin SDK.
- Existing `scripts/test-tenant-isolation.ts` exercises two distinct Firebase ID tokens against rubric create/list/direct-read and unauthenticated bootstrap.
- Existing test does **not** exercise school membership, roles, class assignment, student self-access, revocation/suspension, Drive permissions, export ZIP boundaries, or legacy GAS.
- Existing test decodes the JWT payload locally only to confirm the two supplied tokens represent different UIDs. This is not token verification; server middleware must perform cryptographic verification.
- The test cleanup currently suppresses delete failures. A production-grade test should report cleanup failure and leave a clear test artifact identifier for manual cleanup rather than silently implying a clean run.

## 2. Required server principal contract

The request context for school-scoped endpoints should be constructed server-side:

```ts
type SchoolRole = 'school_admin' | 'teacher' | 'student';
type MembershipStatus = 'invited' | 'active' | 'suspended' | 'removed';

type SchoolPrincipal = {
  uid: string;                 // verified Firebase token only
  schoolId: string;            // validated membership context
  role: SchoolRole;            // read from server-side membership
  membershipStatus: 'active';
  classIds?: string[];         // resolved from server-side class assignments
};
```

Platform Super Admin is a separate platform-level grant, not a school membership role. It must be provisioned out-of-band by an authorized operator; never accept it from a registration form or request body.

### Required resolver behavior

1. Verify Firebase ID token cryptographically; derive UID from verified claims.
2. Resolve requested school context against an active membership record for that UID.
3. Reject absent, invited, suspended, or removed membership.
4. Load role and class assignments from server storage, never from client-supplied role claims.
5. For every object operation, load the object and verify its school/class/owner relationship before reading or writing it.
6. Return a non-enumerating denial response for foreign objects.
7. Re-check membership on each protected request so suspension/removal takes effect immediately.
8. Record actor UID, school ID, action, target type/ID, timestamp, outcome, and reason for sensitive actions. Never record bearer tokens or API keys.

## 3. Proposed additive storage contract

Logical entities; exact Firestore paths to be finalized after store design review.

| Entity | Logical key | Required constraints |
|---|---|---|
| School | schoolId | stable ID, status, createdBy, timestamps |
| Membership | schoolId + uid | one effective membership per UID/school; role/status server-controlled |
| UserProfile | uid | descriptive profile only; never authoritative for role |
| Class | schoolId + classId | tenant-bound |
| ClassTeacher | schoolId + classId + teacherUid | explicit active assignment |
| ClassStudent | schoolId + classId + studentUid | explicit enrollment and history |
| Assignment | schoolId + assignmentId | classId and teacherUid validated against records |
| Submission | schoolId + submissionId | studentUid and assignmentId validated |
| GradeRecord | schoolId + gradeRecordId | gradedBy, score, feedback, version, audit history |

No existing `/workspaces/{uid}` path is renamed, deleted, or overwritten by this work. The school layer is introduced separately. Personal workspace remains supported for accounts not migrated into a school.

## 4. Endpoint implementation sequence

Implementation is blocked until policy decisions in section 8 are approved.

### Wave A — infrastructure and read-only authorization

- Add schema/types and indexes for school, membership, class membership.
- Add principal resolver and centralized authorization helpers.
- Add unit tests for resolver and helpers using a fake/in-memory repository.
- Add school context/bootstrap read endpoint.
- Add scoped read endpoints for class lists, assignments, submissions, and grades.
- Confirm personal workspace endpoints retain current behavior.

Exit condition: all read endpoints pass positive and negative role tests; no write endpoint has been migrated yet.

### Wave B — administrative writes

- School creation/provisioning restricted to authorized platform operator.
- Admin membership invitation/activation/suspension/removal within own school.
- Class create/update/archive and teacher/student assignment.
- Audit every membership and class assignment change.
- No self-assignment to Admin or Super Admin.

Exit condition: cross-school admin denial and membership suspension tests pass.

### Wave C — teacher workflows

- Roster upload/import and explicit student account linking.
- Assignment create/update and rubric ownership/scope.
- Submission review, replacement, grading, ASAS, recalculation, unmatched assignment.
- AI queue/job ownership and cancellation.
- Validate all class ownership from database before processing.

Exit condition: teacher A cannot read or mutate teacher B's unassigned class, submissions, grades, queue, or files.

### Wave D — student workflows

- Student dashboard scoped to own active enrollment.
- Assignment visibility only for student's enrolled class.
- Submission create/replace only for authenticated student identity.
- Own submission history and own published grades only.
- No client-supplied student UID/name/class can override the server-resolved identity.

Exit condition: student A cannot read or alter student B's data, even by guessing IDs or changing request payloads.

### Wave E — exports, integrations, and full regression

- Export file/DOCX/ZIP with server-side tenant and class filters.
- Google Drive OAuth remains per Firebase UID; school membership does not grant access to another user's Drive.
- Re-run all feature regressions and verify audit trails.
- Verify public health response contains only minimal status data.

Exit condition: all security and feature-preservation tests pass; release remains blocked pending explicit approval.

## 5. Security test matrix

Use at least two schools (School A and School B), two admins (Admin A/B), two teachers (Teacher A/B), and two students (Student A/B). Include one teacher assigned to two classes and one student with historical class enrollment.

| ID | Scenario | Expected result |
|---|---|---|
| AUTH-01 | No bearer token accesses protected endpoint | 401 |
| AUTH-02 | Invalid/expired/revoked token | rejected according to documented revocation policy |
| TEN-01 | UID without school membership selects school | 403/404 |
| TEN-02 | Invited/suspended/removed member requests school data | denied |
| TEN-03 | Admin A requests School B | denied |
| ROLE-01 | Teacher requests admin membership endpoint | denied |
| ROLE-02 | Student requests teacher grading endpoint | denied |
| CLS-01 | Teacher A reads assigned class | allowed |
| CLS-02 | Teacher A reads unassigned class of School A | denied |
| CLS-03 | Teacher A reads class in School B | denied |
| STU-01 | Student A reads own published grade | allowed |
| STU-02 | Student A reads Student B grade by changing URL ID | denied |
| STU-03 | Student A submits payload with Student B UID | server ignores/rejects forged identity |
| GRD-01 | Teacher A grades assigned class submission | allowed and audited |
| GRD-02 | Teacher A changes Teacher B's class grade | denied, no data mutation |
| GRD-03 | ASAS score outside permitted range | rejected, no data mutation |
| GRD-04 | Recalculate stale expectedVersion | 409 conflict, no lost update |
| MEM-01 | Active session after membership suspension | next request denied |
| MEM-02 | User attempts to set own role in request body | role unchanged |
| EXP-01 | Export class A | includes only authorized class A records |
| EXP-02 | ZIP export for class A contains class B or School B data | test fails |
| DRV-01 | User reads own authorized Drive file | allowed subject to Drive permission |
| DRV-02 | User attempts another user's private Drive file | denied by Google Drive permission |
| OAUTH-01 | OAuth state replay or wrong initiating UID | callback rejected |
| PRIV-01 | Public health endpoint | no secrets, key counts, or internal rotation details |
| AUD-01 | Sensitive write | actor, tenant, target, timestamp and outcome recorded |
| REG-01 | Personal workspace user not migrated to school | existing personal workflow remains available |

Each negative test must verify both the HTTP denial and that the target record remained unchanged. Tests must not depend solely on hidden UI controls.

## 6. Test harness and credential handling

The existing test script is a starting point, not a complete tenant test suite.

Required improvements before using it as a release gate:

- Add school fixture creation through a protected test-only setup path or a separate seeded test project; never add an unauthenticated production fixture endpoint.
- Use two or more real Firebase test accounts. Store ID tokens only in local environment variables or protected CI secrets.
- Never paste tokens into ChatGPT, commit them, print them, or include them in test artifacts.
- Test token claims locally only for fixture sanity; rely on Firebase Admin SDK verification on the server for authentication.
- Add tests for direct object IDs, forged body fields, URL parameter tampering, pagination, batch operations, and ZIP file contents.
- Cleanup must be verified. If cleanup fails, report the fixture IDs and failure clearly; do not silently swallow the error.
- Run tests against a dedicated staging/test Firebase project and non-production data first.
- Do not run destructive or mass-delete tests against the live school workspace.

Suggested commands already exposed by package scripts:

```bash
npm run lint
npm run build
npm run test:tenant-isolation
```

The existing tenant test requires `TEST_API_BASE_URL`, `TEST_USER_A_TOKEN`, and `TEST_USER_B_TOKEN` in the local environment. A successful run today proves only the rubric UID-isolation cases described in section 1.

## 7. Feature-preservation regression checklist

Run after each endpoint wave and again before release:

- [ ] Firebase anonymous sign-in and Google account linking preserve the same UID/workspace.
- [ ] Existing personal workspace bootstrap, class, assessment, report, and delete flows.
- [ ] Google Drive OAuth connect/status/disconnect and per-user file access.
- [ ] Roster upload, replacement, parsing, class mapping, and report history.
- [ ] Assignment upload, replacement, grading, and evidence handling.
- [ ] Infographic 1/2/3 deadline rules and verification states.
- [ ] Rubric CRUD, weighted criteria, versioning, and assignment routing.
- [ ] Question bank CRUD/import.
- [ ] ASAS upload/replacement and rapor average recalculation.
- [ ] Manual timestamp verification, audit trail, optimistic concurrency, idempotency.
- [ ] AI command and queue lifecycle, cancel, retry, and cleanup.
- [ ] Single-student submission replacement/deletion permissions.
- [ ] Excel/Word/PDF and all-ZIP export contents and layout.
- [ ] Existing protected grading/parsing/export modules remain unchanged unless a separately reviewed fix is required.
- [ ] Legacy GAS features remain documented and are not silently removed during migration.

## 8. Policy decisions still required

Until the owner confirms these, use the restrictive defaults below in test design only; do not encode them as final production policy.

| Decision | Restrictive temporary default | Why it matters |
|---|---|---|
| Platform Super Admin holder | no human account receives it automatically; provision only through controlled operator procedure | prevents accidental global privilege |
| Can Admin Sekolah alter teacher grades? | no; Admin may view/manage members/classes, but grade correction remains with assigned teacher pending explicit policy | avoids silent grade ownership change |
| Student class transfer | preserve historical enrollment and old published grades; new class access starts only after effective transfer date | prevents loss or cross-class exposure |

Other baseline assumptions: multi-school membership is allowed; teachers can be assigned to multiple classes; a student has one active class per relevant academic grouping unless school policy says otherwise; personal workspaces are not auto-merged into school data.

## 9. Release gates — no bypass

1. Design and policy approval.
2. Additive schema and principal resolver implemented in an isolated branch.
3. Unit tests for authorization helpers pass.
4. Two-school / four-role runtime tests pass on staging.
5. Export, upload, queue, Drive, and direct-ID negative tests pass.
6. Feature-preservation regression passes.
7. Backup, rollback, and migration dry-run evidence reviewed.
8. Explicit owner approval before production rollout or merge.

A failed test blocks the corresponding wave. No fallback to client-side-only filtering. No migration that deletes or overwrites the legacy workspace. No paid service or hosting change is authorized by this plan.

## 10. Current execution status

- [x] Repository baseline inspected.
- [x] Existing two-UID test script inspected.
- [x] Endpoint groups and role gates specified.
- [x] Security test matrix and regression checklist specified.
- [ ] Policy decisions approved.
- [ ] Runtime implementation started.
- [ ] Staging test credentials provisioned securely.
- [ ] Runtime tenant/role tests passed.
- [ ] Feature regression passed.

**Conclusion:** this plan is an implementation specification only. It does not claim tenant roles are implemented or tests are passing. Stage 3 remains blocked until policy decisions are confirmed and the implementation can be tested on staging.
