import { ensureAnonymousAuth } from './lib/firebaseClient';
import { GasSecureError, runGasIsolationTest } from './lib/gasSecureClient';

const root = document.getElementById('root');
if (!root) throw new Error('Elemen root tidak ditemukan.');

root.innerHTML = `
<main style="max-width:720px;margin:20px auto;padding:16px;font-family:system-ui;color:#0f172a">
 <section style="border:1px solid #cbd5e1;border-radius:16px;padding:18px;box-shadow:0 8px 24px #0f172a12">
  <h1 style="font-size:22px;margin:0 0 8px">Uji Isolasi Ruang Kerja GAS</h1>
  <p style="color:#475569;line-height:1.5">Halaman uji ini hanya bekerja jika modul test GAS diaktifkan dan diarahkan ke spreadsheet uji terpisah. Tidak memakai spreadsheet produksi.</p>
  <div id="session" style="background:#f1f5f9;padding:12px;border-radius:10px;font-size:13px;overflow-wrap:anywhere">Memeriksa sesi…</div>
  <label style="display:block;margin-top:14px;font-weight:650">URL deployment GAS khusus pengujian (/exec)</label>
  <input id="gasUrl" autocomplete="url" placeholder="https://script.google.com/macros/s/…/exec" style="box-sizing:border-box;width:100%;padding:12px;border:1px solid #94a3b8;border-radius:8px;font:inherit">
  <label style="display:block;margin-top:14px;font-weight:650">UID pengguna lain</label>
  <input id="otherUid" autocomplete="off" placeholder="Tempel UID sesi pengguna lain" style="box-sizing:border-box;width:100%;padding:12px;border:1px solid #94a3b8;border-radius:8px;font:inherit">
  <label style="display:block;margin-top:12px;font-weight:650">Kunci uji bersama</label>
  <input id="testKey" autocomplete="off" value="SISKOR_ISO_2026_A1" style="box-sizing:border-box;width:100%;padding:12px;border:1px solid #94a3b8;border-radius:8px;font:inherit">
  <div style="display:grid;grid-template-columns:1fr;gap:9px;margin-top:16px">
   <button id="own" style="background:#0f766e;color:white;border:0;border-radius:9px;padding:13px;font-weight:700">1. Simpan & baca ruang kerja sendiri</button>
   <button id="cross" style="background:#b45309;color:white;border:0;border-radius:9px;padding:13px;font-weight:700">2. Uji baca & tulis ruang kerja pengguna lain</button>
   <button id="cleanup" style="background:#475569;color:white;border:0;border-radius:9px;padding:13px;font-weight:700">3. Bersihkan data uji milik saya</button>
  </div>
  <pre id="result" style="white-space:pre-wrap;overflow-wrap:anywhere;background:#f8fafc;border:1px solid #e2e8f0;border-radius:10px;padding:12px;margin-top:14px;font-size:13px">Belum diuji.</pre>
  <p style="font-size:12px;color:#64748b">Jangan bagikan token. UID boleh dipakai untuk membandingkan sesi, tetapi jangan pernah mengirim ID token kepada siapa pun.</p>
 </section>
</main>`;

const sessionEl = document.getElementById('session')!;
const resultEl = document.getElementById('result')!;
const otherEl = document.getElementById('otherUid') as HTMLInputElement;
const gasUrlEl = document.getElementById('gasUrl') as HTMLInputElement;
const keyEl = document.getElementById('testKey') as HTMLInputElement;
const ownBtn = document.getElementById('own') as HTMLButtonElement;
const crossBtn = document.getElementById('cross') as HTMLButtonElement;
const cleanupBtn = document.getElementById('cleanup') as HTMLButtonElement;
let uid = '';
let ownValue = '';

function setBusy(busy: boolean) {
  [ownBtn, crossBtn, cleanupBtn].forEach((b) => b.disabled = busy || !uid);
}
function gasUrl() {
  const value = gasUrlEl.value.trim();
  if (!/^https:\/\/script\.google\.com\/macros\/s\/[^/]+\/exec(?:\?.*)?$/.test(value)) {
    throw new Error('Masukkan URL deployment GAS pengujian yang valid dan berakhiran /exec.');
  }
  return value;
}
function key() {
  const value = keyEl.value.trim();
  if (!/^[A-Za-z0-9_-]{8,80}$/.test(value)) throw new Error('Kunci uji harus 8-80 karakter alfanumerik.');
  return value;
}
function otherUid() {
  const value = otherEl.value.trim();
  if (!value || value === uid) throw new Error('Masukkan UID pengguna lain yang berbeda dari UID sesi ini.');
  return value;
}
function showError(error: unknown) {
  const e = error as any;
  return (e instanceof GasSecureError ? e.code + ': ' : '') + (e instanceof Error ? e.message : String(error));
}

