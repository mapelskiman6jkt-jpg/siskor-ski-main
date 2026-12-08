# Audit Read-Only: SISKOR-SKI

Tanggal: 2026-12-09
Sumber: ZIP `siskor-ski-—-penilaian-infografis--dokumen-kelas 111.zip` (49 file, sekitar 21.383 baris TypeScript/TSX).
Metode: pembacaan statis. Tidak ada build, tes, atau eksekusi. Tidak ada perubahan kode.

Legenda status:
- **BERFUNGSI**: logika terbukti benar dari kode.
- **BELUM TERVERIFIKASI**: perlu dijalankan untuk memastikan.
- **BERMASALAH**: ada risiko atau bug yang terlihat dari kode.
- **BELUM ADA**: fitur atau pengaman tidak ditemukan.

---

## 1. Ringkasan eksekutif

Aplikasi ini sudah punya alur utama yang lengkap: unggah, parsing, penilaian AI, deadline WIB, rubrik kustom, koreksi guru, dan ekspor. Namun ada beberapa masalah yang perlu ditangani sebelum dipakai untuk penilaian sungguhan:

1. **Tidak ada role atau permission.** Semua pengguna anonim punya akses penuh ke data miliknya.
2. **Plagiarisme dinolkan otomatis** tanpa peninjauan guru, dan pasangan yang mirip ikut terhukum.
3. **Parser timestamp ambigu** untuk tanggal DD/MM dan MM/DD, sehingga bisa mengubah status terlambat.
4. **Keamanan pemrosesan file**: zip bomb, SSRF lewat DNS rebinding, dan tidak ada allowlist domain.
5. **Konkurensi penyimpanan** belum atomik, sehingga data bisa tertimpa atau parsial.
6. **Frontend**: error simpan drawer tertelan, dan state bisa tertimpa saat proses panjang.

---

## 2. Arsitektur

| Lapisan | Teknologi |
|---|---|
| Backend | Express 4 + TypeScript (tsx), rute di `server.ts` |
| Frontend | React 19, Vite 8, Tailwind 4 |
| Data | Firebase Admin SDK (Firestore, Auth) di server; Firebase Web SDK hanya untuk anonymous auth |
| AI | Gemini via `@google/genai`, model `gemini-3.5-flash-lite` |
| Parser | JSZip, fast-xml-parser, xlsx, multer |
| Ekspor | docx, exceljs, jspdf, jspdf-autotable |

Aliran data: browser → `apiFetch` (Bearer token) → `requireAuth` → rute Express → modul engine → `workspaceStore` / `rubricStore` → Firestore `workspaces/{uid}/...`.

Port di-hardcode ke 3000 (`server.ts:63`).

---

## 3. Autentikasi dan hak akses

- **BERFUNGSI**: autentikasi anonim Firebase, verifikasi ID token di server (`authMiddleware.ts:93`), cek `aud === 'siskor-ski'` (`:100`).
- **BERFUNGSI**: UID diambil hanya dari token. Field `uid` dan `actorUid` di body/query dihapus (`:106-115`).
- **BELUM ADA**: role (guru, admin, siswa) dan permission. `ADMIN_INITIAL_EMAIL` ada di `.env.example:15` tetapi tidak dipakai di kode.
- **BERMASALAH**: endpoint `clear_timestamp` dan `set_manual` dapat dipanggil oleh pengguna mana pun.
- **BERMASALAH**: rate limit berbasis IP memercayai `X-Forwarded-For` (`authMiddleware.ts:57-60`), sehingga bisa dipalsukan. Bucket ada di memori per proses.

---

## 4. Firestore

- **BERFUNGSI**: `firestore.rules` default-deny untuk semua akses klien. Klien tidak membaca Firestore langsung (tidak ada `collection(`/`doc(` di `src/`).
- **BERFUNGSI**: isolasi data per UID di server.
- **BERMASALAH**: skema di kode tidak sama dengan `firebase-blueprint.json` (misalnya rubrik: `criteria` vs `criteriaJson`; upload report: `id` vs `reportId`; enum `actionType`).
- **BERMASALAH**: `saveAssessments` tidak atomik lintas kelas (`workspaceStore.ts:211-302`). Kegagalan di tengah menyisakan data parsial.
- **BERMASALAH**: `saveAssessments` tidak menerima `expectedVersion`, sehingga bisa terjadi lost update.
- **BERMASALAH**: `assignUnmatched` tidak atomik. Karya yang sama bisa ditugaskan ke dua siswa (`workspaceStore.ts:1244-1308`).
- **BERMASALAH**: cek idempotensi dilakukan di luar transaksi (`workspaceStore.ts:694-709`).
- **BERMASALAH**: `sanitizeDocId` menyebabkan tabrakan ID, misalnya `"7 A"` dan `"7_A"` (`workspaceStore.ts:45`).
- **BERMASALAH**: `JSON.parse` di `loadUploadReports` tanpa try/catch (`workspaceStore.ts:1150-1151`).
- **BELUM ADA**: audit log untuk `saveAssessments` dan `saveRosters`.

