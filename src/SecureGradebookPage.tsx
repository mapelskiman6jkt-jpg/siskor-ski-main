import React, { useState } from 'react';
import { ensureAnonymousAuth, linkCurrentWorkspaceToGoogle } from './lib/firebaseClient';
import { getGasClassGradebook, getGasSchoolMembershipSelf } from './lib/gasSecureClient';
import type { StudentGradeRow } from '../shared/types';

type Member = { schoolId: string; schoolName: string; role: 'school_admin' | 'teacher' | 'student' };

export default function SecureGradebookPage() {
  const [member, setMember] = useState<Member | null>(null);
  const [classId, setClassId] = useState('');
  const [className, setClassName] = useState('');
  const [students, setStudents] = useState<StudentGradeRow[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  React.useEffect(() => {
    void ensureAnonymousAuth().catch((e: unknown) => setError(e instanceof Error ? e.message : 'Sesi Firebase gagal disiapkan.'));
  }, []);

  const connect = async () => {
    setBusy(true); setError(''); setNotice('');
    try {
      await linkCurrentWorkspaceToGoogle();
      const result = await getGasSchoolMembershipSelf();
      if (!result.ok || !result.data || !['teacher', 'school_admin'].includes(result.data.role)) {
        throw new Error(result.error?.message || 'Akun tidak memiliki peran Guru atau School Admin.');
      }
      setMember(result.data);
      setNotice('Identitas dan keanggotaan sekolah diverifikasi oleh GAS.');
    } catch (e) { setError(e instanceof Error ? e.message : 'Verifikasi akun gagal.'); }
    finally { setBusy(false); }
  };

  const load = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!member) { setError('Verifikasi akun sekolah terlebih dahulu.'); return; }
    setBusy(true); setError(''); setNotice(''); setStudents([]);
    try {
      const result = await getGasClassGradebook(classId);
      if (!result.ok || !result.data) throw new Error(result.error?.message || 'Gradebook tidak dapat dimuat.');
      setClassName(result.data.className);
      setStudents(result.data.students || []);
      setNotice('Data kelas dimuat dari GAS. Tampilan ini hanya-baca.');
    } catch (e) { setError(e instanceof Error ? e.message : 'Gagal memuat Gradebook.'); }
    finally { setBusy(false); }
  };

  const detailUrl = (student: StudentGradeRow) => {
    const params = new URLSearchParams({ className, no: String(student.no), name: student.name });
    return 'student-detail.html?' + params.toString();
  };

  return <main className="min-h-screen bg-slate-50 px-4 py-8 text-slate-900">
    <div className="mx-auto max-w-6xl space-y-5">
      <header className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
        <p className="text-xs font-semibold uppercase tracking-wide text-teal-700">SISKOR-SKI · Tahap 4D · Staging</p>
        <h1 className="mt-1 text-2xl font-bold">Gradebook Aman</h1>
        <p className="mt-2 text-sm text-slate-600">Daftar nilai hanya ditampilkan setelah identitas Firebase dan penugasan kelas diverifikasi server. Tidak ada fungsi ubah nilai pada tahap ini.</p>
        <button type="button" disabled={busy} onClick={() => void connect()} className="mt-3 rounded-xl bg-teal-700 px-4 py-2.5 text-sm font-semibold text-white disabled:opacity-50">{member ? 'Verifikasi ulang akun' : 'Hubungkan Google & verifikasi sekolah'}</button>
        {member && <p className="mt-2 text-sm text-emerald-800">{member.schoolName || member.schoolId} · {member.role}</p>}
      </header>
      <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
        <form onSubmit={e => void load(e)} className="flex flex-wrap items-end gap-3">
          <label className="min-w-64 flex-1 text-sm font-medium">ID atau nama kelas
            <input value={classId} onChange={e => setClassId(e.target.value)} placeholder="Contoh: X-1" className="mt-1 w-full rounded-lg border border-slate-300 p-2.5" />
          </label>
          <button disabled={busy || !member || !classId.trim()} className="rounded-xl bg-slate-900 px-5 py-2.5 text-sm font-semibold text-white disabled:opacity-40">{busy ? 'Memuat…' : 'Tampilkan Gradebook'}</button>
        </form>
        <p className="mt-2 text-xs text-slate-500">Guru hanya dapat membaca kelas dengan penugasan aktif. School Admin hanya dapat membaca kelas dalam sekolahnya yang memiliki penugasan guru aktif.</p>
      </section>
      {error && <div role="alert" className="rounded-xl border border-rose-200 bg-rose-50 p-3 text-sm text-rose-800">{error}</div>}
      {notice && <div role="status" className="rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-800">{notice}</div>}
      {students.length > 0 && <section className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
        <div className="border-b border-slate-100 p-4"><h2 className="font-semibold">Kelas {className}</h2><p className="text-xs text-slate-500">{students.length} siswa · mode hanya-baca</p></div>
        <div className="overflow-x-auto"><table className="min-w-full text-sm">
          <thead className="bg-slate-50 text-left text-xs uppercase text-slate-500"><tr><th className="px-4 py-3">No.</th><th className="px-4 py-3">Nama Siswa</th><th className="px-4 py-3">Infografis 1</th><th className="px-4 py-3">Infografis 2</th><th className="px-4 py-3">Infografis 3</th><th className="px-4 py-3">ATS</th><th className="px-4 py-3">ASAS</th><th className="px-4 py-3">Rata-rata</th><th className="px-4 py-3">Detail</th></tr></thead>
          <tbody className="divide-y divide-slate-100">{students.map(student => <tr key={student.no + '_' + student.name}>
            <td className="px-4 py-3">{student.no}</td><td className="px-4 py-3 font-medium">{student.name}</td>
            {[student.inf1Score,student.inf2Score,student.inf3Score,student.atsScore,student.asasScore,student.raportAverage].map((score,index)=><td key={index} className="px-4 py-3">{score === null || score === undefined ? '—' : score}</td>)}
            <td className="px-4 py-3"><a className="font-semibold text-teal-700 underline" href={detailUrl(student)}>Buka</a></td>
          </tr>)}</tbody>
        </table></div>
      </section>}
      <footer className="text-center text-xs text-slate-500">Staging · belum mengubah nilai, data siswa, atau bukti pengumpulan.</footer>
    </div>
  </main>;
}
