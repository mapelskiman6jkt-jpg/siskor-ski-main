# Peta Endpoint Express — Audit H-03

Tanggal: 1 Januari 2027  
Branch: `work/school-links-tenant-scale`

## Arti klasifikasi

- **Tenant school**: memakai `requireTenantContext` dan role sekolah; schoolId diambil dari membership server-side.
- **UID workspace**: seluruh route API tetap melewati `requireAuth` global, lalu data dibatasi berdasarkan Firebase UID/workspace. Ini mengisolasi akun, tetapi **bukan** otorisasi tenant sekolah/class.
- **Public callback/health**: pengecualian yang disengaja dan tidak mengakses workspace sekolah.
- **Mixed/legacy**: memakai UID workspace dan/atau payload browser; perlu peninjauan sebelum digunakan sebagai jalur data sekolah.

## Daftar route

| Endpoint | Metode | Kategori | Kontrol saat ini | Penilaian H-03 |
|---|---|---|---|---|
| `/api/health` | GET | Public | Status/timezone saja | Health publik |
| `/api/integrations/google/callback` | GET | Public callback | OAuth state sekali pakai, terikat UID | Pengecualian callback |
| `/api/school-roster/preview` | POST | Tenant school | School Admin aktif | Tenant-gated |
| `/api/school-roster/imports` | POST/GET | Tenant school | School Admin aktif; data memakai schoolId konteks | Tenant-gated |
| `/api/school-roster/imports/:importId` | GET | Tenant school | School Admin aktif; school-scoped lookup | Tenant-gated |
| `/api/school-roster/imports/:importId/corrections` | POST | Tenant school | School Admin aktif; school-scoped transaction | Tenant-gated |
| `/api/school-roster/imports/:importId/publish` | POST | Tenant school | School Admin aktif; school-scoped publish | Tenant-gated |
| `/api/school-roster/students/activation-candidates` | GET | Tenant school | School Admin aktif; subcollection sekolah | Tenant-gated |
| `/api/school-roster/students/:studentId/activation-code` | POST | Tenant school | School Admin aktif; schoolId dari konteks | Tenant-gated |
| `/api/student-activation/redeem` | POST | Tenant-bound redemption | Firebase verified-human + one-time code transaction; membership dibuat pada schoolId kode | Tenant-bound; perlu abuse/rate-limit test |
| `/api/school-roster/imports/:importId/decision` | POST | Tenant school | School Admin aktif; school-scoped decision | Tenant-gated |
| `/api/integrations/google/connect` | GET | UID workspace | Firebase UID/email terverifikasi; OAuth state | UID-isolated, bukan school-role |
| `/api/integrations/google/status` | GET | UID workspace | Integrasi milik UID | UID-isolated |
| `/api/integrations/google` | DELETE | UID workspace | Hapus integrasi UID sendiri | UID-isolated |
| `/api/workspace/bootstrap` | GET | UID workspace | Workspace berdasarkan actor UID | Legacy single-teacher |
| `/api/workspace/assessments/:className/students/:studentKey` | GET | UID workspace | Detail dalam workspace UID | Legacy; belum school/class membership |
| `/api/workspace/classes/:classId` | DELETE | UID workspace | Hapus kelas dalam workspace UID | Legacy; belum school/class membership |
| `/api/workspace/reports/:reportId` | DELETE | UID workspace | Hapus laporan dalam workspace UID | Legacy; belum school/class membership |
| `/api/jobs` | GET | UID workspace | Queue snapshot UID | Legacy queue |
| `/api/uploads/intents` | POST | Tenant school | Teacher aktif; intent UID + school membership | Tenant-gated |
| `/api/uploads/finalize` | POST | Tenant school | Teacher aktif; intent/object ownership diperiksa | Tenant-gated |
| `/api/grading/assignments` | POST | Tenant school | Teacher aktif; schoolId dari konteks | Tenant-gated |
| `/api/uploads/submit` | POST | Tenant school | Teacher aktif; schoolId dari konteks dan job tervalidasi | Tenant-gated |
| `/api/durable-queue/jobs/:jobId` | GET | Tenant school | Teacher aktif; job UID dan schoolId dicocokkan | Tenant-gated |
| `/api/durable-queue/recover` | POST | Tenant school | Teacher aktif; recover dibatasi UID | Tenant-gated; perlu pembatasan operasi/kuota |
| `/api/jobs/assignments` | POST | UID workspace + multipart | Actor UID; enqueue workspace UID | Legacy upload/queue; H-03 |
| `/api/jobs/:jobId/cancel` | POST | UID workspace | Job berdasarkan UID | Legacy queue |
| `/api/jobs/completed` | DELETE | UID workspace | Riwayat selesai berdasarkan UID | Legacy queue |
| `/api/rubrics` | GET/POST | UID workspace | Rubrik berdasarkan UID | Legacy; bukan school-shared |
| `/api/rubrics/:rubricId` | GET/PUT/DELETE | UID workspace | Rubrik berdasarkan UID | Legacy; bukan school-shared |
| `/api/question-bank` | GET/POST | UID workspace | Bank soal berdasarkan UID | Legacy; belum school/class scoped |
| `/api/question-bank/:questionId` | GET/PUT/DELETE | UID workspace | Soal berdasarkan UID | Legacy; belum school/class scoped |
| `/api/question-bank/import` | POST | UID workspace + multipart | Actor UID; impor ke bank soal UID | Legacy; belum school/class scoped |
| `/api/rosters/upload` | POST | UID workspace + multipart | Actor UID; roster workspace UID | Legacy; belum school/class scoped |
| `/api/rosters/replace/:reportId` | POST | UID workspace + multipart | Actor UID; replace workspace UID | Legacy; belum school/class scoped |
| `/api/assignments/report/:reportId/replace` | POST | UID workspace + multipart | Actor UID; replace/enqueue workspace UID | Legacy; belum school/class scoped |
| `/api/assignments/grade` | POST | UID workspace + multipart | Actor UID; penilaian workspace UID | Legacy; belum school/class scoped |
| `/api/asas/upload` | POST | UID workspace + multipart | Actor UID; ASAS workspace UID | Legacy; belum school/class scoped |
| `/api/asas/replace/:reportId` | POST | UID workspace + multipart | Actor UID; replace ASAS workspace UID | Legacy; belum school/class scoped |
| `/api/assessments/:className/students/:studentKey/submissions/:submissionId/replace` | POST | UID workspace + multipart | Actor UID; mutasi submission workspace UID | Legacy; belum school/class scoped |
| `/api/assessments/:className/students/:studentKey/submissions/:submissionId` | DELETE | UID workspace | Actor UID; hapus submission workspace UID | Legacy; belum school/class scoped |
| `/api/assessments/recalculate` | POST | UID workspace | Actor UID; menerima patch nilai dari payload | Legacy; payload perlu validasi |
| `/api/ai-command` | POST | UID workspace | Actor UID; command dan classAssessment dari payload | Legacy; perlu validasi kepemilikan kelas |
| `/api/assessments/unmatched/assign` | POST | UID workspace | Actor UID; target dari payload | Legacy; perlu validasi kelas/siswa |
| `/api/export/file` | POST | UID workspace | Handler export memakai actor UID | Legacy; verifikasi hanya data UID |
| `/api/export/docx` | POST | UID workspace | Handler export memakai actor UID | Legacy; verifikasi hanya data UID |
| `/api/export/all-zip` | POST | UID workspace | Workspace UID; class selector dari payload | Legacy; selector harus dicocokkan dengan workspace |

