# SISKOR-SKI — Audit Migrasi GAS Tanpa Pengurangan Fitur

Tanggal audit: 25 Desember 2026  
Branch audit: `audit/gas-feature-preservation`  
Baseline kode: `4331e3918ffa7d724e00b12c818d49cdb52a1942`

## Tujuan dan batas aman

Dokumen ini adalah inventarisasi dan rancangan migrasi, bukan perubahan aplikasi aktif. Tidak ada fitur, file aplikasi, database, autentikasi, atau konfigurasi deployment yang dihapus atau diganti dalam pekerjaan ini.

**Aturan wajib:** semua perilaku dan fitur yang sudah ada pada frontend React dan backend TypeScript/Express harus tetap tersedia. GAS hanya boleh menjadi implementasi backend alternatif setelah kesetaraan fitur dan keamanan dibuktikan. Jangan mengarahkan frontend ke GAS sebelum seluruh endpoint yang dibutuhkan siap dan lulus uji.

## Temuan arsitektur saat audit

- Frontend aktif berbasis React/Vite memanggil API melalui `src/lib/apiClient.ts`.
- API utama saat ini berada di `server.ts` (Express), dengan modul khusus di `server/` dan tipe di `shared/`.
- Penyimpanan backend menggunakan workspace Firebase/Firestore yang dipisahkan berdasarkan Firebase UID.
- `apiClient.ts` mengirim Firebase ID token pada setiap panggilan API; tidak ada fallback identitas tamu bersama.
- Aplikasi juga memiliki jalur HTML lama (`index.html` dan `admin.html`) yang memuat integrasi GAS tersendiri. Jalur lama ini bukan bukti bahwa GAS lama setara dengan backend React.
- Repository yang diaudit tidak memuat `Code.gs` pada root. File GAS lama yang pernah diberikan pengguna adalah artefak terpisah dan harus diaudit sebagai sumber legacy sebelum ada porting.
- `netlify.toml` dan `netlify/` masih ada di repository sebagai artefak deployment sebelumnya. Dokumen ini tidak mengaktifkan Netlify dan tidak mengubah file tersebut.

## Inventaris endpoint backend yang wajib dipertahankan

| Kelompok | Endpoint | Perilaku yang wajib tetap ada |
|---|---|---|
| Status server | `GET /api/health` | Status API, waktu WIB, status konfigurasi layanan/rotasi kunci yang dilaporkan server. |
| Google account | `GET /api/integrations/google/callback` | OAuth callback, validasi state sekali pakai, pengikatan ke UID pemilik. |
| Google account | `GET /api/integrations/google/connect` | Memulai koneksi akun Google pengguna yang sedang login. |
| Google account | `GET /api/integrations/google/status` | Status koneksi Google per pengguna. |
| Google account | `DELETE /api/integrations/google` | Memutus koneksi/token milik pengguna tersebut saja. |
| Workspace | `GET /api/workspace/bootstrap` | Memuat seluruh state ruang kerja milik pengguna. |
| Workspace | `GET /api/workspace/assessments/:className/students/:studentKey` | Detail siswa dan penilaiannya di workspace sendiri. |
| Workspace | `DELETE /api/workspace/classes/:classId` | Menghapus kelas yang dipilih dari workspace sendiri dan mengembalikan state terbaru. |
| Workspace | `DELETE /api/workspace/reports/:reportId` | Menghapus laporan dan menjalankan reset sesuai mode yang dipilih. |
| Antrean | `GET /api/jobs` | Snapshot antrean pekerjaan milik pengguna. |
| Antrean | `POST /api/jobs/assignments` | Upload dan antrekan tugas; roster, template, kelas target, supplemental, replace, dan rubric ID. |
| Antrean | `POST /api/jobs/:jobId/cancel` | Membatalkan job milik pengguna. |
| Antrean | `DELETE /api/jobs/completed` | Membersihkan job selesai milik pengguna. |
| Rubrik | `GET /api/rubrics`, `GET /api/rubrics/:rubricId` | Daftar dan detail rubrik kustom. |
| Rubrik | `POST /api/rubrics`, `PUT /api/rubrics/:rubricId` | Membuat/memperbarui rubrik, termasuk optimistic version check dan konflik 409. |
| Rubrik | `DELETE /api/rubrics/:rubricId` | Menghapus rubrik terpilih dari workspace sendiri. |
| Bank soal | `GET /api/question-bank`, `GET /api/question-bank/:questionId` | Daftar dengan filter dan detail soal. |
| Bank soal | `POST /api/question-bank`, `PUT /api/question-bank/:questionId`, `DELETE /api/question-bank/:questionId` | CRUD soal dengan validasi dan isolasi workspace. |
| Bank soal | `POST /api/question-bank/import` | Impor dari upload file atau tautan Drive menggunakan akun Google pemilik. |
| Roster | `POST /api/rosters/upload` | Parsing roster/template, lock proses per pengguna, persist hasil. |
| Roster | `POST /api/rosters/replace/:reportId` | Mengganti dokumen roster/template terkait. |
| Tugas | `POST /api/assignments/report/:reportId/replace` | Mengganti dokumen tugas terkait. |
| Penilaian | `POST /api/assignments/grade` | Penilaian infografis awal/susulan, aturan lock, hasil dan progress streaming. |
| ASAS | `POST /api/asas/upload` | Upload, pencocokan dan penyimpanan nilai ASAS, termasuk progress streaming. |
| ASAS | `POST /api/asas/replace/:reportId` | Mengganti dokumen nilai ASAS terkait. |
| Koreksi | `POST /api/assessments/recalculate` | Hitung ulang siswa, timestamp manual, optimistic concurrency dan audit trail. |
| AI | `POST /api/ai-command` | Perintah AI terhadap konteks kelas/penilaian workspace pengguna. |
| Pencocokan | `POST /api/assessments/unmatched/assign` | Menetapkan submission yang belum cocok ke kelas/siswa. |
| Koreksi submission | `POST /api/assessments/:className/students/:studentKey/submissions/:submissionId/replace` | Mengganti file submission tertentu. |
| Koreksi submission | `DELETE /api/assessments/:className/students/:studentKey/submissions/:submissionId` | Menghapus submission tertentu dengan cakupan workspace. |
| Ekspor | `POST /api/export/file`, `POST /api/export/docx` | Ekspor satu hasil/dokumen ke format yang diminta. |
| Ekspor | `POST /api/export/all-zip` | Ekspor satu/lebih kelas ke arsip ZIP multi-format. |
| Frontend | `GET *` | Menyajikan hasil build React pada deployment server yang meng-host frontend. |

## Mesin dan modul yang tidak boleh hilang saat porting

Porting tidak boleh berhenti pada daftar endpoint. Perilaku internal modul berikut juga wajib dipertahankan dan dibandingkan terhadap hasil baseline:

- `server/parsers.ts`: parsing roster, template, dan dokumen sumber.
- `server/assessmentEngine.ts`: pipeline penilaian tugas dan ASAS.
- `server/pptxParser.ts`: ekstraksi dokumen PPTX.
- `server/customRubricAssignmentRouter.ts`: routing penilaian menggunakan rubrik yang ditetapkan.
- `server/designSimilarityEngine.ts`: pemeriksaan kemiripan desain.
- `server/customRubricExportEnhancer.ts`: detail rubrik pada hasil ekspor.
- `server/deadlineEngine.ts`: aturan deadline dan timestamp penyerahan.
- `server/aiCommandEngine.ts`: pemrosesan perintah AI.
- `server/geminiKeyManager.ts`: pengelolaan/rotasi kunci Gemini.
- `server/rubricStore.ts`: penyimpanan, versi, validasi, dan audit rubrik.
- `server/workspaceStore.ts`: persistensi seluruh state workspace.
- `server/jobQueueManager.ts`: antrean, status, pembatalan, dan isolasi job.
- `server/questionBankStore.ts` dan `server/questionBankImport.ts`: bank soal dan impor.
- `server/googleIntegrationStore.ts`: OAuth Google, token terenkripsi, status, dan pemutusan koneksi.

## Ketidaksetaraan teknis yang harus ditangani (bukan dihilangkan)

1. **Identitas Firebase:** backend sekarang memverifikasi Firebase ID token dan mengambil UID terverifikasi. GAS tidak dapat sekadar mendekode JWT lalu mempercayainya. Desain GAS wajib memakai verifikasi identitas yang benar-benar kriptografis dan memeriksa issuer, audience/project, signature, expiry, serta UID. Jika verifikasi aman belum tersedia, endpoint tidak boleh dibuka.
2. **Isolasi tenant:** setiap operasi baca/tulis, file sementara, antrean, rubrik, bank soal, hasil, ekspor, dan integrasi Google harus menggunakan identitas terverifikasi pada sisi server. ID dari request body bukan bukti kepemilikan.
3. **Akun Google/Drive:** koneksi Google per pengguna harus tetap terpisah. File privat hanya dapat dibaca bila akun Google pengguna yang bersangkutan memiliki akses. Token refresh tidak boleh dipakai lintas UID.
4. **Upload:** Express menggunakan Multer memory storage dan batas upload besar. GAS memiliki batas dan pola upload berbeda. Perlu desain upload bertahap/Drive sementara dan batas yang dinyatakan jelas; jangan mengklaim semua ukuran dan tipe file tetap didukung sebelum uji nyata.
5. **Antrean dan progress:** Express memiliki background job queue dan respons NDJSON streaming. GAS tidak menyediakan model proses/streaming Express yang identik. Adaptasi yang mungkin adalah job persisten + trigger terjadwal + polling status. Progress, pembatalan, retry, dan hasil akhir harus tetap tersedia pada UI.
6. **Ekspor:** XLSX, DOCX, PDF dan ZIP harus diuji hasilnya, termasuk layout, filter kelas, detail rubrik, dan nama file.
7. **Concurrency:** pertahankan version check, lock per pengguna, idempotensi, dan audit trail agar dua proses tidak menimpa data.
8. **Batas eksekusi/kuota GAS:** setiap tahap harus dirancang untuk dapat dilanjutkan setelah batas eksekusi; jangan memindahkan seluruh pipeline panjang ke satu eksekusi GAS.

## Peta tahap migrasi yang aman

| Tahap | Pekerjaan | Gerbang kelulusan |
|---|---|---|
| A — Baseline | Simpan daftar fitur, endpoint, format request/response, contoh hasil, dan test case saat ini. | Baseline terdokumentasi; tidak ada perubahan runtime. |
| B — Identitas | Rancang autentikasi aman dan pemetaan UID/email ke workspace; uji dua akun. | Pengguna B tidak bisa membaca/mengubah data pengguna A; tanpa token ditolak. |
| C — Penyimpanan | Port workspace, kelas, siswa, submission, laporan, rubrik, bank soal, antrean, dan audit. | Data A/B terpisah untuk seluruh entitas dan operasi. |
| D — Dokumen | Port parsing roster/template, PDF, gambar, PPTX, ZIP, tautan Drive, serta upload pengganti. | Uji file nyata dan hasil parsing dibanding baseline. |
| E — Penilaian | Port deadline, timestamp, AI grading, similarity, rubrik kustom, ASAS, koreksi, unmatched assignment. | Hasil dan aturan sama dengan baseline pada dataset uji. |
| F — Antrean | Port job persistence, status, cancel, retry, progress polling. | Job tidak bocor antar pengguna dan dapat pulih setelah timeout. |
| G — Ekspor | Port Excel, Word, PDF, ZIP dan seluruh layout. | File dapat dibuka dan isi/filter benar. |
| H — Integrasi Google | OAuth per pengguna, Drive import, status, disconnect, pemulihan akun/perangkat. | Dua akun Google terbukti membaca hanya file yang masing-masing berhak akses. |
| I — Cutover | Frontend diarahkan ke GAS hanya setelah seluruh gerbang lulus; jalur lama tetap tersedia untuk rollback. | Regression suite lengkap lulus dan rollback teruji. |

## Uji penerimaan wajib

- Akun A dan B dibuat terpisah; UID/identitas terverifikasi berbeda.
- Token kosong, token kedaluwarsa, token salah audience, token signature tidak valid ditolak.
- A membuat kelas, roster, submission, rubrik, soal, job, hasil penilaian, dan ekspor; B tidak dapat melihat/mengubah/menghapus satu pun milik A.
- A dan B mengunggah file bernama sama; tidak boleh tertukar.
- Google Drive A dan B terhubung ke akun berbeda; uji file privat masing-masing dan akses silang yang seharusnya ditolak.
- Uji semua jenis file yang saat ini didukung; catat batas ukuran aktual.
- Uji job panjang, progress, pembatalan, timeout, dan pemulihan.
- Uji deadline, timestamp ambigu, status verifikasi, nilai 0 vs null, similarity, rubric version conflict, serta audit trail.
- Uji seluruh ekspor dan filter kelas.
- Jalankan regresi frontend pada ponsel Android dan desktop.

## Keputusan sementara

**Belum aman mengganti Express dengan GAS secara langsung.** Hambatan utamanya bukan sekadar mengubah URL API: autentikasi Firebase, OAuth Google per pengguna, upload dokumen, job queue/streaming, dan seluruh mesin penilaian harus dipetakan dan diuji.

Untuk menjaga fitur dan biaya, GAS tetap dapat dievaluasi sebagai backend utama, tetapi hanya setelah ada rancangan autentikasi yang aman dan pembuktian kemampuan/kuotanya. Jangan menurunkan keamanan dengan menerima UID dari browser atau hanya mendekode token. Jangan menghapus Express/Netlify artefak, Firebase, file lama, atau endpoint selama tahap audit dan migrasi. Tidak ada cutover sampai seluruh gerbang penerimaan lulus.

**Status pekerjaan pada commit dokumen ini:** dokumentasi audit saja. Tidak ada kode runtime, database, secrets, frontend, atau konfigurasi deployment yang diubah.


## Fitur tambahan dari Code.gs lama yang juga wajib diperhitungkan

Pemeriksaan terhadap file legacy `SISKOR_SKI_Code_GS_LENGKAP_REVISI.gs` menemukan kelompok aksi berikut. Fitur ini tidak boleh dianggap boleh dihapus hanya karena tidak muncul sebagai endpoint pada backend Express saat ini. Sebagian merupakan fungsi portal guru/siswa/admin lama dan perlu ditelusuri padanan UI serta alur datanya sebelum migrasi.

| Aksi GAS lama | Fungsi yang harus dipertahankan / diverifikasi padanannya |
|---|---|
| `login`, `change_credentials` | Alur masuk dan perubahan kredensial untuk peran admin/guru/siswa. Mekanisme autentikasinya harus dimodernisasi dengan aman; jangan mempertahankan penyimpanan password plaintext. |
| `get_settings`, `save_settings` | Pengaturan model Gemini, daftar kunci, indeks rotasi, masa retensi berkas, dan batas upload. Kunci rahasia tidak boleh dikirim kembali ke browser dalam bentuk terbuka. |
| `get_admin_data` | Ringkasan admin: pengguna, kelas, dan jumlah antrean tertunda. |
| `create_class` | Pembuatan kelas beserta wali kelas dan mata pelajaran. |
| `upsert_user`, `bulk_import_students`, `delete_user` | Manajemen akun guru/siswa, impor massal siswa, serta penghapusan akun dengan otorisasi yang benar. |
| `get_teacher_data` | Dashboard guru berisi kelas, siswa, tugas, submission, dan antrean. |
| `create_assignment` | Pembuatan/publikasi tugas dengan metode pengumpulan, instruksi, jadwal, batas karakter, nilai maksimum, dan rubrik. |
| `extract_rubric_document` | Ekstraksi rubrik dari dokumen menggunakan AI. |
| `parse_two_documents` | Ekstraksi soal dan pencocokan kunci/rubrik dari dua dokumen. |
| `create_gform_quiz` | Pembuatan Google Form kuis/ujian, termasuk pilihan ganda, kunci jawaban, poin, dan tautan Form. |
| `update_gform_key` | Alur pembaruan kunci jawaban Google Form; perilaku aktual dan pemanggil UI harus ditelusuri. |
| `get_student_data` | Dashboard siswa: tugas aktif sesuai kelas dan submission milik siswa tersebut. |
| `submit_assignment` | Pengumpulan jawaban teks/tautan/berkas, pencatatan submission, dan status penilaian. |
| `publish_grade`, `update_submission_grade` | Publikasi dan koreksi nilai/umpan balik oleh guru. |
| `process_ai_queue` | Pemrosesan antrean AI bertahap, percobaan ulang, dan rotasi kunci. |
| `cleanup_graded_files` | Pembersihan berkas setelah masa retensi yang ditentukan, dengan metadata riwayat tetap tersedia. |
| `list_exam_packages` | Daftar paket ujian dengan filter guru dan tahun ajaran. |
| `archive_exam_package` | Pengarsipan paket ujian. |
| `clone_exam_package` | Penggandaan paket ujian ke tahun ajaran baru tanpa mewariskan ID Google Form lama. |
| `set_exam_package_status` | Status paket DRAFT, ACTIVE, INACTIVE, dan CLOSED. |
| `dailyCleanupTrigger`, `processAiQueueTrigger` | Pemicu terjadwal untuk retensi berkas dan pemrosesan antrean. |

### Perhatian khusus: dua generasi fitur harus direkonsiliasi

