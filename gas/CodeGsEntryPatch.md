# Integrasi aman ke Code.gs lama (patch kecil, tanpa mengganti file)

Tambahkan file baru `SISKOR_GAS_SecureModules.gs` ke proyek Apps Script yang sama. **Jangan mengganti atau menghapus Code.gs lama.**

Di `Code.gs`, cari fungsi:

```js
function handleRequest_(e) {
  try {
    ensureDatabase_();
    const params = parsePayload_(e);
    const action = String(params.action || '').trim();
```

Ubah hanya urutan awalnya menjadi:

```js
function handleRequest_(e) {
  try {
    const params = parsePayload_(e);

    // Jalur baru terpisah. Aksi lama tetap melewati handler lama di bawah.
    // Secure router berjalan sebelum ensureDatabase_ agar tidak membuat/mengubah
    // database lama secara otomatis.
    if (String(params.action || '').trim() === 'secure_v2') {
      return jsonOut_(sksHandleSecureEvent_(e));
    }

    ensureDatabase_();
    const action = String(params.action || '').trim();
```

**Jangan ubah** daftar action lama setelah baris tersebut. Login lama, Google Form, tugas, AI queue, arsip ujian, dan fitur lain tetap berada di jalur lama sampai masing-masing selesai dimigrasikan dan diuji. Aksi lama yang belum dimigrasikan tidak boleh diarahkan ke router baru.

## Format permintaan secure

Kirim sebagai POST JSON dengan content type sederhana `text/plain;charset=utf-8` (seperti pola `callGas` yang sudah dipakai frontend lama):

```json
{
  "action": "secure_v2",
  "secureAction": "tenant_context",
  "idToken": "FIREBASE_ID_TOKEN",
  "schoolId": "SCHOOL_ID"
}
```

Aksi yang saat ini diizinkan:
- `identity_self` — mengembalikan UID dan status dasar identitas Firebase milik pemanggil yang tokennya terverifikasi; tidak menerima UID/role dari browser.
- `tenant_context` — konteks sekolah dan kelas sesuai membership.
- `tenant_tasks_submissions` — tugas dan pengumpulan sesuai peran/kelas/akun.
- `grade_update` — perubahan nilai hanya oleh guru pengampu, dengan idempotensi dan audit before/after.

Aksi selain daftar tersebut tetap ditolak oleh router aman. `ping` hanya untuk pemeriksaan ketersediaan layanan dan tidak membuktikan autentikasi. Jangan mengirim token melalui URL atau mengirim UID/role browser sebagai bukti identitas.

## Konfigurasi dan batas aktivasi

Script Properties yang dibutuhkan: `FIREBASE_WEB_API_KEY`, `FIREBASE_PROJECT_ID=siskor-ski`, dan `SISKOR_SPREADSHEET_ID` yang menunjuk ke spreadsheet SISKOR yang memang sudah dipakai. Jangan menjalankan `sksTenantEnsureSchema_()` pada spreadsheet produksi sebelum header dan target sheet diperiksa.

Patch ini **belum diterapkan ke proyek Apps Script aktif dan belum dideploy**. Sebelum cutover, lakukan uji browser GitHub Pages ke URL GAS, uji dua akun berbeda, dan pastikan semua jalur lama tetap berfungsi. Jika uji CORS/redirect GAS gagal, jangan mengarahkan frontend ke jalur ini.
