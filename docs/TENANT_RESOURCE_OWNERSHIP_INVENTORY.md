# Tenant Resource Ownership Inventory

Audit date: 2026-12-31  
Branch: `work/school-links-tenant-scale`  
Status: read-only inventory; no storage paths or runtime authorization changed.

## Purpose

Record the current Firestore resource locations and the ownership questions that must be resolved before any route is moved from a user workspace to a school workspace. The existing UID-scoped layout is retained as the compatibility baseline.

## Confirmed current paths

All paths below are currently rooted under `workspaces/{uid}` unless stated otherwise.

| Resource | Current Firestore location | Current usage / contents | Proposed ownership (not yet enforced) |
|---|---|---|---|
| Workspace metadata | `workspaces/{uid}` | UID, timestamps, template metadata | User-private workspace metadata; school association should be separate |
| Class rosters | `workspaces/{uid}/rosters/{classId}` | Class metadata; nested `students` collection | School-shared, subject to school and teacher permissions |
| Roster students | `workspaces/{uid}/rosters/{classId}/students/{studentId}` | Student number, name, NIS, initial ASAS score | School-shared with restricted student PII access |
| Assessments | `workspaces/{uid}/assessments/{classId}` | Class metadata, source docs, version | School-shared, role- and class-scoped |
| Assessment student rows | `workspaces/{uid}/assessments/{classId}/students/{studentId}` | Student grade summary | School-shared, but student read access must be self-only |
| Submissions | `.../students/{studentId}/submissions/{submissionId}` | Submission details and grading evidence | School-shared under teacher permissions; student writes/reads must be restricted |
| Timestamp candidates | `.../submissions/{submissionId}/timestampCandidates/{candidateId}` | Timestamp evidence candidates | School-shared, teacher-only verification |
| Verification audit logs | `.../verificationAuditLogs/{logId}` | Manual verification and grading audit | School-shared, append-only, role-restricted |
| Idempotency keys | `.../idempotencyKeys/{key}` | Duplicate operation protection | School/class-scoped or job-scoped; must be server-controlled |
| Upload reports | `workspaces/{uid}/uploadReports/{reportId}` | Uploaded file report and detected classes | School-shared only after ownership and file access are verified |
| Unmatched submissions | `workspaces/{uid}/unmatchedSubmissions/{id}` | Submissions requiring manual matching | School-shared, teacher-only |
| Grading jobs | `workspaces/{uid}/gradingJobs/{jobId}` | Job summary snapshots | Per-user job view plus durable school-scoped job record where applicable; not yet implemented |
| Rubrics | `workspaces/{uid}/rubrics/{rubricId}` | Teacher-defined rubric definitions | School-shared if explicitly published/assigned; private drafts remain user-owned |
| Rubric audit | `workspaces/{uid}/assessments/global_audit/verificationAuditLogs/{logId}` | Rubric create/update/delete audit | School-shared append-only audit after tenant migration |
| Question bank | `workspaces/{uid}/questionBank/{questionId}` | Questions, answer keys, creator, class/chapter/year | School-shared with authoring permissions; answer keys must not be exposed to students |
| Google integrations | Not included in the inspected resource stores | Separate integration store exists; exact paths require a dedicated follow-up inspection | User-private credentials/configuration; never copied into shared school scope |

## Authorization gaps confirmed

1. The inspected store functions accept a UID and construct UID-scoped paths directly. They do not accept a resolved school tenant context.
2. Rubric and question-bank stores use the same UID workspace model as roster and assessment storage.
3. A UID-scoped path prevents one UID from accidentally reading another UID's workspace through these helpers, but it does not provide shared school access for multiple teachers.
4. Authentication middleware alone does not prove an active school membership or the user's role for a resource.
5. The current class write lock is an in-process JavaScript map. It is not a distributed lock and cannot coordinate multiple server instances.
6. The grading job snapshot path stores metadata under the UID workspace; this does not establish durable queue recovery or guarantee that in-flight work resumes after a process restart.

## Route and permission requirements before migration

| Operation | School Admin | Teacher | Student |
|---|---|---|---|
| View/manage school membership and invites | Allowed | Denied | Denied |
| Manage school-wide class roster | Allowed, audited | Only assigned/authorized classes | Denied |
| Read assessment and class gradebook | School-wide as authorized | Assigned classes only | Own record only |
| Create/update rubric | School policy/admin | Authorized teacher; publish/assign scope explicit | Denied |
| Read question bank | As authorized | Authorized teacher | Only released questions; never answer keys |
| Submit own work | Administrative exception only if explicitly designed | Teacher workflow only | Own assigned task only |
| Verify timestamps / edit grades | Audited admin override | Assigned class only, audited | Denied |
| Export data | Explicit school scope, audited | Assigned class scope | Own permitted data only |

This matrix is a design requirement, not a claim that the current APIs enforce these permissions.

## Safe next implementation gates

1. Inspect every route that calls the listed stores and record the exact endpoint, HTTP method, actor identity source, and client-controlled identifiers.
2. Add a server-side storage-scope resolver that accepts only a verified Firebase UID and resolves active membership from server-owned records. It must return explicit legacy or school scope; clients must not select `schoolId`.
3. Keep existing UID paths readable during migration. Do not dual-write by default and do not copy records until resource ownership, conflict rules, and verification manifests are specified.
4. Migrate one resource family and its complete read/write/export routes at a time, with role-negative tests and cross-school isolation tests.
5. Replace process-local coordination with durable, distributed idempotency/locking and queue recovery before any high-concurrency claim.
6. Keep student private records and teacher-private drafts separate from school-shared records. Never move integration secrets into a school-shared collection.

## Explicitly out of scope

- No Firestore data migration, deletion, rewrite, or live provisioning.
- No changes to grading algorithms or protected grading modules.
- No route activation or frontend cutover.
- No merge to `main` and no production deployment.
- No claim of 5,000 concurrent-user readiness.
