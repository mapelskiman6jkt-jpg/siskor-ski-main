import { ensureAnonymousAuth } from './lib/firebaseClient';
import { getGasIdentitySelf } from './lib/gasSecureClient';

const root = document.getElementById('root');
if (!root) throw new Error('Elemen root tidak ditemukan.');

root.innerHTML = `
  <main style="max-width:680px;margin:32px auto;padding:20px;font-family:system-ui;color:#0f172a">
    <section style="border:1px solid #cbd5e1;border-radius:16px;padding:22px;box-shadow:0 8px 24px #0f172a12">
      <h1 style="font-size:22px;margin:0 0 8px">Diagnostik Identitas GAS</h1>
      <p style="color:#475569;line-height:1.5">Pemeriksaan baca-saja untuk memastikan GAS mengenali identitas Firebase yang sedang aktif. Tidak membaca atau mengubah spreadsheet.</p>
      <div id="session" style="background:#f1f5f9;padding:12px;border-radius:10px;font-size:13px;overflow-wrap:anywhere">Memeriksa sesi Firebase…</div>
      <button id="run" type="button" style="margin-top:16px;background:#0f766e;color:white;border:0;border-radius:9px;padding:12px 18px;font-weight:700;width:100%">Uji identitas ke GAS</button>
      <pre id="result" style="white-space:pre-wrap;overflow-wrap:anywhere;background:#f8fafc;border:1px solid #e2e8f0;border-radius:10px;padding:12px;margin-top:14px;font-size:13px">Belum diuji.</pre>
      <p style="font-size:12px;color:#64748b">Jangan bagikan token atau kredensial. Halaman ini hanya menampilkan UID/email hasil verifikasi, bukan token.</p>
    </section>
  </main>`;

const sessionEl = document.getElementById('session')!;
const resultEl = document.getElementById('result')!;
const button = document.getElementById('run') as HTMLButtonElement;

let firebaseUid = '';
ensureAnonymousAuth().then((user) => {
  firebaseUid = user.uid;
  const providers = user.providerData.map((p) => p.providerId);
  sessionEl.textContent = [
    'Sesi Firebase aktif',
    'UID sesi: ' + user.uid,
    'Email sesi: ' + (user.email || '(anonim/tidak ada email)'),
    'Provider: ' + (providers.join(', ') || 'anonymous'),
  ].join('\\n');
}).catch((error) => {
  sessionEl.textContent = 'Gagal menyiapkan sesi Firebase: ' + (error instanceof Error ? error.message : String(error));
  button.disabled = true;
});

button.addEventListener('click', async () => {
  button.disabled = true;
  button.textContent = 'Sedang menguji…';
  resultEl.textContent = 'Mengirim permintaan identitas ke GAS…';
  try {
    const response = await getGasIdentitySelf<any>();
    const data = response?.data;
    if (!response?.ok || !data?.uid) throw new Error('Respons GAS tidak memuat identitas terverifikasi.');
    const matches = String(data.uid) === firebaseUid;
    resultEl.textContent = [
      matches ? 'BERHASIL — IDENTITAS COCOK' : 'GAGAL — UID TIDAK COCOK',
      'UID Firebase: ' + firebaseUid,
      'UID terverifikasi GAS: ' + String(data.uid),
      'Email hasil verifikasi: ' + (data.email || '(tidak ada)'),
      'Email terverifikasi: ' + (data.emailVerified === true ? 'Ya' : 'Tidak'),
      'Provider: ' + ((data.providerIds || []).join(', ') || 'anonymous'),
      'Kesimpulan: ' + (matches ? 'GAS memverifikasi UID sesi Firebase yang sama.' : 'Jangan lanjut ke pengujian tenant; periksa konfigurasi akun.'),
    ].join('\\n');
  } catch (error) {
    resultEl.textContent = 'PENGUJIAN GAGAL\\n' + (error instanceof Error ? error.message : String(error)) +
      '\\n\\nBelum ada bukti bahwa browser berhasil berkomunikasi dengan endpoint secure_v2.';
  } finally {
    button.disabled = false;
    button.textContent = 'Uji ulang identitas ke GAS';
  }
});
