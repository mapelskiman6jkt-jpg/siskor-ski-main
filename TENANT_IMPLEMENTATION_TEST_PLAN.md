# SISKOR-SKI — Tenant Implementation & Security Test Plan

Status: **FOUNDATION IMPLEMENTED AND CI-TESTED; RUNTIME TENANT ROUTES NOT YET INTEGRATED**  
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

## 8. Policy decisions approved by owner

**Owner approval received on 2026-12-25.** The following rules are approved as the initial school-tenant policy and may be implemented on the isolated audit/staging path. They do not authorize production rollout, merge, migration, or paid services.

| Decision | Approved initial policy | Why it matters |
|---|---|---|
| Platform Super Admin holder | no automatic assignment; provision only through a controlled operator procedure with strong account protection and audit | prevents accidental global privilege |
| Can Admin Sekolah alter teacher grades? | no direct grade edits; Admin may view/manage members/classes and request correction; assigned teacher performs correction with before/after audit | preserves teacher grade ownership and traceability |
| Student class transfer | preserve historical enrollment and old published grades as read-only history; end-date old enrollment and activate new enrollment from explicit effective date | prevents loss or cross-class exposure |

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
- [x] Policy decisions approved (owner confirmed all three initial policies on 2026-12-25).
- [ ] Runtime implementation started.
- [ ] Staging test credentials provisioned securely.
- [ ] Runtime tenant/role tests passed.
- [ ] Feature regression passed.

**Conclusion:** this plan is an implementation specification only. Owner policy approval is complete and the isolated authorization unit tests pass (10/10 plus TypeScript validation). Tenant roles are not yet wired into Express/Firestore, and no live cross-account staging tests have passed. Stage 3 remains blocked until runtime integration, staging security tests, and feature-preservation regression pass.


---

## 11. Repository-specific implementation impact map (verified against current branch)

This section maps the design to the actual current code. It is a technical review, not an authorization to edit these runtime files.

### 11.1 Current ownership boundaries found

| File / module | Current behavior | Tenant transition requirement |
|---|---|---|
| `server/authMiddleware.ts` | Verifies Firebase token and sets `req.actorUid` / `req.actorEmail`; strips client `uid` and `actorUid`. | Preserve token verification. Add a separate optional school principal resolver after authentication; do not replace actor UID with school ID. |
| `server/workspaceStore.ts` | Main data access under `workspaces/{uid}`; classes, roster, assessment, reports and audit data are workspace-scoped. | Keep this as the personal-workspace adapter. Add school-scoped repository functions separately; do not silently reinterpret UID as schoolId. |
| `server/rubricStore.ts` | Rubrics stored per UID workspace. | Introduce explicit scope/owner metadata for new school rubrics; keep personal rubrics readable by their owner. Do not copy/merge automatically. |
| `server/questionBankStore.ts` | Collection path is `workspaces/{uid}/questionBank`; creator is currently a descriptive field. | Add school scope only through a new repository contract; creator text must not grant access. |
| `server/jobQueueManager.ts` | Queue state and grading jobs carry UID/workspace context; processing reads workspace rosters/assessments and rubrics. | Every job must carry immutable owner scope (personal UID or schoolId), actor UID, and authorized class IDs. Queue worker must re-check current membership before reading/writing school data. |
| `shared/types.ts` | Contains assessment, roster, submission, grade and job data types; no school membership principal types found. | Add tenant types in a separate file first to avoid broad changes to protected domain types. |
| `firebase-blueprint.json` | Defines personal workspace entities; no school membership entities found in inspected blueprint. | Add separate school entities/collections; preserve all existing entity definitions. |
| `server.ts` | Express routes use `req.actorUid` and personal workspace stores. | Add school routes or explicit school-context handlers; do not globally reinterpret existing personal routes. Each migrated endpoint needs a reviewed authorization wrapper. |

### 11.2 Safe additive file plan

Initial implementation should create new modules, not rewrite existing domain stores:

