import React, { useState } from 'react';
import { ensureAnonymousAuth, linkCurrentWorkspaceToGoogle } from './lib/firebaseClient';
import { getGasSchoolMembershipSelf, getGasStudentDetail } from './lib/gasSecureClient';
import type { StudentGradeRow } from '../shared/types';

type Membership = { schoolId: string; schoolName: string; role: 'school_admin' | 'teacher' | 'student' };

export default function StudentDetailPage() {
  const [membership, setMembership] = useState<Membership | null>(null);
  const [accountReady, setAccountReady] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [className, setClassName] = useState(() => new URLSearchParams(window.location.search).get('className') || '');
  const [studentNo, setStudentNo] = useState(() => new URLSearchParams(window.location.search).get('no') || '1');
  const [studentName, setStudentName] = useState(() => new URLSearchParams(window.location.search).get('name') || '');
  const [student, setStudent] = useState<StudentGradeRow | null>(null);

  React.useEffect(() => {
    void ensureAnonymousAuth()
      .then((user) => setAccountReady(user.providerData.some((p) => p.providerId === 'google.com')))
      .catch((e: unknown) => setError(e instanceof Error ? e.message : 'Sesi Firebase gagal disiapkan.'));
  }, []);

  const connectAccount = async () => {
    setBusy(true); setError(''); setNotice('');
    try {
      await linkCurrentWorkspaceToGoogle();
      setAccountReady(true);
      const result = await getGasSchoolMembershipSelf();
      if (!result.ok || !result.data) throw new Error(result.error?.message || 'Keanggotaan sekolah tidak ditemukan.');
      if (result.data.role !== 'teacher' && result.data.role !== 'school_admin') {
        throw new Error('Halaman detail siswa hanya tersedia untuk Guru dan School Admin.');
      }
      setMembership(result.data);
      setNotice('Identitas Firebase dan keanggotaan sekolah berhasil diverifikasi oleh server.');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Gagal memverifikasi akun sekolah.');
    } finally { setBusy(false); }
  };

  const loadStudent = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!membership || (membership.role !== 'teacher' && membership.role !== 'school_admin')) {
      setError('Hubungkan akun dan verifikasi keanggotaan sekolah terlebih dahulu.');
      return;
    }
    const no = Number(studentNo);
    const name = studentName.trim();
    const cls = className.trim();
    if (!Number.isSafeInteger(no) || no < 1 || !name || !cls) {
      setError('Kelas, nomor urut, dan nama siswa wajib diisi dengan benar.');
      return;
    }
    setBusy(true); setError(''); setNotice(''); setStudent(null);
    try {
      const result = await getGasStudentDetail(cls, `${no}_${name}`);
      if (!result.ok || !result.data?.student) throw new Error(result.error?.message || 'Detail siswa tidak ditemukan.');
      setStudent(result.data.student);
      setNotice('Detail berhasil dibaca dari GAS. Tidak ada data yang diubah.');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Gagal mengambil detail siswa.');
    } finally { setBusy(false); }
  };

  const score = (value: number | null | undefined) => value === null || value === undefined ? '—' : String(value);

  return <main className="min-h-screen bg-slate-50 px-4 py-8 text-slate-900">
    <div className="mx-auto max-w-3xl space-y-5">
      <header className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
        <p className="text-xs font-semibold uppercase tracking-wide text-teal-700">SISKOR-SKI · Tahap 4C · Staging</p>
        <h1 className="mt-1 text-2xl font-bold">Detail Siswa</h1>
        <p className="mt-2 text-sm text-slate-600">Akses hanya diberikan setelah Firebase memverifikasi identitas dan GAS memeriksa keanggotaan serta penugasan kelas. Halaman ini hanya membaca data.</p>
      </header>

      <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
        <h2 className="font-semibold">1. Verifikasi akun sekolah</h2>
        <p className="mt-1 text-sm text-slate-600">{accountReady ? 'Akun Google telah terhubung ke sesi Firebase.' : 'Hubungkan akun Google agar identitas dapat diverifikasi.'}</p>
        <button type="button" disabled={busy} onClick={() => void connectAccount()} className="mt-3 rounded-xl bg-teal-700 px-4 py-2.5 text-sm font-semibold text-white disabled:opacity-50">
          {busy ? 'Memproses…' : membership ? 'Verifikasi ulang keanggotaan' : 'Hubungkan Google & verifikasi sekolah'}
        </button>
        {membership && <div className="mt-3 rounded-xl bg-emerald-50 p-3 text-sm text-emerald-900"><b>{membership.schoolName || membership.schoolId}</b><br/>Peran terverifikasi: {membership.role}</div>}
      </section>

      <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
        <h2 className="font-semibold">2. Cari detail siswa</h2>
        <form onSubmit={(e) => void loadStudent(e)} className="mt-3 grid gap-3 sm:grid-cols-3">
          <label className="text-sm font-medium">Kelas<input value={className} onChange={e => setClassName(e.target.value)} placeholder="X-1" className="mt-1 w-full rounded-lg border border-slate-300 p-2.5" /></label>
          <label className="text-sm font-medium">Nomor siswa<input type="number" min="1" step="1" value={studentNo} onChange={e => setStudentNo(e.target.value)} className="mt-1 w-full rounded-lg border border-slate-300 p-2.5" /></label>
          <label className="text-sm font-medium">Nama siswa<input value={studentName} onChange={e => setStudentName(e.target.value)} placeholder="Nama sesuai roster" className="mt-1 w-full rounded-lg border border-slate-300 p-2.5" /></label>
          <button disabled={busy || !membership} className="rounded-xl bg-slate-900 px-4 py-2.5 text-sm font-semibold text-white disabled:opacity-40 sm:col-span-3">{busy ? 'Memuat…' : 'Ambil detail siswa'}</button>
        </form>
        <p className="mt-2 text-xs text-slate-500">Nomor dan nama harus sama dengan roster kelas. Server tetap memeriksa penugasan guru; mengubah isian di browser tidak menambah hak akses.</p>
      </section>

      {error && <div role="alert" className="rounded-xl border border-rose-200 bg-rose-50 p-3 text-sm text-rose-800">{error}</div>}
      {notice && <div role="status" className="rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-800">{notice}</div>}

      {student && <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div><h2 className="text-lg font-bold">{student.name}</h2><p className="text-sm text-slate-500">No. {student.no} · NIS {student.nis || '—'} · {className}</p></div>
          <span className="rounded-full bg-teal-50 px-3 py-1 text-xs font-semibold text-teal-800">Data server</span>
        </div>
        <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
          {[['Infografis 1',student.inf1Score],['Infografis 2',student.inf2Score],['Infografis 3',student.inf3Score],['Nilai ATS',student.atsScore],['Nilai ASAS',student.asasScore],['Rata-rata',student.raportAverage]].map(([label,value]) => <div key={String(label)} className="rounded-xl bg-slate-50 p-3"><p className="text-xs text-slate-500">{label}</p><p className="mt-1 text-xl font-bold">{score(value as number | null)}</p></div>)}
        </div>
        <h3 className="mt-5 font-semibold">Bukti pengumpulan ({student.submissions.length})</h3>
        <div className="mt-2 divide-y divide-slate-100">
          {student.submissions.map((sub) => <article key={sub.id} className="py-3 text-sm">
            <p className="font-medium">{sub.sourceFileName || sub.fileName || sub.id}</p>
            <p className="mt-1 text-xs text-slate-500">{sub.submissionTimestampWIB || sub.timestampDisplayWIB || 'Waktu belum terverifikasi'} · {sub.eligibilityStatus}</p>
            {sub.sourceUrl && <a href={sub.sourceUrl} target="_blank" rel="noreferrer" className="mt-1 inline-block text-teal-700 underline">Buka bukti</a>}
            {sub.aiFeedback && <p className="mt-1 text-xs text-slate-600">{sub.aiFeedback}</p>}
          </article>)}
          {student.submissions.length === 0 && <p className="py-3 text-sm text-slate-500">Belum ada bukti pengumpulan.</p>}
        </div>
      </section>}
      <footer className="text-center text-xs text-slate-500">Lingkungan staging. Tidak melakukan perubahan nilai, bukti, atau data produksi.</footer>
    </div>
  </main>;
}