Ada dua kelompok yang berbeda: (1) fitur backend React/Express saat ini, dan (2) fitur portal lama yang tertanam di Code.gs. Migrasi tidak boleh hanya menyalin salah satunya lalu menganggap pekerjaan selesai. Buat matriks per fitur yang mencatat: lokasi UI pemanggil, aksi/API saat ini, struktur data, hak akses, padanan target GAS, dan bukti uji.

Untuk fitur Google Form/kuis, manajemen pengguna/kelas, dashboard guru/siswa, dan paket ujian, status padanan di React harus ditandai **BELUM DIVERIFIKASI** sampai kode UI dan alur end-to-end diperiksa. Jangan menyatakan fitur telah digabung atau setara hanya berdasarkan nama fungsi.


## Pencocokan kode aktual: React/Express vs HTML/GAS lama

Pemeriksaan kode pada baseline `main` menunjukkan endpoint Express yang terdaftar eksplisit saat audit adalah:

- `GET /api/health`
- Google OAuth: `GET /api/integrations/google/callback`, `/connect`, `/status`; `DELETE /api/integrations/google`
- Workspace: `GET /api/workspace/bootstrap`, `GET /api/workspace/assessments/:className/students/:studentKey`, `DELETE /api/workspace/classes/:classId`, `DELETE /api/workspace/reports/:reportId`
- Jobs: `GET /api/jobs`, `POST /api/jobs/assignments`, `POST /api/jobs/:jobId/cancel`, `DELETE /api/jobs/completed`
- Rubrik: `GET/POST /api/rubrics`, `GET/PUT/DELETE /api/rubrics/:rubricId`
- Bank soal: `GET/POST /api/question-bank`, `GET/PUT/DELETE /api/question-bank/:questionId`, `POST /api/question-bank/import`
- Dokumen dan penilaian: `POST /api/rosters/upload`, `/api/rosters/replace/:reportId`, `/api/assignments/report/:reportId/replace`, `/api/assignments/grade`, `/api/asas/upload`, `/api/asas/replace/:reportId`, `/api/assessments/recalculate`, `/api/ai-command`, `/api/assessments/unmatched/assign`, serta route replace/delete submission per siswa.
- Ekspor: `POST /api/export/file`, `/api/export/docx`, `/api/export/all-zip`.

### Matriks fitur lama dan status yang benar-benar terverifikasi

| Fitur legacy GAS | Bukti pada HTML lama | Padanan eksplisit pada Express React | Status migrasi |
|---|---|---|---|
| Login username/password dengan pemilihan role | `index.html` memanggil `login` | Firebase Auth + workspace API, bukan aksi login lama | Perlu rekonsiliasi; jangan pertahankan password plaintext |
| Ubah kredensial | `change_credentials` dipanggil di `index.html` | Tidak ditemukan route ubah username/password lama | Belum ada padanan setara terverifikasi |
| Dashboard guru dan siswa | `get_teacher_data`, `get_student_data` dipanggil di `index.html` | Workspace bootstrap dan detail siswa; model UI berbeda | Perlu uji kesetaraan tiap panel dan hak akses |
| Buat tugas guru | `create_assignment` dipanggil di `index.html` | Assignment grading/job upload tersedia, tetapi bukan bukti endpoint create task yang sama | Belum ada padanan setara terverifikasi |
| Ekstrak rubrik dokumen | `extract_rubric_document` dipanggil di `index.html` | Rubrik kustom tersedia; alur ekstraksi dokumen lama tidak teridentifikasi sebagai route terpisah | Belum ada padanan setara terverifikasi |
| Parse dokumen soal + kunci | `parse_two_documents` dipanggil di `index.html` | Question bank import ada, tetapi kesetaraan ekstraksi dua dokumen belum terbukti | Belum ada padanan setara terverifikasi |
| Buat Google Form kuis | `create_gform_quiz` dipanggil di `index.html` | Tidak ditemukan route pembuatan Google Form di Express | Fitur lama belum terbukti tersedia di React |
| Update kunci Google Form | Handler ada di Code.gs; pemanggil UI pada `index.html` belum ditemukan dalam pencarian literal | Tidak ditemukan route khusus | Perlu telusuri UI dan uji perilaku; jangan klaim aktif |
| Kumpulkan tugas siswa | `submit_assignment` dipanggil beberapa kali di `index.html` | Job assignment upload pada React memiliki alur berbeda | Perlu rekonsiliasi data dan UX |
| Guru publikasi/koreksi nilai | `update_submission_grade` dipanggil di `index.html` | Recalculate dan koreksi submission ada pada React, tetapi kontrak dan audit trail berbeda | Perlu uji kesetaraan |
| Proses AI queue dan cleanup | Trigger/aksi ada di Code.gs; pemanggil legacy ada di `index.html` | Job queue React dan penyimpanan submission punya implementasi sendiri | Perlu bandingkan retry, status, retensi, dan pemulihan |
| Paket ujian (list/archive/clone/status) | Keempat aksi dipanggil di `index.html` | Tidak ditemukan route paket ujian pada Express | Fitur lama belum terbukti tersedia di React |
| Admin data, buat kelas, kelola/impor/hapus pengguna | Handler ada di Code.gs; tidak ditemukan panggilan `callGas` terkait pada `index.html` atau `admin.html` dengan pencarian ini | Workspace React tidak otomatis setara dengan portal admin lama | Perlu audit UI admin terpisah; belum boleh dianggap hilang atau selesai |
| Pengaturan Gemini / rotasi key / retensi | Handler ada di Code.gs; pemanggil sebagian terlihat untuk pengaturan tertentu | Gemini key manager React ada di server; kontrak pengaturan UI harus diperiksa | Jangan menampilkan secret ke browser; perlu pemetaan aman |
| Simpan URL Exambro | `save_settings` dipanggil di `index.html` untuk `exambroUrlPrefix` | Tidak ditemukan field/route setara pada Express saat audit ini | Belum ada padanan terverifikasi |

**Penting:** pencarian pemanggil literal bukan bukti fitur tidak ada di tempat lain. Status "belum terverifikasi" berarti belum boleh dihapus atau dinyatakan setara sampai seluruh UI dan alur pengguna diuji.

## Temuan keamanan kritis pada Code.gs legacy

File GAS lama yang diperiksa tidak aman untuk langsung dijadikan API multi-pengguna:

- `Users` menyimpan kolom `password` dalam bentuk teks biasa dan login membandingkan password langsung.
- Saat database dibuat, kode otomatis menambahkan akun default `admin / admin123`.
- `get_admin_data`, `get_teacher_data`, `create_class`, `upsert_user`, `delete_user`, `publish_grade`, `process_ai_queue`, dan beberapa operasi lain tidak menerima identitas terverifikasi untuk otorisasi per pengguna.
- `get_teacher_data` membaca semua kelas, siswa, tugas, dan submission dari spreadsheet bersama.
- `get_student_data` menyaring berdasarkan username yang dikirim browser; username dari request bukan bukti identitas.
- `handleSaveSettings_` menyimpan kunci Gemini di Sheet dan `handleGetSettings_` mengembalikan daftar kunci ke pemanggil.
- `handleSubmitAssignment_` menyimpan file ke satu folder Drive bersama dan mengandalkan username/className yang dikirim klien.
- `handlePublishGrade_` mencari submission berdasarkan ID tanpa pemeriksaan bahwa guru yang memanggil berhak mengubahnya.
- `sksArchiveExamPackage_`, `sksCloneExamPackage_`, `sksSetExamPackageStatus_` juga belum menunjukkan pemeriksaan kepemilikan paket di server.

Karena itu, file legacy hanya menjadi **referensi fitur dan perilaku**, bukan kode yang aman untuk langsung dipublikasikan. Migrasi harus memperbaiki autentikasi, hashing kredensial bila kredensial lokal masih dipakai, penyimpanan secret, otorisasi per objek, dan pemisahan Drive/Sheet per tenant. Jangan mengaktifkan ulang endpoint legacy ke publik sebelum perbaikan dan uji keamanan.

## Langkah audit berikutnya

1. Audit seluruh UI `admin.html` dan seluruh fungsi JavaScript-nya untuk memastikan apakah manajemen pengguna/kelas/pengaturan memang dipakai atau merupakan panel yang belum tersambung.
2. Audit React untuk mencari fitur UI yang ada tetapi tidak terhubung ke endpoint atau fitur legacy yang belum ada padanannya.
3. Buat spesifikasi kontrak tiap fitur yang hilang/belum setara sebelum implementasi GAS.
4. Siapkan rancangan autentikasi GAS yang dapat memverifikasi identitas secara tepercaya. Jika tidak dapat memenuhi standar ini dengan GAS saja, hentikan cutover dan evaluasi opsi backend aman lain yang tidak menimbulkan biaya tak terduga.


## Audit lanjutan khusus Portal Admin (`admin.html`)

Portal Admin ternyata memang tersambung ke GAS melalui fungsi `apiCall(action, payload)`, bukan melalui nama `callGas`. Fitur UI yang terkonfirmasi dari kode:

- Login admin dan penyimpanan sesi admin di `localStorage`.
- Muat ulang data admin, daftar kelas, daftar akun, dan status antrean.
- Multi Gemini API key: tambah, pilih key aktif, hapus, dan tampilkan key yang dimasking.
- Pengaturan model Gemini dan masa retensi file.
- Pengaturan URL Drive Bridge/GAS.
- Proses antrean AI dan pembersihan file manual/otomatis.
- Buat kelas dan mata pelajaran, termasuk wali kelas.
- Unduh template siswa CSV per kelas.
- Impor siswa massal dari template.
- Daftar/cari pengguna.

Aksi yang terkonfirmasi dipanggil dari `admin.html` antara lain `login`, `get_admin_data`, `save_settings`, `ping`, `process_ai_queue`, `cleanup_graded_files`, `create_class`, dan `bulk_import_students`. Jadi fitur Portal Admin ini harus masuk daftar preservasi, bukan dianggap tidak dipakai.

### Catatan keamanan Portal Admin

- UI menampilkan kredensial default `admin / admin123` sebagai petunjuk login. Kredensial default ini tidak boleh dipertahankan pada sistem produksi.
- Sesi admin disimpan sebagai objek user di `localStorage`; objek tersebut tidak dapat dijadikan bukti autentikasi untuk setiap request API.
- `apiCall` mengirim action dan payload ke GAS tanpa token identitas yang terverifikasi per request.
- Jika GAS mengembalikan daftar Gemini key, memasking hanya pada UI bukan perlindungan secret di server. Secret harus tetap berada di server dan API hanya mengembalikan status/jumlah/key label yang aman.
- Admin action harus memakai role/permission yang diverifikasi server setiap request, bukan hanya menyembunyikan tombol atau mengandalkan role dari browser.

**Kesimpulan tambahan:** `admin.html` dan `index.html` merupakan dua antarmuka legacy yang masih mengandalkan backend GAS. Jangan mematikan endpoint legacy atau mengganti URL mereka sebelum fitur Portal Admin, guru, dan siswa telah dipindahkan dan diuji pada sistem pengganti.


## Audit UI React: pemetaan fitur yang benar-benar tampak pada aplikasi

Pemeriksaan lanjutan dilakukan pada baseline `main`, terutama `src/App.tsx` dan daftar komponen `src/components/`. Ini adalah inventaris UI yang ditemukan dari kode, bukan klaim bahwa semua alur sudah berhasil diuji di browser.

### Area kerja React yang teridentifikasi

| Area UI / komponen | Kemampuan yang tampak dari integrasi kode | Catatan preservasi dan pengujian |
|---|---|---|
| Header dan identitas ruang kerja | Status ruang kerja, koneksi akun Google, tema terang/gelap, unduh ZIP seluruh hasil | Hubungkan identitas terverifikasi dengan semua operasi; jangan jadikan email/label UI sebagai otorisasi. |
| `ThreeColumnUploadSection` | Unggah roster, berkas tugas/infografis, antrean berkas pengganti, unggah dan penggantian berkas ASAS, pilih kelas target, hapus kelas/laporan | Uji setiap jalur upload, replace, delete, validasi tipe/ukuran, dan pemisahan file per UID. |
| `RubricSelectorPanel` | Memilih rubrik kustom untuk proses penilaian | Rubrik yang dipilih harus tetap terikat ke workspace pemilik dan versi yang benar. |
| `RubricManagerModal` | Pengelolaan rubrik kustom | Uji CRUD, konflik versi, bobot, kriteria, dan persistensi lintas perangkat. |
| `QuestionBankModal` | Bank soal dan impor soal; tersedia dukungan integrasi Google Drive pada alur terkait | Uji akses file privat memakai akun Google masing-masing, serta impor dan penyimpanan per workspace. |
| `BackgroundQueuePanel` | Status antrean/job latar belakang | Uji status, progress, retry, cancel, pembersihan job, pemulihan setelah timeout, dan larangan akses silang. |
| `ClassGradebookView` | Buku nilai per kelas, ekspor file/ZIP, ekspor semua, hitung ulang nilai, ganti/hapus submission, penanganan submission belum cocok | Uji otorisasi per kelas dan per submission, nilai 0 vs null, filter ekspor, audit perubahan, serta konflik versi. |
| `StudentDetailDrawer` | Detail siswa (komponen ditemukan; rincian perilaku perlu audit lanjutan) | Jangan menyatakan seluruh fungsi detail sudah terpetakan sebelum komponen dan event-nya diperiksa. |
| `KetentuanPanel` | Panel ketentuan/informasi penggunaan (komponen ditemukan) | Dipertahankan; tidak termasuk sasaran perubahan pada audit ini. |

### Perbedaan mendasar dua aplikasi yang harus dipertahankan

1. React/Express saat ini menyediakan satu antarmuka kerja penilaian untuk guru/operator, dengan ruang kerja Firebase per UID.
2. Portal legacy `index.html` menyediakan pilihan masuk Guru dan Siswa. Dashboard Guru mencakup pembuatan Google Form PG/Essay, pembuatan tugas Resume/Link/Upload, pengaturan Exambro, daftar paket ujian, pengelolaan submission, dan nilai. Dashboard Siswa mencakup daftar tugas, pengerjaan ujian/kuis, pengumpulan jawaban, dan riwayat submission.
3. Portal legacy `admin.html` menyediakan administrasi akun, kelas, mapel, impor siswa, konfigurasi Gemini, antrean, dan retensi file.
4. Karena model identitas dan penyimpanan legacy masih berbagi spreadsheet/Drive dan autentikasinya belum aman, fitur-fitur legacy harus **dipertahankan secara fungsional tetapi dibangun ulang dengan otorisasi server**, bukan menyalin mekanisme keamanan lamanya.

### Gap UI yang perlu ditutup sebelum migrasi/cutover

- Belum ditemukan padanan UI React yang setara untuk portal login terpisah Guru/Siswa dan dashboard Siswa.
- Belum ditemukan padanan eksplisit untuk membuat Google Form kuis/ujian dan memperbarui kunci jawabannya.
- Belum ditemukan padanan eksplisit untuk paket ujian (list, status, archive, clone).
- Belum ditemukan padanan eksplisit untuk administrasi akun/kelas/mapel dan impor massal siswa dari Portal Admin legacy.
- Alur pembuatan tugas dan pengumpulan siswa pada legacy tidak boleh disamakan begitu saja dengan unggah batch tugas/ASAS pada React.
- Ekspor rekap legacy (Excel/PDF dengan kolom tambahan yang diatur pengguna) perlu dibandingkan dengan ekspor React; keduanya belum terbukti identik.
- Pengaturan prefix Exambro, draft soal lokal, dan template/unduhan kredensial dari Admin harus ditelusuri sebagai fitur tersendiri.

### Status bukti

- Pemeriksaan ini berbasis kode sumber `main`; belum merupakan uji klik end-to-end pada deployment publik.
- Tidak ada klaim bahwa akun A/B telah berhasil diuji silang.
- Belum ada perubahan API URL, database, autentikasi aktif, atau deployment.
- Semua gap di atas masuk daftar preservasi dan harus diselesaikan sebelum Tahap 3.


## Audit lanjutan komponen React: kontrol dan alur operasional

Pemeriksaan file komponen pada baseline `main` mengonfirmasi rincian berikut.

### Upload dan pemrosesan
- `ThreeColumnUploadSection.tsx`: tiga jalur utama untuk roster, tugas/infografis, dan nilai ASAS. Mendukung drag-and-drop, pemilihan file, tautan Drive/Canva langsung, edit link antrean, hapus item antrean, pilih kelas target, opsi menimpa tugas lama, penggantian laporan, serta konfirmasi tindakan destruktif.
- Upload tugas memiliki ekstensi yang ditampilkan di UI antara lain JPG, PNG, WEBP, DOCX, XLSX, PDF, ZIP; daftar tipe aktual dan batas ukuran tetap harus diverifikasi pada parser/server.
- ASAS memiliki antrean file, edit/ganti/hapus, dan tombol mulai pemrosesan.
- Konfirmasi sebelum menimpa atau menghapus harus dipertahankan; operasi replace tidak boleh diam-diam menghapus data historis yang masih dibutuhkan.