---

## 5. Pipeline penilaian

1. Upload ke `POST /api/assignments/grade` (`server.ts:238`) dengan kunci konkurensi per-UID.
2. PPTX dikonversi ke DOCX (`server.ts:276`).
3. Roster dimuat dari Firestore, dengan fallback ke body klien (`server.ts:286`). **BERMASALAH**.
4. Unit file dibentuk (`assessmentEngine.ts:119`), lalu dicocokkan ke roster.
5. Tautan diunduh (konkurensi 12), ZIP dibuka.
6. Penilaian Gemini (konkurensi 10), dengan urutan cek: tanpa tautan → duplikat → tidak terverifikasi → dibatasi → terlambat → keterbacaan AI.
7. Kemiripan desain dijalankan per kelas (`server.ts:333`).
8. Penyimpanan dengan versi per kelas.

Rubrik kustom memakai jalur serupa melalui `customRubricAssignmentRouter.ts`.

**Temuan pipeline:**
- **BERFUNGSI**: output Gemini dipaksa JSON dengan `responseSchema` dan divalidasi ulang (`geminiGrader.ts:85-209`).
- **BERFUNGSI**: respons kosong menghasilkan error, bukan nilai 0 diam-diam (`customRubricAssignmentRouter.ts:746`).
- **BERMASALAH**: slot default ke 1 jika nomor infografis tidak terdeteksi (`assessmentEngine.ts:377`, `geminiGrader.ts:450-454`).
- **BERMASALAH**: duplikat tautan menandai pemilik asli juga (`assessmentEngine.ts:427-438`).
- **BERMASALAH**: akses 403 menjadi nilai 0 (`assessmentEngine.ts:499-523`). Status ini bisa berasal dari izin berbagi guru, bukan kesalahan siswa.
- **BERMASALAH**: slot kosong tidak dihitung sebagai 0 dalam rata-rata, dan tidak ditandai di laporan (`deadlineEngine.ts:698-702, 1137-1157`).
- **BERMASALAH**: skor rubrik (0-100) dicampur dengan skor bawaan (80-95) dalam rata-rata ATS yang sama (`customRubricAssignmentRouter.ts:173-176, 1223`).
- **BERMASALAH**: kriteria yang tidak dapat dinilai menjadi 0 diam-diam (`customRubricGrader.ts:117-131`).
- **BERMASALAH**: `detectedStudentName` dan `detectedInfographicNumber` dari output AI dipakai tanpa validasi (`assessmentEngine.ts:637-646, 795-804`).
- **BERMASALAH**: ASAS tidak memeriksa `documentKind` (`assessmentEngine.ts:1227`).
- **BERMASALAH**: siswa tak dikenal di ASAS dibuat sebagai baris baru (`assessmentEngine.ts:1346-1368`).
- **BERMASALAH**: pencocokan nama secara substring (`parsers.ts:1123-1124`).

---

## 6. Deadline dan timestamp

- **BERFUNGSI**: batas INF1 = 10 Sep 2026 23:00 WIB, INF2 dan INF3 = 30 Nov 2026 23:00 WIB (`deadlineEngine.ts:9-10`).
- **BERFUNGSI**: perbandingan memakai offset `+07:00` eksplisit, bukan zona lokal server.
- **BERFUNGSI**: batas tepat 23:00:00.000 dihitung tepat waktu.
- **BERMASALAH (risiko tinggi)**: tanggal numerik selalu dibaca DD/MM kecuali bulan > 12 (`deadlineEngine.ts:271-279`). Contoh: `09/10/2026` dibaca 9 Oktober. Tanpa penanda ambiguitas.
- **BERMASALAH**: zona waktu selain WIB, WITA, WIT, UTC, dan GMT (misalnya PST, CET) diperlakukan sebagai WIB diam-diam.
- **BERMASALAH**: tampilan waktu hanya sampai menit, sedangkan perbandingan sampai milidetik. Contoh: 23.00.45 tampil "23.00" tetapi dinyatakan terlambat.
- **BERMASALAH (laten)**: ISO dengan milidetik gagal diparsing. Tidak terjadi di jalur produksi karena `linkFetcher.ts:366-368` memakai `new Date(...)`.
- **BERMASALAH**: `clear_timestamp` menghapus bukti tanpa memanggil ulang resolver (`workspaceStore.ts:864-878`).
- **BELUM ADA**: tes perilaku untuk deadline. Tiga skrip hanya memeriksa hash SHA-256 file.