## Temuan utama

1. Semua route di atas kecuali health dan callback OAuth berada di bawah `app.use('/api', requireAuth)`. Ini bukan daftar route tanpa autentikasi; perbedaannya adalah **autentikasi UID** versus **otorisasi tenant sekolah/role**.
2. Endpoint school-roster, teacher upload-intent, assignment/intake, dan durable-job memakai konteks tenant. Ini jalur sekolah baru.
3. Endpoint workspace, jobs lama, rubrics, question-bank, roster upload, grading, ASAS, AI command, mutasi assessment, dan export masih jalur UID-workspace. Firebase Auth tidak otomatis menjadikannya school-tenant-aware.
4. Tidak aman menambahkan `requireTenantContext` membabi buta ke semua route: route legacy belum memiliki migrasi class/roster/assessment yang mengikat data lama ke schoolId. Perubahan massal berisiko memutus alur guru.
5. Guardrail multipart H-01 membatasi memori, tetapi tidak menyelesaikan otorisasi H-03.

## Rencana penutupan H-03

- Tahap A: inventaris route selesai.
- Tahap B: cocokkan pemanggil frontend aktif dengan route dan klasifikasikan route yang masih dipakai.
- Tahap C: untuk endpoint sekolah yang dipakai guru, tambahkan school/class ownership check dari membership dan canonical school records. Jangan percaya `schoolId`, `uid`, nama kelas, atau student key dari browser tanpa pencocokan server-side.
- Tahap D: uji lintas sekolah untuk read/write/delete/export, manipulasi parameter kelas/siswa, dan role student/teacher/admin.
- Tahap E: route legacy yang belum dimigrasikan tetap diberi label dan tidak dijadikan jalur sekolah baru.