### Buku nilai dan detail bukti
- `ClassGradebookView.tsx`: pilihan kelas, lampiran tambahan, hapus kelas, ekspor versi guru/siswa, ekspor beberapa format, ZIP kelas, perintah AI, pencarian siswa, filter status, tabel nilai Infografis 1–3 dan ASAS, serta pembukaan detail siswa.
- `StudentDetailDrawer.tsx`: pemuatan ulang detail siswa dari server; edit/ganti/hapus submission; input/konfirmasi timestamp; koreksi nilai ASAS; tampilan bukti waktu, alasan nilai 0/kosong, catatan pemeriksaan, status akses/waktu, isi karya terbaca, feedback AI, alasan penilaian, dan bukti karya.
- Fitur bukti timestamp dan pembedaan nilai 0/kosong adalah bagian inti aturan penilaian. Jangan mengubahnya saat porting tanpa dataset regresi dan hasil pembanding.

### Antrean
- `BackgroundQueuePanel.tsx`: menampilkan hitungan Dinilai, Perlu Periksa, Nilai 0, durasi jeda, akses ke hasil nilai, pembatalan job, dan pembersihan job selesai.
- Adaptasi ke GAS harus mempertahankan informasi dan kontrol ini meskipun implementasi streaming diganti menjadi polling job persisten.

### Rubrik dan bank soal
- `RubricManagerModal.tsx`: buat, edit, duplikasi, hapus, tambah/hapus/urutkan kriteria, atur bobot dan deskripsi, tambah/hapus level penilaian, serta penanganan konflik dengan memuat versi terbaru. UI menampilkan prinsip snapshot historis penilaian tidak berubah ketika rubrik diedit.
- `QuestionBankModal.tsx`: CRUD soal, impor file atau Google Drive, template impor, pencarian, filter kelas/bab/status, serta metadata semester, bab, materi, jenis, tingkat kesulitan, tahun, bobot, pilihan, kunci/pedoman, pembahasan, pembuat, dan status.

### Risiko yang harus diuji, bukan diasumsikan aman
- Komponen UI meneruskan ID kelas, laporan, submission, rubrik, atau job ke server. Setiap ID tetap harus diverifikasi kepemilikannya di server; menyembunyikan tombol atau memakai ID acak tidak cukup.
- Aksi hapus kelas/laporan/submission, replace file, dan mode timpa tugas harus diuji terhadap salah sasaran serta pemulihan/jejak audit.
- Filter kelas pada UI dan ekspor harus divalidasi lagi di server agar tidak menjadi kebocoran lintas workspace.
- Form input timestamp yang terlihat di UI tidak boleh otomatis dianggap bukti waktu penyerahan; aturan verifikasi deadline tetap mengikuti mesin deadline dan bukti sumber.
- Inventaris ini adalah pembacaan source code, bukan hasil pengujian interaktif pada browser produksi.

## Audit identitas dan otorisasi per peran: temuan dari Code.gs legacy

Sumber yang diperiksa: file Library SISKOR_SKI_Code_GS_LENGKAP_REVISI.gs dan source React/Express pada branch main. Temuan legacy berikut adalah risiko nyata pada kode yang diperiksa; jangan dipakai sebagai pola implementasi baru.

### Model identitas yang sekarang ditemukan

| Lapisan | Identitas saat ini | Apa yang dibuktikan | Kekurangan / status |
|---|---|---|---|
| React Firebase | UID dari Firebase ID token yang diverifikasi server | Identitas sesi Firebase; data workspace React dipisah berdasarkan UID | Belum sama dengan akun sekolah/peran Admin-Guru-Siswa legacy. |
| React Google Drive | OAuth Google ditautkan ke UID Firebase; email dibandingkan dengan email sesi | Akun Google pemilik token Drive yang tersimpan | Mengamankan akses file Drive yang dimiliki/diizinkan akun itu; bukan otomatis menentukan kelas atau peran sekolah. |
| Legacy GAS | username/password dari sheet Users | Hanya kecocokan nilai username dan password yang dikirim browser | Password plaintext; tidak ada token sesi bertanda tangan/per-request identity yang diverifikasi. |
| Legacy peran | kolom role pada sheet Users dan expectedRole saat login | Pemeriksaan role saat login saja | Handler lain tidak membuktikan bahwa pemanggil masih pemilik sesi/peran tersebut. |
| Legacy siswa | username dan className yang dikirim client | Nilai yang diklaim browser | Bukan bukti identitas siswa atau keanggotaan kelas. |

### Matriks hak akses target (rancangan, belum implementasi)

| Kapabilitas | Super Admin / Admin Sekolah | Guru | Siswa |
|---|---|---|---|
| Kelola pengguna dan kelas | Ya, sesuai cakupan sekolah | Tidak; hanya melihat kelas yang ditugaskan | Tidak |
| Kelola mapel dan konfigurasi sekolah | Ya | Hanya mapel/kelas yang ditugaskan, sesuai kebijakan | Tidak |
| Buat tugas / paket ujian / Google Form | Dapat mengelola atau memantau sesuai kebijakan | Ya, hanya untuk kelas dan mapel yang ditugaskan | Tidak |
| Lihat daftar tugas | Seluruh cakupan sekolah sesuai kebijakan | Kelas yang ditugaskan | Hanya tugas yang ditujukan kepada kelas/akun siswa |
| Kirim jawaban / lampiran | Tidak sebagai siswa | Tidak sebagai siswa | Hanya atas identitas sendiri dan tugas yang masih menerima submission |
| Lihat submission dan nilai | Cakupan administrasi yang sah | Hanya siswa/submission kelas yang ditugaskan | Hanya submission dan nilai milik sendiri |
| Koreksi/publikasi nilai | Dapat mengawasi sesuai kebijakan | Hanya submission yang menjadi tanggung jawabnya | Tidak |
| Rubrik dan bank soal | Administrasi/cakupan sekolah | Milik sendiri atau dibagikan ke kelas/mapel yang ditugaskan | Hanya akses yang diperlukan untuk mengerjakan tugas/ujian |
| Konfigurasi Gemini/API key dan retensi | Admin berwenang saja; rahasia tidak pernah dikirim ke browser | Tidak dapat membaca secret | Tidak dapat membaca secret |
| Antrean AI dan pembersihan file | Admin berwenang / worker server | Hanya status job yang diizinkan | Tidak |

Catatan: istilah Super Admin, Admin Sekolah, Guru, dan Siswa harus dipetakan ke role ID yang sudah ada di produk dan kebijakan sekolah. Matriks ini bukan keputusan untuk menghapus atau mengubah role lama.

### Batas data yang wajib ditegakkan server

1. Workspace React: semua operasi membaca/menulis data harus memakai UID hasil verifikasi token, bukan UID/email yang dikirim body, query, path, atau localStorage.
2. Sekolah/tenant: jika beberapa sekolah memakai satu deployment, setiap data sekolah perlu tenantId yang ditentukan server dan setiap membership harus diverifikasi; UID saja hanya memisahkan akun, belum otomatis membentuk ruang sekolah bersama.
3. Guru: setiap request harus memeriksa membership/penugasan guru pada kelas, mapel, dan tugas yang dituju.
4. Siswa: setiap request harus memeriksa bahwa akun siswa terikat pada record siswa dan kelas yang benar. Username/NISN dari browser tidak boleh menjadi identitas otoritatif.
5. Submission: server harus mengambil pemilik submission dan assignment dari database; jangan percaya studentUsername, className, teacherUsername, assignmentId, atau submissionId tanpa pemeriksaan relasi/ownership.
6. Google Drive: token Drive tetap per akun Google yang terhubung. Jangan memakai token Drive pemilik aplikasi untuk membaca file privat milik semua pengguna.
7. Admin dan secret: hak admin harus diverifikasi dari klaim/role server-side yang tidak dapat diubah client. Secret Gemini/OAuth hanya di server/Script Properties/secret manager dan tidak pernah dikirim lewat endpoint settings.

### Risiko kritis yang ditemukan pada Code.gs lama

- handleLogin_ membandingkan password plaintext dari sheet Users dan mengembalikan profil user; tidak menerbitkan sesi/token yang kemudian diverifikasi pada setiap action.
- ensureDatabase_ membuat akun default admin/admin123 jika tidak ditemukan. Ini harus dinonaktifkan pada desain baru dan kredensial lama harus dianggap tidak aman.
- handleGetSettings_ mengembalikan daftar Gemini API key asli kepada pemanggil; penyamaran pada UI Admin tidak melindungi secret.
- handleSaveSettings_, handleGetAdminData_, handleCreateClass_, handleUpsertUser_, handleBulkImportStudents_, dan handleDeleteUser_ tidak memeriksa sesi Admin pada setiap permintaan.
- handleGetTeacherData_ mengembalikan daftar siswa, kelas, tugas, dan submission dari spreadsheet bersama; tidak memfilter data berdasarkan guru yang terautentikasi.
- handleCreateAssignment_ menerima teacherUsername dari client dan menyimpannya tanpa verifikasi identitas/penugasan kelas.
- handleGetStudentData_ memfilter submission memakai username dan kelas dari client, bukan identitas sesi yang tervalidasi.
- handleSubmitAssignment_ menerima studentUsername, nama, dan kelas dari client; file masuk ke satu folder Drive bersama.
- handlePublishGrade_ mencari submission hanya berdasarkan ID, tanpa memverifikasi bahwa pemanggil guru berwenang atas kelas/tugas itu.
- Fungsi antrean AI dan cleanup memproses data global spreadsheet/Drive; harus dibatasi sebagai worker server/admin yang terotorisasi, bukan action publik.
- Fungsi paket ujian list/archive/clone/status juga menerima teacherUsername dari client dan tidak memverifikasi kepemilikan paket atau peran pemanggil.

### Urutan implementasi aman yang direkomendasikan

A. Tetapkan sumber identitas autentik: Firebase UID untuk React dan mekanisme sesi terverifikasi untuk GAS; jangan menerima username/role dari payload sebagai bukti identitas.

B. Buat registri akun sekolah dan membership: hubungan authUid -> tenantId -> role -> teacher/student profile -> class memberships. Perubahan role/membership hanya oleh admin berwenang.

C. Buat satu helper otorisasi server untuk memeriksa role, tenant, kelas, mapel, assignment, dan ownership submission sebelum setiap operasi. Terapkan deny-by-default.

D. Pisahkan penyimpanan metadata dan file berdasarkan tenant/owner/assignment. File siswa hanya dapat diakses pihak yang berwenang; gunakan Drive folder terpisah atau ACL yang sesuai.

E. Migrasikan fungsi legacy satu per satu sebagai adapter layanan dengan kontrak data kompatibel, bukan mengganti semua action sekaligus. Pertahankan nama/kemampuan UI selama masa transisi.

F. Uji dua sekolah (bila multi-tenant), dua guru di kelas berbeda, dua siswa di kelas berbeda, serta Admin; lakukan percobaan akses silang dengan ID valid milik akun lain dan token kedaluwarsa/tidak sah.

### Keputusan keselamatan

- Tidak aman menghubungkan frontend lama ke Code.gs lama sebagai solusi multi-user.
- Tidak aman membuat satu akun Google/Drive milik pemilik aplikasi menjadi identitas semua siswa/guru.
- Tidak aman menjadikan role yang dikirim browser sebagai dasar otorisasi.
- Belum diputuskan apakah GAS dapat menjadi satu-satunya backend untuk semua fitur React. Perlu prototipe terisolasi untuk token verification, upload, antrean persisten/polling, dan kuota sebelum keputusan.
- Belum ada perubahan pada kode runtime, spreadsheet, Drive, API URL, autentikasi produksi, atau deployment.


## Pemetaan identitas, peran, kepemilikan, dan akses — rancangan sebelum implementasi

### 1. Identitas yang dipercaya server

| Jenis identitas | Fungsi | Boleh dipercaya sebagai bukti autentikasi? |
|---|---|---|
| Firebase UID dari ID token yang tanda tangan, issuer, audience, dan masa berlakunya telah diverifikasi | Identitas akun pada arsitektur React/Express saat ini | Ya, setelah verifikasi server berhasil |
| Google email dari claim token yang sudah diverifikasi | Identitas akun Google yang ditautkan dan pemeriksaan kecocokan akun Drive | Ya, sebagai claim terverifikasi; bukan pengganti UID |
| Username, nama, NISN, className, teacherUsername dari payload browser | Data profil atau target permintaan | Tidak; selalu cocokkan dengan data server yang dimiliki identitas terautentikasi |
| Objek sesi di localStorage | Menjaga tampilan sesi di browser | Tidak; dapat diubah pengguna dan tidak boleh menjadi otorisasi |
| ID kelas/tugas/submission/rubrik/job yang dikirim browser | Referensi objek yang diminta | Tidak; server harus memeriksa tenant dan hak akses pada objek tersebut |

### 2. Model peran dan batas kewenangan yang dituju

| Peran | Boleh dilakukan | Tidak boleh dilakukan |
|---|---|---|
| Super Admin / Admin Sekolah | Mengelola konfigurasi sekolah yang menjadi lingkupnya, kelas, mapel, akun, impor siswa, pengaturan layanan, retensi, dan pemantauan antrean sesuai izin | Membaca atau mengubah workspace sekolah lain tanpa mandat eksplisit |
| Guru | Melihat kelas yang ditugaskan; membuat/mengelola tugas dan paket ujian untuk kelasnya; membuat Google Form; membaca submission siswa pada kelas/tugas yang dikelolanya; memberi nilai dan feedback; mengelola materi/rubrik yang menjadi miliknya | Mengakses kelas/tugas guru lain tanpa penugasan; mengubah identitas siswa atau nilai di luar lingkupnya; mengubah konfigurasi global/admin |
| Siswa | Melihat tugas aktif untuk kelas/akun miliknya; mengerjakan ujian; mengirim jawaban/file; melihat submission dan nilai miliknya sendiri | Melihat jawaban, file, nilai, profil, atau submission siswa lain; mengubah nilai/status tugas |
| Layanan sistem/worker | Memproses antrean dan tugas terjadwal berdasarkan job yang telah terotorisasi dan lingkup tenant yang tersimpan | Menjalankan job dengan identitas pemanggil yang dapat dipalsukan atau melintasi tenant |

Catatan: penamaan peran di atas adalah target desain. Implementasi final harus mengikuti daftar peran dan alur aktual yang dikonfirmasi dari UI Admin/Guru/Siswa; jangan menghilangkan peran atau fitur yang telah ada.

### 3. Hubungan kepemilikan data yang wajib ada

- Sekolah/workspace: memiliki kelas, mapel, pengaturan sekolah, akun, dan konfigurasi layanan.
- Guru: terhubung ke workspace/sekolah dan penugasan kelas/mapel; dapat memiliki tugas, rubrik, bank soal, dan paket ujian.
- Siswa: terhubung ke workspace/sekolah dan satu atau lebih kelas sesuai data sekolah; identitas login harus terikat ke record siswa di server.
- Kelas: dimiliki satu workspace/sekolah; memiliki daftar siswa, guru/mapel yang ditugaskan, tugas, dan laporan penilaian.
- Tugas/paket ujian: dimiliki workspace dan pembuat (guru); memiliki kelas sasaran, jadwal, instruksi, rubrik/soal, dan status.
- Submission: terikat ke satu tugas dan satu siswa; server menetapkan studentId, classId, tenantId, submittedAt, file owner, dan status. Jangan menerima studentUsername/className sebagai bukti kepemilikan.
- Nilai/feedback: terikat ke submission dan pencatat/perubahan; setiap perubahan menyimpan actor, waktu, nilai sebelum/sesudah, alasan, serta jejak audit.
- File Drive: metadata file terikat ke tenant, tugas, siswa, dan submission; akses file ditentukan dari kepemilikan/izin, bukan hanya URL.
- Job AI: terikat ke tenant dan submission/report yang diproses; worker hanya mengambil job sesuai lingkup dan menyimpan hasil ke objek yang sama.
- Rubrik dan bank soal: memiliki owner/tenant serta aturan berbagi yang eksplisit; default tidak dibagikan antar-workspace.

### 4. Temuan konkret dari Code.gs lama yang memengaruhi pemetaan

| Fungsi/aksi legacy | Perilaku yang terlihat dari kode | Konsekuensi |
|---|---|---|
| `handleLogin_` | Mencocokkan username dan password teks biasa dari sheet Users; mengembalikan profil user | Belum ada sesi/token server yang membuktikan identitas pada permintaan berikutnya |
| `handleChangeCredentials_` | Menentukan target berdasarkan username dan password lama yang dikirim | Perlu identitas terautentikasi dan pembatasan perubahan ke akun sendiri |
| `handleGetAdminData_`, `handleSaveSettings_`, `handleCreateClass_`, `handleUpsertUser_`, `handleBulkImportStudents_`, `handleDeleteUser_` | Handler tidak menerima/memeriksa principal Admin terverifikasi | Operasi admin berisiko dipanggil pihak tanpa peran Admin |
| `handleGetTeacherData_` | Mengembalikan kelas, siswa, tugas, submission, dan antrean dari spreadsheet bersama | Data lintas guru/sekolah dapat terbaca bersama |
| `handleCreateAssignment_` | Mengambil `teacherUsername` dari payload | Pembuat tugas dapat dipalsukan |
| `handleGetStudentData_` | Memfilter submission memakai `username` dari payload; kelas juga dari payload | Siswa dapat mencoba mengganti username untuk membaca submission orang lain |
| `handleSubmitAssignment_` | Mempercayai `studentUsername`, `studentName`, `className`, dan `assignmentId` dari payload; file masuk folder submission bersama | Pemalsuan siswa/kelas/tugas dan file tidak terisolasi |
| `handlePublishGrade_` | Mencari submission berdasarkan ID dan mengubah nilai tanpa pemeriksaan guru pemilik tugas | Potensi perubahan nilai lintas kelas/guru |
| `handleProcessAiQueue_`, `handleCleanupGradedFiles_` | Mengoperasikan antrean/file global dari spreadsheet dan folder bersama | Worker/cleanup perlu scope tenant dan kebijakan retensi yang aman |
| `sksListExamPackages_`, `sksArchiveExamPackage_`, `sksCloneExamPackage_`, `sksSetExamPackageStatus_` | Filter/metadata menggunakan teacherUsername dari payload; perubahan paket tidak membuktikan pemilik | Paket ujian dapat dilihat/diubah lintas guru |