---

## 7. Parser dokumen

| Format | Status | Catatan |
|---|---|---|
| DOCX | BERFUNGSI | JSZip + fast-xml-parser |
| PDF | BERMASALAH | Regex pada biner latin1. Teks dalam stream terkompresi tidak terbaca. |
| Gambar | BERFUNGSI | Dikirim langsung ke Gemini (multimodal) |
| XLSX/CSV | BERFUNGSI | Library `xlsx@0.18.5` (lihat bagian 11) |
| PPTX | BERMASALAH | Urutan slide dari nama file, bukan `presentation.xml`. Notes salah cocok. Regex `<a:t>` mengambil markup XML. Gambar tidak diekstrak. PPTX di dalam ZIP dilewati diam-diam. |
| ZIP | BERFUNGSI, tanpa pengaman | Tidak ada batas entri atau ukuran dekompresi. |

Teks ke Gemini dipotong tanpa penanda: 8.000, 5.000, 24.000, dan 12.000 karakter. Bagian yang terpotong hilang tanpa notifikasi.

---

## 8. Deteksi kemiripan dan plagiarisme

- **BERMASALAH**: yang dibandingkan adalah teks keluaran AI penilai (`reasoning`, `evidence`, dst.), bukan karya siswa (`designSimilarityEngine.ts:129-131`). Nama "plagiarisme desain" menyesatkan.
- **BERMASALAH**: Jaccard pada kata panjang > 3 karakter, tanpa stopword bahasa Indonesia. Ambang 50% tanpa kalibrasi.
- **BERMASALAH (risiko tinggi)**: jika terdeteksi, nilai langsung 0 tanpa peninjauan guru (`:153-167`). Nilai asli ditimpa tanpa disimpan.
- **BERMASALAH**: pasangan yang mirip dinolkan dua arah. Yang asli ikut terhukum.
- **BERMASALAH**: tidak ada mekanisme pembatalan.
- **BERMASALAH**: pesan nol menyebut nama siswa lain (`:158, 160`).
- **BERMASALAH (skrip uji)**: `scripts/test-p1d-similarity.ts` menulis dan menghapus koleksi `workspaces` di Firestore tanpa pemeriksaan proyek target.

---

## 9. Ekspor

- **BERFUNGSI**: XLSX penilaian memakai formula `AVERAGE` hidup (`excelGenerator.ts:266-295`).
- **BERFUNGSI**: DOCX memakai `SimpleField` yang perlu diperbarui Word.
- **BERMASALAH**: XLSX rubrik kustom berisi nilai statis, tanpa formula (`customRubricExportEnhancer.ts:342-626`).
- **BELUM TERVERIFIKASI**: rumus ATS di DOCX (`AVERAGE` atas enam nilai mentah) dan XLSX (rujukan ke rata-rata infografis) bisa berbeda saat nilai tidak lengkap.
- **BERFUNGSI**: nama file disanitasi, sehingga aman di header `Content-Disposition`.
- **BELUM TERVERIFIKASI**: layout F4 landscape di PDF, XLSX, dan DOCX. Kode menunjukkan niatnya, tetapi belum dirender.
- **BERMASALAH**: PDF memakai font `helvetica` bawaan jsPDF. Karakter di luar WinAnsi akan rusak.
- **BELUM TERVERIFIKASI**: kebocoran pesan plagiat ke versi siswa.

---

## 10. Frontend