- `shared/tenantTypes.ts`: School, Membership, SchoolRole, MembershipStatus, ClassAssignment, SchoolPrincipal and audit event types.
- `server/tenantStore.ts`: Firestore reads/writes for schools, memberships and class assignments only; no writes to legacy workspace collections.
- `server/tenantAuthorization.ts`: principal resolution and reusable role/class/student access checks.
- `server/tenantAuditStore.ts`: append-only audit events for membership, class assignment, grading and export access.
- `scripts/test-tenant-authorization.ts`: unit tests using a fake repository for role and membership policy.
- `scripts/test-school-tenant-isolation.ts`: staging-only API tests with two schools and four roles.

Existing `scripts/test-tenant-isolation.ts` remains as a personal UID isolation test. Do not rename it or weaken its assertions.

### 11.3 Store contract before any route migration

A repository must accept an explicit scope object rather than a raw UID string whose meaning could become ambiguous:

```ts
type DataScope =
  | { kind: 'personal'; uid: string }
  | { kind: 'school'; schoolId: string; actorUid: string; classIds: string[] };
```

For school scope, the repository must enforce tenant/class filters itself. It must not trust the caller to pre-filter arrays in the browser. A school-scoped repository must never fall back to `workspaces/{actorUid}` silently when a school record is missing.

### 11.4 Queue and background processing controls

The grading queue is a background boundary and cannot rely only on the HTTP request's initial permission check.

- Persist scope kind, schoolId (when school-scoped), actorUid, classId, and assignment ID with each job.
- Before a job starts and before committing grade results, re-resolve active membership and class assignment.
- If membership is suspended or class assignment removed, pause/fail the job safely; do not commit results.
- Ensure queue list, cancel, retry, cleanup and worker snapshots use the same scope filter.
- Do not move existing personal queue records into a school queue automatically.
- Distributed lock/lease and multi-instance rate limits remain separate hardening work; an in-memory lock is not a cross-instance authorization boundary.

### 11.5 Upload and export boundaries

- Roster uploads must be authorized as an Admin/authorized roster manager operation. The uploaded names are roster data, not authenticated identities.
- Assignment uploads and replacement must validate the target class and report ownership before parsing or enqueueing.
- Student submission identity must be resolved from membership/enrollment; never trust submitted student name, class name or UID.
- Exports must receive a server-resolved scope and filter records before building XLSX/DOCX/PDF/ZIP. ZIP inspection must assert no unauthorized class or tenant record is present.
- File names, links, metadata, and document contents are evidence/data only; they do not establish account identity or school membership.

### 11.6 Migration adapter and compatibility

A first school pilot should create a new empty test tenant and test users. Do not import live legacy workspace records in the first runtime proof.

For a later migration, build a read-only mapping manifest first:
- legacyWorkspaceUid;
- legacyClassId/className;
- explicit target schoolId/classId;
- explicit verified teacher/student UID mapping;
- record counts and checksum;
- unresolved/duplicate/conflicting records.

Only a reviewed manifest can drive an idempotent copy. The old workspace remains the rollback source. Do not merge two anonymous/Google-linked UIDs automatically.

### 11.7 Three policy items — owner-approved initial policy

1. **Super Admin:** recommend no automatic human Super Admin account. Provision a platform operator explicitly with strong account protection and audit. This is a safe default, not an assignment of the role to the current user.
2. **Admin Sekolah changing teacher grades:** recommend **no direct grade edit by Admin** by default. Admin may view school reports and manage accounts/classes. If correction is needed, Admin requests a correction; assigned teacher performs it, with before/after audit. An owner-approved exception could allow Admin override with mandatory reason and immutable audit.
3. **Student class transfer:** recommend preserve old enrollment and historical grades as read-only history, end-date the old enrollment, and activate the new enrollment from an explicit effective date. Never rewrite old submissions to the new class.

The owner approved these three initial policies on 2026-12-25. They may now be implemented in the isolated audit/staging path. Any exception (including Admin grade override) still requires separate explicit approval and immutable audit. Production rollout remains blocked by the release gates.

### 11.8 Immediate next safe engineering step

Before changing `server.ts` or any protected grading module:
1. Implement only the pure tenant types and authorization helper against a fake repository.
2. Add unit tests for every row in AUTH/TEN/ROLE/CLS/STU/MEM from section 5.
3. Run typecheck and unit tests.
4. Review the diff to confirm no existing workspace path, grading calculation, deadline rule, export engine, API key, or UI has changed.
5. Only then add Firestore tenant storage and a staging-only provisioning path.

