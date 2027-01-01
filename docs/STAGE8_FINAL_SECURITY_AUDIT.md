# SISKOR-SKI — Tahap 8: Audit Keamanan Akhir (Staging)

Tanggal pemeriksaan: 1 Januari 2027  
Branch: `work/school-links-tenant-scale`  
Commit dasar: `7e724b2edb474b41b59bee053cc22e5371b487e1`

## Batas pemeriksaan

Audit ini membaca kode dan hasil CI pada branch kerja. Tidak mengubah `main`, deployment, GAS produksi, konfigurasi Firebase produksi, data sekolah, atau sembilan modul penilaian yang dilindungi. Tidak ada layanan berbayar yang diaktifkan.

Tahap 7 telah lulus pada Firestore Emulator. Hasil tersebut tidak boleh ditafsirkan sebagai benchmark produksi atau bukti kapasitas 5.000 pengguna bersamaan.

## Kontrol yang terverifikasi

1. Semua route `/api/*` melewati middleware Firebase bearer-token authentication; `/api/health` dan callback OAuth adalah pengecualian yang memang publik.
2. UID aktor diambil dari Firebase ID token terverifikasi, bukan dari body atau query. Field `uid` dan `actorUid` dari body/query dibuang.
3. Konteks sekolah untuk route yang sudah dimigrasikan diambil dari `schoolMemberships/{uid}` dan status sekolah aktif di Firestore. Role diperiksa server-side.
4. Route undangan memeriksa School Admin aktif, mengikat undangan ke schoolId dari membership, menyimpan hash token, menggunakan transaksi untuk redeem/regenerate/revoke, dan mencatat audit.
5. Upload privat baru menggunakan object key yang diprefix UID, URL bertanda tangan dengan masa berlaku singkat, record intent di Firestore, serta verifikasi ukuran dan SHA-256 byte aktual sebelum finalisasi.
6. Durable queue menggunakan transaksi Firestore, receipt idempotensi, lease worker, heartbeat, dan fencing token untuk mencegah worker lama menyelesaikan job setelah lease berpindah.
7. Firestore Security Rules tetap default-deny untuk seluruh akses langsung dari client SDK.
8. Test seam token hanya dapat diatur ketika `NODE_ENV=test`; penggunaan di luar mode test melempar error.
9. CI Tahap 6 menguji penolakan token hilang, pembacaan job lintas sekolah, pemalsuan schoolId/uid, serta penolakan finalisasi upload lintas sekolah.
10. CI Tahap 7 menguji 25/50/100/200 request paralel di Express lokal + Firestore Emulator. Log mencatat 400/400 HTTP 200, nol 429, nol 5xx, nol error lain, dan nol respons tidak valid.

## Temuan yang menghalangi klaim siap rilis

### H-01 — Jalur unggah lama menahan file di RAM (tinggi)

`server.ts` memakai Multer `memoryStorage()`, maksimum 100 MiB per file dan 100 file per request. Batas teoritis gabungan dapat mencapai 10 GiB per request, belum termasuk buffer dan overhead parser. JSON/urlencoded juga dibatasi 100 MiB. Ini tidak aman untuk lonjakan permintaan bersamaan.

Tindakan wajib: tetapkan batas total request dan jumlah file yang realistis untuk alur lama; pindahkan unggah massal ke direct-to-object-storage/streaming dengan backpressure; uji beban memori dan kegagalan unggah. Jangan menurunkan batas tanpa memetakan kebutuhan berkas guru dan kompatibilitas UI.

### H-02 — Pemicu worker setelah respons tidak menjamin antrean terkuras (tinggi)

**Perbaikan kode di branch kerja:** tersedia entry point independen `POST /api/internal/durable-worker` yang dilindungi bearer secret server-to-server (minimum 32 karakter, perbandingan constant-time), dispatcher collection-group yang menemukan workspace dengan job due/lease kedaluwarsa, dan workflow scheduler GitHub Actions setiap lima menit. Dispatcher hanya mengambil UID dari parent path dokumen Firestore; pemanggil tidak dapat menentukan UID, sekolah, job, atau payload. Claim transaksi, heartbeat, fencing token, idempotent result, retry/backoff, dan dead-letter tetap memakai mekanisme queue yang ada.

Verifikasi emulator dispatcher ditambahkan di `scripts/test-durable-worker-dispatcher-emulator.ts`. Detail kontrak dan aktivasi ada di `docs/H02_DURABLE_WORKER.md`.

**Batas aktivasi:** workflow schedule GitHub hanya berjalan dari default branch. Backend Express harus benar-benar dideploy dan tersedia melalui HTTPS; repository variable `SISKOR_DURABLE_WORKER_URL` dan secret `DURABLE_WORKER_SECRET` harus dikonfigurasi, serta secret yang sama harus tersedia pada runtime Express. Sampai H-08 menetapkan runtime dan konfigurasi tersebut dilakukan, H-02 belum boleh diklaim sebagai jaminan pemrosesan antrean produksi. Pemanggilan worker setelah respons tetap hanya optimasi latensi, bukan jaminan pemrosesan.

### H-03 — Belum semua endpoint memakai otorisasi tenant sekolah (inventaris selesai; migrasi belum selesai)

Inventaris route lengkap disimpan di `docs/STAGE8_ENDPOINT_TENANT_ROUTE_MAP.md`. Pemetaan membedakan route school-tenant yang memakai `requireTenantContext`/role dari route legacy yang hanya memakai Firebase UID/workspace. Semua route API tetap melalui `requireAuth` global, tetapi autentikasi UID tidak sama dengan otorisasi tenant sekolah dan kelas.

