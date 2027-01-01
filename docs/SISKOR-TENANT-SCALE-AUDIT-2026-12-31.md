# SISKOR-SKI — Audit Teknis Tenant & Kapasitas (31 Desember 2026)

## Ruang lingkup
Audit baca-saja terhadap branch `work/school-links-tenant-scale`. Tidak ada perubahan pada `main`, deployment, GAS produksi, atau data Firebase. Pemeriksaan ini bersifat statis; belum menjalankan aplikasi, Firebase integration test, Google Apps Script runtime test, atau load test.

## Temuan yang sudah terkonfirmasi

### 1. Fondasi undangan sekolah sudah ada di backend
`server/schoolTenantService.ts` sudah menyediakan:
- `GET /api/school-tenant/me` untuk mengambil sekolah dan peran dari membership server.
- `POST/GET /api/school-tenant/invites` untuk membuat dan melihat undangan.
- `POST /api/school-tenant/invites/:inviteId/regenerate` dan `.../revoke`.
- `POST /api/school-tenant/redeem` untuk menautkan akun Firebase terautentikasi ke sekolah.

Token undangan dibuat acak 32 byte, yang disimpan adalah SHA-256 hash, dan operasi buat/regenerasi/cabut dicatat pada audit log sekolah. Pembuatan dan redeem menggunakan transaksi Firestore. Admin diverifikasi dari dokumen `schoolMemberships/{uid}`, bukan dari `schoolId` yang dikirim klien. Redeem memeriksa sekolah aktif, masa berlaku, status, batas penggunaan, dan mencegah akun aktif berpindah ke sekolah lain.

**UI dasar juga sudah tersedia:** `src/SchoolTenantPages.tsx` memuat `SchoolJoinPage` dan `SchoolAdminInvitesPage`, sedangkan `src/main.tsx` merutekan `/join/:inviteId` dan `/school-admin/invites`. Dengan demikian pembuatan, salin, regenerasi, cabut, dan redeem tautan undangan sudah memiliki halaman frontend. Yang belum terpenuhi adalah integrasi menyeluruh setelah pengguna bergabung: halaman ini belum dengan sendirinya memindahkan alur tugas, kiriman, nilai, dan workspace lama ke tenant sekolah. Tautan yang ada adalah undangan per peran (guru/siswa), bukan URL permanen tunggal untuk seluruh layanan sekolah.

### 2. Middleware tenant tersedia, tetapi migrasi semua fitur belum terbukti
`server/tenantContext.ts` menyelesaikan schoolId/role dari membership server dan menyediakan `requireTenantContext` serta `requireTenantRole`. Komentarnya secara eksplisit menyatakan hanya route yang dimigrasikan memakai konteks sekolah; route workspace UID lama dipertahankan sampai rencana migrasi storage diuji. Jadi tidak boleh menganggap semua route operasional sudah school-tenant scoped.

### 3. Ada jalur frontend GAS lama yang berisiko tidak cocok dengan protokol secure_v2
`src/lib/gasSecureClient.ts` mengirim `action: secure_v2`, `secureAction`, dan token sebagai field tingkat atas. Namun `src/App.tsx` masih memiliki helper sendiri yang mengirim `action`, `operation`, `idToken`, dan objek `payload`; file itu juga memuat URL GAS produksi yang ditulis langsung. Kedua protokol tidak sama. Sebelum publikasi, entrypoint dan jalur UI aktif harus dipastikan menggunakan satu klien yang benar; URL produksi tidak boleh tertanam dalam jalur pengujian.

### 4. Antrean penilaian belum dapat disebut antrean terdistribusi
`server/jobQueueManager.ts` menyimpan state antrean aktif dalam `Map` proses Node.js (`workspaceQueues`), sedangkan snapshot pekerjaan juga ditulis ke Firestore. Penyimpanan snapshot membantu pemulihan, tetapi Map, pump/worker, dan koordinasi proses tetap bersifat lokal pada satu proses. Belum ada bukti mekanisme klaim job atomik lintas beberapa instance/worker yang mencegah dua instance mengerjakan job sama. Ini harus diperiksa dan diperkuat sebelum klaim ketahanan multi-instance.