**Status:** inventaris statis selesai; H-03 belum tertutup. Tidak ada perubahan pada route legacy dalam dokumen ini.

## Pencocokan pemanggil frontend aktif (commit `f30c174`)

Pemeriksaan dilakukan pada seluruh file TypeScript/TSX di `src/` yang memanggil helper API atau URL `/api/*`.

| File frontend | Endpoint yang dipanggil | Status pemanggil | Kategori keamanan |
|---|---|---|---|
| `src/SchoolTenantPages.tsx` | `GET /api/school-tenant/me` | Aktif | UID auth + membership sekolah aktif |
| `src/SchoolTenantPages.tsx` | `GET/POST /api/school-tenant/invites` | Aktif | School Admin diperiksa oleh `requireSchoolAdmin` |
| `src/SchoolTenantPages.tsx` | `POST /api/school-tenant/invites/:id/regenerate` | Aktif | School Admin + kepemilikan schoolId diverifikasi |
| `src/SchoolTenantPages.tsx` | `POST /api/school-tenant/invites/:id/revoke` | Aktif | School Admin + kepemilikan schoolId diverifikasi |
| `src/SchoolTenantPages.tsx` | `POST /api/school-tenant/redeem` | Aktif | Email verified + transaksi invite/membership |
| `src/SchoolTenantPages.tsx` | `POST /api/school-roster/preview` | Aktif | Tenant school + School Admin |
| `src/SchoolTenantPages.tsx` | `GET/POST /api/school-roster/imports` | Aktif | Tenant school + School Admin |
| `src/SchoolTenantPages.tsx` | `GET /api/school-roster/imports/:id` | Aktif | Tenant school + School Admin |
| `src/SchoolTenantPages.tsx` | `POST /api/school-roster/imports/:id/corrections` | Aktif | Tenant school + School Admin |
| `src/SchoolTenantPages.tsx` | `POST /api/school-roster/imports/:id/publish` | Aktif | Tenant school + School Admin |
| `src/SchoolTenantPages.tsx` | `POST /api/school-roster/imports/:id/decision` | Aktif | Tenant school + School Admin |
| `src/SchoolTenantPages.tsx` | `GET /api/school-roster/students/activation-candidates` | Aktif | Tenant school + School Admin |
| `src/SchoolTenantPages.tsx` | `POST /api/school-roster/students/:id/activation-code` | Aktif | Tenant school + School Admin |
| `src/components/QuestionBankModal.tsx` | `GET/POST /api/question-bank`, `PUT/DELETE /api/question-bank/:id`, `POST /api/question-bank/import` | Aktif | UID workspace saja; H-03 untuk data sekolah |
| `src/components/RubricManagerModal.tsx` | `GET/POST /api/rubrics`, `GET/PUT /api/rubrics/:id` | Aktif | UID workspace saja; H-03 untuk rubrik bersama sekolah |
| `src/components/StudentDetailDrawer.tsx` | `GET /api/workspace/assessments/:className/students/:studentKey` | Aktif | H-03 Tahap C: tenant membership + classAssignments aktif; School Admin sekolah sendiri; legacy fallback hanya workspace UID sendiri |
| `src/App.tsx` | GAS `secure_v2` request langsung ke URL GAS | Aktif pada komponen App legacy | Bukan Express; perlu audit terpisah terhadap GAS secure_v2 |
| `src/lib/apiClient.ts` | Helper umum untuk GET/POST/PUT/DELETE/multipart/download | Infrastruktur | Mengirim Firebase bearer token; tidak menambahkan tenant policy sendiri |

### Router school-tenant yang sebelumnya perlu dicatat