### 5. Pilihan arsitektur identitas yang harus diputuskan berdasarkan bukti

- Jangan menganggap parameter `Session.getActiveUser().getEmail()` otomatis tersedia/valid untuk semua deployment web app GAS. Perilaku identitas bergantung pada konfigurasi deployment dan jenis akun; harus dibuktikan dengan uji akun nyata.
- Jangan sekadar decode JWT Firebase di GAS. Decode tanpa verifikasi signature, issuer, audience/project, expiry, dan claim yang diperlukan bukan autentikasi.
- Kandidat A: tetap gunakan Firebase Auth sebagai penerbit identitas, lalu GAS memverifikasi ID token secara kriptografis dengan mekanisme yang didukung dan diuji. Sebelum dipilih, validasi batas waktu eksekusi, dependensi kriptografi, cache kunci publik, serta kompatibilitas GAS.
- Kandidat B: Google Sign-In/OIDC untuk identitas Google Workspace, dengan validasi token dan pemetaan ke akun internal. Ini perlu diuji untuk siswa yang mungkin tidak memiliki akun Google sekolah.
- Kandidat C: autentikasi internal GAS dengan password hash + token sesi acak yang disimpan server-side dan memiliki expiry/revocation, ditambah proteksi brute force dan rotasi kredensial. Ini berarti migrasi login legacy yang terencana; tidak boleh meneruskan plaintext password/localStorage session.
- Tidak satu pun kandidat boleh diputuskan hanya berdasarkan kemudahan coding. Pilih setelah prototipe verifikasi identitas dan uji lintas akun berhasil.

### 6. Prinsip penyimpanan dan isolasi

- Minimum: semua record memiliki `tenantId` dan ID pemilik yang stabil; gunakan ID internal, bukan nama kelas/username sebagai kunci keamanan.
- Query selalu membatasi tenant dari principal server, bukan tenantId dari request.
- Setiap operasi dengan object ID melakukan pemeriksaan kepemilikan/relasi (tenant → class → assignment → submission/student).
- File Drive disimpan dalam struktur folder per workspace/tenant dengan akses minimum; jika satu akun Google pemilik layanan dipakai sebagai backend, folder terpisah saja belum otomatis menjadi batas keamanan. File harus diperiksa di server dan tidak diberi akses publik secara default.
- Integrasi Google Drive pribadi yang telah ada pada React adalah koneksi akun Google masing-masing pengguna. Jangan diam-diam menggantinya dengan satu akun Bridge Drive milik pengembang tanpa keputusan eksplisit dan uji hak akses. Perbedaan akun guru, siswa, dan admin harus dipetakan.
- API key Gemini tidak boleh dikirim kembali ke browser. UI hanya menerima status, label tersamar, dan metadata nonrahasia; pemanggilan Gemini dilakukan server-side.
- Migrasi data lama harus mempertahankan ID, hubungan, timestamp, nilai, file, dan riwayat; lakukan backup dan dry-run sebelum penulisan apa pun.

### 7. Gate sebelum implementasi dan sebelum Tahap 3

1. Inventaris semua action GAS dan semua endpoint React, lalu petakan ke principal/role dan aturan tenant.
2. Tetapkan model data dan strategi migrasi tanpa menghapus sheet/kolom/record lama.
3. Buat prototipe autentikasi server dan buktikan identitas A/B tidak dapat dipalsukan.
4. Uji akses negatif: siswa A tidak dapat membaca siswa B; guru A tidak dapat membaca/mengubah kelas guru B; non-admin tidak dapat menjalankan aksi admin; tenant A tidak dapat membaca file/job/rubrik tenant B.
5. Uji Google Drive: akun A hanya dapat mengambil file yang diizinkan A; koneksi akun B tidak memakai refresh token A; disconnect/revoke benar-benar menghentikan akses.
6. Uji regresi semua fitur legacy dan React, termasuk Google Form, ujian, tugas, antrean, penilaian, ekspor, backup, dan mobile.
7. Baru setelah seluruh gate lulus, rencanakan cutover bertahap dengan rollback. Tahap 3 tetap diblokir sebelum ini.

Status sekarang: rancangan dan temuan audit; belum ada autentikasi GAS baru, migrasi data, deployment, atau pengujian A/B live.


## 8. Kelayakan autentikasi Google Apps Script — pemeriksaan dokumentasi resmi

Tanggal pemeriksaan: 25 Desember 2026. Bagian ini adalah pemeriksaan dokumentasi, bukan uji langsung pada deployment GAS milik pengguna.

### 8.1 `Session.getActiveUser().getEmail()` bukan fondasi yang selalu tersedia

Dokumentasi Apps Script menyatakan email pengguna aktif dapat berupa string kosong ketika kebijakan keamanan atau konteks eksekusi tidak mengizinkan identitas ditampilkan. Contoh eksplisitnya adalah web app yang dijalankan sebagai pemilik/developer ("execute as me"). Karena itu, jangan menganggap `Session.getActiveUser().getEmail()` selalu mengembalikan email guru/siswa untuk deployment SISKOR.

Mode "execute as user accessing the web app" menjalankan skrip dengan otoritas pengguna pengakses dan memerlukan persetujuan/otorisasi pengguna. Mode ini perlu diuji dengan akun Google yang benar-benar berbeda, termasuk akun siswa yang mungkin bukan anggota domain Workspace sekolah. Jangan mengasumsikan semua pengguna akan berhasil atau pengalaman login-nya tanpa hambatan.

### 8.2 Utilitas kriptografi GAS: ada RSA signing, tetapi dokumentasi yang diperiksa tidak menunjukkan RSA signature verification

Dokumentasi `Utilities` mencantumkan digest, HMAC, dan fungsi `computeRsaSha256Signature(value, key)` / `computeRsaSignature(...)`. Fungsi RSA tersebut didokumentasikan untuk membuat/menandatangani data dengan kunci privat. Daftar API yang diperiksa tidak menyediakan fungsi pasangan untuk memverifikasi tanda tangan RS256 menggunakan kunci publik.

Konsekuensi: jangan menulis verifier Firebase ID token di GAS dengan cara sekadar decode Base64URL payload, membandingkan claim, atau memakai HMAC. Firebase ID token menggunakan RS256 dan harus diverifikasi terhadap kunci publik yang cocok dengan `kid`. Pemeriksaan claim wajib meliputi `aud` = project ID, `iss` = `https://securetoken.google.com/<projectId>`, `sub` tidak kosong, `exp`, `iat`, `auth_time`, serta signature. Kunci publik harus diperbarui sesuai cache header.

### 8.3 Pilihan arsitektur yang masih layak diuji

A. **GAS execute-as-user + identitas Google dari sesi**  
Uji apakah email aktif tersedia dan konsisten, bagaimana persetujuan OAuth muncul, dan apakah siswa/guru dengan akun berbeda dapat menggunakan semua fitur. Jika email kosong, request harus ditolak, bukan fallback ke username browser. Ini hanya mengidentifikasi akun Google; pemetaan akun-ke-peran dan kepemilikan data tetap wajib dilakukan server-side.

B. **GAS + layanan verifikasi token terpisah yang minimal**  
Frontend mengirim Firebase ID token; layanan kecil memverifikasi token menggunakan Firebase Admin SDK atau library JWT tepercaya, lalu mengembalikan identitas terverifikasi/claims secara aman ke GAS. Desain ini menambah komponen backend dan harus dinilai dari biaya, rahasia, deployment, dan risiko replay. GAS tidak boleh mempercayai klaim identitas dari browser atau endpoint verifikasi yang tidak diautentikasi.

C. **Autentikasi internal GAS dengan sesi server**  
Dapat diprototipekan tanpa Firebase token, tetapi wajib menggunakan password hash yang kuat, sesi acak yang disimpan server-side, expiry, revocation, proteksi brute-force, dan pemeriksaan role/ownership pada setiap action. Ini adalah sistem login baru yang perlu audit tersendiri; tidak boleh memakai plaintext password atau localStorage sebagai bukti otorisasi.

### 8.4 Batas runtime yang berdampak pada migrasi

Dokumentasi kuota Apps Script saat pemeriksaan mencantumkan batas waktu eksekusi 6 menit, 30 eksekusi simultan per pengguna, dan kuota URL Fetch harian yang berbeda antara akun konsumen dan Workspace. Angka dapat berubah. Pipeline upload besar dan antrean streaming Express tidak dapat dipindahkan apa adanya; perlu desain job persisten, pemrosesan bertahap melalui trigger, polling status, dan penyimpanan sementara di Drive/Cloud Storage. Uji beban dan batas ukuran harus dilakukan sebelum keputusan migrasi.

### 8.5 Keputusan sementara (tidak mengubah runtime)

- **Belum layak** menyatakan Firebase ID token dapat diverifikasi langsung oleh GAS hanya dengan API bawaan yang telah diperiksa.
- **Tidak boleh** menerima Firebase token hanya berdasarkan hasil decode payload.
- **Belum diputuskan** apakah SISKOR akan memakai execute-as-user, verifier terpisah, atau login internal GAS. Pilihan harus ditentukan dari prototipe dua akun dan evaluasi biaya/kemudahan pengguna.
- Tidak ada perubahan pada `Code.gs`, frontend, database, deployment, ataupun fitur aplikasi dalam tahap audit ini.
- Tahap 3 tetap diblokir sampai uji autentikasi dua akun, pemisahan tenant, kontrol role/ownership, serta pemisahan akses Google Drive lulus.

### Sumber dokumentasi resmi yang diperiksa

- Apps Script Session: https://developers.google.com/apps-script/reference/base/session
- Apps Script Web Apps: https://developers.google.com/apps-script/guides/web
- Apps Script Utilities: https://developers.google.com/apps-script/reference/utilities/utilities
- Apps Script quotas: https://developers.google.com/apps-script/guides/services/quotas
- Firebase ID token verification: https://firebase.google.com/docs/auth/admin/verify-id-tokens


## 9. Keputusan arsitektur yang direkomendasikan — hybrid dengan gerbang biaya

Tanggal keputusan desain: 25 Desember 2026. Ini adalah rekomendasi arsitektur berdasarkan audit dokumentasi dan kode; belum merupakan implementasi atau bukti deployment.

### Keputusan

**Pilih arsitektur hibrida bertahap: pertahankan Firebase Auth + Express sebagai gerbang autentikasi/otorisasi yang sudah ada; evaluasi GAS sebagai pelaksana layanan bisnis tertentu setelah kontrak keamanan dan kesetaraan fitur terbukti. Jangan menjadikan GAS mandiri sebagai verifier Firebase ID token saat ini.**

Alasan:
1. Express saat ini sudah memakai middleware verifikasi Firebase ID token dan UID server-side. Mempertahankan jalur itu menghindari pembuatan sistem login baru yang berisiko.
2. GAS bawaan yang didokumentasikan menyediakan RSA signing, bukan API verifikasi RSA publik yang dibutuhkan untuk memvalidasi Firebase RS256. Decode JWT saja tidak aman.
3. Mode GAS execute-as-user bukan pengganti yang setara: setiap pengguna harus memberi otorisasi dan akses data/layanan berjalan dalam konteks akun mereka. Ini berpotensi mengubah alur siswa/guru dan izin spreadsheet/Drive secara luas.
4. Pendekatan hybrid memungkinkan porting fungsi bisnis secara selektif tanpa mengubah identitas pengguna, memindahkan semua fitur sekaligus, atau menghapus backend lama.
5. Rekomendasi ini tidak menetapkan Netlify sebagai hosting wajib dan tidak menganggap Cloud Run/Firebase berbayar otomatis diperlukan. Biaya hosting dan batas gratis harus diverifikasi sebelum memilih deployment.

### Bentuk alur yang disarankan

1. Pengguna login melalui Firebase Auth yang sudah ada.
2. Frontend mengirim Firebase ID token ke gerbang Express.
3. Express memverifikasi token menggunakan Firebase Admin SDK, menentukan UID, email terverifikasi, tenant, role, dan membership dari sumber server.
4. Jika operasi sudah tersedia aman di Express, proses tetap di Express.
5. Jika suatu operasi telah dipindahkan dan lulus uji ke GAS, Express menjadi satu-satunya pintu masuk dan meneruskan perintah server-to-server dengan identitas/otorisasi yang ditandatangani serta masa berlaku singkat. GAS tidak menerima klaim identitas yang dikirim langsung browser.
6. GAS memverifikasi pesan antar-server, waktu berlaku, nonce/replay protection, serta scope tenant dan objek sebelum membaca/menulis data.
7. Hasil dikembalikan melalui gerbang yang sama; secret tidak pernah dikirim ke browser.

Catatan penting: HMAC antar-server hanya mengamankan pesan dari gerbang tepercaya ke GAS; HMAC bukan pengganti verifikasi Firebase token pada request pengguna. Implementasi wajib memakai secret kuat di penyimpanan server, rotasi secret, timestamp singkat, nonce sekali pakai, pemeriksaan signature yang aman, dan penolakan default. Prototipe harus membuktikan mekanisme replay protection dan isolasi tenant sebelum dipakai.

### Apa yang tidak boleh dilakukan

- Jangan memindahkan Firebase ID token ke GAS lalu hanya decode payload.
- Jangan menerima uid, email, role, tenantId, username, teacherUsername, studentUsername, className, atau ownerId dari browser sebagai identitas tepercaya.
- Jangan membagikan spreadsheet database global kepada semua pengguna hanya agar mode execute-as-user dapat bekerja.
- Jangan memakai satu refresh token Google Drive untuk semua pengguna.
- Jangan mengirim API key Gemini atau OAuth refresh token ke frontend.
- Jangan mengarahkan frontend langsung ke endpoint GAS yang tidak mempunyai gerbang identitas dan otorisasi.
- Jangan menghapus Express, Firebase, Code.gs lama, atau jalur aplikasi lama sebelum migrasi dan rollback terbukti.
- Jangan menjadikan Netlify syarat; jangan mengaktifkan layanan hosting baru sebelum estimasi biaya dan opsi gratis diperiksa.

### Pembagian tanggung jawab target

| Komponen | Tanggung jawab |
|---|---|
| Firebase Auth | Login pengguna dan penerbitan Firebase ID token |
| Express gateway | Verifikasi token, penentuan UID/tenant/role, pemeriksaan membership dan ownership, rate limit, audit keamanan |
| GAS (bertahap) | Hanya fungsi bisnis yang sudah dipindah, diuji, dan dipanggil server-to-server |
| Firestore/penyimpanan | Data terisolasi berdasarkan tenant dan pemilik; tidak ada query lintas tenant |
| Google Drive OAuth | Token per pengguna; akses file mengikuti hak akun Google pemilik |
| Gemini | Kunci milik pengelola tetap di server; pengguna tidak perlu memasukkan API key sendiri jika kebijakan pengelola mengizinkan |

### Urutan implementasi paling aman

1. **Bekukan baseline dan inventaris kontrak**: daftar fitur, endpoint, request/response, file, antrean, ekspor, dan hak akses. Jangan ubah runtime.
2. **Audit middleware Express**: pastikan setiap route memakai principal terverifikasi dan setiap object ID diperiksa tenant/ownership; tutup temuan kritis sebelum menambah jalur GAS.
3. **Buat proof-of-concept server-to-server** pada endpoint dummy terisolasi, bukan endpoint produksi. Uji signature benar/salah, token kedaluwarsa, nonce duplikat, timestamp kedaluwarsa, dan tenant A/B.
4. **Uji akun nyata A dan B**: login Google/Firebase berbeda, bootstrap berbeda, create/read silang harus ditolak. Jangan meminta pengguna menyalin token rahasia ke chat.
5. **Pilih satu fungsi berisiko rendah untuk pilot GAS** setelah PoC lulus. Jangan mulai dari autentikasi, penilaian inti, upload besar, atau ekspor massal.
6. **Bandingkan hasil pilot dengan baseline**; jalankan regresi dan ukur waktu eksekusi, kuota, ukuran file, dan biaya.
7. **Porting bertahap** hanya jika pilot terbukti stabil. Pertahankan Express sebagai fallback sampai seluruh fitur lulus.
8. **Cutover** hanya setelah seluruh uji lintas akun, role, tenant, Drive, antrean, penilaian, dan ekspor lulus serta rollback diuji.

### Gerbang biaya dan hosting

Sebelum deployment, buat perbandingan aktual antara:
- hosting Express yang sudah tersedia/opsi gratis yang benar-benar dapat menjalankan backend;
- GAS sebagai eksekutor dengan batas kuota dan waktu eksekusi;
- biaya layanan Google tambahan jika diperlukan.

Jangan mengasumsikan layanan gratis akan tetap gratis tanpa batas, dan jangan meminta pengguna memasukkan kartu atau mengaktifkan billing sebelum biaya, kuota gratis, dan alternatifnya dijelaskan serta disetujui. GitHub Pages hanya menyajikan frontend statis; bukan tempat menjalankan Express.