### 5. Rate limit dan lock juga bersifat process-local
`server/authMiddleware.ts` menyimpan bucket IP/UID dan active grading lock dalam `Map`/`Set` lokal proses. Batas ini tidak otomatis konsisten antar-instance. `server/workspaceStore.ts` juga memakai antrean Promise lokal untuk lock penulisan per kelas; ini bukan distributed lock. Untuk skala multi-instance, perlu desain transaksi/claim/versi di Firestore atau layanan koordinasi terdistribusi yang sesuai.

### 6. Firestore client rules saat ini default-deny
`firestore.rules` menolak semua operasi baca/tulis langsung dari klien. Ini konsisten dengan akses melalui backend tepercaya, tetapi backend harus selalu menegakkan tenant scope dan role pada setiap endpoint. Jangan membuka aturan klien secara luas sebagai jalan pintas.

### 7. Uji isolasi yang ada belum membuktikan isolasi sekolah
`scripts/test-tenant-isolation.ts` menguji pemisahan rubric antara dua UID workspace. Itu bukan pengujian School A vs School B, membership, invite token, admin role, atau akses silang dokumen sekolah. Diperlukan test suite khusus sekolah yang menguji baca/tulis/daftar/ubah/cabut undangan lintas sekolah.

## Prioritas implementasi berikutnya

1. Petakan entrypoint UI yang benar dan seluruh endpoint yang masih menggunakan workspace UID lama.
2. Lengkapi halaman publik `/join/:inviteId` dan panel School Admin; sambungkan ke endpoint undangan, tanpa mempercayai schoolId/role dari browser.
3. Tentukan model data kanonis sekolah untuk roster, tugas, kiriman, nilai, file, dan antrean; rencanakan migrasi kompatibel tanpa reset data.
4. Buat penyimpanan kiriman jawaban yang durable dan idempotent: request ID unik, transaksi/conditional write, retry aman, status diterima/tersimpan/gagal yang jelas. Kiriman jawaban harus dipisahkan dari proses AI grading.
5. Ubah job queue, worker claim, rate limit, dan koordinasi penulisan menjadi aman untuk multi-instance; snapshot saja tidak cukup.
6. Tambahkan test otomatis School A/B untuk seluruh endpoint serta replay, duplicate, retry, konflik versi, dan kegagalan jaringan.
7. Jalankan load test bertahap dan ukur p50/p95/p99, RPS, error, accepted-vs-persisted answers, duplikasi/hilang, backlog, serta waktu drain. Target 5.000 serentak hanya boleh dinyatakan tercapai bila hasil pengujian nyata memenuhi ambang yang ditetapkan.
8. Setelah lulus, audit keamanan/backup/monitoring, dokumentasi deployment, dan persiapan rilis. Deployment tetap memerlukan otorisasi pemilik akun.

## Status
Tahap audit statis masih berjalan. Tidak ada klaim bahwa 5.000 concurrent users sudah didukung atau bahwa aplikasi siap dibagikan. Semua perubahan lanjutan tetap di branch kerja dan GAS salinan sampai pengujian serta persetujuan rilis.


## Pemeriksaan lanjutan setelah audit awal

### 8. Join page saat ini membuat sesi anonim, bukan memverifikasi identitas personal
`SchoolJoinPage` memanggil `ensureAnonymousAuth()` sebelum redeem. Firebase Anonymous Auth memberi UID unik pada sesi/perangkat, tetapi tidak membuktikan nama, email, atau identitas siswa/guru. Ada helper untuk menautkan akun Google pada modul Firebase, tetapi halaman join belum meminta atau mewajibkan penautan tersebut. Karena itu, membership yang tercipta belum otomatis cocok dengan identitas pada roster sekolah. Sebelum mengaktifkan pengiriman tugas siswa, harus diputuskan dan diuji mekanisme pengikatan identitas (misalnya akun Google/email terverifikasi atau kode aktivasi roster yang sekali pakai). Jangan menjadikan nama/kelas yang diketik sendiri oleh browser sebagai bukti identitas.