Route `/api/school-tenant/*` didaftarkan melalui `registerSchoolTenantRoutes(app)` di `server.ts`, implementasinya berada di `server/schoolTenantService.ts`, dan dipanggil oleh `SchoolTenantPages.tsx`. Seluruhnya berada di bawah middleware `app.use('/api', requireAuth)`.

Pemeriksaan spesifik:
- `GET /me`: membaca membership UID, memvalidasi schoolId/role dan status sekolah.
- Invite create/list/regenerate/revoke: `requireSchoolAdmin(uid)` memvalidasi membership aktif, role admin, schoolId, dan status sekolah; operasi invite juga memeriksa kepemilikan schoolId.
- Invite redeem: mensyaratkan verified-human, teacher-only, token undangan, sekolah aktif, batas penggunaan, dan transaksi membership/audit.
- Route invite tidak memakai middleware `requireTenantContext` secara langsung; otorisasi sekolah dilakukan di `requireSchoolAdmin` atau transaksi redeem. Klasifikasinya tetap tenant-aware setelah validasi server-side.

### Prioritas tindak lanjut H-03 berdasarkan pemakaian frontend

1. **Question Bank** — pemanggil UI aktif; tentukan apakah bank soal dimaksudkan personal per guru atau dibagikan dalam sekolah. Jika sekolah, migrasikan storage key/ownership dan tambahkan role/class policy sebelum UI dipakai sebagai data bersama.
2. **Rubrik** — pemanggil UI aktif; tentukan kepemilikan personal vs sekolah. Rubrik penilaian sekolah harus memiliki schoolId canonical dan izin baca/tulis yang sesuai.
3. **Student detail drawer** — pemanggil UI aktif tetapi endpoint UID-workspace. Sebelum digunakan untuk daftar siswa sekolah, tambahkan verifikasi class membership dan schoolId yang diambil dari membership/roster server-side.
4. **App.tsx GAS secure_v2** — ini bukan route Express. Jangan menyamakan hasil E2E Express dengan pengamanan GAS; audit terpisah diperlukan jika jalur ini masih menjadi frontend produksi.
5. **Private upload-intent / durable queue** — route sudah tenant-gated, tetapi pemanggil frontend yang ditemukan dalam pemeriksaan ini belum menunjukkan pemakaian langsung pada komponen upload utama. Perlu pemeriksaan integrasi dan keputusan migrasi UI; jangan menganggap alur lama otomatis telah beralih.

**Kesimpulan pemetaan:** route sekolah dan roster punya pemanggil UI aktif serta kontrol tenant. Tiga kelompok endpoint Express legacy yang terkonfirmasi masih dipakai frontend adalah Question Bank, Rubrik, dan Student Detail. Belum ada perubahan pada endpoint tersebut dalam tahap pemetaan ini.


## H-03 Tahap A — pemeriksaan kompatibilitas Rubrik sebelum migrasi