- **BERFUNGSI**: tidak ada `dangerouslySetInnerHTML`, `innerHTML`, atau `eval`.
- **BERFUNGSI**: link dirender hanya untuk `https?://` dengan `rel="noopener noreferrer"`.
- **BERFUNGSI**: validasi rubrik di klien, parsing stream NDJSON, dan penanganan 409 dengan muat ulang.
- **BERMASALAH (tinggi)**: stale closure di `handleStartGrading` (`App.tsx:357-361`) dan pola serupa di ASAS (`:443`) serta susulan (`:515`). Perubahan selama proses panjang bisa hilang.
- **BERMASALAH (tinggi)**: kegagalan simpan drawer tertelan (`App.tsx:564-573`), lalu drawer tertutup (`StudentDetailDrawer.tsx:199`). Pengguna mengira data tersimpan.
- **BERMASALAH (tinggi)**: zona unggah tidak bisa dipakai lewat keyboard (`ThreeColumnUploadSection.tsx:136-154`). Drawer tidak punya `role="dialog"` (`StudentDetailDrawer.tsx:206`).
- **BERMASALAH**: 429 pada stream tidak dikenali (server mengirim HTTP 200, `server.ts:257-262`).
- **BERMASALAH**: tidak ada validasi tipe atau ukuran file di klien.
- **BERMASALAH**: draft `draftAsas` di drawer bisa tertimpa saat detail dimuat.
- **BELUM ADA**: input alasan verifikasi di UI, padahal didukung API.
- **BERMASALAH**: tenggat ditulis keras di UI (`ThreeColumnUploadSection.tsx:381-382`, `KetentuanPanel.tsx`).
- **BELUM TERVERIFIKASI**: identitas workspace bergantung pada UID anonim di storage browser (`firebaseClient.ts:25`). Jika storage dibersihkan, workspace tidak terlihat lagi tanpa pemberitahuan.

---

## 11. Keamanan dan dependensi

| # | Risiko | Tingkat | Status |
|---|---|---|---|
| 1 | Zip bomb di ZIP upload, ZIP Drive, dan ZIP tautan | Tinggi | BERMASALAH |
| 2 | SSRF lewat DNS rebinding (validasi DNS dan `fetch` terpisah) | Tinggi | BERMASALAH (`linkFetcher.ts:98, 125`) |
| 3 | Tidak ada allowlist domain pada jalur URL umum | Tinggi | BELUM ADA (`linkFetcher.ts:866`) |
| 4 | Gemini URL Context sebagai egress kedua | Sedang | BERMASALAH |
| 5 | Body dibaca penuh sebelum batas ukuran dicek | Sedang | BERMASALAH (`linkFetcher.ts:152-153`) |
| 6 | Rate limit IP dapat dipalsukan | Sedang | BERMASALAH |
| 7 | Tidak ada peran; kuota Gemini bisa dikuras dengan banyak UID anonim | Tinggi (operasional) | BELUM ADA |
| 8 | Roster dari body klien sebagai fallback | Sedang | BERMASALAH |
| 9 | Kunci Gemini di query parameter URL bisa bocor lewat log | Rendah | BERMASALAH |
| 10 | Prompt injection dari dokumen siswa | Sedang | BERMASALAH (belum diuji) |
| 11 | `xlsx@0.18.5` dipakai membaca file siswa | Sedang (dugaan) | BELUM TERVERIFIKASI. Jalankan `npm audit`. |
| 12 | Firebase web config (`apiKey`) ada di repo | Rendah | Konfigurasi web publik, bukan secret |
| 13 | Port di-hardcode 3000 | Rendah | BERMASALAH |
| 14 | Skrip uji menulis ke Firestore produksi | Tinggi (operasional) | BERMASALAH |

Tidak ditemukan: `dangerouslySetInnerHTML`, `eval`, zip-slip (tidak ada ekstraksi ke disk), dan `child_process`.

---

## 12. Pengujian dan build

- Tidak ada script `test` di `package.json`. Hanya `dev`, `build`, `start`, `preview`, `clean`, dan `lint`.
- Tiga skrip di `scripts/` adalah tes integrasi yang membutuhkan server lokal dan Firebase sungguhan.
- **BELUM TERVERIFIKASI**: build, lint, dan tes. Tidak ada `node_modules` di ZIP.
- **BELUM ADA**: `Dockerfile`, `firebase.json`, dan `firestore.indexes.json` di repo.

---

## 13. Matriks status fitur