### 9. Batas unggah saat ini berpotensi menghabiskan memori
`server.ts` menggunakan Multer `memoryStorage()`, dengan batas 100 MB per file dan sampai 100 file per request; parser JSON juga mengizinkan body 100 MB. Artinya batas teoritis payload unggahan per request sangat besar dan seluruh file masuk ke memori proses. Pola ini tidak aman diasumsikan untuk ribuan pengguna serentak. Sebelum load test, unggahan perlu dialihkan ke object storage atau streaming dengan batas ukuran total/request yang realistis, kuota per pengguna/sekolah, dan backpressure.

### 10. Validasi otomatis branch sudah berjalan, tetapi belum menguji integrasi live
Pada commit audit `9be5d1dad04582cad610a9489b2533b9a05063e7`, GitHub Actions melaporkan:
- `Validate School Tenant Isolation`: success.
- `Validate GAS identity diagnostic Pages`: success.

Job tenant tersebut menjalankan TypeScript validation, unit tests tenant/storage/roster, dan frontend build sesuai workflow. Namun workflow tidak menjalankan `test:school-tenant-isolation` karena skrip itu membutuhkan URL server dan token akun uji. Jadi hasil CI hijau adalah bukti build dan unit test yang tercantum lulus, bukan bukti isolasi live dua sekolah atau beban 5.000 pengguna.

### Tindakan tahap audit yang masih wajib
- Audit seluruh route unggah dan grading untuk memastikan batas ukuran, otorisasi tenant, dan tidak menerima identitas sekolah/siswa dari klien.
- Putuskan model identitas final bagi guru/siswa yang tetap mudah digunakan dari ponsel tetapi dapat dipulihkan lintas perangkat.
- Audit penggunaan memori, batas request, dan model hosting sebenarnya sebelum menetapkan parameter uji beban.
- Jalankan integration test dua sekolah di lingkungan staging khusus setelah kredensial uji disediakan melalui secret manager (jangan commit token).


## Pemeriksaan GAS lebih mendalam — temuan kritis

### 11. Idempotensi perubahan nilai belum memiliki pemulihan PENDING
Pada `sksUpdateTenantSubmissionGrade_`, sistem menambahkan baris `PENDING`, lalu mengubah kolom nilai, menulis audit, dan terakhir mengubah status menjadi `COMMITTED`. Jika eksekusi berhenti setelah perubahan nilai tetapi sebelum status COMMITTED, pengiriman ulang dengan requestId yang sama akan ditolak sebagai CONFLICT karena status masih PENDING. Belum terlihat prosedur rekonsiliasi yang menentukan apakah perubahan nilai sudah diterapkan dan melanjutkan commit dengan aman. Ini berisiko meninggalkan request menggantung dan perlu diperbaiki dengan state machine/recovery yang memeriksa kondisi aktual, bukan sekadar mengulang penulisan.

### 12. ScriptLock GAS membuat semua perubahan nilai satu deployment saling mengantre
Fungsi perubahan nilai menggunakan `LockService.getScriptLock()`. Kunci ini berada pada cakupan seluruh project script, bukan per sekolah atau per submission. Jadi perubahan nilai dari sekolah berbeda pun terserialisasi. Ini dapat menjadi hambatan throughput ketika banyak guru menyimpan nilai bersamaan. Jangan memperbesar timeout sebagai solusi; pindahkan operasi kritis ke penyimpanan transaksional yang mendukung konkurensi dan gunakan GAS sebagai adapter terbatas bila masih diperlukan.

### 13. GAS tenant store membaca seluruh baris sheet untuk banyak pemeriksaan
Helper `sksTenantRows_` membaca seluruh isi sheet ke memori lalu filter di Apps Script. Pada data yang membesar, pola ini memperlambat setiap permintaan dan meningkatkan konsumsi runtime. Spreadsheet tunggal dengan pencarian berulang bukan fondasi yang dapat diasumsikan melayani 5.000 pengguna serentak. Perlu batas ukuran, indeks/penyimpanan terstruktur, dan uji performa nyata; target skala harus dipindahkan ke backend/database yang dirancang untuk konkurensi.