Pemeriksaan lanjutan pada commit branch kerja setelah H-01 menunjukkan bahwa /api/rubrics/* tidak aman dimigrasikan hanya dengan menambahkan requireTenantContext:

1. **Lokasi data saat ini personal per UID.** server/rubricStore.ts menyimpan rubrik di workspaces/{actorUid}/rubrics/{rubricId}; tidak ada schoolId pada dokumen rubrik saat ini.
2. **Log audit juga personal per UID.** Pembuatan, perubahan, dan penghapusan menulis ke workspaces/{actorUid}/assessments/global_audit/verificationAuditLogs. Migrasi harus mempertahankan jejak ini dan menambahkan audit sekolah tanpa menghapus log lama.
3. **Jalur grading bergantung pada penyimpanan personal.** server/customRubricAssignmentRouter.ts memanggil loadSingleRubric(actorUid, rubricId) pada proses penilaian. Mengalihkan hanya route CRUD ke koleksi sekolah dapat membuat proses grading gagal menemukan rubrik.
4. **Frontend memakai ID rubrik untuk seleksi dan permintaan grading.** src/components/RubricManagerModal.tsx melakukan CRUD melalui /api/rubrics; src/components/RubricSelectorPanel.tsx mengirim rubricId; jalur grading juga perlu menyelesaikan ID tersebut dengan konteks sekolah yang tervalidasi.
5. **Snapshot penilaian dan ekspor memiliki ketergantungan historis.** server/customRubricExportEnhancer.ts membaca snapshot rubrik dari data penilaian. Snapshot lama harus tetap menjadi sumber historis dan tidak boleh ditulis ulang ketika rubrik master dipindahkan atau dibagikan.

### Rencana migrasi aman Tahap A

- Pertahankan pembacaan rubrik lama pada path workspace UID sebagai kompatibilitas; jangan melakukan migrasi massal atau menghapus dokumen lama.
- Tambahkan penyimpanan sekolah yang eksplisit pada schools/{schoolId}/rubrics/{rubricId}, dengan schoolId yang hanya berasal dari req.tenantContext hasil membership server-side.
- Tentukan kebijakan izin CRUD dan kepemilikan rubrik (guru pembuat, guru lain di sekolah yang sama, dan School Admin) sebelum membuka operasi tulis bersama.
- Perbarui resolver grading agar dapat menemukan rubrik sekolah melalui konteks sekolah terverifikasi, sambil tetap dapat membaca rubrik personal lama yang belum dimigrasikan.
- Jaga ID rubrik unik lintas scope, version check, audit trail, dan snapshot penilaian lama.
- Tambahkan E2E: guru sekolah A tidak dapat membaca/mengubah/menghapus rubrik sekolah B; guru sekolah yang sama dapat melakukan operasi yang diizinkan; rubrik legacy personal tetap dapat dibaca dan grading lama tetap berjalan.

**Status Tahap A:** implementasi backend selesai pada branch kerja (commit `db6edebc`), dengan kebijakan izin yang telah disetujui:

- Route `GET/POST/PUT/DELETE /api/rubrics/*` sekarang wajib melewati `requireTenantContext` dan role `teacher|school_admin`. SchoolId selalu berasal dari membership server-side, bukan body/query/headers.
- Rubrik baru disimpan di `schools/{schoolId}/rubrics/{rubricId}` dengan `schoolId`, `ownerUid`, `visibility` (`private|school`), versi, dan metadata waktu.
- Guru hanya membaca rubrik miliknya dan rubrik yang dibagikan ke sekolah; guru hanya dapat mengubah/menghapus rubrik dengan `ownerUid === actorUid`.
- School Admin dapat membaca/mengelola seluruh rubrik sekolah, termasuk rubrik legacy milik guru aktif di sekolah yang sama, dan dapat menetapkan `visibility: "school"`.
- Akses ke ID rubrik dari sekolah lain atau rubrik privat guru lain menghasilkan HTTP 403. Route update dengan ID yang tidak ada tidak boleh membuat salinan baru lintas sekolah.
- Pembacaan dan grading memakai lookup sekolah terlebih dahulu, lalu fallback UID terbatas pada rubrik legacy pemilik. Job grading menyelesaikan membership dari data server-side; tidak mempercayai schoolId dari payload job.
- Saat rubrik legacy diedit, rubrik disalin ke path sekolah dengan owner asli tetap dipertahankan. Dokumen legacy tidak dihapus selama migrasi. Snapshot penilaian historis tidak ditulis ulang.
- Audit perubahan baru dicatat di `schools/{schoolId}/rubricAuditLogs`.

Pengujian E2E emulator pada `tests/rubricTenantE2E.test.ts` mencakup owner-only mutation, shared read, School Admin full management, cross-school 403 untuk guru/admin, fallback grading legacy, dan migrasi legacy oleh admin tanpa mengubah owner. Validate workflow `53113370795` dan `53113365745`, serta Build workflow `53113370812`, semuanya lulus pada commit `db6edebc`.

**Batas cakupan:** Tahap A Rubrik selesai di backend/CI branch. Tahap B Question Bank dan Tahap C Student Detail belum dimigrasikan. Antarmuka publikasi rubrik bersama belum diberi kontrol baru; API dan backend sudah mendukung tindakan School Admin. Jalur GAS `secure_v2` tetap audit terpisah dan tidak dianggap terlindungi oleh E2E Express.


## H-03 Tahap B — Question Bank (implementasi backend)

Pemetaan sebelum perubahan menemukan bahwa `/api/question-bank/*` masih menyimpan data pada `workspaces/{uid}/questionBank/{questionId}`. Endpoint list/detail/create/update/delete dan impor file/Google Drive sebelumnya hanya melewati autentikasi UID; belum memeriksa membership sekolah. UI aktif `src/components/QuestionBankModal.tsx` menggunakan endpoint list/create/update/delete/import tersebut.

Implementasi pada branch kerja:

- Penyimpanan baru: `schools/{schoolId}/questionBanks/{questionId}`, dengan `schoolId`, `ownerUid`, `visibility` (`private|shared`), versi, dan timestamp.
- Audit perubahan: `schools/{schoolId}/questionBankAuditLogs`, mencatat aksi, pemilik, aktor, role, schoolId, versi, dan waktu.
- Seluruh endpoint `GET/POST/PUT/DELETE /api/question-bank/*` dan `POST /api/question-bank/import` mewajibkan `requireTenantContext` serta role `teacher|school_admin`. SchoolId dan ownerUid berasal dari konteks membership server-side.
- Guru dapat membaca soal miliknya dan soal `shared` dalam sekolah yang sama; hanya pemilik dapat mengubah/menghapus. School Admin dapat membaca/mengelola semua bank soal sekolahnya dan mengatur visibility shared.
- Permintaan lintas sekolah dan PUT ke ID yang tidak ada di sekolah pemanggil ditolak HTTP 403; tidak dibuat salinan lokal.
- Legacy UID collection tetap dibaca sebagai fallback. Edit legacy membuat salinan school-scoped dengan owner asli dipertahankan dan dokumen UID lama tetap ada. Penghapusan legacy menggunakan tombstone school-scoped, bukan menghapus dokumen sumber.
- Impor XLSX/XLS/CSV/DOCX dan Google Drive tetap menggunakan parser, template, akses Drive per pengguna, batas 20 MB/1.000 soal, serta laporan baris ditolak yang sudah ada; hasil impor kini disimpan lewat fungsi tenant-scoped.

Pengujian E2E Firestore Emulator ditambahkan di `tests/questionBankTenantE2E.test.ts` dan workflow Validate menjalankannya setelah tes Rubrik. Cakupan: owner-only mutation, shared read, School Admin management, cross-school 403, PUT lintas sekolah tidak membuat dokumen, fallback legacy, migrasi legacy tanpa menghapus sumber, tombstone, dan audit log.

**Status:** implementasi backend dan E2E lulus pada Validate workflow run `53114482197` (run #320), termasuk TypeScript validation dan frontend build. E2E Question Bank secara eksplisit lulus dengan cakupan owner, shared read, admin, cross-school 403, PUT non-creation, legacy fallback/migration/tombstone, dan audit. Tahap C Student Detail belum dimulai. Tahap C Student Detail belum dimulai. UI belum memiliki kontrol untuk School Admin mengubah visibility private/shared; backend/API sudah mendukungnya.


## H-03 Tahap C — Student Detail

Implementasi backend ditambahkan pada branch kerja `work/school-links-tenant-scale`:

- Route Student Detail kini mewajibkan `requireTenantContext` dan role `teacher|school_admin`.
- Kontrak assignment: `schools/{schoolId}/classAssignments/{classId}_{teacherUid}`, dengan validasi server-side terhadap schoolId, classId, teacherUid, role, dan status.
- Guru hanya dapat membaca kelas yang memiliki assignment aktif. School Admin dapat membaca kelas sekolahnya melalui assignment guru aktif. Permintaan kelas tenant lain atau guru yang tidak ditugaskan ditolak HTTP 403.
- Fallback legacy dibatasi pada `workspaces/{actorUid}/assessments` milik guru itu sendiri dan hanya saat dokumen assignment belum tersedia; assignment inactive tidak memperoleh fallback.
- Snapshot nilai historis dan subkoleksi siswa/tugas tidak dipindahkan, dihapus, atau ditimpa.

Rincian kontrak dan batas tahap ada di `docs/H03_STAGE_C_STUDENT_DETAIL.md`. E2E emulator ditambahkan di `tests/studentDetailTenantE2E.test.ts` dan didaftarkan pada workflow `.github/workflows/validate-school-tenant.yml`. GitHub Actions Validate School Tenant Isolation lulus pada commit `269a86c1684f3631e54a232f82fa8d8f09fbd137` (run #349, `53117607068`), termasuk TypeScript, Student Detail E2E Firestore Emulator, staged load smoke test, dan frontend build.