Tindakan wajib: cocokkan route dengan pemanggil frontend aktif; tentukan jalur legacy yang masih dipakai; migrasikan operasi data sekolah bersama ke pemeriksaan schoolId/class membership server-side; uji read/write/delete/export lintas sekolah dan role. Jangan menambahkan middleware tenant secara massal tanpa migrasi data dan uji kompatibilitas.

### H-04 — Rate limit bersifat lokal proses dan sumber IP dapat dipalsukan (sedang–tinggi)

Bucket IP dan UID berupa Map dalam memori proses, sehingga batas tidak dibagi antar-instance dan reset ketika proses restart. `getClientIp` mengambil `X-Forwarded-For` langsung tanpa konfigurasi trusted-proxy yang terlihat. UID bucket masih memberi lapisan pembatasan, tetapi batas IP dapat dielakkan dengan header yang dipalsukan; batas UID juga tidak konsisten lintas instance.

Tindakan wajib: tentukan proxy/runtime sebenarnya; hanya percaya forwarded IP dari proxy tepercaya; gunakan limiter terdistribusi atau batas berbasis transaksi/layanan yang sesuai untuk multi-instance; tambahkan uji spoofing dan restart.

### M-05 — CORS terlalu luas (sedang)

Middleware mengirim `Access-Control-Allow-Origin: *` untuk seluruh API. Bearer-token tetap diperlukan pada API, sehingga wildcard ini bukan bukti akses data tanpa autentikasi, tetapi origin browser tidak dibatasi.

Tindakan: setelah domain frontend final ditetapkan, gunakan allowlist origin yang eksplisit dan uji preflight/authorization. Pertahankan pengecualian callback OAuth yang memang memerlukan alur redirect.

### M-06 — Metadata Content-Type belum dibuktikan cocok dengan byte aktual (sedang)

Upload intent menerima Content-Type dari klien dan menyimpan nilainya; hash dan ukuran byte diverifikasi, tetapi pemeriksaan MIME/signature file aktual tidak terlihat pada jalur finalisasi. Header Content-Type tidak termasuk SignedHeaders pada URL PUT yang dibuat.

Tindakan: validasi MIME berdasarkan signature/format yang didukung sebelum parsing; perlakukan nama file dan Content-Type klien sebagai metadata tidak tepercaya.

### M-07 — Verifikasi object GET pada finalisasi tidak memiliki timeout eksplisit (sedang)

`verifyPrivateObject` melakukan fetch tanpa AbortSignal timeout, berbeda dengan fungsi download terverifikasi yang menggunakan timeout. Gangguan provider dapat menahan request finalisasi.

Tindakan: tambahkan timeout dan batas waktu total, batalkan stream saat timeout, dan uji provider yang lambat/tidak merespons.

### M-08 — Runtime backend aktual belum dibuktikan oleh workflow deploy (tinggi untuk rilis)

Workflow `.github/workflows/deploy.yml` hanya membangun frontend dan menerbitkan GitHub Pages. Repository juga berisi adapter Netlify untuk Express, tetapi workflow tersebut tidak menerbitkan backend Express. Uji CI Express berjalan lokal dengan emulator; tidak membuktikan backend Express yang aktif di internet memakai commit ini. Jalur GAS lama juga masih ada.

Tindakan wajib: dokumentasikan backend yang benar-benar menjadi target produksi, versi/commit yang aktif, URL API yang digunakan frontend, dan jalur rollback. Jangan menganggap commit branch ini sudah live atau mengganti backend GAS/produksi tanpa persetujuan eksplisit.

## Kemajuan perbaikan pada branch kerja

- H-01: guardrail multipart (25 MiB/file, maks. 10 file, 100 MiB agregat/request) diterapkan. Pengujian HTTP terarah di `tests/uploadGuardrails.test.ts` memverifikasi file ke-11, agregat >100 MiB, dan satu file >25 MiB; ketiganya ditolak HTTP 413. TypeScript dan seluruh workflow Validate pada commit `a9d682b4` lulus (run `53112249038` dan `53112252970`); workflow Build juga lulus (run `53112252996`). **H-01 ditutup pada level kode dan CI branch**; belum merupakan bukti runtime produksi.
- H-03 Tahap A Rubrik: backend school-scoped selesai pada commit `db6edebc`; Validate `53113370795` dan `53113365745` serta Build `53113370812` lulus. H-03 Tahap B Question Bank: implementasi school-scoped, route tenant-gated, audit log, legacy fallback/migration/tombstone, dan E2E baru ditambahkan pada branch kerja. Validate run `53114482197` (run #320) lulus seluruh job, termasuk TypeScript validation, Question Bank E2E, staged load smoke, dan frontend build. Tahap C Student Detail dan audit GAS `secure_v2` tetap belum dikerjakan.
- H-02 dan H-08: belum diubah, sesuai urutan pengerjaan yang disepakati.

## Keputusan audit sementara

- Tahap 6: lulus pada emulator/CI.
- Tahap 7: lulus untuk smoke/load test lokal 25–200 pengguna virtual.
- Tahap 8: **belum lulus untuk rilis** sampai temuan H-01, H-02, H-03, dan H-08 ditangani atau dibatasi secara eksplisit melalui keputusan arsitektur dan pengujian.
- Klaim 5.000 pengguna serentak: belum terbukti. Diperlukan benchmark pada runtime staging yang sama dengan target produksi, dengan payload realistis dan pengukuran P50/P95/P99, RPS, error, jawaban diterima vs tersimpan, duplikasi/hilang, backlog, serta waktu drain.
- Tidak ada perubahan produksi, `main`, GAS produksi, atau modul penilaian terlindungi dalam audit ini.
