# Server GAS mandiri untuk uji isolasi SISKOR

Project ini berdiri sendiri. Jangan memasang file ini pada project GAS produksi.

## Cara pemasangan
1. Buat project Apps Script baru (script.google.com > New project).
2. Hapus kode contoh `myFunction` pada file default, lalu tempel seluruh isi `Code.gs` dari file `gas/standalone-isolation/Code.gs` di repository.
3. Simpan project. Tidak perlu menambahkan file GAS produksi atau patch router.

## Script Properties project baru
Buka Project Settings > Script Properties. Tambahkan:
- `FIREBASE_WEB_API_KEY` = nilai properti Firebase Web API Key yang sudah digunakan SISKOR (jangan kirim nilainya ke siapa pun).
- `FIREBASE_PROJECT_ID` = `siskor-ski`
- `SISKOR_ISOLATION_TEST_ENABLED` = `true` (aktifkan hanya saat akan menguji)
- `SISKOR_ISOLATION_TEST_SPREADSHEET_ID` = ID spreadsheet kosong khusus pengujian.
- `SISKOR_PRODUCTION_SPREADSHEET_ID` = ID spreadsheet produksi SISKOR, hanya untuk pemeriksaan agar ID uji tidak sama.

Jangan menaruh ID atau API key di kode atau GitHub. Jangan ubah properti project produksi.

## Deployment
Deploy > New deployment > Web app.
- Execute as: Me
- Who has access: Anyone (uji terbatas; token Firebase tetap diwajibkan untuk operasi selain ping)
Salin URL /exec yang baru. Jangan gunakan URL deployment lama.

## Uji
Buka halaman:
https://mapelskiman6jkt-jpg.github.io/siskor-ski-main/gas-isolation-check.html
Masukkan URL /exec BARU pada kolom URL deployment khusus pengujian. Gunakan dua sesi browser dengan UID berbeda. Uji tulis/baca sendiri dan akses silang. Akses silang harus menghasilkan FORBIDDEN.

## Batasan
- Server ini hanya melayani ping, identity_self, dan tiga aksi uji isolasi; bukan backend aplikasi SISKOR produksi.
- Firebase ID token divalidasi melalui Firebase Identity Toolkit accounts:lookup menggunakan API key project. Token tidak disimpan.
- Spreadsheet uji hanya dibuka setelah token valid dan pemeriksaan UID lulus.
- Setelah tes selesai ubah `SISKOR_ISOLATION_TEST_ENABLED` menjadi `false`.
- Jangan migrasikan database atau menyimpulkan seluruh endpoint aplikasi sudah aman hanya dari uji ini.