### 14. Batas klaim kesiapan GAS
File GAS yang diperiksa menyebut beberapa fungsi masih additive/not wired, sementara router secure_v2 sudah memanggil fungsi tertentu. Kecocokan semua file yang saat ini berada di GAS SALINAN belum diverifikasi melalui runtime deployment khusus pengujian. Pemeriksaan sintaks JavaScript saja tidak cukup untuk membuktikan ketersediaan layanan Apps Script (PropertiesService, SpreadsheetApp, LockService, UrlFetchApp), struktur spreadsheet, atau respons HTTP/CORS.

## Keputusan arsitektur yang disarankan sebelum implementasi skala
- Jangan jadikan Google Sheets sebagai database transaksi utama untuk 5.000 pengguna serentak.
- Pisahkan penerimaan jawaban (durable write) dari penilaian AI; acknowledgment hanya setelah data benar-benar tersimpan.
- Gunakan Firestore/Cloud SQL atau storage transaksional sesuai kebutuhan, dengan server-side tenant scope, requestId idempotensi, conditional writes/transactions, dan worker queue yang klaim job-nya atomik.
- Simpan file di object storage, bukan di RAM server atau sel spreadsheet; batasi ukuran total dan lakukan streaming/direct upload.
- Pertahankan GAS hanya untuk kompatibilitas/migrasi terbatas, bukan sebagai jalur hot-path untuk semua kiriman massal.


## Pemeriksaan antrean dan jalur unggah lebih rinci

### 15. Job grading yang sedang berjalan tidak otomatis dilanjutkan setelah restart
Pada pemulihan `getWorkspaceJobsSnapshot`, status tersimpan `running`, `queued`, atau `waiting_quota_reset` dinormalisasi menjadi `cancelled` dengan pesan bahwa sesi server sebelumnya dimulai ulang. Ini menjaga agar status tidak berpura-pura aktif, tetapi berarti job yang belum selesai tidak otomatis dipulihkan/dilanjutkan. Sebelum aplikasi digunakan serentak, perlu durable job state dan worker lease/claim yang dapat mengambil alih job kedaluwarsa dengan aman; hasil unit yang sudah tersimpan harus dihindari dari proses ganda.

### 16. Rate limit dan guard grading per UID tidak dibagi antar-instance
`authMiddleware.ts` memakai `Map` dan `Set` di memori proses. Jika aplikasi berjalan pada beberapa instance, setiap instance memiliki hitungan rate limit dan active grading lock sendiri. Ini tidak cukup sebagai pengaman global dan dapat menghasilkan batas yang berbeda antar-instance. Gunakan rate limiter/coordination bersama atau transaksi database dengan TTL/lease.

### 17. Batas unggahan perlu dilihat sebagai batas per file, bukan kapasitas aman
Multer menggunakan `memoryStorage()`, file hingga 100 MB, maksimal 100 file per request, serta body JSON/urlencoded 100 MB. Ini berpotensi membuat satu request besar menghabiskan memori, apalagi jika banyak request terjadi bersamaan. Implementasi berikutnya harus membatasi total byte per request dan per akun/sekolah, memakai streaming atau direct-to-object-storage upload, dan memindai/validasi berkas sebelum diproses.

### 18. Jalur GAS belum layak menjadi jalur utama pengiriman massal
GAS tenant module membaca Spreadsheet untuk menentukan membership, kelas, assignment, dan submission. Secure grade update memakai ScriptLock global. Ini cocok diperlakukan sebagai bridge/migrasi terbatas, bukan database transaksi dan antrean utama untuk beban ribuan pengguna. Penerimaan jawaban siswa harus ditangani layanan backend/database dengan konfirmasi durable, sedangkan GAS dapat dipertahankan sementara untuk kompatibilitas yang sudah diuji.

## Implikasi terhadap definisi "tuntas"
Aplikasi tidak dinyatakan tuntas hanya karena URL publik dapat dibuka atau CI build hijau. Kriteria tuntas mencakup:
- Identitas pengguna terikat pada roster/membership yang diverifikasi.
- Semua route baca/tulis penting tenant-scoped dan ada test negatif lintas sekolah.
- Jawaban mendapat acknowledgment hanya setelah durable write berhasil; retry tidak menggandakan submission.
- Job grading pulih setelah restart/worker mati dan tidak memproses hasil yang sama dua kali.
- Upload tidak mengandalkan RAM besar dan memiliki batas total.
- Uji beban staging membuktikan target yang disepakati dengan metrik dan tidak ada jawaban hilang/tertukar.


