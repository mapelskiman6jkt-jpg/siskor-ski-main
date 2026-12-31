# SISKOR-SKI — School Tenant Migration Plan

Status: design baseline for isolated development branch only.
Branch: work/school-links-tenant-scale
Production safety: no GAS production deployment, no main-branch changes, no live data migration.

## 1. Current verified baseline

- School invitation and membership records exist in Firestore.
- Server resolves tenant context from authenticated Firebase UID and server-side membership; it does not accept schoolId/role from request parameters as authority.
- School Admin roster import currently creates a pending review snapshot. Approval does not yet publish canonical class/student records.
- School join currently starts with Firebase anonymous authentication; that is insufficient as the final proof of a real student/teacher identity.
- Main application still contains a literal GAS production endpoint and a separate GAS request helper. It must not be used for write testing until endpoint isolation is fixed.
- Existing legacy UID workspace routes remain in place and have not all been migrated to school tenant scope.

## 2. Canonical Firestore model proposal

All records are scoped below a school document or include a server-validated schoolId with composite query/index constraints.

    schools/{schoolId}
      profile: { name, status, createdAt, schemaVersion }
      members/{uid}: { role, status, joinedAt, identityProvider, emailVerified }
      classes/{classId}: { name, academicYear, status }
      students/{studentId}: { rosterNumber, nisHash, displayName, classId, status, activationStatus }
      assignments/{assignmentId}: { title, taskType, deadlineAt, deadlineTimezone, status, createdBy, rubricVersion }
      submissions/{submissionId}: { studentId, assignmentId, requestId, status, objectPath, submittedAt, contentHash }
      gradeResults/{submissionId}: { score, rubricBreakdown, evidenceRefs, graderVersion, reviewedAt }
      auditLogs/{eventId}: { actorUid, action, targetType, targetId, createdAt }
      idempotency/{requestId}: { actorUid, operation, payloadHash, resultRef, state, expiresAt }
      gradingJobs/{jobId}: { state, leaseOwner, leaseUntil, attempts, nextAttemptAt, createdAt }

The model is a proposal, not an instruction to migrate current production documents. Existing school membership and invite collection paths must be reconciled before implementation.

## 3. Identity and roster activation

1. School Admin uploads roster; server validates duplicate NIS/roster numbers and class membership.
2. Admin reviews and approves a versioned snapshot.
3. A separate publish action writes canonical class/student records idempotently and records the source import revision.
4. Each student receives a one-time activation code or school-issued identity credential. Store only a hash of the code; expire it and mark it consumed in a Firestore transaction.
5. Activation checks the student roster record, school, class, and status server-side. Do not trust a client-supplied name, class, NIS, or schoolId as proof.
6. Where practical, link the activated identity to a verified Google account. Anonymous Firebase UID may be used only as a temporary session before activation, not as sufficient identity.
7. Teacher membership must be created by a school admin invitation and must not permit role escalation or school switching from client input.

## 4. Submission acceptance contract

- Client generates a cryptographically random requestId once per logical submission and reuses it on retry.
- Server derives UID and schoolId from verified token + active membership; derives studentId from the activated membership/roster.
- Validate assignment belongs to same school and is open according to server time and the configured deadline policy.
- Upload binary directly to private object storage using a short-lived signed upload URL; enforce per-file and per-assignment limits, content type checks, and checksum.
- Finalize submission in a Firestore transaction: create idempotency record and submission record only if requestId is new; if same requestId and same payload hash, return the original receipt; if payload differs, return conflict.
- Return success only after the database transaction is committed and the object is verified. Receipt includes submissionId, server timestamp, and durable status.
- AI grading is asynchronous. Failure or quota exhaustion must not undo accepted submission.
- Queue claim uses Firestore transaction or a managed durable queue; workers use leases, retry policy, dead-letter handling, and per-submission idempotency.
- Keep original uploaded file immutable; corrections/re-submissions are new versioned records with explicit audit trail.

## 5. Authorization rules