No Firestore collection is created by this plan. No runtime file is changed by this document. No deployment or production data is touched.


---

## 12. Additive authorization foundation — first implementation checkpoint

**Files added on the audit branch only:**

- `shared/tenantTypes.ts`: tenant, membership, class assignment, principal, audit event, and repository contracts.
- `server/tenantAuthorization.ts`: pure authorization functions to resolve a principal from a verified actor UID and server repository; check role, class access, student-self/assigned-teacher access, and grade-edit permission.
- `scripts/test-tenant-authorization.ts`: eight unit cases for principal resolution, missing identity, wrong UID, inactive membership, class boundaries, student self-access, teacher-to-enrolled-student access, grade edit restrictions, and role gate.
- `package.json`: adds `test:tenant-authorization` command using Node test runner and TSX.

### Important limitations

- These are pure helpers and contracts only. They are **not wired into Express routes**, Firestore, Firebase claims, the frontend, or background workers.
- No school collection or membership record has been created in Firestore.
- No school administrator, teacher, student, or Super Admin account has been provisioned.
- The unit tests have been authored but have **not yet been executed** in a real repository runtime. A successful GitHub commit is not a passing test.
- Existing personal workspace endpoints and data paths are unchanged by these additive files.
- The current `requireGradeEditAccess` uses the restrictive temporary policy: only the teacher assigned to the class can edit grades. This remains subject to owner approval before any endpoint uses it.

### First checkpoint status

- [x] Additive tenant types created.
- [x] Pure authorization helper created.
- [x] Eight unit test cases authored.
- [x] Test command added.
- [ ] TypeScript lint/typecheck executed.
- [ ] Unit tests executed and passed.
- [ ] Firestore repository implementation.
- [ ] Express route integration.
- [ ] Staging tenant fixtures and cross-account runtime tests.

**Safety boundary:** no existing grade engine, deadline engine, parser, export engine, Google OAuth flow, workspace store, UI, database, secret, or deployment was changed by this checkpoint. Do not connect these helpers to production routes until the tests run and the owner approves the remaining policy.


---

## 13. Firestore adapter checkpoint — 2026-12-25

The next additive implementation checkpoint is complete on `audit/gas-feature-preservation`.

### Verified in CI

- Added `server/firestoreTenantRepository.ts`, a read-only adapter using the agreed additive paths:
  - `schools/{schoolId}`
  - `schools/{schoolId}/members/{uid}`
  - `schools/{schoolId}/classAssignments/{assignmentId}`
- The adapter validates school status/name, exact membership schoolId and UID, allowed role/status values, and class-assignment schoolId/UID/role/status/classId before returning records.
- The adapter performs reads only. It does not create collections/documents, migrate workspaces, or modify existing personal workspace data.
- Workflow run `51780792444` completed successfully for commit `8cd4da012d63a16ded86a5d68eb53b2e8c1a5a0e`.
- CI executed the tenant authorization suite: 10 passed, 0 failed.
- CI executed `tsc --noEmit`: passed.

### Important limits / open checks

- This successful workflow proves compilation and the current pure authorization tests; it does not prove Firestore data isolation under real Firebase accounts.
- The Firestore adapter is not wired into Express routes or background workers.
- No school documents, memberships, class assignments, or test accounts have been created in Firebase.
- Query/index behavior and malformed Firestore document handling still need dedicated adapter tests with a fake Firestore implementation before route integration.
- Existing legacy GAS endpoints and current personal workspace endpoints remain unchanged.
- CI dependency audit reported 4 vulnerabilities (1 moderate, 3 high), and package engine warnings were observed. Do not run `npm audit fix --force` or upgrade runtime/dependencies without a separate compatibility review.

### Current release gates

1. [x] Owner-approved initial school role and grade/class-transfer policies.
2. [x] Pure tenant authorization helpers and 10 passing unit tests.
3. [x] Read-only Firestore repository adapter added and TypeScript-checked.
4. [ ] Dedicated Firestore adapter tests (valid records, malformed records, wrong tenant/UID, inactive records, query filtering).
5. [ ] Additive school-scoped read-only pilot endpoint; existing `/api/workspace/*` endpoints remain untouched.
6. [ ] Staging-only test school and at least two independent authenticated accounts.
7. [ ] Live cross-account and role-boundary tests, including membership suspension and class reassignment.
8. [ ] Regression test of existing SKI features and legacy compatibility.
9. [ ] Final diff/security review and explicit owner approval before any production rollout.

