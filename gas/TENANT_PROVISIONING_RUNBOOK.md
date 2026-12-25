# SISKOR-SKI — Tenant Provisioning Runbook (Read Before Production)

This runbook prepares the existing SISKOR spreadsheet for secure_v2. It is deliberately manual and operator-controlled. It does not authorize automatic account linking, role assignment, or data migration.

## Safety rules

- Use the existing spreadsheet referenced by Script Property `SISKOR_SPREADSHEET_ID`.
- Never replace, rename, clear, or reorder the seven legacy sheets: Users, ExamPackageMeta, Classes, Assignments, Submissions, Settings, AiQueue.
- Never copy legacy passwords into any new sheet.
- Never infer Firebase UID ownership from username, display name, NISN, or class name.
- Do not activate a mapping until an operator has independently verified the Firebase account and the matching legacy Users row.
- Do not expose ID tokens, API keys, passwords, or student data in logs or screenshots.
- Provisioning sheets must be added only after the operator has confirmed the target spreadsheet and taken a backup.

## Required additive sheets and exact headers

Create these as new sheets only if they do not already exist. If a sheet exists with different headers, stop and review it; do not overwrite its first row.

1. `Schools`: `schoolId | name | status | createdAt`
2. `SchoolMembers`: `schoolId | uid | role | status | email | createdAt`
3. `SchoolClasses`: `schoolId | classId | name | status | createdAt`
4. `ClassAssignments`: `schoolId | classId | teacherUid | status | createdAt`
5. `StudentEnrollments`: `schoolId | classId | studentUid | status | effectiveFrom | effectiveTo | createdAt`
6. `GradeAudit`: `eventId | schoolId | classId | studentUid | submissionId | actorUid | action | beforeJson | afterJson | createdAt`
7. `GradeMutationRequests`: `requestId | schoolId | submissionId | actorUid | status | beforeJson | afterJson | createdAt | updatedAt`
8. `PlatformOperators`: `uid | status | createdAt | createdBy`
9. `LegacyIdentityLinks`: `schoolId | uid | legacyUserId | status | createdAt | createdBy`
10. `AssignmentTenantLinks`: `schoolId | assignmentId | classId | teacherUid | status`
11. `SubmissionTenantLinks`: `schoolId | submissionId | assignmentId | classId | studentUid | status`

The first eight headers are consumed by the tenant schema module; the final three are required by the legacy bridge.

## Controlled first-school bootstrap

Do not bootstrap by browser request. There is intentionally no public action that can create a school, membership, operator, or legacy identity link.

An authorized operator must establish, out-of-band and with independent verification:

1. A unique, stable `schoolId` for this existing school.
2. The Firebase UID of the intended school administrator, obtained from the authenticated Firebase account—not from a browser-supplied field.
3. The matching legacy `Users.id` after verifying the account holder with the school.
4. A `Schools` row with status `ACTIVE`.
5. A `SchoolMembers` row for that UID with role `school_admin` and status `ACTIVE`.
6. A `LegacyIdentityLinks` row joining that same UID to the verified `Users.id`, status `ACTIVE`.
7. Only then, add school classes, teacher memberships and class assignments, student memberships and enrollments, and ownership links for existing tasks/submissions.

Do not grant `PlatformOperators` status merely to make a login work. Platform operator status is a separate privileged capability.

## Legacy mapping requirements

- `Classes.id` maps to `SchoolClasses.classId`; verify uniqueness within the school.
- `Assignments.id` maps to `AssignmentTenantLinks.assignmentId`; map its class and verified teacher UID.
- `Submissions.id` maps to `SubmissionTenantLinks.submissionId`; verify its parent assignment, class, and student UID.
- Existing `teacherUsername`, `studentUsername`, `className`, and display names are not authorization evidence. They may be used only to locate candidate rows for human review.
- Reject duplicate IDs, ambiguous matches, orphan submissions, missing student enrollments, and mismatched assignment/class links. Do not guess.
- The legacy Users role must match the secure role: ADMIN ↔ school_admin, TEACHER ↔ teacher, STUDENT ↔ student.

## Verification gates before enabling frontend reads/writes

1. Verify Firebase token authentication using a real signed-in browser session; never paste the token into chat or a URL.
2. Verify one school administrator can see only the provisioned school context.
3. Verify a teacher can see only assigned classes and enrolled students.
4. Verify a student can see only their own submissions and enrolled class tasks.
5. Verify a second Firebase UID in a different school cannot read the first school's data.
6. Verify an unmapped UID, inactive member, duplicate mapping, unknown class, and cross-school ID are denied.
7. Verify grade mutation only works for the assigned teacher and records audit + idempotency rows.
8. Run all checks against a test copy first. Do not run destructive or bulk migration operations against production.

## Current implementation status

- secure_v2 ping route is confirmed active by the user.
- Firebase ID token verification is implemented through Identity Toolkit lookup.
- Tenant and legacy mapping helpers exist, but they are not a completed onboarding workflow.
- `sksTenantEnsureSchema_()` creates missing sheets and therefore must not be called against production until the backup and header review above are complete.
- The legacy profile/task bridge and grade mutation helpers are not yet wired into the main frontend workflow.
- No tenant rows or mapping rows have been written to production by this runbook.