- Client never chooses an authoritative schoolId, studentId, role, or teacher identity.
- Every read/write query is constructed server-side with schoolId from tenant context.
- School Admin may manage only their own school.
- Teacher can access only assigned classes/assignments within their school.
- Student can read eligible assignments and create/read only their own submissions.
- Grade changes require teacher/admin role, assignment/class scope, expectedVersion, requestId, and audit record.
- Cross-school access returns a generic not-found/forbidden response without disclosing another tenant's existence.
- Firestore client rules remain default-deny while backend service-account access is used; do not loosen rules as a shortcut.

## 6. Migration sequence and safety gates

A. Inventory current collections/sheets and map old workspace UID records to schoolId only where ownership can be proven. Unknown ownership remains quarantined for manual review.
B. Implement canonical roster publish in a staging project/namespace; do not mutate current live roster.
C. Implement student activation and verified teacher membership.
D. Implement school-scoped assignment CRUD and read paths.
E. Implement durable submission upload/finalization and receipt.
F. Implement grading queue and grade result paths.
G. Add exports with tenant-scoped queries.
H. Run School A/School B positive and negative tests, duplicate/retry tests, restart recovery tests, and audit-log verification.
I. Only after explicit owner approval, plan a reversible production migration with backup, dry-run report, counts, checksum reconciliation, and rollback plan.

## 7. Acceptance tests required before release

- A student from School A cannot view School B assignment or submission even with guessed IDs.
- A teacher from School A cannot grade School B submission.
- A School Admin from A cannot list/regenerate/revoke B invitations.
- Replaying same requestId and same payload returns same receipt and creates one submission.
- Replaying same requestId with different payload is rejected.
- Worker restart recovers expired lease and never duplicates a committed grade.
- Upload interruption before finalize creates no accepted submission; retry can safely resume.
- Accepted submission count equals durable submission count after load test; no cross-student or cross-school records.
- Load test reports p50/p95/p99, throughput, error rate, queue drain time, and exact accepted/lost/duplicate counts.

## 8. Non-goals for this stage

- No main branch merge.
- No GAS production URL invocation or deployment.
- No production Firestore migration or rule changes.
- No claim that 5,000 concurrent users are supported until staging load tests demonstrate it.


## 9. Initial canonical roster publication added on the isolated branch

The branch now includes an explicit School Admin action and backend endpoint:

- `POST /api/school-roster/imports/:importId/publish`
- Requires Firebase authentication, active school tenant context, and `school_admin` role.
- Requires the roster import to be approved and pass the roster approval validator again on the server.
- Creates school-scoped `classes` and `students` records in one Firestore transaction.
- Uses deterministic class/student IDs; NIS-derived identity keys use HMAC with a server-only `SISKOR_STUDENT_IDENTITY_PEPPER` value (minimum 32 characters). Raw NIS is not copied into canonical student documents.
- Requires the school to have no canonical class/student records yet. It refuses to merge or overwrite existing canonical rosters; later imports need a dedicated reviewed reconciliation workflow.
- Enforces a conservative maximum of 350 total class + student records per initial atomic publication to remain below Firestore transaction write limits with room for metadata/audit writes.
- Repeated publication of the same already-published import returns the existing publication result.
- Records an audit event and marks the import `published` transactionally.
- Does not create Firebase student accounts, issue activation codes, bind student UIDs, enable student routes, or modify legacy workspaces.

### Operational configuration gate

Before the endpoint can be used in a non-production staging environment, set `SISKOR_STUDENT_IDENTITY_PEPPER` in that environment's secret manager. Do not put it in source code, frontend variables, GitHub commits, or logs. If absent or too short, publication fails closed with HTTP 503.

### Validation still required

- CI TypeScript and frontend build for the latest commit.
- Firestore Emulator or dedicated non-production Firebase integration tests for atomic publication, idempotent retry, rejection of non-approved imports, pre-existing canonical roster refusal, and School A/School B isolation.
- A staging-only configuration check for the identity pepper.
- Review of any Firestore composite indexes needed by roster-import listing.


## 10. Verified human identity gate for school invite redemption

A security review found that the existing join page initialized Firebase Anonymous Auth and the invite redemption endpoint accepted any valid Firebase ID token. A valid token is not equivalent to a verified person identity.

The branch now adds a fail-closed identity gate:

- `requireAuth` derives `actorIsVerifiedHuman` from verified Firebase token claims using a pure validator.
- School invite redemption rejects anonymous sessions and accounts without a verified email.
- The accepted provider is explicitly `google.com` with `email_verified === true`.
- The join page offers linking the current anonymous workspace to Google, preserving the Firebase UID, and only enables redemption after the client sees a verified Google-linked account. The server independently verifies the claims; client state is not trusted.
- A focused unit test covers Google verified, anonymous, unverified Google, other provider, and null claims.

This is an onboarding identity gate, not a complete student-to-roster binding mechanism. It does not prove that a Google account belongs to the student named on a roster. Student activation still requires a separately controlled, single-use roster matching process and must not be inferred from name/email alone.

The CI workflow now runs the new identity validator test. No Firebase production or staging account was created or modified by these code changes.


## 11. Pembatasan undangan umum dan aktivasi siswa

Undangan umum berbasis tautan hanya boleh menerbitkan keanggotaan **guru**. Endpoint pembuatan undangan menolak role siswa; endpoint regenerasi menolak undangan siswa lama; endpoint redeem juga menolak undangan ber-role siswa meskipun token dan akun Google valid. Pilihan siswa pada panel School Admin dinonaktifkan sementara.

Alasan: Google terverifikasi membuktikan kontrol atas akun Google, tetapi tidak membuktikan bahwa pemilik akun adalah siswa pada baris roster tertentu. Keanggotaan siswa harus menunggu proses pencocokan roster sekolah dan aktivasi satu kali yang terikat pada satu dokumen siswa. NIS unik saja juga belum cukup untuk menerbitkan kode aktivasi. Tidak ada akun siswa atau UID siswa yang otomatis dibuat oleh perubahan ini.

Tes kebijakan generic invite ditambahkan pada `test-tenant-validation`. Aktivasi siswa tetap menjadi pekerjaan Tahap 3; pembatasan ini adalah pengamanan sementara agar tautan guru tidak dapat dipakai untuk mendaftarkan akun siswa secara keliru.


## 12. Aktivasi siswa berbasis roster (server-side gate)

Implementasi awal menyediakan dua endpoint terproteksi:
- School Admin aktif pada tenant-nya menerbitkan kode untuk satu `studentId` kanonis dengan konfirmasi eksplisit `confirmRosterIdentity=true`.
- Kode acak 24-byte ditampilkan satu kali; yang disimpan sebagai identitas kode adalah SHA-256 hash. Masa berlaku 24 jam.
- Penebusan hanya menerima akun Firebase Google terverifikasi. Transaksi Firestore mengunci status kode, sekolah, baris siswa, dan UID; kemudian mengubah status kode menjadi redeemed, mengikat UID pada dokumen siswa, membuat membership role student, serta mencatat audit.
- Kode salah, kedaluwarsa, sudah dipakai, baris siswa tidak cocok, UID sudah terikat, atau akun sudah memiliki catatan membership akan ditolak.
- NIS unik tidak otomatis menerbitkan kode. Konfirmasi School Admin adalah pernyataan rekonsiliasi manual terhadap identitas siswa.

Status implementasi UI (31 Desember 2026): halaman School Admin `/school-admin/student-activation` menampilkan kandidat roster sekolah aktif, meminta konfirmasi eksplisit pencocokan identitas manual, dan menampilkan kode satu kali; halaman siswa `/student/activate` mewajibkan Google terverifikasi sebelum menukar kode. Endpoint daftar kandidat hanya membaca koleksi `schools/{schoolId}/students` dari tenant context server dan tidak mengirim NIS/hash identitas ke klien. CI TypeScript dan frontend build telah lulus pada commit UI. Penguatan lanjutan (31 Desember 2026): penerbitan kode baru kini mencabut kode aktif sebelumnya dalam transaksi yang sama; penukaran memeriksa ulang status siswa harus tetap active, hash kode pada dokumen siswa harus cocok, dan kedua timestamp kedaluwarsa harus valid. Tes unit format kode dan validitas expiry ditambahkan ke CI. Batas yang masih terbuka: pengujian integrasi Firestore untuk race/replay simultan, penolakan membership yang sudah ada, pembatalan siswa di tengah masa kode, dan isolasi antar-sekolah; tes unit tidak menggantikan bukti transaksi Firestore. Alur belum boleh diperlakukan sebagai siap produksi sampai tes integrasi tersebut selesai.
