# Student Roster Reconciliation Design (Compatibility Gate)

Status: design and compatibility analysis only. This document does not create student accounts, activation codes, tenant roster records, or Firebase data.

## 1. Verified legacy roster shape

The shared application type currently defines a roster as:
- `ClassRoster.className`
- optional `ClassRoster.homeroomTeacher`
- `ClassRoster.students: StudentEntry[]`
- optional `templateMeta`

Each legacy `StudentEntry` contains:
- `no: number`
- `name: string`
- optional `nis: string`
- optional `initialAsasScore`

The legacy Firestore roster is stored under `workspaces/{uid}/rosters/{sanitizedClassName}/students/{sanitizedNoAndName}`. Assessment students are separately stored under `workspaces/{uid}/assessments/{sanitizedClassName}/students/{sanitizedNoAndName}`.

## 2. Identity limitations

The current student document key is derived from number and name, not an immutable student ID. Class name is also sanitized to form a document ID, so it is not a globally unique class identity. A teacher UID owns the legacy workspace; this does not establish that the roster belongs to a registered school tenant.

NIS may be absent, duplicated, mistyped, reformatted, or reused in data imported by different teachers. Therefore:
- Name + class name is not a safe account binding key.
- Student number + name is not a globally stable identity.
- A unique NIS within one uploaded roster is only a candidate, not proof of school ownership or identity.
- A roster upload from one teacher must not automatically become the school's authoritative roster.

## 3. Required reconciliation record

Before activation codes can be issued, an authorized School Admin must approve an authoritative roster import and reconcile its records. Proposed school-scoped records:

`schools/{schoolId}/rosterImports/{rosterImportId}`
- sourceWorkspaceUid (audit/provenance only)
- sourceClassName
- sourceFileName
- importedAt
- importedByUid
- status: pending_review | approved | rejected
- approvedAt / approvedByUid
- rowCount and reconciliation summary

`schools/{schoolId}/classes/{classId}`
- schoolId
- canonical class label and school-defined class identity
- active status
- created/updated audit fields

`schools/{schoolId}/students/{studentProfileId}`
- immutable generated studentProfileId
- schoolId and classId
- display name
- normalized NIS only if school policy permits
- source roster import and source row reference
- status: active | inactive
- identity verification state and audit fields

The server, not the browser, generates IDs and binds every record to the school resolved from the authenticated School Admin membership. The original imported roster remains unchanged.

## 4. Reconciliation rules

1. Require an active School Admin membership and active school.
2. Import into a pending-review area; never overwrite existing school records.
3. Validate every row's shape; report missing names, invalid numbers, missing NIS and duplicate NIS separately.
4. Do not silently merge duplicate candidates.
5. Compare against existing school students and classes; any ambiguous match requires explicit human resolution.
6. Preserve source row, source workspace UID, and import ID for traceability.
7. Approve the complete import only after conflicts are resolved. Record who approved and when.
8. Create immutable studentProfileIds and stable classIds only during the approved transaction/batched operation.
9. Activation codes must target a specific studentProfileId and classId; never accept client-supplied schoolId/classId/studentProfileId as authority.
10. Re-imports must be idempotent and must not create duplicate student profiles or silently change a student's class.

## 5. Activation prerequisites

An activation code may be issued only when:
- the school and class are active;
- the roster import is approved;
- the target studentProfileId is active and belongs to that school/class;
- the target student has no existing active Firebase UID binding;
- the activation code is random, single-use, short-lived, stored only as a hash, and redeemed transactionally;
- redemption binds one Firebase UID to exactly one studentProfileId;
- duplicate redemption by the same UID is idempotent, while cross-student or cross-school reuse is rejected;
- all issuance, redemption, revocation and admin corrections are audit logged.

## 6. Safe implementation order

1. Add school-scoped roster import and validation preview without mutating approved records.
2. Add School Admin review/approve/reject actions with audit history.
3. Add immutable school class/student records and duplicate-resolution controls.
4. Add single-use student activation code issuance and transactional redemption.
5. Add negative tests for cross-school, cross-class, duplicate NIS, duplicate UID, replay, expiry, revocation and concurrent redemption.
6. Only then connect student task listing and submission upload.

## 7. Implemented pending-review snapshot boundary

The current implementation now adds:
- `POST /api/school-roster/imports`, protected by Firebase authentication, active school tenant resolution, and the `school_admin` role.
- `GET /api/school-roster/imports`, scoped to the authenticated School Admin's resolved school and limited to the latest 50 pending records.
- A school-scoped snapshot at `schools/{schoolId}/rosterImports/{importId}`, with status `pending_review`, creator UID, server timestamp, summary, schema version, and payload hash.
- A deterministic import document ID derived from a client-generated UUID idempotency key. Repeating the same key and same payload returns the existing record; reusing the key with a different payload or actor is rejected.
- A 700 KiB serialized preview limit so the import snapshot stays below Firestore's single-document size ceiling with headroom.
- The School Admin preview page can submit the preview for storage and displays the resulting import ID and pending status.

This is a **review snapshot only**. It does not create or update `schools/{schoolId}/classes` or student profiles, does not modify `workspaces/{uid}`, does not issue activation codes, and does not publish student submission links. The preview payload is retained as received from the server-side validator; it is not treated as verified identity.

The pending import API has not yet been exercised against a non-production Firebase project in this work session. Firestore index/deployment requirements and integration tests remain release gates.

## 9. School Admin review workflow added (decision gate)

The branch now includes:
- A School Admin review page at `/school-admin/roster-review` with a list of pending imports and a detail view.
- Tenant-scoped detail retrieval at `GET /api/school-roster/imports/:importId`; the school ID is resolved from the authenticated membership, never accepted from the browser.
- Inline correction of class name, student number, student name, and NIS/NISN. Corrections are revalidated server-side through the same roster preview validator; approval remains blocked until all conflicts and invalid rows are resolved.
- Correction endpoint `POST /api/school-roster/imports/:importId/corrections` is School Admin-only, school-scoped, pending-status-only, and requires the expected revision to prevent stale concurrent edits.
- The original source preview and every corrected revision are retained in the import's `correctionHistory` subcollection as separate bounded documents; the active import document stores only the latest preview. Each correction also writes an audit event with actor UID, revision, and before/after payload hashes.
- Transactional decision endpoint at `POST /api/school-roster/imports/:importId/decision`.
- Approval is allowed only when every class and student is clean: no invalid rows, duplicate student numbers, duplicate NIS (including duplicates across different classes/sheets), or `needs_review` flags.
- Rejection requires a reason (minimum five characters).
- The decision and actor UID are recorded in the school's audit log. A second decision attempt is rejected as a conflict.
- Approval changes only the import's review status. It does not create canonical classes/student profiles or issue activation codes.

Unit tests cover clean roster approval, duplicate NIS within/across classes, duplicate student numbers, invalid student rows, missing preview data, and a corrected roster passing the same approval gate.

**Still outstanding in this phase:** end-to-end Firestore transaction tests against a non-production Firebase project, plus runtime TypeScript/build validation. No canonical classes/student profiles, student accounts, activation codes, or student submission links are created by this correction workflow.

## 10. Explicit non-goals in this phase

- No migration or deletion of `workspaces/{uid}` records.
- No automatic transfer of teacher-owned rosters to a school.
- No activation route or code issuance.
- No public student upload endpoint.
- No Firestore/Storage production writes.
- No modification to existing grading, deadline, assessment or export behavior.

This design must be reviewed against school registration and identity-verification policy before implementation. A unique NIS is not, by itself, proof that a person controls the corresponding student identity.
