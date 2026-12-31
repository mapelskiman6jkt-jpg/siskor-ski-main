import React, { useCallback, useEffect, useState } from 'react';
import { ensureAnonymousAuth, linkCurrentWorkspaceToGoogle } from './lib/firebaseClient';
import { apiGetJson, apiPostJson } from './lib/apiClient';
import * as XLSX from 'xlsx';

type ApiEnvelope<T> = { ok: boolean; data: T; error?: string };
type SchoolMe = { schoolId: string; schoolName: string; role: 'school_admin' | 'teacher' | 'student' };
type Invite = {
  inviteId: string;
  role: 'teacher' | 'student';
  status: 'active' | 'revoked' | string;
  createdAt: string | null;
  expiresAt: string | null;
  maxUses: number;
  useCount: number;
  version: number;
};
type InviteLink = { inviteId: string; schoolName: string; role: string; url: string; expiresAt: string; maxUses?: number };

function PageShell({ children }: { children: React.ReactNode }) {
  return <main className="min-h-screen bg-slate-50 px-4 py-8 text-slate-900 sm:py-12">
    <div className="mx-auto w-full max-w-3xl">{children}</div>
  </main>;
}

function ErrorText({ value }: { value: string }) {
  return value ? <div role="alert" className="rounded-xl border border-rose-200 bg-rose-50 p-3 text-sm text-rose-800">{value}</div> : null;
}

