# H-03 Tahap C — Student Detail Tenant Isolation

## Status implementasi

Backend route dan test E2E telah ditambahkan pada branch `work/school-links-tenant-scale`. CI menjalankan test ini pada Firestore Emulator. Hasil CI harus diperiksa pada commit terakhir sebelum tahap dinyatakan lulus.

## Kontrak penugasan guru–kelas

Path kanonis yang dipilih:

`schools/{schoolId}/classAssignments/{classId}_{teacherUid}`

Dokumen minimal:

```json
{
  "schoolId": "school_alpha_01",
  "classId": "kelas-x-a",
  "teacherUid": "uid_guru_01",
  "role": "teacher",
  "status": "active",
  "assignedByUid": "uid_admin_01",
  "assignedAt": "Firestore Timestamp atau ISO-8601",
  "updatedAt": "Firestore Timestamp atau ISO-8601"
}
```

ID dokumen deterministik memudahkan lookup langsung oleh guru. Query School Admin menggunakan `classId` dan `status`; indeks komposit Firestore mungkin diperlukan untuk kombinasi kedua field tersebut. Backend memvalidasi ulang `schoolId`, `classId`, `teacherUid`, `role`, dan `status`; tidak menerima otorisasi dari body, query, atau header klien.

## Kebijakan GET Student Detail

Endpoint:

`GET /api/workspace/assessments/:className/students/:studentKey`

- Middleware wajib: `requireTenantContext` dan role `teacher|school_admin`.
- SchoolId diperoleh hanya dari membership server-side yang aktif.
- Kelas harus ada di `schools/{schoolId}/classes`. Kelas di sekolah lain atau kelas yang tidak berada di tenant aktif menghasilkan HTTP 403.
- Guru wajib memiliki dokumen classAssignments aktif dengan pasangan schoolId/classId/teacherUid yang tepat. Guru yang tidak ditugaskan menerima HTTP 403.
- School Admin dapat membaca detail kelas di sekolahnya melalui penugasan guru aktif pada kelas tersebut. Admin sekolah lain menerima HTTP 403.
- Masa transisi legacy: jika assignment guru tidak ada, guru hanya boleh fallback ke `workspaces/{actorUid}/assessments` miliknya sendiri, dan hanya bila data kelas legacy tersebut memang ada. Assignment yang ada tetapi inactive/invalid tidak boleh melewati fallback.
- Snapshot penilaian lama dan subkoleksi students/submissions/timestampCandidates hanya dibaca. Tidak ada migrasi, penghapusan, atau penimpaan data historis dalam Tahap C.

## Implementasi

- `server/studentAssessmentAccess.ts`: resolusi kelas kanonis, pemeriksaan assignment, dan fallback legacy yang dibatasi UID.
- `server.ts`: route Student Detail dilindungi tenant context dan role.
- `tests/studentDetailTenantE2E.test.ts`: E2E emulator untuk guru ditugaskan, admin sekolah, guru tidak ditugaskan, kelas tanpa assignment, lintas sekolah, fallback legacy milik sendiri, assignment inactive, dan student tidak ditemukan.
- `package.json`: script `test:student-detail-tenant-e2e`.
- `.github/workflows/validate-school-tenant.yml`: menjalankan E2E Student Detail pada Firestore Emulator dan memasukkan file baru dalam path filters.

## Batas yang belum diklaim selesai

- Belum ada UI/endpoint pengelolaan penugasan guru-kelas dalam lingkup C-02 s.d. C-09; dokumen assignment perlu dibuat oleh alur administrasi sekolah yang akan menjadi sumber otoritatif.
- Belum ada hasil CI yang boleh dinyatakan lulus sampai workflow pada commit implementasi selesai.
- Tidak ada perubahan pada main, GAS produksi, atau sembilan modul penilaian terlindungi.