setBusy(true);
ensureAnonymousAuth().then((user) => {
  uid = user.uid;
  ownValue = 'DATA_MILIK_' + uid;
  sessionEl.textContent = 'Firebase UID sesi ini: ' + uid + '\nProvider: ' + (user.providerData.map(p => p.providerId).join(', ') || 'anonymous');
  setBusy(false);
}).catch((error) => {
  sessionEl.textContent = 'Gagal menyiapkan Firebase: ' + showError(error);
});

ownBtn.addEventListener('click', async () => {
  setBusy(true);
  try {
    const testKey = key();
    await runGasIsolationTest('isolation_test_write', { testKey, targetUid: uid, testValue: ownValue }, gasUrl());
    const read: any = await runGasIsolationTest('isolation_test_read', { testKey, targetUid: uid }, gasUrl());
    const ok = read?.ok === true && read?.data?.found === true && read.data.value === ownValue;
    resultEl.textContent = ok
      ? 'LULUS — PENGGUNA DAPAT MENULIS DAN MEMBACA DATA MILIKNYA SENDIRI.\nUID: ' + uid + '\nNilai: ' + read.data.value
      : 'GAGAL — DATA MILIK SENDIRI TIDAK COCOK.\n' + JSON.stringify(read, null, 2);
  } catch (error) { resultEl.textContent = 'GAGAL\n' + showError(error); }
  finally { setBusy(false); }
});

crossBtn.addEventListener('click', async () => {
  setBusy(true);
  try {
    const testKey = key();
    const targetUid = otherUid();
    const outcomes: string[] = [];
    for (const operation of ['isolation_test_read', 'isolation_test_write'] as const) {
      try {
        await runGasIsolationTest(operation, {
          testKey, targetUid,
          ...(operation === 'isolation_test_write' ? { testValue: 'TIDAK_BOLEH_MENGUBAH_DATA_ORANG_LAIN' } : {})
        }, gasUrl());
        outcomes.push('GAGAL — ' + operation + ' ternyata diterima.');
      } catch (error) {
        const code = error instanceof GasSecureError ? error.code : '';
        outcomes.push(code === 'FORBIDDEN'
          ? 'LULUS — ' + operation + ' lintas UID ditolak (FORBIDDEN).'
          : 'GAGAL — ' + operation + ' ditolak dengan alasan tak terduga: ' + showError(error));
      }
    }
    const ownRead: any = await runGasIsolationTest('isolation_test_read', { testKey, targetUid: uid }, gasUrl());
    const unchanged = ownRead?.ok === true && ownRead?.data?.found === true && ownRead.data.value === ownValue;
    outcomes.push(unchanged
      ? 'LULUS — data milik sendiri tetap utuh setelah percobaan silang.'
      : 'GAGAL — data milik sendiri berubah/tidak ditemukan.');
    resultEl.textContent = outcomes.join('\n') + '\n\nUID sendiri: ' + uid + '\nUID target: ' + targetUid;
  } catch (error) { resultEl.textContent = 'GAGAL\n' + showError(error); }
  finally { setBusy(false); }
});

cleanupBtn.addEventListener('click', async () => {
  setBusy(true);
  try {
    const response: any = await runGasIsolationTest('isolation_test_cleanup', { testKey: key() }, gasUrl());
    const data = response?.data || {};
    resultEl.textContent = [
      'HASIL DIAGNOSTIK PEMBERSIHAN',
      'UID sesi: ' + (data.actorUid || uid),
      'Kunci uji: ' + (data.testKey || key()),
      'Baris data yang dipindai: ' + (data.scannedRows ?? 'tidak dilaporkan'),
      'Baris yang cocok dengan UID + kunci: ' + (data.matchedRows ?? 'tidak dilaporkan'),
      'Baris yang dilaporkan terhapus: ' + (data.deleted ?? 'tidak dilaporkan'),
      '',
      'Respons server lengkap:',
      JSON.stringify(response, null, 2)
    ].join('\\n');
  } catch (error) { resultEl.textContent = 'Pembersihan gagal\n' + showError(error); }
  finally { setBusy(false); }
});