**Decision:** Stage 3 is still blocked. Do not merge this branch, deploy a school tenant feature, change Firestore rules, create production tenant records, or alter existing grading/queue/export endpoints until gates 4–9 are satisfied. Continue only with additive tests and isolated staging work.


### 13.1 Firestore adapter test coverage added

A dedicated fake-Firestore test suite has now been added at `scripts/test-firestore-tenant-repository.ts`. It checks valid school reads, malformed school/membership rejection, exact membership identity and status handling, and filtering/rejection of cross-school, wrong-UID, inactive, invalid-role, and blank-class assignments. The audit workflow now runs this suite as a separate step. The pending status in this original checkpoint was superseded by workflow run `51786103484`: all 5 adapter tests passed. See section 13.3.


### 13.2 Existing-class verification hardening

A further authorization gap was identified during review: the original class-access helper allowed a school administrator through without proving that the requested class document existed. The additive tenant repository now includes `getSchoolClass(schoolId, classId)`, reading only `schools/{schoolId}/classes/{classId}` and validating exact school/class IDs, non-empty name, and class status. The new `requireExistingSchoolClass` helper rejects missing, mismatched, blank, or archived classes before a route grants class-level access. A test now covers the Admin Sekolah case. This helper must be called by any future class-scoped route; the existing helper alone is not sufficient for school-admin class access.

The Firestore adapter suite also now checks class document identity and status. These new checks are included in the audit workflow; their CI result is pending at this checkpoint. No existing endpoint uses this new code yet.


### 13.3 Latest audit CI result and runtime integration gate — 2026-12-25

**Verified workflow:** [run 51786103484](https://github.com/mapelskiman6jkt-jpg/siskor-ski-main/actions/runs/51786103484), commit `751e302f098e8938f180b4e114f4860e652be594`, branch `audit/gas-feature-preservation`, conclusion `success`.

Exact results from the job log:

- Tenant authorization: **11 passed, 0 failed**.
- Firestore tenant repository: **5 passed, 0 failed**.
- TypeScript validation (`tsc --noEmit`): **passed**.
- The new class-existence gate is included in the passing tests.
- `package.json` was compared against `main`: the audit branch adds the two tenant test scripts; existing app scripts were not removed or replaced.

**Newly confirmed environment blocker before staging/runtime integration:**

- `server/firebaseAdmin.ts` currently fixes the Firebase project ID to `siskor-ski` and rejects any different project ID. This is a deliberate safety guard for the current target, but it means a separate Firebase staging project cannot be selected through configuration yet.
- The audit workflow uses Node 22 while several resolved Firebase client packages report an engine requirement of Node `>=24.12.0`. The workflow still passes, but this compatibility warning must be reviewed before choosing a runtime upgrade.
- Dependency installation reports 4 vulnerabilities (1 moderate, 3 high). No automatic force-upgrade was run.
- No staging Firebase project, Auth test accounts, school fixtures, or live memberships have been provisioned by this work.

**Next safe implementation sequence:**

1. Add a test-only Firebase Emulator Suite path or an explicitly allowlisted staging project configuration. It must fail closed if it targets production unexpectedly; production project selection must remain unchanged.
2. Prove Firebase Auth token verification and Firestore reads against that isolated test target before enabling any school route.
3. Add a separate, read-only school context endpoint behind existing `requireAuth`; it must derive UID only from `req.actorUid`, resolve role from Firestore membership, and leave all `/api/workspace/*` routes untouched.
4. Add endpoint-level positive/negative tests, then role-specific read routes, then write workflows in separate waves.
5. Only after staging cross-account tests and feature regressions pass can Stage 3 be called ready.

**Current gate status:** foundation unit tests and TypeScript are green; Firestore/Auth runtime isolation, route integration, staging fixtures, feature regression, and final review remain open. Stage 3 is **not yet ready to run**. No production Firestore documents, rules, workspace data, secrets, or deployments were changed.
