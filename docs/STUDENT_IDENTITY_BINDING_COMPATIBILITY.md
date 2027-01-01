# Student Identity Binding Compatibility Audit

Status: design/audit only. This document does not create activation codes, change Firestore data, or enable student submissions.

## 1. Verified legacy roster model

The current roster type is `ClassRoster` with `className` and `students: StudentEntry[]`. A `StudentEntry` contains:
- `no: number`
- `name: string`
- optional `nis: string`
- optional `initialAsasScore`

The legacy store writes rosters under:

```text
workspaces/{uid}/rosters/{sanitizeDocId(className)}/students/{sanitizeDocId(no + "_" + name)}
```

The student document stores `no`, `name`, `nis`, and score metadata. It does not currently store a schoolId, immutable studentProfileId, classId, or source-roster identity key.

## 2. Identity risks

1. The current student document ID is derived from number + name. It is a legacy storage key, not a globally unique student identity.
2. A name or roster number can change, causing the derived key to change.
3. Two different students may share a name or a number across classes.
4. NIS may be absent, blank, duplicated, or formatted inconsistently in uploaded files.
5. The same school roster may be uploaded by different teacher UIDs, producing separate legacy workspace copies.
6. A teacher UID workspace is not proof that a roster belongs to a particular school tenant.

Therefore, neither `uid + className + no + name` nor the existing document ID may be treated as a verified school-wide student identity without a reconciliation step.

## 3. Safe binding prerequisites

Before issuing a student activation code, the system must establish all of the following on the server:

- The issuing actor is an active teacher or school_admin in the same active school tenant.
- The selected class and student record are resolved from a school-authorized roster source, not from client-supplied identifiers alone.
- The candidate student is unambiguous within the authoritative school roster.
- A stable school-scoped student profile ID is created or resolved transactionally.
- If NIS is used as a matching attribute, the system checks uniqueness within the school and never exposes NIS in a public URL.
- If NIS is absent or duplicated, an authorized human must verify the student; do not guess by name or number.
- The activation code is high-entropy, single-use, short-lived, stored only as a hash, and bound to one school, one class, and one student profile.
- Redemption checks the authenticated Firebase UID and atomically consumes the activation code while creating the membership binding.
- Repeated redemption by the same UID is idempotent; redemption by a different UID fails.
- A student UID cannot be rebound to another student or school through the activation endpoint.

## 4. Compatibility approach

Do not move or rewrite existing `workspaces/{uid}` records in place.

Recommended staged approach:

1. Keep the current per-UID roster and assessment paths unchanged.
2. Add a read-only roster inspection/reconciliation operation for an authorized school administrator.
3. Create a school-scoped canonical class/student identity only after an authorized reconciliation confirms the source roster belongs to that school.
4. Record provenance: source UID, source roster document ID, source student document ID, reconciliation actor, timestamp, and verification method. Do not copy assessment grades or submissions as part of identity binding.
5. Add a mapping record from the legacy roster key to the canonical school student profile. Enforce uniqueness and conflict detection.
6. Only after this mapping is proven and covered by negative tests, implement single-use activation-code issuance and redemption.
7. Keep the legacy teacher grading workflow operating against its existing data until a separately approved migration plan is tested and reversible.

## 5. Required negative tests

- Student record with no NIS and ambiguous name/number is rejected for automatic binding.
- Duplicate NIS within one school is rejected for automatic binding.
- Same NIS in two different schools does not create cross-school access.
- Client-supplied schoolId, classId, or studentProfileId cannot override server-resolved membership.
- A teacher from school A cannot issue an activation code for school B.
- A revoked, expired, already-consumed, or malformed activation code is rejected.
- A consumed code cannot be redeemed by another UID.
- A student UID already bound to a different student cannot be silently rebound.
- A legacy workspace roster belonging to an unverified UID is not automatically imported into a school tenant.
- No existing grade, submission, roster, or assessment document is deleted or rewritten by the binding flow.

## 6. Release gate

Student task links and upload endpoints remain blocked until identity reconciliation, tenant authorization, private Storage, durable submission queue, deadline/idempotency behavior, audit logging, backup/restore, security tests, and load tests are complete.

This audit is a compatibility boundary, not a claim that student identity binding or student submission is implemented.
