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