| Fitur | Status |
|---|---|
| Autentikasi anonim + verifikasi token | BERFUNGSI |
| Role, permission, admin | BELUM ADA |
| Firestore rules default-deny | BERFUNGSI (status deploy BELUM TERVERIFIKASI) |
| Isolasi per UID di server | BERFUNGSI |
| Bootstrap workspace | BERFUNGSI |
| Unggah roster | BERFUNGSI (belum diuji live) |
| Penilaian tugas bawaan (AI) | BERFUNGSI (kode); hasil AI BELUM TERVERIFIKASI |
| Penilaian rubrik kustom | BERFUNGSI parsial; BERMASALAH skala campuran |
| Parser DOCX | BERFUNGSI |
| Parser PDF | BERMASALAH |
| Parser gambar | BERFUNGSI |
| Parser PPTX | BERMASALAH |
| Parser ZIP | BERFUNGSI; BERMASALAH keamanan |
| Tautan Drive/Canva | BERMASALAH (SSRF, tanpa allowlist) |
| Deadline engine (logika) | BERFUNGSI |
| Parser timestamp | BERMASALAH |
| Timestamp manual dan kandidat | BERFUNGSI parsial |
| Recalc transaksional + 409 | BERFUNGSI (per siswa) |
| `saveAssessments` konkurensi | BERMASALAH |
| Idempotensi | BERMASALAH |
| Audit log | BERFUNGSI parsial (hanya recalc) |
| ASAS | BERFUNGSI parsial; BERMASALAH |
| Deteksi kemiripan | BERMASALAH |
| Assign karya tak cocok | BERMASALAH |
| Rubrik CRUD | BERFUNGSI; BERMASALAH skema |
| Ekspor DOCX/XLSX/PDF penilaian | BERFUNGSI (belum dirender) |
| Ekspor rubrik kustom | BERFUNGSI parsial |
| Ekspor ZIP | BERFUNGSI |
| Layout F4 | BELUM TERVERIFIKASI |
| Frontend (alur utama) | BERFUNGSI; BERMASALAH state dan error |
| Aksesibilitas | BERMASALAH |
| Rate limit | BERFUNGSI parsial; BERMASALAH |
| Tes otomatis (unit) | BELUM ADA |
| Build dan lint | BELUM TERVERIFIKASI |
| Deploy (Docker, firebase.json, indeks) | BELUM ADA |

---

## 14. Rencana perbaikan yang disarankan

**Tahap 0: stabilisasi, tanpa perubahan fitur**
- Jalankan `npm install`, `npm run lint`, `npm run build`. Simpan hasilnya sebagai baseline.
- Amankan skrip uji agar tidak menulis ke produksi.
- Jalankan `npm audit`.
- Tambahkan `firebase.json`, `Dockerfile`, dan konfigurasi deploy.

**Tahap 1: keamanan**
- Batas ZIP (entri, ukuran dekompresi, rasio).
- Perbaiki SSRF: koneksi terikat ke IP hasil validasi, body dibaca dengan batas, allowlist domain.
- Tambahkan peran (guru, admin), batasi endpoint sensitif, dan rate limit yang benar.

**Tahap 2: integritas data**
- Pindahkan cek idempotensi ke transaksi.
- `expectedVersion` untuk `saveAssessments`.
- `assignUnmatched` atomik.
- Sinkronkan skema blueprint dengan kode.
- Audit untuk semua perubahan.

**Tahap 3: akurasi penilaian**
- Tangani ambiguitas DD/MM (tandai untuk verifikasi).
- Slot default, duplikasi tautan, akses 403, dan slot kosong.
- Pisahkan skala rubrik kustom.
- Nol plagiarisme dengan peninjauan guru dan simpan nilai asli.
- Perbaiki PPTX dan PDF.

**Tahap 4: pengujian**
- Tes unit untuk deadline dan timestamp.
- Tes untuk ZIP bomb, SSRF, dan regresi PPTX.
- Render PDF, DOCX, dan XLSX untuk memverifikasi layout dan formula.
- Verifikasi AI dengan dokumen contoh.

**Tahap 5: frontend**
- Perbaiki stale closure dan error drawer.
- Aksesibilitas.
- Validasi file di klien.

**Tahap 6: keputusan produk**
- Login Google atau tetap anonim.
- Kebijakan kemiripan: nol otomatis atau peninjauan.
- Konstanta deadline dipusatkan.

---

## 15. Batasan audit

- Pembacaan statis. Belum ada build, tes, atau eksekusi.
- Tidak semua file dibaca penuh: `shared/types.ts`, `shared/rubricTypes.ts`, sebagian `customRubricAssignmentRouter.ts`, `parsers.ts` (sebagian besar lewat pencarian pola), `exportLayout.ts`, dan `customRubricExportEnhancer.ts`.
- Isi artefak `.aistudio/` dan `public/assets/aistudio/` belum dibaca.
- Hasil AI Gemini tidak bisa diverifikasi tanpa API key dan contoh karya.
- Konfigurasi deploy (rules yang sudah dipasang, indeks, TTL, IAM) tidak ada di ZIP.