# Patch dispatcher GAS untuk modul uji isolasi

Jangan mengganti seluruh file GAS yang sudah ada.

Di file `SISKOR_GAS_SecureModules.gs`, cari fungsi `sksHandleSecureAction_(params)`. Di dalam blok `try`, cari bagian setelah:

```js
var action = String(input.action || '').trim();
```

Tambahkan blok berikut tepat setelahnya:

```js
if (action === 'isolation_test_write' ||
    action === 'isolation_test_read' ||
    action === 'isolation_test_cleanup') {
  return sksIsolationTestAction_(input);
}
```

Simpan file. Jangan mengubah `doGet`, `doPost`, router legacy, atau fungsi lain.

Pastikan file baru `SISKOR_GAS_IsolationTest.gs` sudah ditambahkan ke project yang sama. Jangan aktifkan Script Properties atau membuat deployment sebelum seluruh kode ditinjau.