## Audit integrasi frontend dan pemisahan tenant — temuan tambahan

### 19. Frontend utama masih menunjuk langsung ke GAS produksi
`src/App.tsx` mendefinisikan URL Web App GAS produksi secara literal dan memanggilnya untuk bootstrap workspace, membuat assignment, serta grading submission. Ini bertentangan dengan batas kerja branch/salinan: bila frontend branch ini dipakai untuk uji, beberapa aksi dapat menyentuh GAS produksi. Sebelum pengujian apa pun, URL harus dipindah ke konfigurasi environment yang wajib eksplisit untuk staging; konfigurasi test harus menolak URL produksi. Jangan menjalankan UI aksi tulis ini sampai pemisahan endpoint terbukti.

### 20. Ada dua klien GAS dengan kontrak payload yang berbeda
`src/lib/gasSecureClient.ts` mengirim `action: secure_v2`, `secureAction`, dan token dengan helper terpusat. Namun `src/App.tsx` memiliki implementasi fetch tersendiri yang mengirim payload `action: secure_v2`, `operation`, dan `idToken`. Keduanya belum terbukti menggunakan kontrak dispatcher yang sama. Harus ada satu adapter kanonis dan tes kontrak payload/response untuk setiap secureAction; hindari mengubah kontrak GAS sebelum kompatibilitas dispatcher diverifikasi.

### 21. Alur join sekolah masih memakai anonymous auth
`SchoolJoinPage` memanggil `ensureAnonymousAuth()` sebelum redeem undangan. Token undangan mengikat akun Firebase UID, tetapi UID anonim pada perangkat tidak membuktikan identitas siswa/guru. Jika perangkat berganti atau sesi hilang, identitas roster belum terikat kuat; jika link undangan dibagikan, penerima pertama dapat menjadi UID yang tercatat. Perlu kebijakan verifikasi identitas yang sesuai: akun Google terverifikasi, atau aktivasi roster dengan kode sekali pakai dan pencocokan data yang dilakukan server. Nama/kelas yang diketik pengguna tidak boleh menjadi bukti identitas.

### 22. Roster yang disetujui belum menjadi roster kanonis
UI pemeriksaan roster sendiri menyatakan persetujuan hanya mengubah status impor dan belum membentuk data kelas/siswa resmi. Maka school tenant onboarding belum menghasilkan daftar siswa kanonis yang bisa menjadi dasar otorisasi submission. Tahap berikutnya perlu proses publish/migrasi roster yang eksplisit, idempotent, dapat dibatalkan/ditinjau, dan mencatat audit; jangan menganggap tombol approve saat ini sudah mengaktifkan siswa.

### 23. Batas migrasi tenant belum diterapkan menyeluruh
`tenantContext.ts` secara eksplisit mempertahankan route workspace UID lama pada perilaku sebelumnya sampai migrasi dilakukan. Beberapa halaman tenant baru memakai endpoint tenant sekolah, sedangkan `App.tsx` masih memuat workspace/assignment/submission melalui jalur GAS tersendiri. Ini berarti invite tenant dan halaman roster belum membuktikan bahwa alur utama tugas, kiriman, penilaian, dan ekspor sudah school-scoped. Sebelum mengaktifkan sekolah, petakan dan migrasikan semua operasi utama ke tenant context server-side, serta uji penolakan akses lintas sekolah.

## Gerbang keamanan sebelum menjalankan tes end-to-end
- Jangan gunakan `src/App.tsx` pada preview atau test dengan URL GAS produksi yang tertanam.
- Gunakan deployment GAS salinan/staging dan konfigurasi environment terpisah; jika tidak tersedia, tes hanya boleh berupa unit/static.
- Jangan menyetujui atau menerbitkan roster sebagai roster aktif sebelum identitas dan membership siswa dirancang.
- Semua route tugas, submission, nilai, dan ekspor harus memerlukan tenant membership yang diverifikasi server, bukan schoolId dari klien.