### Status keputusan

- Rekomendasi arsitektur: **HYBRID — Express/Firebase tetap menjadi gerbang identitas; GAS diuji sebagai backend bisnis bertahap.**
- GAS-only authentication: **DITOLAK untuk saat ini**, karena belum ada verifier Firebase RS256 bawaan GAS yang dibuktikan aman.
- GAS sebagai backend penuh: **BELUM DISETUJUI** sampai PoC, kuota, kompatibilitas, dan seluruh regresi lulus.
- Netlify: **BUKAN PERSYARATAN**.
- Perubahan runtime/deployment/database: **TIDAK ADA** pada tahap keputusan ini.
- Tahap 3: **TETAP DIBLOKIR** sampai pemisahan identitas, tenant, role, dan akses file diuji dengan akun berbeda.

### Rujukan dokumentasi

- Firebase: Verify ID tokens — https://firebase.google.com/docs/auth/admin/verify-id-tokens
- Apps Script Utilities — https://developers.google.com/apps-script/reference/utilities/utilities
- Apps Script Session — https://developers.google.com/apps-script/reference/base/session
- Apps Script Web Apps — https://developers.google.com/apps-script/guides/web
- Apps Script quotas — https://developers.google.com/apps-script/guides/services/quotas


## 10. Pemeriksaan read-only gerbang Express dan isolasi workspace

Tanggal pemeriksaan: 25 Desember 2026. Pemeriksaan ini membaca server/authMiddleware.ts, bagian route server.ts, dan server/workspaceStore.ts pada branch audit. Ini bukan penetration test atau pengujian dua akun live.

### Temuan yang sudah didukung kode

