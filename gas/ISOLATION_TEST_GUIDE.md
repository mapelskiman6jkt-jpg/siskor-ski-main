# Panduan uji isolasi GAS (tanpa menyentuh produksi)

## Tujuan dan batas aman

Pengujian ini menguji penolakan akses baca/tulis silang melalui router `secure_v2` pada GAS. Data uji hanya disimpan pada spreadsheet terpisah yang ditunjuk oleh `SISKOR_ISOLATION_TEST_SPREADSHEET_ID`. Modul akan menolak berjalan bila ID spreadsheet uji kosong atau sama dengan `SISKOR_SPREADSHEET_ID`.

Ini adalah harness uji terisolasi, bukan bukti bahwa seluruh endpoint lama SISKOR sudah memakai otorisasi tenant. Jalur legacy tetap harus diaudit/migrasikan terpisah.

## 1. Buat spreadsheet uji terpisah

1. Buat spreadsheet Google baru yang kosong. Jangan gunakan spreadsheet produksi SISKOR.
2. Salin ID dari URL spreadsheet baru (bagian di antara `/d/` dan `/edit`).
3. Jangan isi data siswa atau data produksi di dalamnya. Harness hanya membuat tab `SISKOR_ISOLATION_TEST`.

## 2. Tambahkan modul ke Apps Script

1. Buka proyek Apps Script yang sama dengan Web App SISKOR.
2. Tambahkan file baru bernama `SISKOR_GAS_IsolationTest.gs`.
3. Salin seluruh isi file ini dari repository.
4. Tambahkan blok dispatcher kecil sesuai `ISOLATION_DISPATCH_PATCH.md` ke dalam fungsi `sksHandleSecureAction_(params)`. Jangan mengganti seluruh file `SISKOR_GAS_SecureModules.gs`, jangan mengubah `Code.gs`, dan jangan menghapus file lain.
5. Simpan.

## 3. Script Properties (uji saja)

Tambahkan dua Script Properties:
- `SISKOR_ISOLATION_TEST_ENABLED` = `true`
- `SISKOR_ISOLATION_TEST_SPREADSHEET_ID` = ID spreadsheet baru yang kosong

Jangan mengubah atau menghapus properti produksi yang sudah ada. Pastikan ID spreadsheet uji berbeda dari `SISKOR_SPREADSHEET_ID`.

## 4. Deploy sebagai versi uji

Buat deployment Web App **terpisah** untuk pengujian, jangan memperbarui deployment produksi. Buat versi baru dari kode yang sudah ditinjau, lalu buat deployment baru yang menunjuk ke versi tersebut. Jalankan sebagai pemilik skrip dan atur akses sesuai kebutuhan pengujian. Catat URL `/exec` deployment uji. Jangan menonaktifkan atau mengubah deployment produksi.

> Catatan penting: deployment terpisah tetap berada dalam project Apps Script yang sama, sehingga Script Properties dibagi oleh semua deployment. Deployment produksi yang lama tetap menjalankan versi kode lamanya, sedangkan URL deployment uji menjalankan versi baru. Aktifkan flag test hanya selama pengujian, jangan mengubah properti produksi, dan segera nonaktifkan flag setelah selesai.

## 5. Kontrak permintaan

Semua permintaan harus POST JSON ke URL deployment uji, dengan `action: "secure_v2"`, `secureAction`, dan Firebase `idToken` yang baru diperoleh browser. Token hanya di body POST, tidak pernah di URL.

Aksi yang tersedia:
- `isolation_test_write`: `{ testKey, targetUid, testValue }`
- `isolation_test_read`: `{ testKey, targetUid }`
- `isolation_test_cleanup`: `{ testKey }`

`targetUid` wajib sama persis dengan UID yang diverifikasi dari token. Mengirim UID pengguna lain harus ditolak sebelum spreadsheet uji dibuka. Aksi cleanup hanya menghapus baris milik UID pemanggil.

Setelah halaman uji tersedia di GitHub Pages, masukkan URL `/exec` deployment uji pada kolom **URL deployment GAS khusus pengujian**. Jangan masukkan URL deployment produksi. Halaman ini sengaja meminta URL uji secara terpisah dan tidak memakai `VITE_GAS_WEB_APP_URL` produksi.

## 6. Matriks pengujian dua sesi

Gunakan satu `testKey` acak yang sama (minimal 8 karakter) di kedua sesi.

1. Sesi A: tulis nilai unik A ke target UID A.
2. Sesi B: tulis nilai unik B ke target UID B.
3. Sesi A: baca target UID A; harus mendapatkan nilai A.
4. Sesi B: baca target UID B; harus mendapatkan nilai B.
5. Sesi A: coba baca target UID B; harus ditolak `FORBIDDEN`.
6. Sesi A: coba tulis target UID B; harus ditolak `FORBIDDEN`.
7. Sesi B: coba baca target UID A; harus ditolak `FORBIDDEN`.
8. Sesi B: coba tulis target UID A; harus ditolak `FORBIDDEN`.
9. Baca ulang data sendiri dari A dan B; nilainya harus tetap tidak berubah.
10. Masing-masing sesi menjalankan cleanup untuk menghapus baris uji miliknya.

Kriteria lulus: 4 operasi sendiri (write/read A dan B) berhasil, seluruh 4 percobaan silang ditolak, dan nilai masing-masing tetap utuh setelah percobaan silang.

## 7. Penutupan

Setelah bukti uji dicatat:
1. Ubah `SISKOR_ISOLATION_TEST_ENABLED` menjadi `false`.
2. Hapus spreadsheet uji jika tidak diperlukan lagi.
3. Jangan jalankan `sksTenantEnsureSchema_()` pada spreadsheet produksi.
4. Jangan lakukan migrasi sebelum seluruh hasil di atas lulus dan ditinjau.
