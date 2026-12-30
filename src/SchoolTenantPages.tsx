import React, { useCallback, useEffect, useState } from 'react';
import { ensureAnonymousAuth } from './lib/firebaseClient';
import { apiGetJson, apiPostJson } from './lib/apiClient';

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
  const [error, setError] = useState('');

  useEffect(() => {
    const params = new URLSearchParams(window.location.hash.replace(/^#/, ''));
    const inviteToken = params.get('token') || '';
    setToken(inviteToken);
    void ensureAnonymousAuth()
      .then(() => setBusy(false))
      .catch((e: unknown) => {
        setError(e instanceof Error ? e.message : 'Sesi tidak dapat disiapkan. Muat ulang halaman.');
        setBusy(false);
      });
  }, []);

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
          {busy ? 'Menyiapkan sesi aman...' : token ? 'Undangan terdeteksi. Tekan tombol untuk mengonfirmasi keanggotaan.' : 'Token tidak ditemukan pada tautan ini. Minta administrator membuat atau membagikan ulang tautan undangan.'}
        </div>
        <ErrorText value={error} />
        <button disabled={busy || !token} onClick={() => void redeem()} className="mt-5 w-full rounded-xl bg-teal-700 px-4 py-3 font-semibold text-white disabled:cursor-not-allowed disabled:opacity-50">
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
        <a href="/" className="text-sm font-medium text-teal-700 underline">Halaman utama</a>
      </div>
      <h1 className="mt-4 text-2xl font-bold">Kelola tautan pendaftaran</h1>
      <p className="mt-2 text-sm text-slate-600">Tautan hanya dapat dikelola oleh School Admin aktif. Setiap undangan memiliki peran, masa berlaku, dan batas penggunaan.</p>
      {me && <div className="mt-5 rounded-xl bg-slate-50 p-4"><div className="text-xs font-medium uppercase tracking-wide text-slate-500">Sekolah aktif</div><div className="mt-1 font-semibold">{me.schoolName}</div><div className="text-xs text-slate-500">Peran: School Admin</div></div>}
      <ErrorText value={error} />
      {notice && <div role="status" className="mt-3 rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-800">{notice}</div>}
      <div className="mt-6 grid gap-3 rounded-xl border border-slate-200 p-4 sm:grid-cols-3">
        <label className="text-sm font-medium">Peran undangan
          <select value={role} onChange={e => setRole(e.target.value as 'teacher' | 'student')} className="mt-1 w-full rounded-lg border border-slate-300 bg-white p-2.5">
            <option value="teacher">Guru</option><option value="student">Siswa</option>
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