**Kontrol yang sudah ada:**
- requireAuth mewajibkan header Bearer; token kosong dan beberapa token guest ditolak.
- Middleware memanggil Firebase Admin verifyIdToken(token, false); UID dan email diambil dari token hasil verifikasi, bukan dari payload browser.
- Request aktual di bawah /api/* dipasang middleware autentikasi secara global setelah callback OAuth.
- Middleware menghapus actorUid dan uid yang dikirim melalui body/query agar field tersebut tidak dipakai sebagai identitas.
- workspaceStore.ts membentuk dokumen utama dan koleksi data dengan path workspaces/{uid}; beberapa operasi kelas, assessment, laporan, antrean, dan job menerima UID dari server.
- Route bootstrap, jobs, rubrik, bank soal, penilaian, dan ekspor yang diperiksa menggunakan req.actorUid untuk membatasi operasi ke workspace Firebase UID tersebut.
- Pada potongan /api/export/all-zip yang diperiksa, daftar kelas yang diminta dimuat menggunakan UID terautentikasi; jika tidak ada filter, fungsi memuat seluruh assessment dari workspace UID yang sama. Tidak ditemukan bukti pada potongan ini bahwa daftar kelas dari pengguna lain dimasukkan ke ZIP.

**Batas yang belum terselesaikan:**
- Isolasi saat ini adalah **per Firebase UID**, bukan otomatis model **satu sekolah dengan banyak guru dan siswa**. Guru dan siswa yang login dengan UID berbeda akan memperoleh workspace berbeda; belum ada bukti bahwa mereka dapat berbagi kelas/tugas/submission yang sama melalui membership sekolah yang aman.
- Middleware yang diperiksa membuktikan autentikasi UID, tetapi tidak menunjukkan pemeriksaan role Admin/Guru/Siswa atau membership kelas. Otorisasi peran dan relasi sekolah harus diaudit terpisah sebelum portal multi-peran dianggap selesai.
- verifyIdToken(token, false) meminta Firebase Admin tidak melakukan pemeriksaan revocation pada panggilan ini. Token yang sudah dicabut/akun dinonaktifkan mungkin masih diterima sampai masa berlaku token habis, bergantung pada perilaku Firebase dan kebijakan sistem. Tentukan apakah operasi sensitif perlu pemeriksaan revocation atau sesi/denylist tambahan; jangan mengaktifkan pemeriksaan revocation global tanpa mengukur tambahan request/latensi.
- Route recalculation menerima className, studentName, submissionUpdates, updatedAsasScore, alasan, dan metadata versi dari request. UID tetap ditentukan server, tetapi input objek harus divalidasi terhadap data yang benar-benar ada di workspace itu. Untuk model sekolah multi-guru, pemeriksaan UID saja tidak cukup: server harus memeriksa bahwa aktor memang guru yang ditugaskan pada kelas/tugas terkait.
- Pemeriksaan pada bagian ini tidak membuktikan bahwa setiap helper store dan setiap route telah bebas dari kesalahan ownership; diperlukan audit fungsi per fungsi dan uji negatif menggunakan dua akun.
- Status health melaporkan isolatedWorkspaceAuth; label status bukan bukti uji isolasi end-to-end.

### Implikasi terhadap pilihan arsitektur

1. Jangan mengganti middleware Firebase Auth yang sudah bekerja dengan login GAS yang belum terbukti.
2. Pertahankan prinsip UID server-derived pada setiap API.
3. Sebelum SISKOR digunakan sebagai portal sekolah multi-peran, rancang tenant sekolah dan membership eksplisit: uid -> tenantId -> role -> profile -> class memberships. Guru dan siswa berbeda UID dapat berbagi data kelas hanya melalui relasi yang diotorisasi.
4. Tambahkan pemeriksaan role dan ownership pada semua operasi baca/tulis sensitif; jangan mengandalkan tampilan UI atau ID yang dikirim browser.
5. Uji token valid, expired, signature salah, audience salah, akun dinonaktifkan/revoked, serta akses silang UID/role. Pengujian live belum dilakukan.
6. Tahan porting endpoint ke GAS sampai kontrak principal dari Express dapat diteruskan secara server-to-server dan PoC anti-replay lulus.

### Status hasil pemeriksaan

- Firebase token verification di Express: **TERLIHAT DI KODE**.
- UID workspace scoping: **TERLIHAT DI KODE PADA MODUL/RUTE YANG DIPERIKSA**.
- Isolasi dua akun secara live: **BELUM DIUJI**.
- Shared school tenant dengan membership Guru/Siswa: **BELUM TERIMPLEMENTASI/TERBUKTI DARI PEMERIKSAAN INI**.
- Role authorization end-to-end: **BELUM TERBUKTI**.
- Revoke-token policy: **PERLU KEPUTUSAN**.
- Perubahan runtime: **TIDAK ADA**.


## 11. Audit model akun, sekolah, peran, dan kelas pada frontend + Firestore

Pemeriksaan read-only terhadap src/App.tsx, src/lib/firebaseClient.ts, shared/types.ts, firestore.rules, firebase-blueprint.json, dan scripts/test-tenant-isolation.ts.

### Fakta yang terlihat di kode

1. React workspace saat ini memanggil ensureAnonymousAuth() saat bootstrap. Akun awal adalah Firebase Anonymous Auth, bukan login Admin/Guru/Siswa.
2. Tombol Google di App.tsx menautkan akun Google ke akun anonim yang sedang aktif agar UID/workspace bertahan. Jika akun Google sudah dipakai pada workspace lain, UI menawarkan berpindah ke workspace tersebut; workspace anonim saat ini tidak digabungkan.
3. OAuth Google Drive kemudian diinisiasi setelah linking identitas. Ini menghubungkan Drive OAuth dengan UID workspace tersebut.
4. shared/types.ts mendefinisikan data kelas, siswa, submissions, dan hasil penilaian, tetapi tidak mendefinisikan model School/Tenant, UserProfile, Role, Membership, atau ClassMembership.
5. firebase-blueprint.json menjelaskan WorkspaceMeta berdasarkan Anonymous UID dan semua path utama berada di /workspaces/{uid}/...
6. firestore.rules menolak seluruh akses client SDK (default deny); akses operasional dimaksudkan melalui backend Admin SDK. Ini baik untuk menjaga agar browser tidak melewati API, tetapi tidak menyediakan membership sekolah.
7. scripts/test-tenant-isolation.ts menguji dua Firebase UID yang berbeda terhadap rubrik workspace masing-masing. Test tersebut tidak menguji satu sekolah dengan banyak akun, role Admin/Guru/Siswa, atau kelas yang dibagikan melalui membership.

### Kesimpulan yang lebih presisi

Aplikasi React saat ini adalah **ruang kerja penilaian terisolasi per pengguna**, bukan portal sekolah multi-peran. Login anonim + linking Google membuat identitas ruang kerja personal. Tidak ada bukti dari model data dan komponen yang diperiksa bahwa siswa dapat masuk ke portal siswa dengan akun terpisah lalu melihat tugas/nilai yang disimpan di ruang kerja guru. Dengan kata lain, fitur isolasi per pengguna dan fitur kolaborasi sekolah adalah dua kebutuhan berbeda.

Karena itu, jangan memindahkan seluruh data ke /schools/{schoolId} secara langsung atau mengubah /workspaces/{uid} secara massal. Itu berisiko memutus data dan fitur yang sudah berjalan.

### Model target yang direkomendasikan (belum diimplementasikan)

- schools/{schoolId}: profil sekolah/tenant dan status aktif.
- schools/{schoolId}/members/{uid}: status keanggotaan, role, tanggal bergabung, dan siapa yang mengundang.
- schools/{schoolId}/classes/{classId}: kelas dan metadata kelas.
- schools/{schoolId}/classes/{classId}/teachers/{uid}: guru yang ditugaskan ke kelas.
- schools/{schoolId}/classes/{classId}/students/{studentUid}: tautan akun siswa ke data roster (dengan studentKey/NIS internal yang tidak dijadikan bukti autentikasi).
- schools/{schoolId}/classes/{classId}/assignments/{assignmentId}: tugas yang diterbitkan.
- schools/{schoolId}/classes/{classId}/submissions/{submissionId}: submission milik siswa, dengan ownerUid yang diverifikasi server.
- schools/{schoolId}/classes/{classId}/gradeRecords/{studentUid}: nilai yang hanya dapat dibaca sesuai role dan relasi kelas.

Koleksi tersebut adalah rancangan konseptual; implementasi akhir harus mempertimbangkan query Firestore, biaya baca/tulis, ukuran dokumen, retensi, audit, dan kebutuhan ekspor. Dokumen besar dan file tetap berada di penyimpanan file, bukan ditanam ke satu dokumen Firestore.

### Matriks otorisasi minimum yang harus ditegakkan server

| Aksi | Super Admin | Admin Sekolah | Guru | Siswa |
|---|---|---|---|---|
| Kelola tenant/sekolah | Ya | Tidak | Tidak | Tidak |
| Kelola anggota sekolah | sesuai cakupan sistem | Ya | Tidak | Tidak |
| Buat/kelola kelas | sesuai cakupan sistem | Ya | sesuai penugasan | Tidak |
| Terbitkan tugas | Tidak otomatis | sesuai kebijakan | kelas yang ditugaskan | Tidak |
| Unggah submission | Tidak otomatis | Tidak | Tidak | hanya akun siswa sendiri |
| Baca nilai satu kelas | sesuai cakupan sistem | sesuai sekolah | kelas yang ditugaskan | hanya nilai sendiri |
| Ubah/publikasi nilai | sesuai kebijakan | sesuai kebijakan | kelas yang ditugaskan | Tidak |
| Ekspor data kelas | sesuai cakupan sistem | sekolahnya | kelas yang ditugaskan | Tidak, kecuali ringkasan pribadi |

Kebijakan Super Admin dan Admin Sekolah harus diputuskan secara eksplisit. Jangan memberi hak global hanya karena label role dikirim dari browser.

### Strategi migrasi tanpa kehilangan workspace lama

1. Pertahankan semua /workspaces/{uid} lama sebagai sumber data lama dan backup yang tidak diubah.
2. Tambahkan tabel/collection identity dan membership secara additive terlebih dahulu; jangan memindahkan dokumen kelas lama.
3. Buat school tenant MAN 6 Jakarta hanya melalui proses admin yang terverifikasi, bukan otomatis berdasarkan email domain.
4. Buat pemetaan eksplisit antara UID akun guru/siswa dan data kelas lama; verifikasi identitas siswa melalui proses admin/roster, bukan nama saja.
5. Buat adapter server yang membaca data lama tetapi hanya menyajikan data ke anggota kelas yang sah.
6. Jalankan uji baca/tulis role dengan akun uji berbeda; pastikan guru yang tidak ditugaskan dan siswa lain mendapat 403/404 tanpa membocorkan keberadaan data.
7. Setelah pilot, lakukan migrasi data secara batch dengan checksum, dry-run, log, backup, dan rollback. Jangan menghapus workspace lama sampai verifikasi data dan persetujuan pemilik.
8. Perbarui UI portal per role setelah API server siap; jangan mengandalkan route tersembunyi atau tombol yang disembunyikan sebagai kontrol keamanan.

### Kesenjangan pengujian

Test tenant-isolation yang tersedia hanya menguji pemisahan dua UID personal untuk rubrik. Tambahkan test matrix:
- anonymous UID -> linked Google UID mempertahankan workspace yang sama;
- akun Google yang sudah terhubung -> sign-in di perangkat kedua memulihkan UID/workspace yang sama;
- dua akun Google berbeda -> tidak dapat membaca workspace masing-masing;
- satu sekolah, dua guru -> guru hanya melihat kelas yang ditugaskan;
- satu kelas, dua siswa -> masing-masing hanya melihat submission/nilai sendiri;
- siswa mencoba memanggil endpoint guru/admin -> ditolak;
- guru mencoba mengubah kelas yang tidak ditugaskan -> ditolak;
- admin sekolah mencoba mengakses sekolah lain -> ditolak;
- anggota dinonaktifkan/dikeluarkan -> akses segera ditolak oleh API;
- file Drive pribadi -> hanya bisa diambil jika akun OAuth yang terhubung memang memiliki akses.

### Status

- Personal workspace per UID: **TERLIHAT DI KODE**.
- Anonymous Auth + Google account linking: **TERLIHAT DI KODE**.
- School tenant / membership / class role model: **TIDAK TERLIHAT PADA FILE YANG DIPERIKSA**.
- Portal Admin/Guru/Siswa dalam React workspace ini: **TIDAK TERLIHAT PADA KOMPONEN YANG DIPERIKSA**.
- Cross-role authorization: **BELUM DIIMPLEMENTASIKAN/DIUJI DARI BUKTI YANG TERSEDIA**.
- Migration plan additive tanpa menghapus workspace lama: **DIREKOMENDASIKAN**.
- Perubahan runtime/database: **TIDAK ADA**.


## 12. Audit rinci Code.gs legacy dan pemetaan fitur HTML

Tanggal: 25 Desember 2026. Sumber yang diperiksa: file Library `SISKOR_SKI_Code_GS_LENGKAP_REVISI(1).gs` (781 baris), serta `index.html` dan `admin.html` pada branch audit. Ini pembacaan kode statis; belum menjalankan deployment GAS atau pengujian akun nyata.

### A. Struktur penyimpanan dan autentikasi GAS lama

**Temuan langsung dari kode:**

1. `doGet(e)` dan `doPost(e)` sama-sama langsung menuju `handleRequest_(e)`. Dispatcher menjalankan `ensureDatabase_()` lalu memilih aksi dari `params.action`. Tidak terlihat middleware autentikasi/otorisasi sebelum dispatcher menjalankan handler.
2. `getSpreadsheet_()` mengambil satu ID spreadsheet dari Script Properties (`SISKOR_SPREADSHEET_ID`) dan membuat satu spreadsheet bernama `SISKOR_SKI_DATABASE` bila belum tersedia. Sheet Users, Classes, Assignments, Submissions, Settings, AiQueue, dan ExamPackageMeta berada pada database bersama ini; tidak ada pemisahan berdasarkan UID/tenant.
3. `ensureDatabase_()` membuat akun admin default `admin / admin123` jika tidak menemukan admin. Ini kredensial bawaan berisiko dan tidak boleh dibawa ke produksi.
4. Kolom Users menyimpan `password` dan `handleLogin_` membandingkannya langsung dengan input. `handleChangeCredentials_` juga membaca dan menulis password mentah. Belum ada hashing, salt, session token, expiry, revocation, atau rate limit login pada file yang diperiksa.
5. `handleLogin_` hanya mengembalikan objek user setelah pencocokan username/password. Tidak terlihat penerbitan token sesi yang kemudian diwajibkan pada request berikutnya. Karena itu login UI bukan bukti autentikasi request backend.
6. `handleGetSettings_` mengembalikan `geminiKeys` berisi nilai kunci hasil parsing Settings kepada pemanggil. Ini kebocoran secret ke klien bila endpoint dapat dipanggil publik.
7. Tidak ditemukan kolom tenantId, ownerUid, Firebase UID, membership, atau relasi role-ke-kelas pada skema sheet.

### B. Temuan otorisasi per aksi

| Handler / aksi | Bukti perilaku saat ini | Risiko / syarat sebelum dipakai |
|---|---|---|
| `get_settings`, `save_settings` | Membaca dan mengubah pengaturan global, termasuk daftar kunci Gemini. | Harus admin terverifikasi; rahasia tidak boleh dikembalikan ke browser. |
| `get_admin_data` | Mengembalikan seluruh pengguna, kelas, dan ringkasan antrean. | Harus dibatasi admin tenant; saat ini tidak ada pemeriksaan role/tenant. |
| `create_class`, `upsert_user`, `bulk_import_students`, `delete_user` | Menambah/mengimpor/menghapus data langsung pada sheet bersama. | Tidak ada pemeriksaan admin server-side; impor perlu validasi duplikasi dan sekolah/kelas. |
| `get_teacher_data` | Mengembalikan semua kelas, semua siswa, semua tugas, semua submission, dan antrean dari spreadsheet bersama. | Guru tidak dibatasi pada kelas/tugas yang ditugaskan. |
| `create_assignment`, `create_gform_quiz` | Menerima `teacherUsername` dari payload; menyimpan tugas/Form pada database bersama. | Username dari browser bukan identitas; perlu principal dan class membership server-side. |
| `get_student_data` | Memfilter submission berdasarkan `username` dan kelas yang dikirim pemanggil; tugas dipilih dari kelas payload. | Siswa dapat mencoba mengganti username/kelas karena identitas tidak diverifikasi dari sesi server. |
| `submit_assignment` | Menerima studentUsername, studentName, className, assignmentId, teks, dan berkas dari payload; menyimpan file ke satu folder Drive bersama. | Perlu verifikasi akun siswa, assignment aktif, kelas, kepemilikan, batas waktu, dan batas ukuran; jangan percaya identitas dari payload. |
| `publish_grade` / `update_submission_grade` | Mencari submission hanya berdasarkan ID, lalu mengubah nilai/feedback/status. | Tidak memeriksa apakah pemanggil guru pemilik tugas atau anggota kelas. |
| `process_ai_queue`, `cleanup_graded_files` | Memproses antrean dan menghapus file dari sumber global; trigger terjadwal juga memanggil fungsi global. | Perlu scope tenant, lock, audit, idempotensi, dan perlindungan agar trigger tidak menyentuh data sekolah lain. |
| `list_exam_packages` | Filter guru opsional menggunakan `teacherUsername` dari payload. | Filter bukan kontrol akses; jika parameter kosong, daftar dapat mencakup seluruh paket. |
| `archive_exam_package`, `clone_exam_package`, `set_exam_package_status` | Mengubah metadata paket berdasarkan assignment ID; `updatedBy`/teacherUsername berasal dari payload. | Tidak ada pemeriksaan ownership guru terhadap paket sumber/tujuan. |

### C. Pemetaan aksi yang benar-benar dipanggil UI lama

**`index.html` — UI Guru/Siswa:**
- `login`, `change_credentials`
- `get_teacher_data`, `get_student_data`
- `create_assignment`, `submit_assignment`, `update_submission_grade`
- `parse_two_documents`, `extract_rubric_document`, `create_gform_quiz`
- `process_ai_queue`, `cleanup_graded_files`
- `list_exam_packages`, `set_exam_package_status`, `archive_exam_package`, `clone_exam_package`
- Ada pemanggilan `save_settings` pada halaman ini; cakupan UI/pengguna yang dapat mengaksesnya perlu dikontrol oleh backend, bukan hanya visibilitas tombol.

**`admin.html` — UI Admin:**
- `login`, `get_admin_data`, `save_settings`, `ping`
- `cleanup_graded_files`, `process_ai_queue`
- `create_class`, `bulk_import_students`, `upsert_user`, `delete_user`

Catatan: daftar di atas berasal dari pencarian literal pemanggilan aksi pada kedua file HTML. Itu menginventarisasi aksi yang dipanggil, bukan membuktikan alur UI berhasil dijalankan atau aman.

### D. Fitur legacy yang perlu dipertahankan sebagai kontrak fungsional

| Area | Fitur yang wajib ada pada target akhir | Bukti kode legacy |
|---|---|---|
| Akun dan peran | Login Admin/Guru/Siswa, ubah kredensial, profil, role, kelas siswa, mata pelajaran guru | Users sheet, `handleLogin_`, `handleChangeCredentials_`, `sanitizeUser_` |
| Admin sekolah | Dashboard data, buat kelas, tambah/edit akun, impor massal siswa, hapus akun | Admin handlers dan admin.html |
| Pengaturan AI | Daftar kunci Gemini, kunci aktif/rotasi, model, masa retensi file | Settings sheet, `handleGetSettings_`, `handleSaveSettings_` |
| Dashboard guru | Daftar kelas/siswa/tugas/submission, antrean penilaian | `handleGetTeacherData_` |
| Penugasan | Tugas Resume/Link/Upload, instruksi, tanggal mulai/tenggat, batas karakter, rubrik, nilai maksimum | `handleCreateAssignment_` |
| Pembuatan ujian | Ekstraksi dua dokumen soal+kunci, ekstraksi rubrik, Google Form kuis PG/Essay, poin dan URL Form | `handleParseTwoDocuments_`, `handleExtractRubricDocument_`, `handleCreateGFormQuiz_` |
| Siswa | Daftar tugas aktif, riwayat submission, jawaban teks/tautan/file | `handleGetStudentData_`, `handleSubmitAssignment_` |
| Penilaian | Penilaian AI, antrean, koreksi/publikasi nilai dan feedback | `handleSubmitAssignment_`, `handleProcessAiQueue_`, `handlePublishGrade_` |
| Paket ujian | List, archive, clone per tahun ajaran, status DRAFT/ACTIVE/INACTIVE/CLOSED | `sksListExamPackages_` dan handler terkait |
| Retensi | Pembersihan file setelah beberapa hari dari penilaian; trigger harian | `handleCleanupGradedFiles_`, `dailyCleanupTrigger` |
| Otomasi | Trigger pemrosesan antrean AI | `processAiQueueTrigger` |

### E. Keputusan keamanan dan migrasi

- **GAS legacy saat ini tidak layak dipublikasikan sebagai backend multi-pengguna.** Kesimpulan ini berdasarkan kode: tidak ada autentikasi per request, penyimpanan satu database bersama, password plaintext, admin default, dan handler yang mempercayai identitas/role dari payload.
- Jangan sekadar menambahkan pemeriksaan username di browser atau menyembunyikan tombol. Pemeriksaan harus dilakukan pada server sebelum setiap baca/tulis.
- Jangan mempertahankan skema password plaintext atau akun default. Jika akun lama perlu dipertahankan, lakukan proses migrasi kredensial yang aman dan wajib reset password; jangan menyalin password mentah ke sistem baru.
- Gemini API key harus disimpan hanya di server/Script Properties atau secret store yang sesuai; respons publik hanya boleh memuat status konfigurasi dan jumlah kunci, bukan nilai kunci.
- Data sheet lama perlu diperlakukan sebagai sumber legacy tunggal yang sensitif. Sebelum migrasi, backup dan inventarisasi; jangan memindahkan/menghapus baris atau mengubah sheet produksi dalam tahap audit.
- Fitur Google Form, paket ujian, akun, kelas, dashboard Guru/Siswa/Admin, submission, antrean, retensi, dan pengaturan AI harus menjadi item eksplisit dalam regression suite. Jangan menganggap fitur ini tergantikan hanya karena React memiliki fitur penilaian infografis.
- Untuk target sekolah multi-akun, wajib ada tenant sekolah, membership UID-role, class membership, dan ownership submission. Identitas guru/siswa harus ditentukan dari principal server, bukan field `teacherUsername` atau `studentUsername` yang dikirim browser.

### Status audit Code.gs

- File Code.gs legacy berhasil ditemukan dan dibaca: **YA**.
- Seluruh 781 baris diperiksa secara statis: **YA**.
- Aksi UI pada index.html/admin.html dipetakan: **YA, berdasarkan pemanggilan literal**.
- Autentikasi per-request pada GAS legacy: **TIDAK TERLIHAT**.
- Pemisahan data per pengguna/sekolah pada GAS legacy: **TIDAK ADA PADA SKEMA YANG DIPERIKSA**.
- Uji runtime GAS / dua akun: **BELUM DILAKUKAN**.
- Perubahan Code.gs, spreadsheet, aplikasi, atau deployment: **TIDAK ADA**.
- Tahap 3: **TETAP DIBLOKIR** sampai identitas, tenant, role, dan ownership dirancang serta diuji.



## 13. Audit lanjutan seluruh route API dan batas isolasi saat ini

Pemeriksaan statis tambahan: `server.ts` (1461 baris), `server/authMiddleware.ts`, `server/workspaceStore.ts`, `server/rubricStore.ts`, `server/questionBankStore.ts`, `server/jobQueueManager.ts`, dan `server/googleIntegrationStore.ts`.

### A. Inventaris route API yang ditemukan

- Identitas/integrasi: `/api/health`, Google OAuth callback, connect, status, disconnect.
- Workspace: bootstrap, detail siswa, hapus kelas, hapus laporan.
- Antrean: daftar, buat pekerjaan, batalkan, hapus riwayat selesai.
- Rubrik: list, detail, create, update, delete.
- Bank soal: list, detail, create, update, delete, import.
- Data penilaian: upload/replace roster, replace tugas, grade assignments, upload/replace ASAS, recalculate, AI command, assign unmatched submission.
- Ekspor: file tunggal, DOCX, ZIP seluruh/kelas.
- Static SPA fallback.

Semua route API setelah Google OAuth callback berada di bawah `app.use('/api', requireAuth)`. Callback OAuth memang publik karena dipanggil Google; state acak sekali pakai dan masa berlaku 10 menit mengikat callback ke UID yang memulai koneksi.

### B. Hal yang sudah benar untuk isolasi workspace pribadi

1. `requireAuth` mewajibkan Bearer Firebase ID token dan memverifikasi token melalui Firebase Admin.
2. UID berasal dari token terverifikasi, bukan field UID yang dikirim klien; body/query `uid` dan `actorUid` dihapus.
3. Store utama menggunakan jalur `workspaces/{uid}/...`; rubrik, bank soal, antrean, kelas, submission, laporan, dan integrasi Google diberi UID pada operasi store.
4. File Drive diambil menggunakan OAuth token yang disimpan di `workspaces/{uid}/integrations/google`, bukan satu token Drive global.
5. Firestore rules default-deny; jalur baca/tulis aplikasi dimaksudkan melalui backend Admin SDK.

Ini mendukung isolasi antar-UID untuk workspace pribadi yang diperiksa. Ini **belum** membuktikan isolasi sekolah, karena saat ini belum ada pemeriksaan membership sekolah/role/kelas.

### C. Temuan dan batasan yang perlu ditutup

| Temuan | Dampak | Tindakan sebelum portal multi-peran |
|---|---|---|
| `verifyIdToken(token, false)` | Pemeriksaan pencabutan token tidak diminta pada setiap verifikasi. | Tentukan kebijakan revocation untuk akun dinonaktifkan/keluar; uji waktu pencabutan dan biaya pemeriksaan. |
| Tidak ada School/Tenant/Membership/Role pada principal request | Setiap UID hanya menjadi pemilik workspace pribadi; tidak bisa memodelkan Guru mengakses kelas yang ditugaskan atau siswa membaca tugas kelasnya. | Tambah principal sekolah dan otorisasi membership server-side, bukan sekadar mengubah path database. |
| `/api/health` berada sebelum middleware autentikasi | Endpoint publik mengungkap status konfigurasi Gemini dan jumlah kunci serta statistik rotasi. Nilai kunci tidak terlihat dikirim di endpoint ini, tetapi informasi operasional tetap terekspos. | Tinjau ulang field publik; pisahkan health publik minimal dari diagnostik admin terautentikasi. |
| CORS mengizinkan origin `*` | Semua origin browser dapat mencoba memanggil API; Bearer token tetap diperlukan, sehingga ini bukan bukti bypass autentikasi. | Setelah domain produksi ditetapkan, gunakan allowlist origin dan tetap pertahankan preflight yang diperlukan. |
| Rate limit disimpan dalam Map memori proses | Counter hilang saat proses restart dan tidak dibagi antar-instance. Header `x-forwarded-for` dipakai sebagai IP pertama. | Jika multi-instance/produksi, gunakan limiter terdistribusi dan konfigurasi proxy tepercaya; jangan mengandalkan limiter ini sebagai satu-satunya proteksi. |
| Recalculate menerima `updatedAsasScore`, patch timestamp, dan alasan dari klien | UID membatasi perubahan ke workspace pemanggil, tetapi server belum mempunyai peran guru/otorisasi sekolah untuk membuktikan siapa yang boleh mengoreksi nilai. | Saat membership sekolah ditambahkan, validasi role + kelas + catatan audit pada server. |
| Upload jobs menerima roster/template JSON dari request | Dalam model sekarang, data tetap masuk ke workspace UID sendiri; tetapi payload klien bukan roster sekolah yang telah disahkan. | Untuk portal sekolah, roster harus berasal dari data kelas terotorisasi atau proses impor admin; jangan percaya payload siswa menentukan identitas/kelas. |
| Penguncian antrean dan kelas memakai Map lokal | Aman sebagai koordinasi dalam satu proses, tidak menjadi lock terdistribusi antar-instance. | Gunakan transaksi/lease Firestore atau mekanisme terdistribusi jika server berjalan lebih dari satu instance. |

### D. Catatan khusus recalculation dan kepemilikan

Fungsi `recalculateStudentWithAudit` membaca kelas dan siswa dari path workspace UID yang terverifikasi. Patch timestamp hanya diterapkan ke submission yang sudah ada pada siswa tersebut; fungsi tidak menerima nilai infografis baru dari payload patch. Nilai ASAS yang diberikan ke fungsi memang berasal dari request, lalu dipakai menghitung ulang nilai rapor. Untuk aplikasi pribadi saat ini, pembatas UID mencegah UID lain mengubah workspace tersebut. Namun ketika data kelas menjadi milik sekolah dan dibagikan ke beberapa guru, pemeriksaan UID saja tidak cukup: harus ada otorisasi guru pada kelas itu, validasi rentang/nilai ASAS, dan jejak audit yang mencatat identitas anggota sekolah.

### E. Status cakupan audit route

- Route API terdaftar dari deklarasi route pada `server.ts`: **YA**.
- Middleware Firebase wajib pada API selain health dan callback OAuth: **YA, berdasarkan urutan middleware**.
- Workspace pribadi per UID: **didukung pola kode pada store yang diperiksa**.
- Portal sekolah multi-role: **belum tersedia / belum terbukti**.
- Pengujian runtime dua UID: **belum dijalankan**.
- Uji role guru/siswa/admin dan pembatasan kelas: **belum dapat dijalankan karena model membership belum ada**.
- Tidak ada perubahan kode runtime, database, secret, atau deployment dalam audit lanjutan ini.

**Kesimpulan:** fondasi autentikasi workspace pribadi sudah ada, tetapi jangan menyebut aplikasi sudah siap untuk akun Admin/Guru/Siswa satu sekolah. Tahap 3 tetap ditahan sampai model tenant dan membership diterapkan secara additive, lalu uji negatif lintas akun dan lintas peran lulus.


---

## 15. Rancangan identitas sekolah, keanggotaan, dan matriks hak akses (tahap desain)

**Status: rancangan terdokumentasi; belum diterapkan ke runtime/database.** Rancangan ini sengaja additive. Workspace pribadi lama tetap ada dan tidak dihapus atau otomatis digabung.

### 15.1 Prinsip identitas

1. **Firebase UID adalah identitas autentikasi utama.** Server hanya mengambil UID dari Firebase ID token yang telah diverifikasi; tidak menerima UID, email, role, atau actor dari payload browser sebagai bukti identitas.
2. **Sekolah adalah tenant data.** Data yang dibagikan oleh Guru, Siswa, dan Admin berada di bawah satu `schoolId`, bukan di workspace pribadi salah satu guru.
3. **Keanggotaan menghubungkan akun dengan sekolah.** Satu UID boleh menjadi anggota lebih dari satu sekolah. Setiap permintaan harus memilih konteks sekolah yang kemudian diverifikasi server terhadap keanggotaan aktif.
4. **Role melekat pada membership, bukan global pada browser.** Akun yang menjadi Guru di sekolah A tidak otomatis menjadi Guru/Admin di sekolah B.
5. **Kelas adalah batas tambahan.** Guru hanya mengakses kelas yang ditugaskan kepadanya; Siswa hanya mengakses data miliknya dan kelas tempat ia terdaftar.
6. **Tidak ada pencocokan migrasi hanya berdasarkan nama.** Nama siswa/guru tidak unik dan tidak boleh menjadi bukti penggabungan akun.
7. **Workspace pribadi lama tetap terpisah.** Pengguna yang belum masuk sekolah tetap dapat mempertahankan workspace pribadi sesuai perilaku aplikasi sekarang.

### 15.2 Entitas data yang direkomendasikan

| Entitas | Kunci / lokasi konseptual | Field minimum | Tujuan |
|---|---|---|---|
| School | `schools/{schoolId}` | `name`, `status`, `createdAt`, `createdBy` | Identitas tenant sekolah |
| Membership | `schools/{schoolId}/members/{uid}` | `uid`, `role`, `status`, `joinedAt`, `invitedBy` | Peran dan status akun dalam sekolah |
| UserProfile | `users/{uid}` | `displayName`, `email` (bila tersedia), `createdAt` | Profil umum non-otoritatif |
| Class | `schools/{schoolId}/classes/{classId}` | `name`, `academicYear`, `status` | Kelas di bawah tenant |
| ClassTeacher | subkoleksi/relasi kelas | `teacherUid`, `assignedBy`, `status` | Penugasan guru ke kelas |
| ClassStudent | subkoleksi/relasi kelas | `studentUid`, `studentNumber` (opsional), `status` | Pendaftaran siswa ke kelas |
| Assignment | di bawah school/class | `classId`, `teacherUid`, `status`, metadata tugas | Tugas sekolah yang dimiliki kelas/guru |
| Submission | di bawah assignment/siswa | `studentUid`, `submittedAt`, bukti dan status | Bukti pengumpulan milik siswa |
| GradeRecord | di bawah submission/siswa | `score`, `feedback`, `gradedBy`, `auditTrail` | Nilai dan riwayat koreksi |

Catatan: struktur di atas adalah target logis. Penentuan path Firestore final harus diselaraskan dengan store saat implementasi agar tidak memindahkan atau menggandakan data tanpa kebutuhan. `UserProfile` bukan sumber hak akses; role/status selalu dibaca dari membership aktif.

### 15.3 Role dan batas kewenangan

| Aksi | Super Admin platform | Admin Sekolah | Guru | Siswa |
|---|---:|---:|---:|---:|
| Membuat/menonaktifkan tenant sekolah | Ya | Tidak | Tidak | Tidak |
| Mengelola anggota sekolah | lintas sekolah sesuai mandat platform | Ya, hanya sekolah sendiri | Tidak | Tidak |
| Membuat/mengelola kelas | sesuai mandat platform | Ya | Tidak, kecuali diberi kewenangan khusus | Tidak |
| Menetapkan guru/siswa ke kelas | sesuai mandat platform | Ya | Tidak | Tidak |
| Melihat daftar siswa | hanya melalui akses platform yang tercatat | semua kelas sekolahnya | hanya kelas yang ditugaskan | data diri sendiri |
| Membuat tugas | tidak untuk operasional kelas sehari-hari | dapat bila diberi kebijakan sekolah | kelas yang ditugaskan | Tidak |
| Melihat submission | sesuai akses platform yang tercatat | seluruh sekolahnya | kelas/tugas yang ditugaskan | milik sendiri |
| Mengubah/menerbitkan nilai | tidak untuk operasional kelas sehari-hari | sesuai kebijakan sekolah dan audit | submission di kelas/tugas yang ditugaskan | Tidak |
| Melihat nilai/umpan balik | sesuai akses platform yang tercatat | sekolahnya | kelas/tugas yang ditugaskan | milik sendiri |
| Mengubah pengaturan global/API key | terbatas pada konfigurasi platform | pengaturan sekolah yang diizinkan; tidak dapat membaca secret server | Tidak | Tidak |
| Mengakses tenant lain | hanya melalui mandat platform yang eksplisit dan tercatat | Tidak | Tidak | Tidak |

**Pembatasan penting Super Admin:** role ini harus menjadi role platform yang ditetapkan secara eksplisit dan tidak boleh diberikan melalui form pendaftaran sekolah. Akses lintas sekolah harus memiliki alasan, audit log, dan prinsip least privilege. Jika kebutuhan operasional tidak memerlukan akses isi data sekolah, Super Admin cukup mengelola status tenant dan dukungan teknis tanpa membaca nilai/submission.

### 15.4 Status membership

- `invited`: undangan dibuat, belum boleh mengakses data sekolah.
- `active`: boleh mengakses sesuai role dan penugasan kelas.
- `suspended`: akses ditolak segera; data tetap dipertahankan.
- `removed`: keanggotaan dicabut; riwayat dan audit tidak dihapus.

Perubahan role, status, kelas, atau keanggotaan harus dicatat dengan actor UID, waktu, nilai sebelum/sesudah, dan alasan. Penonaktifan membership harus memblokir akses pada permintaan berikutnya, bukan menunggu token Firebase kedaluwarsa.

### 15.5 Aturan otorisasi server wajib

Setiap endpoint sekolah harus menjalankan pemeriksaan berurutan:
1. Verifikasi Firebase ID token dan ambil UID dari token.
2. Validasi `schoolId` yang diminta terhadap membership UID tersebut.
3. Pastikan membership berstatus `active`.
4. Periksa role yang diizinkan untuk aksi.
5. Untuk operasi kelas, periksa relasi guru/siswa dengan `classId` dari database server.
6. Untuk submission/nilai, pastikan objek benar-benar berada di sekolah, kelas, tugas, dan siswa yang berhak.
7. Abaikan atau tolak `uid`, `actorUid`, `role`, `teacherUsername`, `studentUsername`, dan identitas sejenis yang dikirim browser sebagai dasar otorisasi.
8. Catat aksi sensitif pada audit log.

Pemeriksaan tidak boleh hanya dilakukan di UI. Menyembunyikan tombol bukan kontrol keamanan.

### 15.6 Migrasi additive dan dapat dibatalkan

1. Bekukan baseline dan backup data lama; jangan menghapus/mengubah koleksi `/workspaces/{uid}`.
2. Buat tenant dan membership baru secara terpisah; belum mengalihkan traffic.
3. Admin memetakan akun lama ke sekolah dan role melalui proses verifikasi. Impor roster harus menghasilkan calon pemetaan, bukan otomatis mengklaim akun berdasarkan nama.
4. Hubungkan kelas dan data lama melalui mapping ID eksplisit. Simpan `legacyWorkspaceUid` dan `legacyRecordId` sebagai jejak asal bila relevan.
5. Jalankan dry-run: hitung jumlah record, relasi yatim, duplikasi, dan konflik; hasil harus dapat diperiksa sebelum penulisan.
6. Migrasi secara batch idempotent dengan log, checksum/count, dan checkpoint. Jangan menimpa record tujuan yang sudah berubah tanpa deteksi konflik.
7. Uji baca dari adapter baru tanpa mematikan sumber lama. Bandingkan hasil lama dan baru.
8. Alihkan per fitur setelah seluruh uji otorisasi dan regresi lulus. Pertahankan rollback ke pembacaan lama sampai persetujuan eksplisit.
9. Hapus/arsipkan data lama hanya melalui keputusan terpisah setelah masa validasi; bukan bagian dari migrasi awal.

### 15.7 Matriks uji keamanan minimum sebelum tahap 3

| Pengujian | Hasil yang wajib |
|---|---|
| UID A meminta data sekolah tanpa membership | 403/ditolak |
| Membership invited/suspended/removed meminta data | ditolak |
| Guru A meminta kelas yang tidak ditugaskan | 403/ditolak |
| Guru A mengubah nilai tugas Guru B | 403/ditolak |
| Siswa A membaca submission/nilai Siswa B | 403/ditolak |
| Siswa mengirim studentUid/classId palsu | server menolak atau mengabaikan identitas palsu |
| Admin Sekolah A meminta tenant B | 403/ditolak |
| Role dikirim/diubah dari browser tanpa perubahan membership server | tidak berpengaruh |
| Membership dicabut ketika sesi masih aktif | permintaan berikutnya ditolak |
| Dua akun Google berbeda | tidak ada kebocoran lintas UID/tenant |
| Akun anonim ditautkan ke Google | workspace UID lama tetap sama |
| Akun Google yang sudah terkait UID lain | tidak ada penggabungan otomatis |
| File Drive milik pengguna lain tanpa izin Drive | akses gagal sesuai izin Google Drive |
| Recalculate dengan ASAS di luar rentang/kepemilikan kelas salah | ditolak dan tidak mengubah nilai |

Uji harus mencakup endpoint langsung, bukan hanya navigasi UI. Bukti lulus berupa status HTTP, UID/tenant/role penguji yang disamarkan, dan pemeriksaan bahwa data tidak berubah pada kasus penolakan. Token asli tidak boleh dimasukkan ke laporan atau chat.

### 15.8 Keputusan rancangan yang masih perlu persetujuan sebelum implementasi

Rancangan aman yang dipakai sebagai default sementara:
- Satu akun dapat menjadi anggota beberapa sekolah.
- Admin Sekolah hanya berwenang di tenantnya.
- Guru dapat ditugaskan ke beberapa kelas dalam sekolah yang sama.
- Siswa terdaftar pada kelas aktif dan hanya melihat data sendiri.
- Super Admin adalah role platform terpisah; bukan role default pemilik akun sekolah.
- Pengguna workspace pribadi tidak otomatis menjadi anggota sekolah.
- Tidak ada merge otomatis antar-workspace atau antar-akun Google.

Butir yang belum ditetapkan: siapa pemegang Super Admin platform, apakah Admin Sekolah boleh mengoreksi nilai guru, dan apakah siswa boleh berpindah kelas dengan riwayat kelas lama tetap terbaca. Ketiganya harus diputuskan sebelum kebijakan final diterapkan; rancangan sementara mengambil pendekatan paling terbatas.

### 15.9 Gerbang kelulusan tahap desain

- [x] Model tenant, membership, role, class assignment, dan status dirumuskan.
- [x] Batas data personal vs data sekolah dibedakan.
- [x] Matriks hak akses dan uji negatif ditulis.
- [x] Rencana migrasi additive/rollback ditulis.
- [ ] Kebijakan tiga butir pada §15.8 disetujui.
- [ ] Implementasi additive di branch terpisah.
- [ ] Uji runtime dua akun dan semua role lulus.
- [ ] Uji regresi seluruh fitur legacy dan fitur React lulus.

**Keputusan:** tahap 3 tetap **BELUM BOLEH DIMULAI**. Langkah berikutnya setelah rancangan disetujui adalah membuat spesifikasi teknis per endpoint/store dan test plan yang dapat dieksekusi; belum mengubah runtime, database, deployment, atau branch utama.


---

## 16. Peta endpoint React menuju pemeriksaan tenant/role

**Sumber pemeriksaan:** deklarasi route pada `server.ts` di branch audit. Ini adalah rancangan kontrol akses untuk tahap implementasi, bukan klaim bahwa role sekolah sudah aktif. Seluruh endpoint API yang berada setelah middleware `requireAuth` saat ini dibatasi pada Firebase UID/workspace pribadi; aturan di bawah menambahkan pemeriksaan sekolah dan kelas ketika mode tenant diaktifkan.

### 16.1 Endpoint umum dan integrasi

| Endpoint saat ini | Kebutuhan tenant/role saat menjadi portal sekolah |
|---|---|
| `GET /api/health` | Tetap hanya status minimal publik. Diagnostik Gemini, statistik rotasi, dan detail operasional hanya untuk operator berwenang. |
| `GET /api/integrations/google/callback` | Callback OAuth tetap terikat state sekali pakai dan UID pemulai. Tidak boleh menerima `schoolId` sebagai pengganti identitas pemilik OAuth. |
| `GET /api/integrations/google/connect` | Firebase UID terverifikasi; koneksi Drive melekat pada akun pengguna, bukan token bersama sekolah. |
| `GET /api/integrations/google/status` | Hanya status integrasi milik UID pemanggil. |
| `DELETE /api/integrations/google` | Hanya boleh mencabut integrasi milik UID pemanggil. |
| `GET /api/workspace/bootstrap` | Personal workspace tetap hanya milik UID. Untuk portal sekolah, endpoint bootstrap tenant terpisah harus memverifikasi membership aktif dan hanya mengirim data sesuai role. |
| `GET /api/workspace/assessments/:className/students/:studentKey` | Admin: sekolahnya; Guru: kelas yang ditugaskan; Siswa: hanya identitas dirinya. Jangan memakai `className` atau `studentKey` dari URL sebagai bukti hak akses. |
| `DELETE /api/workspace/classes/:classId` | Admin Sekolah dengan tenant match. Guru/Siswa ditolak kecuali kebijakan khusus yang eksplisit. |
| `DELETE /api/workspace/reports/:reportId` | Admin Sekolah atau pemilik laporan yang berwenang; pastikan reportId benar-benar berada di tenant dan kelas yang dimaksud. |

### 16.2 Endpoint pekerjaan, rubrik, dan bank soal

| Endpoint saat ini | Pemeriksaan yang wajib ditambahkan |
|---|---|
| `GET /api/jobs` | Daftar hanya job tenant dan kelas yang dapat dilihat role pemanggil. |
| `POST /api/jobs/assignments` | Guru hanya untuk kelas yang ditugaskan; Admin sesuai kebijakan sekolah. Validasi file, tenant, classId, dan assignment target di server. |
| `POST /api/jobs/:jobId/cancel` | Pemilik job atau Admin berwenang dalam tenant; jangan cukup mengandalkan jobId. |
| `DELETE /api/jobs/completed` | Admin/pemilik sesuai cakupan tenant; operasi massal tidak boleh lintas sekolah. |
| `GET /api/rubrics`, `GET /api/rubrics/:rubricId` | Rubrik global/personal/sekolah harus dibedakan jelas; hanya tampilkan scope yang boleh dibaca. |
| `POST /api/rubrics`, `PUT /api/rubrics/:rubricId`, `DELETE /api/rubrics/:rubricId` | Guru boleh mengelola rubrik miliknya atau rubrik kelas yang ditugaskan; Admin sesuai kebijakan. Rubrik sekolah bersama perlu aturan owner dan audit perubahan. |
| `GET /api/question-bank`, `GET /api/question-bank/:questionId` | Filter berdasarkan scope personal/sekolah dan membership aktif. |
| `POST /api/question-bank`, `PUT /api/question-bank/:questionId`, `DELETE /api/question-bank/:questionId` | Pemilik atau pengelola bank soal dalam tenant; tidak boleh mengubah bank soal tenant lain. |
| `POST /api/question-bank/import` | Validasi role, ukuran/jenis file, tenant tujuan, serta hasil parsing sebelum disimpan. |

### 16.3 Endpoint roster, tugas, nilai, dan pengumpulan

| Endpoint saat ini | Pemeriksaan yang wajib ditambahkan |
|---|---|
| `POST /api/rosters/upload` | Admin Sekolah atau operator roster yang ditunjuk. Roster menjadi data calon siswa; bukan bukti bahwa pemilik akun sudah terverifikasi. |
| `POST /api/rosters/replace/:reportId` | Pastikan report berada di tenant pemanggil dan role boleh mengganti roster. Simpan versi lama dan audit. |
| `POST /api/assignments/report/:reportId/replace` | Guru hanya pada kelas/tugas yang ditugaskan; Admin sesuai kebijakan. Validasi kepemilikan report di server. |
| `POST /api/assignments/grade` | Guru hanya dapat menilai submission kelas/tugas yang ditugaskan. Nilai, identitas siswa, dan hubungan submission harus dibaca/divalidasi dari database, bukan dipercaya dari file atau payload. |
| `POST /api/asas/upload`, `POST /api/asas/replace/:reportId` | Guru hanya untuk kelas yang ditugaskan; Admin sesuai kebijakan. Nilai ASAS harus terikat ke siswa/kelas yang tervalidasi. |
| `POST /api/assessments/:className/students/:studentKey/submissions/:submissionId/replace` | Guru pemilik penugasan kelas atau Admin berwenang; siswa hanya boleh mengganti submission miliknya melalui endpoint siswa yang dibatasi khusus. |
| `DELETE /api/assessments/:className/students/:studentKey/submissions/:submissionId` | Penghapusan harus dibatasi ke Guru berwenang/Admin dan dicatat; siswa tidak boleh menghapus bukti setelah aturan deadline/retensi tanpa kebijakan eksplisit. |
| `POST /api/assessments/recalculate` | Guru hanya kelas yang ditugaskan; validasi nilai ASAS, siswa, kelas, timestamp patch, alasan, expectedVersion, dan idempotency di server. |
| `POST /api/assessments/unmatched/assign` | Hanya Guru kelas terkait/Admin; assignment harus mencocokkan bukti dan roster yang sah. Tidak boleh mengalihkan submission lintas tenant. |
| `POST /api/ai-command` | Guru hanya data kelas/tugas yang ditugaskan. Batasi command terhadap data tenant dan hindari prompt yang dapat membaca data tenant lain. |

### 16.4 Endpoint ekspor

| Endpoint saat ini | Pemeriksaan yang wajib ditambahkan |
|---|---|
| `POST /api/export/file` | Data sumber harus sudah disaring menurut role/tenant sebelum dibuat menjadi file. |
| `POST /api/export/docx` | Sama seperti ekspor file; validasi kelas dan siswa pada server. |
| `POST /api/export/all-zip` | Pemeriksaan paling ketat: filter tenant dan kelas harus diterapkan di server, bukan hanya parameter filter dari browser. Uji eksplisit bahwa ZIP kelas A tidak memuat data kelas B atau tenant lain. |

### 16.5 Kontrak request/response yang harus dipakai

- Browser boleh mengirim `schoolId`, `classId`, `assignmentId`, dan filter tampilan sebagai *selector*, tetapi server wajib memverifikasi setiap selector terhadap membership dan relasi objek.
- Browser tidak boleh menetapkan `uid`, `actorUid`, `role`, `teacherUid`, atau `studentUid` sebagai identitas yang dipercaya. Identitas actor selalu berasal dari token; identitas target berasal dari record server yang telah diotorisasi.
- Endpoint yang mengembalikan daftar wajib menerapkan filter tenant/kelas sebelum serialisasi response. Menyembunyikan record di frontend tidak cukup.
- Operasi tulis wajib memvalidasi versi/konflik, batas nilai, status objek, serta audit actor dan alasan bila relevan.
- Respons akses yang ditolak tidak boleh membocorkan apakah objek milik tenant lain itu ada. Gunakan pola 404 atau 403 yang konsisten sesuai kebijakan anti-enumerasi.
- Error dan log tidak boleh memuat Firebase ID token, refresh token Google, API key, isi dokumen siswa yang tidak diperlukan, atau URL privat lengkap.

### 16.6 Urutan implementasi yang aman setelah desain disetujui

1. Tambahkan skema School/Membership/ClassMembership sebagai lapisan baru; jangan ubah path workspace lama.
2. Tambahkan resolver principal server: `uid` dari token + `schoolId` yang tervalidasi + role/status dari database.
3. Tambahkan helper otorisasi terpusat (mis. requireActiveMembership, requireSchoolRole, requireClassAssignment, requireStudentSelf) dan unit test helper.
4. Terapkan endpoint baca terlebih dahulu, lalu endpoint tulis per kelompok fitur. Setiap kelompok harus lulus uji negatif sebelum kelompok berikutnya.
5. Tambahkan audit log dan uji ekspor/ZIP lintas kelas/tenant.
6. Jalankan test suite dua UID dan role dengan dua akun uji; token disimpan sebagai secret CI atau fixture lokal yang aman, tidak ditempel di laporan.
7. Aktifkan portal sekolah hanya untuk data uji/tenant uji. Workspace pribadi dan endpoint lama tetap tersedia selama masa transisi.
8. Jalankan regresi fitur SISKOR, termasuk upload roster, tugas, rubrik, bank soal, ASAS, penilaian, koreksi, audit nilai, AI queue, ekspor, dan Google Drive.
9. Baru setelah hasil terverifikasi dan ada persetujuan pengguna, rencanakan rollout produksi.

### 16.7 Batas pekerjaan dan gerbang

Peta endpoint ini tidak mengubah endpoint yang ada dan tidak mengaktifkan role sekolah. **Tidak ada perubahan runtime, Firestore, secret, atau deployment pada langkah ini.** Sebelum implementasi diperlukan keputusan kebijakan §15.8 dan spesifikasi test fixture. Tahap 3 tetap ditahan sampai uji runtime dan regresi benar-benar dijalankan serta lulus.


---

## 17. Latest tenant foundation checkpoint — 2026-12-25

The owner-approved initial tenant policies are recorded in the tenant implementation plan. The additive tenant authorization foundation and read-only Firestore adapter are present on the audit branch only.

**Latest confirmed CI:** workflow run [51786103484](https://github.com/mapelskiman6jkt-jpg/siskor-ski-main/actions/runs/51786103484) completed successfully for commit `751e302f098e8938f180b4e114f4860e652be594`: 11 authorization tests passed, 5 Firestore adapter tests passed, and TypeScript validation passed.

**Important boundary:** this is not a live multi-account or production security test. No tenant route is integrated, no school/membership records are provisioned, and no existing workspace/grade/export/GAS route has been migrated. The new helpers and adapter are currently standalone.

**Environment gate found during the next-step review:** `server/firebaseAdmin.ts` is hard-locked to Firebase project `siskor-ski`; a separate staging project cannot yet be selected. Before any route integration, add and test an isolated Firebase Emulator Suite path or a strictly allowlisted staging project path. Do not weaken the existing production project guard or point test fixtures at production.

The CI install also reports Firebase package engine warnings under Node 22 (some packages request Node >=24.12.0) and 4 dependency vulnerabilities (1 moderate, 3 high). These require a separate compatibility/security review; no force upgrade has been applied.

**Stage 3 status: BLOCKED.** Continue on the audit branch with isolated emulator/staging configuration, endpoint tests, and read-only route design. Do not merge, deploy, change Firestore rules, create production school data, or alter existing application features without the required release gates and explicit approval.

## Keputusan arsitektur yang dikunci — 25 Desember 2026

Atas arahan pemilik aplikasi, skenario target **tidak berubah**:

- **Frontend:** GitHub Pages (build React/Vite yang sudah ada).
- **Backend utama:** Google Apps Script Web App (GAS).
- **Penyimpanan:** Google Sheets/Drive untuk data dan berkas GAS, dengan pemisahan identitas dan otorisasi per pengguna/sekolah.
- **Netlify dan Render:** tidak digunakan sebagai backend target; tidak ada deployment ke layanan tersebut.
- **Firebase Auth:** tetap dipakai sebagai identitas login pada frontend selama proses integrasi; ID token wajib diverifikasi server-side oleh GAS sebelum suatu operasi diizinkan.
- **Firebase/Firestore:** tidak dihapus atau di-reset selama migrasi. Data dan modul yang masih digunakan tetap dipertahankan sampai kesetaraan GAS terbukti.

### Gerbang keamanan sebelum GAS boleh menerima operasi aplikasi

Code.gs legacy yang ditemukan belum boleh langsung dijadikan backend publik untuk frontend React karena:
1. Spreadsheet saat ini bersifat global dan belum memiliki pembatasan kepemilikan data per UID.
2. Password tersimpan sebagai teks biasa dan terdapat akun admin bawaan.
3. Aksi lama menerima username/role dari request dan beberapa handler tidak membuktikan kepemilikan objek di sisi server.
4. Endpoint pengaturan mengembalikan Gemini API keys ke klien.
5. Operasi kelas, siswa, tugas, submission, nilai, antrean, dan Drive belum seluruhnya terikat pada identitas Firebase yang diverifikasi.

Karena itu, migrasi GAS dilakukan **secara aditif dan bertahap**, bukan mengganti URL API atau menempel Code.gs lama begitu saja. Setiap aksi harus memperoleh principal dari token Firebase yang telah diverifikasi, lalu memeriksa role, membership, kepemilikan kelas/tugas/submission, dan ruang kerja pada sisi server. UID, role, username, classId, dan schoolId dari browser tidak boleh menjadi bukti otorisasi.

### Urutan implementasi yang dipilih

1. **GAS identity gateway:** kontrak request dari GitHub Pages, validasi token Firebase di sisi GAS, pemetaan UID ke akun/membership, penolakan token kosong/kedaluwarsa/salah proyek.
2. **Tenant data layer:** pemisahan data personal dan sekolah; migrasi skema dengan kolom/relasi pemilik tanpa menghapus data lama; audit perubahan.
3. **Port API bertahap:** workspace/bootstrap dan integrasi Google lebih dulu, lalu rubrik/bank soal, roster/upload, penilaian/ASAS, antrean, koreksi, dan ekspor.
4. **Adaptasi browser-GAS:** uji CORS, metode request, payload JSON, upload file, unduhan binary, polling antrean, dan pemulihan timeout dari GitHub Pages yang sebenarnya.
5. **Uji dua akun:** seluruh operasi baca/tulis/hapus dan file Drive diuji silang sebelum frontend diarahkan ke endpoint GAS baru.
6. **Cutover terkendali:** hanya setelah seluruh kontrak endpoint dan uji regresi lulus. Endpoint lama dan jalur rollback tidak dihapus sebelum cutover tervalidasi.

### Batas aman saat ini

- URL GAS yang sudah dipakai oleh frontend lama tidak diganti.
- src/lib/apiClient.ts belum diarahkan ke GAS karena kontrak Express saat ini memakai Bearer header, multipart upload, NDJSON streaming, dan binary download; semuanya memerlukan adapter GAS yang diuji.
- Tidak ada spreadsheet produksi yang dibuat ulang, dipindahkan, atau dihapus.
- Tidak ada kredensial/API key yang dipindahkan ke frontend.
- Fitur Google Form, paket ujian, portal guru/siswa, penilaian infografis, ASAS, rubrik, bank soal, ekspor, dan antrean tetap masuk daftar kesetaraan wajib.

**Status:** keputusan arsitektur dikunci; implementasi GAS v2 belum dipasang pada deployment aktif. Tahap berikutnya adalah membangun identity gateway dan tenant data layer di jalur GAS, kemudian menguji kontrak browser-GAS sebelum integrasi UI.


## Catatan implementasi lanjutan — 25 Desember 2026

### B1 — Gateway identitas GAS
- `gas/Identity.gs` menambahkan verifikasi token melalui Firebase Identity Toolkit `accounts:lookup`, kemudian mencocokkan klaim project, issuer, UID, waktu berlaku, dan batas pencabutan.
- Gateway ini belum dipasang pada router legacy. Tidak ada aksi legacy yang dianggap aman hanya karena gateway tersedia.
- Uji otomatis gateway berjalan di CI.

### B2 — Fondasi otorisasi tenant GAS (additive, belum aktif)
- `gas/Tenant.gs` menambahkan skema baru yang terpisah dari sheet legacy: Schools, SchoolMembers, SchoolClasses, ClassAssignments, StudentEnrollments, GradeAudit, dan PlatformOperators.
- Pembuatan skema hanya membuat sheet/header yang belum ada. Jika sheet dengan nama tersebut sudah ada tetapi header berbeda, proses berhenti dengan `TENANT_SCHEMA_MISMATCH`; header atau data yang ada tidak ditimpa.
- Resolusi peran hanya menerima principal hasil verifikasi Firebase dan keanggotaan aktif yang tepat satu. Peran browser, UID browser, dan school ID browser tidak dapat menjadi bukti otorisasi.
- Guru dibatasi pada kelas yang ditugaskan; siswa pada kelas dengan enrollment aktif; Admin Sekolah dapat mengakses kelas tetapi ditolak untuk mengubah nilai; pencatatan audit perubahan nilai dibatasi pada guru pengampu.
- Tidak ada endpoint browser untuk membuat sekolah, keanggotaan, atau Platform Operator. Provisioning operator tetap prosedur manual terpisah.
- `scripts/test-gas-tenant-authorization.mjs` menambahkan pengujian kebijakan isolasi tersebut.

**Batas status:** B2 adalah fondasi kebijakan dan penyimpanan, bukan integrasi operasional. Belum ada penulisan data sekolah/keanggotaan melalui UI, belum ada migrasi data legacy, belum ada route yang menghubungkan modul tenant ke seluruh aksi lama, dan belum ada uji dua akun pada deployment GAS nyata. Jangan menjalankan `sksTenantEnsureSchema_()` pada spreadsheet produksi sebelum skema dan target spreadsheet dikonfirmasi. Jangan mengaktifkan router lama sebelum setiap action dipetakan ke pemeriksaan principal, role, school, class, dan ownership.


### B3 — Penguncian konteks tenant dan database GAS
- Ditambahkan `sksRequireTenantContext_(params)`: token Firebase diverifikasi lebih dulu, kemudian UID hasil verifikasi dicocokkan dengan keanggotaan aktif sekolah. Nilai `uid` dan `role` yang dikirim browser tidak digunakan sebagai sumber otorisasi.
- Modul tenant tidak lagi memakai `getSpreadsheet_()` yang dapat membuat spreadsheet baru secara otomatis. Ia mensyaratkan `SISKOR_SPREADSHEET_ID` yang sudah ditetapkan; jika belum ada atau tidak dapat dibuka, proses berhenti (fail closed).
- Pengujian tambahan memeriksa database tanpa konfigurasi ditolak dan manipulasi UID/role browser tidak mengubah principal.
- Ini tetap belum mengaktifkan operasi tenant atau mengubah `handleRequest_()`. Fungsi legacy belum aman dipanggil hanya dengan menambahkan token; setiap action harus dipetakan dan diotorisasi dahulu.

### B4 — Pembacaan konteks tenant yang dibatasi role (25 Desember 2026)
- Ditambahkan sksBuildTenantContext_() sebagai pembentuk payload baca-saja untuk konteks sekolah dan daftar kelas.
- Principal tetap diperoleh dari sksRequireTenantContext_() (token Firebase diverifikasi, UID dan role diambil dari server).
- Admin Sekolah hanya menerima kelas aktif pada sekolahnya; Guru hanya kelas dengan tepat satu penugasan aktif miliknya; Siswa hanya kelas dengan tepat satu enrollment aktif miliknya.
- Record kelas duplikat/ambigu tidak dikirim; data dari sekolah lain tidak disertakan; payload tidak mengirim daftar anggota, kredensial, atau secret.
- Uji otomatis ditambah untuk cakupan Guru, Siswa, dan Admin Sekolah.
- Fungsi ini belum dihubungkan ke doGet()/doPost() atau router legacy. Belum ada endpoint publik dan belum ada perubahan spreadsheet produksi.
- Validasi CI untuk commit B4 masih harus dikonfirmasi; sampai hasilnya tersedia, implementasi ini berstatus ditambahkan, belum dinyatakan lulus CI.

### B5 — Router aman GAS dengan penolakan default (25 Desember 2026)
- Ditambahkan `sksHandleSecureAction_()` sebagai dispatcher terpisah dari `handleRequest_()` legacy.
- Aksi yang diizinkan saat ini hanya `ping` (tanpa data sensitif) dan `tenant_context` (hasil baca-saja dengan scope role). Aksi legacy seperti login, get_admin_data, get_teacher_data, get_student_data, upsert_user, save_settings, publish_grade, dan process_ai_queue ditolak dengan `ACTION_NOT_MIGRATED`; tidak ada fallback ke handler lama.
- Ditambahkan parser event GET/POST dengan batas body JSON 50 KB. GET hanya boleh untuk ping; aksi terautentikasi wajib POST agar Firebase ID token tidak diletakkan di URL.
- Ditambahkan pengujian untuk allowlist/deny-by-default, parsing JSON, batas ukuran, metode, dan pencegahan token di URL.
- Batas penting: fungsi ini belum menggantikan `doGet()`/`doPost()` lama dan belum menjadi endpoint aktif. Mengaktifkannya sekarang akan memutus alur lama; karena itu belum dilakukan.
- Status CI commit terbaru belum tersedia: pemeriksaan workflow dan combined status untuk commit `0428575da79a78eb8ab112707bdf61fba69b9cdd` belum mengembalikan run/status. Jangan anggap tes terbaru lulus sebelum Actions berjalan dan hasilnya diperiksa.


### B6–B7 — Penghubung identitas legacy dan pembacaan profil sekolah (25 Desember 2026)
- `gas/LegacyIdentityBridge.gs` menambahkan pemetaan baca-saja antara UID Firebase yang sudah diverifikasi, schoolId aktif, dan satu ID akun pada sheet Users legacy. Pemetaan wajib dibuat melalui prosedur operator; tidak ada endpoint browser untuk membuat atau mengubahnya.
- `sksGetOwnLegacyProfile_()` hanya mengembalikan profil akun pemanggil yang sudah disanitasi; password dan secret tidak pernah dikembalikan.
- `sksListTenantProfiles_()` menambahkan pembacaan profil dengan batas peran: Admin Sekolah hanya anggota aktif sekolahnya; Guru hanya dirinya dan siswa aktif yang terdaftar pada kelas yang ditugaskan; Siswa hanya profilnya sendiri.
- Pembacaan roster mensyaratkan satu membership aktif, satu mapping UID yang aktif, satu akun legacy yang cocok, serta kecocokan peran. Data yang ambigu atau tidak terpetakan tidak dikirim.
- Ditambahkan delapan pengujian untuk mapping, profil sendiri, penolakan role mismatch, dan cakupan roster Admin/Guru/Siswa. Pengujian ini terdaftar pada workflow CI.
- Workflow #71 pada commit sebelumnya berhasil. Untuk perubahan B7 yang lebih baru, hasil CI belum muncul saat pemeriksaan terakhir; status B7 masih menunggu konfirmasi CI.
- Modul belum dihubungkan ke doGet()/doPost() atau sksHandleSecureAction_(). Tidak ada perubahan pada handler lama, URL, spreadsheet produksi, atau data. Belum ada operasi tulis roster/pengguna.
- Batas berikutnya: sebelum membaca daftar tugas/submission legacy, perlu menambahkan mapping pemilik untuk assignment dan submission, lalu memeriksa class assignment/enrollment dan ownership pada setiap record. Tidak boleh menggunakan filter username/className dari browser sebagai pengganti relasi UID yang terverifikasi.


### B8 — Pembacaan tugas dan submission legacy dengan ownership tenant (25 Desember 2026)
- Ditambahkan `sksListTenantTasksAndSubmissions_()` sebagai pembacaan read-only; tidak memanggil handler legacy yang mempercayai username/className dari browser.
- Fungsi mensyaratkan sheet mapping operator `AssignmentTenantLinks(schoolId,assignmentId,classId,teacherUid,status)` dan `SubmissionTenantLinks(schoolId,submissionId,assignmentId,classId,studentUid,status)`. Jika mapping belum tersedia, fungsi mengembalikan daftar kosong dan `migrationReady:false`; tidak menebak pemilik berdasarkan username lama.
- Admin Sekolah dibatasi pada kelas aktif sekolahnya; Guru dibatasi pada kelas penugasan dan siswa dengan enrollment aktif; Siswa dibatasi pada kelas enrollment aktif dan submission miliknya sendiri.
- Setiap assignment/submission harus punya satu mapping yang tidak ambigu dan record legacy yang cocok. Mapping submission harus konsisten dengan assignment dan classId; kolom kredensial, fileId internal, dan data queue tidak dikirim.
- Ditambahkan pengujian tenant scope untuk Guru/Siswa/Admin, mapping belum tersedia, serta ketidaksesuaian classId submission. Perubahan B8 masih menunggu CI terbaru; belum dinyatakan lulus.
- Modul tetap belum terhubung ke router atau deployment aktif. Tidak ada sheet mapping yang dibuat otomatis, tidak ada migrasi data, dan tidak ada perubahan pada fitur/handler lama.