export function SchoolJoinPage({ inviteId }: { inviteId: string }) {
  const [token, setToken] = useState('');
  const [busy, setBusy] = useState(true);
  const [done, setDone] = useState(false);
  const [verifiedIdentity, setVerifiedIdentity] = useState(false);
  const [linkingGoogle, setLinkingGoogle] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    const params = new URLSearchParams(window.location.hash.replace(/^#/, ''));
    const inviteToken = params.get('token') || '';
    setToken(inviteToken);
    void ensureAnonymousAuth()
      .then((user) => {
        setVerifiedIdentity(
          user.emailVerified &&
          user.providerData.some((provider) => provider.providerId === 'google.com')
        );
        setBusy(false);
      })
      .catch((e: unknown) => {
        setError(e instanceof Error ? e.message : 'Sesi tidak dapat disiapkan. Muat ulang halaman.');
        setBusy(false);
      });
  }, []);

  const connectGoogle = async () => {
    setLinkingGoogle(true);
    setError('');
    try {
      await linkCurrentWorkspaceToGoogle();
      const user = await ensureAnonymousAuth();
      setVerifiedIdentity(
        user.emailVerified &&
        user.providerData.some((provider) => provider.providerId === 'google.com')
      );
      if (!user.emailVerified) {
        setError('Google terhubung, tetapi email belum terverifikasi. Verifikasi email lalu muat ulang halaman.');
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Gagal menghubungkan akun Google.');
    } finally {
      setLinkingGoogle(false);
    }
  };

  const redeem = async () => {
    if (!token || !inviteId) {
      setError('Tautan undangan tidak lengkap. Minta tautan baru kepada administrator sekolah.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      const result = await apiPostJson<ApiEnvelope<{ schoolName?: string; role: string; alreadyMember: boolean }>>(
        '/api/school-tenant/redeem', { inviteId, token }
      );
      if (!result.ok) throw new Error(result.error || 'Undangan tidak dapat digunakan.');
      setDone(true);
      window.history.replaceState(null, '', window.location.pathname);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Gagal memproses undangan.');
    } finally {
      setBusy(false);
    }
  };

  return <PageShell>
    <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm sm:p-8">
      <div className="mb-5 inline-flex rounded-full bg-teal-50 px-3 py-1 text-sm font-semibold text-teal-800">SISKOR-SKI · Pendaftaran Sekolah</div>
      <h1 className="text-2xl font-bold tracking-tight">Gabung ke sekolah</h1>
      <p className="mt-2 text-sm leading-6 text-slate-600">Tautan ini menghubungkan akun Anda ke sekolah yang menerbitkan undangan. Peran dan sekolah ditentukan oleh server, bukan oleh pilihan pada perangkat.</p>
      {done ? <div className="mt-6 rounded-xl border border-emerald-200 bg-emerald-50 p-4 text-emerald-900">
        <h2 className="font-semibold">Undangan berhasil diproses.</h2>
        <p className="mt-1 text-sm">Keanggotaan sekolah Anda sudah tercatat. Anda dapat kembali ke halaman utama SISKOR-SKI.</p>
        <a className="mt-4 inline-flex rounded-lg bg-emerald-700 px-4 py-2 text-sm font-semibold text-white" href="/">Buka SISKOR-SKI</a>
      </div> : <>
        <div className="mt-6 rounded-xl bg-slate-50 p-4 text-sm text-slate-700">
          {busy ? 'Menyiapkan sesi...' : !token ? 'Token tidak ditemukan pada tautan ini. Minta administrator membuat atau membagikan ulang tautan undangan.' : verifiedIdentity ? 'Akun Google dengan email terverifikasi siap digunakan untuk bergabung.' : 'Undangan terdeteksi. Sebelum bergabung, hubungkan akun Google dengan email terverifikasi agar keanggotaan terikat pada identitas yang dapat dipulihkan.'}
        </div>
        <ErrorText value={error} />
        {!verifiedIdentity && <button disabled={busy || linkingGoogle || !token} onClick={() => void connectGoogle()} className="mt-5 w-full rounded-xl border border-teal-700 px-4 py-3 font-semibold text-teal-800 disabled:opacity-50">
          {linkingGoogle ? 'Menghubungkan Google...' : 'Hubungkan akun Google terverifikasi'}
        </button>}
        <button disabled={busy || !token || !verifiedIdentity} onClick={() => void redeem()} className="mt-3 w-full rounded-xl bg-teal-700 px-4 py-3 font-semibold text-white disabled:cursor-not-allowed disabled:opacity-50">
          {busy ? 'Memproses...' : 'Konfirmasi dan gabung sekolah'}
        </button>
      </>}
    </section>
  </PageShell>;
}

export function SchoolAdminInvitesPage() {
  const [me, setMe] = useState<SchoolMe | null>(null);
  const [invites, setInvites] = useState<Invite[]>([]);
  const [role, setRole] = useState<'teacher' | 'student'>('teacher');
  const [days, setDays] = useState(7);
  const [maxUses, setMaxUses] = useState(1);
  const [latestLink, setLatestLink] = useState<InviteLink | null>(null);
  const [busy, setBusy] = useState(true);
  const [workingId, setWorkingId] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const load = useCallback(async () => {
    setBusy(true);
    setError('');
    try {
      await ensureAnonymousAuth();
      const [meResult, inviteResult] = await Promise.all([
        apiGetJson<ApiEnvelope<SchoolMe>>('/api/school-tenant/me'),
        apiGetJson<ApiEnvelope<Invite[]>>('/api/school-tenant/invites')
      ]);
      if (!meResult.ok || meResult.data.role !== 'school_admin') throw new Error('Akun ini bukan School Admin aktif.');
      setMe(meResult.data);
      setInvites(inviteResult.data || []);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Gagal memuat data sekolah.');
    } finally {
      setBusy(false);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  const createInvite = async () => {
    setWorkingId('create'); setError(''); setNotice(''); setLatestLink(null);
    try {
      const result = await apiPostJson<ApiEnvelope<InviteLink>>('/api/school-tenant/invites', {
        role, expiresInDays: days, maxUses
      });
      if (!result.ok) throw new Error(result.error || 'Gagal membuat undangan.');
      setLatestLink(result.data);
      setNotice('Tautan baru berhasil dibuat. Salin dan bagikan tautan ini; token tidak akan ditampilkan lagi setelah halaman ditutup.');
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Gagal membuat undangan.');
    } finally { setWorkingId(''); }
  };

  const regenerate = async (id: string) => {
    setWorkingId(id); setError(''); setNotice(''); setLatestLink(null);
    try {
      const result = await apiPostJson<ApiEnvelope<InviteLink>>(`/api/school-tenant/invites/${encodeURIComponent(id)}/regenerate`, {});
      if (!result.ok) throw new Error(result.error || 'Gagal membuat ulang tautan.');
      setLatestLink(result.data);
      setNotice('Tautan lama langsung tidak berlaku. Bagikan tautan pengganti yang baru ditampilkan.');
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Gagal membuat ulang tautan.');
    } finally { setWorkingId(''); }
  };

  const revoke = async (id: string) => {
    if (!window.confirm('Cabut undangan ini? Tautan tidak akan dapat digunakan lagi.')) return;
    setWorkingId(id); setError(''); setNotice('');
    try {
      const result = await apiPostJson<ApiEnvelope<{ status: string }>>(`/api/school-tenant/invites/${encodeURIComponent(id)}/revoke`, {});
      if (!result.ok) throw new Error(result.error || 'Gagal mencabut undangan.');
      setNotice('Undangan berhasil dicabut.');
      if (latestLink?.inviteId === id) setLatestLink(null);
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Gagal mencabut undangan.');
    } finally { setWorkingId(''); }
  };

  const copyLink = async () => {
    if (!latestLink?.url) return;
    try {
      await navigator.clipboard.writeText(latestLink.url);
      setNotice('Tautan berhasil disalin.');
    } catch {
      setNotice('Salin tautan secara manual dari kotak teks di bawah.');
    }
  };

  return <PageShell>
    <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm sm:p-8">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <span className="rounded-full bg-teal-50 px-3 py-1 text-sm font-semibold text-teal-800">SISKOR-SKI · Panel Sekolah</span>
        <div className="flex flex-wrap gap-3"><a href="/school-admin/roster-review" className="text-sm font-medium text-teal-700 underline">Periksa roster</a><a href="/school-admin/roster-preview" className="text-sm font-medium text-teal-700 underline">Pratinjau roster</a><a href="/school-admin/student-activation" className="text-sm font-medium text-teal-700 underline">Aktivasi siswa</a><a href="/" className="text-sm font-medium text-teal-700 underline">Halaman utama</a></div>
      </div>
      <h1 className="mt-4 text-2xl font-bold">Kelola tautan pendaftaran</h1>
      <p className="mt-2 text-sm text-slate-600">Tautan undangan umum saat ini hanya untuk guru. Akun siswa akan diaktifkan melalui pencocokan roster agar tidak salah terikat ke data siswa lain.</p>
      {me && <div className="mt-5 rounded-xl bg-slate-50 p-4"><div className="text-xs font-medium uppercase tracking-wide text-slate-500">Sekolah aktif</div><div className="mt-1 font-semibold">{me.schoolName}</div><div className="text-xs text-slate-500">Peran: School Admin</div></div>}
      <ErrorText value={error} />
      {notice && <div role="status" className="mt-3 rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-800">{notice}</div>}
      <div className="mt-6 grid gap-3 rounded-xl border border-slate-200 p-4 sm:grid-cols-3">
        <label className="text-sm font-medium">Peran undangan
          <select value={role} onChange={e => setRole(e.target.value as 'teacher' | 'student')} className="mt-1 w-full rounded-lg border border-slate-300 bg-white p-2.5">
            <option value="teacher">Guru</option><option value="student" disabled>Siswa — menunggu aktivasi berbasis roster</option>
          </select>
        </label>
        <label className="text-sm font-medium">Berlaku (hari)
          <input type="number" min={1} max={30} value={days} onChange={e => setDays(Math.max(1, Math.min(30, Number(e.target.value) || 1)))} className="mt-1 w-full rounded-lg border border-slate-300 p-2.5" />
        </label>
        <label className="text-sm font-medium">Maks. penggunaan
          <input type="number" min={1} max={5000} value={maxUses} onChange={e => setMaxUses(Math.max(1, Math.min(5000, Number(e.target.value) || 1)))} className="mt-1 w-full rounded-lg border border-slate-300 p-2.5" />
        </label>
        <button onClick={() => void createInvite()} disabled={!!workingId || busy} className="rounded-xl bg-teal-700 px-4 py-3 text-sm font-semibold text-white disabled:opacity-50 sm:col-span-3">
          {workingId === 'create' ? 'Membuat...' : 'Buat tautan undangan'}
        </button>
      </div>
      {latestLink && <div className="mt-5 rounded-xl border border-teal-200 bg-teal-50 p-4">
        <div className="font-semibold text-teal-950">Tautan undangan baru · {latestLink.role === 'teacher' ? 'Guru' : 'Siswa'}</div>
        <textarea readOnly value={latestLink.url} rows={3} className="mt-3 w-full break-all rounded-lg border border-teal-200 bg-white p-3 text-xs text-slate-800" />
        <button onClick={() => void copyLink()} className="mt-3 rounded-lg bg-teal-800 px-4 py-2 text-sm font-semibold text-white">Salin tautan</button>
        <p className="mt-2 text-xs text-teal-900">Simpan tautan sekarang. Token rahasia hanya diberikan saat pembuatan atau regenerasi.</p>
      </div>}
      <div className="mt-7">
        <div className="flex items-center justify-between"><h2 className="font-semibold">Riwayat undangan</h2><button onClick={() => void load()} className="text-sm font-medium text-teal-700 underline">Muat ulang</button></div>
        {busy ? <p className="py-5 text-sm text-slate-500">Memuat data...</p> : invites.length === 0 ? <p className="py-5 text-sm text-slate-500">Belum ada undangan.</p> :
          <div className="mt-3 space-y-3">{invites.map(invite => <article key={invite.inviteId} className="rounded-xl border border-slate-200 p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div><div className="font-semibold">{invite.role === 'teacher' ? 'Guru' : 'Siswa'}</div><div className="mt-1 text-xs text-slate-500">ID: {invite.inviteId}</div></div>
              <span className={`rounded-full px-2.5 py-1 text-xs font-semibold ${invite.status === 'active' ? 'bg-emerald-100 text-emerald-800' : 'bg-slate-100 text-slate-600'}`}>{invite.status === 'active' ? 'Aktif' : invite.status}</span>
            </div>
            <div className="mt-3 grid grid-cols-2 gap-2 text-xs text-slate-600">
              <div>Penggunaan: {invite.useCount}/{invite.maxUses}</div>
              <div>Kedaluwarsa: {invite.expiresAt ? new Date(invite.expiresAt).toLocaleString('id-ID') : '—'}</div>
            </div>
            {invite.status === 'active' && <div className="mt-3 flex flex-wrap items-center gap-2">
              {invite.useCount < invite.maxUses && <button disabled={!!workingId} onClick={() => void regenerate(invite.inviteId)} className="rounded-lg border border-teal-700 px-3 py-2 text-xs font-semibold text-teal-800 disabled:opacity-50">{workingId === invite.inviteId ? 'Memproses...' : 'Buat ulang tautan'}</button>}
              {invite.useCount >= invite.maxUses && <span className="text-xs text-amber-700">Kuota undangan habis · buat undangan baru</span>}
              <button disabled={!!workingId} onClick={() => void revoke(invite.inviteId)} className="rounded-lg border border-rose-300 px-3 py-2 text-xs font-semibold text-rose-700 disabled:opacity-50">Cabut</button>
            </div>}
          </article>)}</div>}
      </div>
    </section>
  </PageShell>;
}


type PreviewStudent = {
  rowIndex: number; no: number; name: string; nis: string | null;
  normalizedNis: string | null; status: 'candidate' | 'needs_review' | 'invalid'; issues: string[];
};
type PreviewClass = {
  sourceIndex: number; className: string; normalizedClassKey: string;
  status: 'ready_for_admin_review' | 'needs_review' | 'invalid';
  students: PreviewStudent[]; issues: string[];
};
type RosterPreview = {
  ok: boolean; mode: 'read_only_preview'; canWriteFirestore: false;
  canIssueActivationCodes: false; requiresSchoolAdminApproval: true;
  classes: PreviewClass[]; errors: string[];
  summary: { classCount: number; studentCount: number; invalidClassCount: number;
    invalidStudentCount: number; duplicateNisCount: number; duplicateStudentNumberCount: number };
};
type PendingRosterImport = {
  importId: string; status: 'pending_review'; alreadyCreated: boolean;
  createdAt: string;
  summary: RosterPreview['summary'];
};

function normalizeHeader(value: unknown): string {
  return String(value ?? '').normalize('NFKC').trim().toLocaleLowerCase('id-ID')
    .replace(/[.\\s_-]+/g, '');
}

function toPositiveInteger(value: unknown): number {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value > 0) return value;
  const parsed = Number(String(value ?? '').trim());
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : 0;
}

function workbookToRosterRows(workbook: XLSX.WorkBook): { rosters: unknown[]; warnings: string[] } {
  const rosters: unknown[] = [];
  const warnings: string[] = [];
  workbook.SheetNames.forEach((sheetName) => {
    const sheet = workbook.Sheets[sheetName];
    const rows = XLSX.utils.sheet_to_json<unknown[]>(sheet, { header: 1, defval: '', raw: false });
    let headerIndex = -1;
    let noColumn = -1;
    let nameColumn = -1;
    let nisColumn = -1;
    let classColumn = -1;

    for (let index = 0; index < Math.min(rows.length, 30); index += 1) {
      const cells = (rows[index] || []).map(normalizeHeader);
      const foundName = cells.findIndex((value) => ['nama', 'namasiswa', 'namalengkap'].includes(value));
      const foundNo = cells.findIndex((value) => ['no', 'nomor', 'nomorurut', 'nourut'].includes(value));
      const foundNis = cells.findIndex((value) => value === 'nis' || value === 'nisn');
      const foundClass = cells.findIndex((value) => value === 'kelas' || value === 'rombel');
      if (foundName >= 0 && (foundNo >= 0 || foundNis >= 0)) {
        headerIndex = index; noColumn = foundNo; nameColumn = foundName;
        nisColumn = foundNis; classColumn = foundClass; break;
      }
    }

    if (headerIndex < 0) {
      warnings.push('Sheet "' + sheetName + '": header Nama serta No atau NIS tidak ditemukan.');
      return;
    }

    const students: Array<{ no: number; name: string; nis?: string }> = [];
    let sheetClassName = '';
    for (let rowIndex = headerIndex + 1; rowIndex < rows.length; rowIndex += 1) {
      const row = rows[rowIndex] || [];
      const name = String(row[nameColumn] ?? '').trim();
      const rawNo = noColumn >= 0 ? row[noColumn] : students.length + 1;
      const no = toPositiveInteger(rawNo);
      const rawNis = nisColumn >= 0 ? row[nisColumn] : '';
      const nis = rawNis === '' || rawNis === null || rawNis === undefined ? undefined : String(rawNis).trim();
      const rowClass = classColumn >= 0 ? String(row[classColumn] ?? '').trim() : '';
      if (rowClass && !sheetClassName) sheetClassName = rowClass;
      if (!name && !nis && !no) continue;
      students.push({ no, name, ...(nis ? { nis } : {}) });
    }

    const className = sheetClassName || sheetName.trim();
    if (!className || /^sheet\\d+$/i.test(className)) {
      warnings.push('Sheet "' + sheetName + '": nama kelas belum jelas; ubah nama sheet atau isi kolom Kelas.');
      return;
    }
    if (students.length === 0) {
      warnings.push('Sheet "' + sheetName + '": tidak ada baris siswa yang terbaca.');
      return;
    }
    rosters.push({ className, students });
  });
  return { rosters, warnings };
}


type RosterImportListItem = {
  importId: string; status: string; createdAt: string | null;
  createdByUid: string; classCount: number; rowCount: number;
  summary: RosterPreview['summary'];
};
type RosterImportDetail = RosterImportListItem & {
  preview: RosterPreview;
  approval: { approvedByUid: string; approvedAt: string } | null;
  rejection: { rejectedByUid: string; rejectedAt: string; reason: string } | null;
  published?: { publishedByUid: string; publishedAt: string; classCount: number; studentCount: number } | null;
  correctionRevision?: number;
  correctionHistory?: Array<{ revision: number; correctedByUid: string; correctedAt: string | null; payloadHash: string }>;
};

export function SchoolAdminRosterReviewPage() {
  const [items, setItems] = useState<RosterImportListItem[]>([]);
  const [selected, setSelected] = useState<RosterImportDetail | null>(null);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(true);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const load = useCallback(async () => {
    setBusy(true); setError('');
    try {
      await ensureAnonymousAuth();
      const result = await apiGetJson<ApiEnvelope<RosterImportListItem[]>>('/api/school-roster/imports');
      if (!result.ok) throw new Error(result.error || 'Gagal memuat daftar roster.');
      setItems(result.data || []);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Gagal memuat daftar pemeriksaan roster.');
    } finally { setBusy(false); }
  }, []);

  useEffect(() => { void load(); }, [load]);

  const openDetail = async (importId: string) => {
    setWorking(true); setError(''); setNotice('');
    try {
      const result = await apiGetJson<ApiEnvelope<RosterImportDetail>>('/api/school-roster/imports/' + encodeURIComponent(importId));
      if (!result.ok) throw new Error(result.error || 'Gagal memuat detail roster.');
      setSelected(result.data);
      setReason('');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Gagal memuat detail roster.');
    } finally { setWorking(false); }
  };

  const updateClassName = (classIndex: number, className: string) => {
    setSelected((current) => current ? ({
      ...current,
      preview: { ...current.preview, classes: current.preview.classes.map((cls, index) =>
        index === classIndex ? { ...cls, className } : cls
      ) },
    }) : current);
  };

  const updateStudent = (classIndex: number, rowIndex: number, field: 'no' | 'name' | 'nis', value: string) => {
    setSelected((current) => current ? ({
      ...current,
      preview: { ...current.preview, classes: current.preview.classes.map((cls, index) =>
        index !== classIndex ? cls : {
          ...cls,
          students: cls.students.map((student) => student.rowIndex !== rowIndex ? student : {
            ...student,
            [field]: field === 'no' ? (value.trim() ? Number(value) : 0) : field === 'nis' ? (value.trim() || null) : value,
          }),
        }
      ) },
    }) : current);
  };

  const saveCorrections = async () => {
    if (!selected || working) return;
    const rosters = selected.preview.classes.map((cls) => ({
      className: cls.className,
      students: cls.students.map((student) => ({
        no: student.no,
        name: student.name,
        ...(student.nis ? { nis: student.nis } : {}),
      })),
    }));
    setWorking(true); setError(''); setNotice('');
    try {
      const result = await apiPostJson<ApiEnvelope<{ correctionRevision: number }>>(
        '/api/school-roster/imports/' + encodeURIComponent(selected.importId) + '/corrections',
        { rosters, expectedRevision: selected.correctionRevision || 0 }
      );
      if (!result.ok) throw new Error(result.error || 'Koreksi roster gagal disimpan.');
      await openDetail(selected.importId);
      setNotice('Koreksi tersimpan dan diperiksa ulang oleh server. Riwayat revisi: ' + result.data.correctionRevision + '.');
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Gagal menyimpan koreksi roster.');
    } finally { setWorking(false); }
  };

  const canApprove = !!selected && selected.preview.ok &&
    selected.preview.classes.every((cls) => cls.status === 'ready_for_admin_review' &&
      cls.students.every((student) => student.status === 'candidate')) &&
    !selected.preview.summary.invalidClassCount && !selected.preview.summary.invalidStudentCount &&
    !selected.preview.summary.duplicateNisCount && !selected.preview.summary.duplicateStudentNumberCount;

  const publishRoster = async () => {
    if (!selected || working || selected.status !== 'approved') return;
    const confirmed = window.confirm(
      'Terbitkan roster awal sekolah ini menjadi data kelas dan siswa kanonis? Tindakan ini tidak membuat akun siswa atau mengaktifkan akses tugas. Publikasi awal hanya dapat dilakukan jika sekolah belum memiliki roster kanonis.'
    );
    if (!confirmed) return;
    setWorking(true); setError(''); setNotice('');
    try {
      const result = await apiPostJson<ApiEnvelope<{ classCount: number; studentCount: number; alreadyPublished: boolean }>>(
        '/api/school-roster/imports/' + encodeURIComponent(selected.importId) + '/publish', {}
      );
      if (!result.ok) throw new Error(result.error || 'Publikasi roster gagal.');
      setNotice('Roster kanonis berhasil diterbitkan: ' + result.data.classCount + ' kelas dan ' + result.data.studentCount + ' siswa. Akun siswa belum diaktifkan.');
      await openDetail(selected.importId);
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Gagal menerbitkan roster sekolah.');
    } finally { setWorking(false); }
  };

  const decide = async (decision: 'approved' | 'rejected') => {
    if (!selected || working) return;
    if (decision === 'rejected' && reason.trim().length < 5) {
      setError('Alasan penolakan wajib diisi minimal 5 karakter.');
      return;
    }
    if (decision === 'approved' && !canApprove) {
      setError('Roster masih memiliki data tidak valid dan belum dapat disetujui.');
      return;
    }
    const confirmation = decision === 'approved'
      ? window.confirm('Setujui hasil pemeriksaan roster ini? Persetujuan hanya mengubah status impor; belum membuat data kelas/siswa resmi.')
      : window.confirm('Tolak paket roster ini dengan alasan yang tercantum?');
    if (!confirmation) return;
    setWorking(true); setError(''); setNotice('');
    try {
      const result = await apiPostJson<ApiEnvelope<{ importId: string; status: string }>>(
        '/api/school-roster/imports/' + encodeURIComponent(selected.importId) + '/decision',
        { decision, reason: reason.trim() }
      );
      if (!result.ok) throw new Error(result.error || 'Keputusan gagal disimpan.');
      if (decision === 'approved') {
        setNotice('Pemeriksaan disetujui. Periksa kembali paket ini, lalu gunakan tombol publikasi untuk membuat data kelas/siswa kanonis.');
        await openDetail(selected.importId);
      } else {
        setNotice('Paket roster ditolak dan alasan penolakan tercatat.');
        setSelected(null);
      }
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Gagal menyimpan keputusan.');
    } finally { setWorking(false); }
  };

  return <PageShell>
    <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm sm:p-8">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <span className="rounded-full bg-teal-50 px-3 py-1 text-sm font-semibold text-teal-800">SISKOR-SKI · Panel Sekolah</span>
        <div className="flex flex-wrap gap-3">
          <a href="/school-admin/roster-preview" className="text-sm font-medium text-teal-700 underline">Pratinjau roster</a>
          <a href="/school-admin/invites" className="text-sm font-medium text-teal-700 underline">Kelola undangan</a>
        </div>
      </div>
      <h1 className="mt-4 text-2xl font-bold">Pemeriksaan roster sekolah</h1>
      <p className="mt-2 text-sm text-slate-600">Periksa dan koreksi nama kelas, nomor siswa, nama siswa, serta NIS sebelum keputusan. Koreksi hanya mengubah snapshot pemeriksaan, bukan roster resmi.</p>
      <ErrorText value={error} />
      {notice && <div role="status" className="mt-3 rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-800">{notice}</div>}
      <div className="mt-5 flex items-center justify-between gap-3">
        <h2 className="font-semibold">Menunggu pemeriksaan</h2>
        <button onClick={() => void load()} disabled={busy || working} className="rounded-lg border border-slate-300 px-3 py-2 text-sm">Muat ulang</button>
      </div>
      {busy ? <p className="mt-3 text-sm text-slate-500">Memuat daftar...</p> :
        items.length === 0 ? <p className="mt-3 rounded-xl bg-slate-50 p-4 text-sm text-slate-600">Belum ada paket roster yang menunggu pemeriksaan.</p> :
        <div className="mt-3 space-y-2">{items.map((item) => <button key={item.importId} onClick={() => void openDetail(item.importId)} disabled={working} className="w-full rounded-xl border border-slate-200 p-4 text-left hover:bg-slate-50">
          <div className="flex flex-wrap items-center justify-between gap-2"><strong>{item.classCount} kelas · {item.rowCount} siswa</strong><span className={`rounded-full px-2 py-1 text-xs ${item.status === 'published' ? 'bg-emerald-50 text-emerald-800' : item.status === 'approved' ? 'bg-sky-50 text-sky-800' : item.status === 'rejected' ? 'bg-rose-50 text-rose-800' : 'bg-amber-50 text-amber-800'}`}>{item.status === 'published' ? 'Sudah diterbitkan' : item.status === 'approved' ? 'Disetujui · belum diterbitkan' : item.status === 'rejected' ? 'Ditolak' : 'Menunggu pemeriksaan'}</span></div>
          <p className="mt-1 break-all text-xs text-slate-500">ID: {item.importId}</p>
          <p className="mt-1 text-xs text-slate-500">Diajukan: {item.createdAt ? new Date(item.createdAt).toLocaleString('id-ID') : 'Waktu tidak tersedia'}</p>
          <p className="mt-1 text-xs text-slate-600">NIS duplikat: {item.summary?.duplicateNisCount ?? '-'} · Nomor duplikat: {item.summary?.duplicateStudentNumberCount ?? '-'}</p>
        </button>)}</div>
      }
      {selected && <div className="mt-6 border-t border-slate-200 pt-5">
        <h2 className="text-lg font-bold">Detail dan koreksi paket</h2>
        <p className="mt-1 break-all text-xs text-slate-500">ID: {selected.importId}</p>
        <p className="mt-1 text-xs text-slate-500">Revisi koreksi tersimpan: {selected.correctionRevision || 0}</p>
        {selected.correctionHistory && selected.correctionHistory.length > 0 && <div className="mt-3 rounded-lg border border-slate-200 p-3">
          <h3 className="text-sm font-semibold">Riwayat koreksi</h3>
          <ol className="mt-2 space-y-2">{selected.correctionHistory.map((entry) => <li key={entry.revision} className="border-l-2 border-teal-300 pl-3 text-xs">
            <strong>Revisi {entry.revision}</strong> · {entry.correctedAt ? new Date(entry.correctedAt).toLocaleString('id-ID') : 'Waktu tidak tersedia'}
            <span className="block break-all text-slate-500">Pemeriksa UID: {entry.correctedByUid}</span>
          </li>)}</ol>
        </div>}
        <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-3">
          <div className="rounded-lg bg-slate-50 p-3 text-sm">Kelas<strong className="block text-xl">{selected.preview.summary.classCount}</strong></div>
          <div className="rounded-lg bg-slate-50 p-3 text-sm">Siswa<strong className="block text-xl">{selected.preview.summary.studentCount}</strong></div>
          <div className="rounded-lg bg-slate-50 p-3 text-sm">NIS duplikat<strong className="block text-xl">{selected.preview.summary.duplicateNisCount}</strong></div>
          <div className="rounded-lg bg-slate-50 p-3 text-sm">Nomor duplikat<strong className="block text-xl">{selected.preview.summary.duplicateStudentNumberCount}</strong></div>
          <div className="rounded-lg bg-slate-50 p-3 text-sm">Kelas bermasalah<strong className="block text-xl">{selected.preview.summary.invalidClassCount}</strong></div>
          <div className="rounded-lg bg-slate-50 p-3 text-sm">Baris bermasalah<strong className="block text-xl">{selected.preview.summary.invalidStudentCount}</strong></div>
        </div>
        <div className="mt-4 space-y-3">{selected.preview.classes.map((cls, classIndex) => <article key={cls.sourceIndex} className="rounded-xl border border-slate-200 p-3">
          <label className="block text-sm font-semibold">Nama kelas
            <input value={cls.className} onChange={(e) => updateClassName(classIndex, e.target.value)} disabled={working} className="mt-1 w-full rounded-lg border border-slate-300 p-2" />
          </label>
          {cls.issues.length > 0 && <ul className="mt-2 list-disc pl-5 text-xs text-rose-700">{cls.issues.map((issue, i) => <li key={i}>{issue}</li>)}</ul>}
          <div className="mt-3 space-y-3">{cls.students.map((student) => <div key={student.rowIndex} className="rounded-lg bg-slate-50 p-3">
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
              <label className="text-xs font-medium">No. urut
                <input type="number" min="1" value={student.no || ''} onChange={(e) => updateStudent(classIndex, student.rowIndex, 'no', e.target.value)} disabled={working} className="mt-1 w-full rounded-lg border border-slate-300 bg-white p-2 text-sm" />
              </label>
              <label className="text-xs font-medium sm:col-span-2">Nama siswa
                <input value={student.name} onChange={(e) => updateStudent(classIndex, student.rowIndex, 'name', e.target.value)} disabled={working} className="mt-1 w-full rounded-lg border border-slate-300 bg-white p-2 text-sm" />
              </label>
              <label className="text-xs font-medium sm:col-span-3">NIS / NISN
                <input value={student.nis || ''} onChange={(e) => updateStudent(classIndex, student.rowIndex, 'nis', e.target.value)} disabled={working} className="mt-1 w-full rounded-lg border border-slate-300 bg-white p-2 text-sm" />
              </label>
            </div>
            {student.issues.length > 0 && <ul className="mt-2 list-disc pl-4 text-xs text-rose-700">{student.issues.map((issue, i) => <li key={i}>{issue}</li>)}</ul>}
          </div>)}</div>
        </article>)}</div>
        {selected.status === 'approved' && !selected.published && <div className="mt-4 rounded-xl border border-amber-200 bg-amber-50 p-4">
          <strong className="text-sm text-amber-950">Pemeriksaan telah disetujui</strong>
          <p className="mt-1 text-xs text-amber-900">Langkah berikutnya menerbitkan kelas dan profil roster siswa. Ini belum mengaktifkan akun, belum mengikat identitas siswa, dan belum membuka pengiriman tugas.</p>
          <button onClick={() => void publishRoster()} disabled={working} className="mt-3 w-full rounded-xl bg-emerald-700 px-4 py-3 text-sm font-semibold text-white disabled:opacity-40">{working ? 'Menerbitkan...' : 'Terbitkan roster kanonis'}</button>
        </div>}
        {selected.published && <div className="mt-4 rounded-xl border border-emerald-200 bg-emerald-50 p-4 text-sm text-emerald-900">
          <strong>Roster kanonis sudah diterbitkan</strong>
          <p className="mt-1">{selected.published.classCount} kelas · {selected.published.studentCount} siswa.</p>
          <p className="mt-1 text-xs">Akun siswa dan akses pengiriman tugas belum diaktifkan.</p>
        </div>}
        {selected.status === 'pending_review' && <button onClick={() => void saveCorrections()} disabled={working} className="mt-4 w-full rounded-xl bg-teal-700 px-4 py-3 text-sm font-semibold text-white disabled:opacity-40">Simpan koreksi dan periksa ulang</button>}
        <label className="mt-4 block text-sm font-medium">Alasan penolakan (wajib jika menolak)
          <textarea value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} rows={3} className="mt-1 w-full rounded-lg border border-slate-300 p-3" placeholder="Jelaskan data yang perlu diperbaiki..." />
        </label>
        <div className="mt-4 grid gap-2 sm:grid-cols-2">
          <button onClick={() => void decide('approved')} disabled={working || !canApprove} className="rounded-xl bg-emerald-700 px-4 py-3 text-sm font-semibold text-white disabled:opacity-40">Setujui pemeriksaan</button>
          <button onClick={() => void decide('rejected')} disabled={working} className="rounded-xl border border-rose-300 px-4 py-3 text-sm font-semibold text-rose-700 disabled:opacity-40">Tolak paket roster</button>
        </div>
        <p className="mt-3 text-xs text-slate-500">Setiap koreksi disimpan sebagai revisi dan dicatat pada audit log. Publikasi hanya membuat data kelas dan profil roster kanonis; aktivasi identitas siswa dan akses tugas tetap merupakan tahap keamanan terpisah.</p>
      </div>}
    </section>
  </PageShell>;
}

export function SchoolAdminRosterPreviewPage() {
  const [schoolName, setSchoolName] = useState('');
  const [fileName, setFileName] = useState('');
  const [preview, setPreview] = useState<RosterPreview | null>(null);
  const [warnings, setWarnings] = useState<string[]>([]);
  const [busy, setBusy] = useState(true);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState('');
  const [savedImport, setSavedImport] = useState<PendingRosterImport | null>(null);
  const [idempotencyKey, setIdempotencyKey] = useState('');

  useEffect(() => {
    let active = true;
    void ensureAnonymousAuth().then(() => apiGetJson<ApiEnvelope<SchoolMe>>('/api/school-tenant/me'))
      .then((result) => {
        if (!result.ok || result.data.role !== 'school_admin') throw new Error('Halaman ini hanya untuk School Admin aktif.');
        if (active) setSchoolName(result.data.schoolName);
      })
      .catch((e: unknown) => { if (active) setError(e instanceof Error ? e.message : 'Gagal memverifikasi akun sekolah.'); })
      .finally(() => { if (active) setBusy(false); });
    return () => { active = false; };
  }, []);

  const inspectFile = async (file?: File) => {
    setError(''); setPreview(null); setWarnings([]); setFileName(''); setSavedImport(null); setIdempotencyKey('');
    if (!file) return;
    if (!/\\.(xlsx|xls)$/i.test(file.name)) { setError('Gunakan file Excel .xlsx atau .xls.'); return; }
    if (file.size > 10 * 1024 * 1024) { setError('Ukuran file maksimal 10 MB.'); return; }
    setWorking(true);
    try {
      const bytes = await file.arrayBuffer();
      const workbook = XLSX.read(bytes, { type: 'array', cellDates: false });
      const parsed = workbookToRosterRows(workbook);
      if (!parsed.rosters.length) throw new Error(parsed.warnings[0] || 'Tidak ada data kelas yang dapat dibaca.');
      const response = await apiPostJson<RosterPreview>('/api/school-roster/preview', { rosters: parsed.rosters });
      if (!response || response.mode !== 'read_only_preview') throw new Error('Respons pratinjau server tidak sesuai.');
      setPreview(response);
      setIdempotencyKey(crypto.randomUUID());
      setWarnings(parsed.warnings);
      setFileName(file.name);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Gagal membaca atau memeriksa file roster.');
    } finally { setWorking(false); }
  };

  const saveForReview = async () => {
    if (!preview || working) return;
    setWorking(true); setError('');
    try {
      const result = await apiPostJson<{ ok: boolean; data?: PendingRosterImport; error?: string }>(
        '/api/school-roster/imports',
        { rosters: preview.classes.map((item) => ({
          className: item.className,
          students: item.students.map((student) => ({
            no: student.no, name: student.name, ...(student.nis ? { nis: student.nis } : {})
          }))
        })), idempotencyKey }
      );
      if (!result.ok || !result.data) throw new Error(result.error || 'Paket pemeriksaan gagal disimpan.');
      setSavedImport(result.data);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Gagal menyimpan paket pemeriksaan roster.');
    } finally { setWorking(false); }
  };

  return <PageShell>
    <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm sm:p-8">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <span className="rounded-full bg-teal-50 px-3 py-1 text-sm font-semibold text-teal-800">SISKOR-SKI · Panel Sekolah</span>
        <a href="/school-admin/invites" className="text-sm font-medium text-teal-700 underline">Kelola undangan</a>
      </div>
      <h1 className="mt-4 text-2xl font-bold">Pratinjau roster kelas dan siswa</h1>
      <p className="mt-2 text-sm text-slate-600">Sekolah: <strong>{schoolName || 'Memverifikasi...'}</strong></p>
      <p className="mt-2 text-sm leading-6 text-slate-600">Unggah Excel berisi daftar kelas. Setiap sheet sebaiknya mewakili satu kelas dan memiliki kolom No, Nama, serta NIS/NISN (NIS boleh tidak tersedia). Baris header dicari pada 30 baris pertama.</p>
      <div className="mt-5 rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-950">
        <strong>Pratinjau dan pengajuan pemeriksaan.</strong>
        <p className="mt-1">Pemeriksaan awal tidak mengubah roster lama. Setelah Anda menekan tombol pengajuan, salinan hasil pratinjau disimpan di ruang sekolah dengan status menunggu pemeriksaan School Admin. Belum ada kelas/siswa kanonis yang dibuat dan tidak ada akun siswa yang diaktifkan.</p>
      </div>
      <label className="mt-5 block rounded-xl border-2 border-dashed border-slate-300 p-5 text-center">
        <span className="block font-semibold">Pilih file roster Excel</span>
        <span className="mt-1 block text-xs text-slate-500">.xlsx / .xls · maksimal 10 MB</span>
        <input className="mt-4 block w-full text-sm" type="file" accept=".xlsx,.xls" disabled={busy || working} onChange={(event) => void inspectFile(event.target.files?.[0])} />
      </label>
      {busy && <p className="mt-3 text-sm text-slate-500">Memverifikasi akses sekolah...</p>}
      {working && <p role="status" className="mt-3 text-sm text-teal-800">Membaca Excel dan memeriksa roster...</p>}
      <ErrorText value={error} />
      {warnings.length > 0 && <div className="mt-4 rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900"><strong>Catatan pembacaan file</strong><ul className="mt-2 list-disc space-y-1 pl-5">{warnings.map((item, index) => <li key={index}>{item}</li>)}</ul></div>}
      {preview && <div className="mt-6">
        <h2 className="font-semibold">Hasil pemeriksaan: {fileName}</h2>
        <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-3">
          <div className="rounded-xl bg-slate-50 p-3"><div className="text-xs text-slate-500">Kelas</div><strong className="text-xl">{preview.summary.classCount}</strong></div>
          <div className="rounded-xl bg-slate-50 p-3"><div className="text-xs text-slate-500">Siswa</div><strong className="text-xl">{preview.summary.studentCount}</strong></div>
          <div className="rounded-xl bg-slate-50 p-3"><div className="text-xs text-slate-500">NIS duplikat</div><strong className="text-xl">{preview.summary.duplicateNisCount}</strong></div>
          <div className="rounded-xl bg-slate-50 p-3"><div className="text-xs text-slate-500">Nomor siswa duplikat</div><strong className="text-xl">{preview.summary.duplicateStudentNumberCount}</strong></div>
          <div className="rounded-xl bg-slate-50 p-3"><div className="text-xs text-slate-500">Kelas bermasalah</div><strong className="text-xl">{preview.summary.invalidClassCount}</strong></div>
          <div className="rounded-xl bg-slate-50 p-3"><div className="text-xs text-slate-500">Baris siswa bermasalah</div><strong className="text-xl">{preview.summary.invalidStudentCount}</strong></div>
        </div>
        <div className="mt-4 space-y-3">{preview.classes.map((item) => <article key={item.sourceIndex} className="rounded-xl border border-slate-200 p-4">
          <div className="flex flex-wrap items-center justify-between gap-2"><strong>{item.className || 'Kelas tanpa nama'}</strong><span className="rounded-full bg-slate-100 px-2 py-1 text-xs">{item.status === 'ready_for_admin_review' ? 'Siap ditinjau' : item.status === 'needs_review' ? 'Perlu verifikasi' : 'Data tidak valid'}</span></div>
          <p className="mt-1 text-xs text-slate-500">{item.students.length} siswa</p>
          {item.issues.length > 0 && <ul className="mt-2 list-disc pl-5 text-xs text-rose-700">{item.issues.map((issue, index) => <li key={index}>{issue}</li>)}</ul>}
          <div className="mt-3 space-y-2">{item.students.filter((student) => student.status !== 'candidate').slice(0, 10).map((student) => <div key={student.rowIndex} className="rounded-lg bg-amber-50 p-2 text-xs"><strong>Baris {student.rowIndex + 1}: {student.name || 'Nama kosong'}</strong><ul className="list-disc pl-4">{student.issues.map((issue, index) => <li key={index}>{issue}</li>)}</ul></div>)}</div>
        </article>)}</div>
        {savedImport ? <div role="status" className="mt-4 rounded-xl border border-emerald-200 bg-emerald-50 p-4 text-sm text-emerald-900">
          <strong>Paket roster tersimpan untuk pemeriksaan.</strong>
          <p className="mt-1">ID impor: {savedImport.importId}</p>
          <p>Status: menunggu pemeriksaan School Admin · {savedImport.summary.classCount} kelas · {savedImport.summary.studentCount} siswa.</p>
          <p className="mt-1 text-xs">Penyimpanan ini belum menyetujui atau mengaktifkan data siswa.</p>
        </div> : <button onClick={() => void saveForReview()} disabled={working || !preview.classes.length} className="mt-4 w-full rounded-xl bg-teal-700 px-4 py-3 text-sm font-semibold text-white disabled:opacity-50">{working ? 'Menyimpan paket pemeriksaan...' : 'Simpan untuk pemeriksaan School Admin'}</button>}
        <p className="mt-4 rounded-xl bg-slate-50 p-3 text-xs text-slate-600">Paket tersimpan sebagai snapshot pemeriksaan yang terpisah. Persetujuan, koreksi, dan pembentukan roster sekolah kanonis tetap menjadi tahap terpisah.</p>
      </div>}
    </section>
  </PageShell>;
}


type ActivationCandidate = {
  studentId: string; displayName: string; className: string;
  activationStatus: string; identityStatus: string;
};

export function SchoolAdminStudentActivationPage() {
  const [students, setStudents] = useState<ActivationCandidate[]>([]);
  const [selectedId, setSelectedId] = useState('');
  const [issuedCode, setIssuedCode] = useState('');
  const [expiresAt, setExpiresAt] = useState('');
  const [busy, setBusy] = useState(true);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const load = useCallback(async () => {
    setBusy(true); setError('');
    try {
      await ensureAnonymousAuth();
      const result = await apiGetJson<ApiEnvelope<ActivationCandidate[]>>('/api/school-roster/students/activation-candidates');
      if (!result.ok) throw new Error(result.error || 'Gagal memuat roster siswa.');
      setStudents(result.data || []);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Gagal memuat daftar siswa.');
    } finally { setBusy(false); }
  }, []);

  useEffect(() => { void load(); }, [load]);

  const issue = async () => {
    const student = students.find((item) => item.studentId === selectedId);
    if (!student) { setError('Pilih siswa dari roster sekolah.'); return; }
    const confirmed = window.confirm(
      'KONFIRMASI IDENTITAS SISWA\n\nPastikan Anda telah mencocokkan siswa secara langsung dengan dokumen/identitas resmi sekolah dan baris roster yang benar. Kode akan mengikat akun Google siswa ini secara permanen ke data roster terpilih. Lanjutkan?'
    );
    if (!confirmed) return;
    setWorking(true); setError(''); setNotice(''); setIssuedCode('');
    try {
      const result = await apiPostJson<ApiEnvelope<{ studentId: string; code: string; expiresAt: string; oneTimeDisplay: boolean }>>(
        '/api/school-roster/students/' + encodeURIComponent(student.studentId) + '/activation-code',
        { confirmRosterIdentity: true }
      );
      if (!result.ok || !result.data?.code) throw new Error(result.error || 'Kode aktivasi tidak diterbitkan.');
      setIssuedCode(result.data.code);
      setExpiresAt(result.data.expiresAt);
      setNotice('Kode berhasil diterbitkan. Kode hanya ditampilkan pada sesi ini; serahkan langsung kepada siswa yang identitasnya sudah Anda cocokkan.');
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Gagal menerbitkan kode aktivasi.');
    } finally { setWorking(false); }
  };

  const copyCode = async () => {
    try { await navigator.clipboard.writeText(issuedCode); setNotice('Kode berhasil disalin. Bagikan hanya kepada siswa yang benar.'); }
    catch { setNotice('Salin kode secara manual. Jangan bagikan kode di grup kelas.'); }
  };

  return <PageShell>
    <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm sm:p-8">
      <div className="flex flex-wrap justify-between gap-3">
        <span className="rounded-full bg-teal-50 px-3 py-1 text-sm font-semibold text-teal-800">SISKOR-SKI · Panel Sekolah</span>
        <a href="/school-admin/invites" className="text-sm text-teal-700 underline">Kembali ke panel sekolah</a>
      </div>
      <h1 className="mt-4 text-2xl font-bold">Aktivasi akun siswa berbasis roster</h1>
      <p className="mt-2 text-sm leading-6 text-slate-600">Daftar di bawah hanya berasal dari roster kanonis sekolah yang sedang Anda kelola. NIS/NISN dan hash identitas tidak ditampilkan.</p>
      <div className="mt-4 rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-950">
        <strong>Penting — pemeriksaan manual wajib.</strong>
        <p className="mt-1">Sebelum menerbitkan kode, School Admin harus memastikan siswa yang hadir benar-benar cocok dengan nama dan kelas pada roster. Sistem tidak dapat membuktikan identitas fisik siswa hanya dari nama. Kode berlaku 24 jam dan hanya dapat dipakai satu kali oleh akun Google dengan email terverifikasi.</p>
      </div>
      <ErrorText value={error} />
      {notice && <div role="status" className="mt-3 rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-900">{notice}</div>}
      {busy ? <p className="py-5 text-sm text-slate-500">Memuat roster siswa...</p> : students.length === 0 ?
        <p className="mt-5 rounded-xl bg-slate-50 p-4 text-sm text-slate-600">Tidak ada siswa yang menunggu aktivasi pada roster kanonis sekolah.</p> :
        <div className="mt-5 space-y-3">
          <label className="block text-sm font-semibold">Pilih siswa
            <select value={selectedId} onChange={(e) => { setSelectedId(e.target.value); setIssuedCode(''); setNotice(''); }} className="mt-2 w-full rounded-lg border border-slate-300 bg-white p-3">
              <option value="">— Pilih nama dan kelas —</option>
              {students.map((student) => <option key={student.studentId} value={student.studentId}>{student.className} · {student.displayName} · {student.activationStatus === 'code_issued' ? 'Kode pernah diterbitkan' : 'Belum aktif'}</option>)}
            </select>
          </label>
          <button onClick={() => void issue()} disabled={!selectedId || working} className="w-full rounded-xl bg-teal-700 px-4 py-3 font-semibold text-white disabled:opacity-50">{working ? 'Menerbitkan kode...' : 'Konfirmasi identitas & terbitkan kode'}</button>
        </div>}
      {issuedCode && <div className="mt-5 rounded-xl border border-teal-200 bg-teal-50 p-4">
        <div className="font-semibold text-teal-950">Kode aktivasi — tampil satu kali</div>
        <div className="mt-3 break-all rounded-lg border border-teal-200 bg-white p-3 text-center font-mono text-lg font-bold tracking-wider">{issuedCode}</div>
        <button onClick={() => void copyCode()} className="mt-3 w-full rounded-lg bg-teal-800 px-4 py-2.5 text-sm font-semibold text-white">Salin kode</button>
        <p className="mt-2 text-xs text-teal-950">Berlaku sampai {new Date(expiresAt).toLocaleString('id-ID')}. Jangan kirim ke grup atau orang lain.</p>
      </div>}
      <button onClick={() => void load()} disabled={busy || working} className="mt-5 text-sm font-medium text-teal-700 underline">Muat ulang daftar siswa</button>
    </section>
  </PageShell>;
}

export function StudentActivationPage() {
  const [code, setCode] = useState('');
  const [verifiedIdentity, setVerifiedIdentity] = useState(false);
  const [linkingGoogle, setLinkingGoogle] = useState(false);
  const [busy, setBusy] = useState(true);
  const [done, setDone] = useState<{ schoolName: string; role: string } | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    void ensureAnonymousAuth().then((user) => {
      setVerifiedIdentity(user.emailVerified && user.providerData.some((provider) => provider.providerId === 'google.com'));
    }).catch((e: unknown) => setError(e instanceof Error ? e.message : 'Sesi tidak dapat disiapkan.'))
      .finally(() => setBusy(false));
  }, []);

  const connectGoogle = async () => {
    setLinkingGoogle(true); setError('');
    try {
      await linkCurrentWorkspaceToGoogle();
      const user = await ensureAnonymousAuth();
      const verified = user.emailVerified && user.providerData.some((provider) => provider.providerId === 'google.com');
      setVerifiedIdentity(verified);
      if (!verified) setError('Akun Google belum memiliki email terverifikasi. Verifikasi email lalu coba lagi.');
    } catch (e) { setError(e instanceof Error ? e.message : 'Gagal menghubungkan akun Google.'); }
    finally { setLinkingGoogle(false); }
  };

  const redeem = async () => {
    if (!verifiedIdentity || !code.trim()) return;
    setBusy(true); setError('');
    try {
      const result = await apiPostJson<ApiEnvelope<{ schoolId: string; schoolName: string; role: string }>>('/api/student-activation/redeem', { code: code.trim() });
      if (!result.ok) throw new Error(result.error || 'Aktivasi siswa gagal.');
      setDone({ schoolName: result.data.schoolName, role: result.data.role });
      setCode('');
    } catch (e) { setError(e instanceof Error ? e.message : 'Aktivasi siswa gagal.'); }
    finally { setBusy(false); }
  };

  return <PageShell>
    <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm sm:p-8">
      <div className="inline-flex rounded-full bg-teal-50 px-3 py-1 text-sm font-semibold text-teal-800">SISKOR-SKI · Aktivasi Siswa</div>
      <h1 className="mt-4 text-2xl font-bold">Aktifkan akun siswa</h1>
      {done ? <div className="mt-5 rounded-xl border border-emerald-200 bg-emerald-50 p-4 text-emerald-900"><strong>Aktivasi berhasil.</strong><p className="mt-1 text-sm">Akun Anda telah terikat ke roster sekolah {done.schoolName}. Silakan lanjut ke halaman utama SISKOR-SKI.</p><a href="/" className="mt-4 inline-flex rounded-lg bg-emerald-700 px-4 py-2 text-sm font-semibold text-white">Buka SISKOR-SKI</a></div> : <>
        <p className="mt-2 text-sm leading-6 text-slate-600">Gunakan kode yang diberikan langsung oleh School Admin. Kode hanya berlaku satu kali dan kedaluwarsa setelah 24 jam.</p>
        <div className="mt-4 rounded-xl bg-slate-50 p-4 text-sm text-slate-700">{busy ? 'Menyiapkan sesi...' : verifiedIdentity ? 'Akun Google terverifikasi siap digunakan.' : 'Hubungkan akun Google dengan email terverifikasi sebelum memasukkan kode.'}</div>
        <ErrorText value={error} />
        {!verifiedIdentity && <button onClick={() => void connectGoogle()} disabled={busy || linkingGoogle} className="mt-4 w-full rounded-xl border border-teal-700 px-4 py-3 font-semibold text-teal-800 disabled:opacity-50">{linkingGoogle ? 'Menghubungkan Google...' : 'Hubungkan akun Google terverifikasi'}</button>}
        <label className="mt-5 block text-sm font-semibold">Kode aktivasi
          <input value={code} onChange={(e) => setCode(e.target.value.replace(/\s/g, ''))} autoComplete="one-time-code" maxLength={32} className="mt-2 w-full rounded-lg border border-slate-300 p-3 font-mono tracking-wider" placeholder="Masukkan 32 karakter kode" />
        </label>
        <button onClick={() => void redeem()} disabled={busy || !verifiedIdentity || code.length !== 32} className="mt-4 w-full rounded-xl bg-teal-700 px-4 py-3 font-semibold text-white disabled:opacity-50">{busy ? 'Memproses...' : 'Aktifkan akun siswa'}</button>
      </>}
    </section>
  </PageShell>;
}
