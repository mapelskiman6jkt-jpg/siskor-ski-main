import React, { useEffect, useMemo, useState } from 'react';
import {
  CheckCircle2,
  Clock,
  AlertCircle,
  Upload,
  Sparkles,
  FileSpreadsheet,
  RefreshCw,
  LogOut,
  ShieldCheck,
  BookOpen,
  Users,
  ClipboardCheck,
  Settings,
  Send,
  Trash2
} from 'lucide-react';

/**
 * SISKOR-SKI — App.tsx staging workspace.
 * The GAS endpoint is supplied only through VITE_GAS_WEB_APP_URL.
 * Never embed or fall back to a production Web App URL here.
 */
const GAS_SECURE_V2_URL = String(import.meta.env.VITE_GAS_WEB_APP_URL || '').trim();

export type SubmissionStatus = 'PENDING' | 'GRADED' | 'BELUM_DINILAI' | 'ERROR';

export interface AssignmentItem {
  id: string;
  title: string;
  type: string;
  className: string;
  subject: string;
  dueDate?: string;
  maxScore: number;
  rubric: string;
  formUrl?: string;
  createdAt?: string;
}

export interface SubmissionItem {
  id: string;
  assignmentId: string;
  studentUsername: string;
  studentName: string;
  className: string;
  answerText: string;
  fileUrl?: string;
  fileName?: string;
  score: number | null;
  feedback: string;
  status: SubmissionStatus;
  submittedAt: string;
  gradedAt?: string;
}

export interface WorkspaceUser {
  uid: string;
  email: string;
  displayName: string;
  role: 'ADMIN' | 'GURU' | 'SISWA';
  className?: string;
  idToken?: string;
}

interface GasSecureResponse<T = Record<string, unknown>> {
  ok: boolean;
  data?: T;
  error?: string | { code?: string; message?: string };
  message?: string;
}

/**
 * Helper utama untuk memanggil GAS staging menggunakan protokol secure_v2.
 */
export async function callGasSecureV2<T = Record<string, unknown>>(
  operation: string,
  payload: Record<string, unknown> = {},
  idToken?: string
): Promise<GasSecureResponse<T>> {
  if (!GAS_SECURE_V2_URL) {
    throw new Error('URL GAS salinan/staging belum dikonfigurasi. Endpoint produksi tidak digunakan.');
  }

  const body = JSON.stringify({
    action: 'secure_v2',
    secureAction: operation,
    idToken: idToken || '',
    ...payload
  });

  const response = await fetch(GAS_SECURE_V2_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'text/plain;charset=utf-8'
    },
    body
  });

  if (!response.ok) {
    throw new Error(`HTTP ${response.status} dari GAS staging`);
  }

  return (await response.json()) as GasSecureResponse<T>;
}

/**
 * Ping ringan ke GAS staging untuk memastikan endpoint aktif.
 */
export async function pingGasBackend(): Promise<GasSecureResponse> {
  if (!GAS_SECURE_V2_URL) {
    throw new Error('URL GAS salinan/staging belum dikonfigurasi. Endpoint produksi tidak digunakan.');
  }
  const response = await fetch(GAS_SECURE_V2_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain;charset=utf-8' },
    body: JSON.stringify({ action: 'secure_v2', secureAction: 'ping' })
  });
  if (!response.ok) {
    throw new Error('HTTP ' + response.status + ' saat ping GAS staging');
  }
  return (await response.json()) as GasSecureResponse;
}
/**
 * Penilaian klien yang jujur: TIDAK PERNAH membuat nilai tebakan otomatis.
 * Jika backend/AI gagal atau token belum tersedia, hasil dikembalikan null
 * dengan status BELUM_DINILAI.
 */
export async function runClientGradingNow(
  submission: SubmissionItem,
  assignment: AssignmentItem | undefined,
  user: WorkspaceUser | null
): Promise<{
  score: number | null;
  feedback: string;
  status: SubmissionStatus;
  gradedAt?: string;
}> {
  if (!user?.idToken) {
    return {
      score: null,
      feedback:
        'Belum dinilai: token verifikasi Firebase belum tersedia. Silakan login ulang.',
      status: 'BELUM_DINILAI'
    };
  }

  try {
    const res = await callGasSecureV2<{
      score?: number | null;
      feedback?: string;
      status?: SubmissionStatus;
      gradedAt?: string;
    }>(
      'grade_submission',
      {
        submissionId: submission.id,
        assignmentId: submission.assignmentId,
        maxScore: assignment?.maxScore ?? 100,
        rubric: assignment?.rubric ?? '',
        answerText: submission.answerText,
        fileName: submission.fileName ?? ''
      },
      user.idToken
    );

    if (res.ok && res.data && typeof res.data.score === 'number') {
      const maxScore = assignment?.maxScore ?? 100;
      const clampedScore = Math.max(0, Math.min(maxScore, res.data.score));
      return {
        score: clampedScore,
        feedback: res.data.feedback || 'Dinilai oleh backend SISKOR-SKI.',
        status: 'GRADED',
        gradedAt: res.data.gradedAt || new Date().toISOString()
      };
    }

    const errMsg =
      typeof res.error === 'string'
        ? res.error
        : res.error?.message || res.message || 'Backend tidak mengembalikan nilai.';

    return {
      score: null,
      feedback: `Belum dinilai: ${errMsg}`,
      status: 'BELUM_DINILAI'
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return {
      score: null,
      feedback: `Belum dinilai (gagal terhubung ke GAS staging): ${message}`,
      status: 'BELUM_DINILAI'
    };
  }
}

export default function App() {
  const [activeTab, setActiveTab] = useState<'dashboard' | 'assignments' | 'submissions' | 'settings'>('dashboard');
  const [backendStatus, setBackendStatus] = useState<'checking' | 'online' | 'offline'>('checking');
  const [backendMessage, setBackendMessage] = useState<string>('Memeriksa koneksi GAS staging...');
  const [toast, setToast] = useState<{ type: 'success' | 'error' | 'info'; text: string } | null>(null);

  const [user, setUser] = useState<WorkspaceUser | null>(() => {
    try {
      const saved = localStorage.getItem('siskor_user');
      return saved ? (JSON.parse(saved) as WorkspaceUser) : null;
    } catch {
      return null;
    }
  });

  const [assignments, setAssignments] = useState<AssignmentItem[]>([]);
  const [submissions, setSubmissions] = useState<SubmissionItem[]>([]);
  const [selectedAssignmentId, setSelectedAssignmentId] = useState<string>('');
  const [gradingId, setGradingId] = useState<string | null>(null);
  const [isLoadingWorkspace, setIsLoadingWorkspace] = useState<boolean>(false);

  // Form buat tugas baru
  const [newTitle, setNewTitle] = useState('');
  const [newClass, setNewClass] = useState('X-1');
  const [newSubject, setNewSubject] = useState('Sejarah Kebudayaan Islam');
  const [newMaxScore, setNewMaxScore] = useState(100);
  const [newRubric, setNewRubric] = useState('');

  // Form pengaturan token manual
  const [tokenInput, setTokenInput] = useState(user?.idToken || '');
  const [emailInput, setEmailInput] = useState(user?.email || '');
  const [roleInput, setRoleInput] = useState<'ADMIN' | 'GURU' | 'SISWA'>(user?.role || 'GURU');

  const showToast = (type: 'success' | 'error' | 'info', text: string) => {
    setToast({ type, text });
    window.setTimeout(() => {
      setToast((prev) => (prev?.text === text ? null : prev));
    }, 4500);
  };

  useEffect(() => {
    let mounted = true;
    const check = async () => {
      try {
        const res = await pingGasBackend();
        if (!mounted) return;
        if (res.ok) {
          setBackendStatus('online');
          setBackendMessage(res.message || 'GAS staging aktif (secure_v2 only)');
        } else {
          setBackendStatus('offline');
          setBackendMessage('GAS staging merespons dengan status tidak aktif.');
        }
      } catch (err) {
        if (!mounted) return;
        setBackendStatus('offline');
        setBackendMessage(
          err instanceof Error ? err.message : 'Tidak dapat menghubungi GAS staging.'
        );
      }
    };
    void check();
    return () => {
      mounted = false;
    };
  }, []);

  const loadWorkspace = async () => {
    if (!user?.idToken) {
      showToast('info', 'Masukkan token Firebase di menu Pengaturan untuk memuat data dari GAS staging.');
      return;
    }
    setIsLoadingWorkspace(true);
    try {
      const res = await callGasSecureV2<{
        assignments?: AssignmentItem[];
        submissions?: SubmissionItem[];
      }>('bootstrap_workspace', {}, user.idToken);

      if (res.ok && res.data) {
        setAssignments(Array.isArray(res.data.assignments) ? res.data.assignments : []);
        setSubmissions(Array.isArray(res.data.submissions) ? res.data.submissions : []);
        showToast('success', 'Data workspace berhasil dimuat dari GAS staging.');
      } else {
        const msg =
          typeof res.error === 'string'
            ? res.error
            : res.error?.message || 'Gagal memuat workspace.';
        showToast('error', msg);
      }
    } catch (err) {
      showToast('error', err instanceof Error ? err.message : 'Gagal menghubungi GAS staging.');
    } finally {
      setIsLoadingWorkspace(false);
    }
  };

  const handleSaveSession = (e: React.FormEvent) => {
    e.preventDefault();
    const nextUser: WorkspaceUser = {
      uid: user?.uid || 'prod-session',
      email: emailInput.trim(),
      displayName: emailInput.trim() || roleInput,
      role: roleInput,
      idToken: tokenInput.trim()
    };
    setUser(nextUser);
    localStorage.setItem('siskor_user', JSON.stringify(nextUser));
    showToast('success', 'Sesi & token Firebase disimpan.');
  };

  const handleLogout = () => {
    setUser(null);
    localStorage.removeItem('siskor_user');
    setTokenInput('');
    setAssignments([]);
    setSubmissions([]);
    showToast('info', 'Sesi dibersihkan.');
  };

  const handleCreateAssignment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newTitle.trim()) return;

    const item: AssignmentItem = {
      id: `ASG-${Date.now()}`,
      title: newTitle.trim(),
      type: 'TUGAS',
      className: newClass.trim(),
      subject: newSubject.trim(),
      maxScore: Number(newMaxScore) || 100,
      rubric: newRubric.trim(),
      createdAt: new Date().toISOString()
    };

    if (user?.idToken) {
      try {
        const res = await callGasSecureV2<{ assignment?: AssignmentItem }>(
          'create_assignment',
          { assignment: item },
          user.idToken
        );
        if (!res.ok) {
          const msg =
            typeof res.error === 'string'
              ? res.error
              : res.error?.message || 'Gagal menyimpan tugas ke GAS.';
          showToast('error', msg);
          return;
        }
      } catch (err) {
        showToast('error', err instanceof Error ? err.message : 'Koneksi GAS gagal.');
        return;
      }
    }

    setAssignments((prev) => [item, ...prev]);
    setNewTitle('');
    setNewRubric('');
    showToast('success', 'Tugas baru ditambahkan.');
  };

  const handleGradeSubmission = async (sub: SubmissionItem) => {
    setGradingId(sub.id);
    const asg = assignments.find((a) => a.id === sub.assignmentId);
    const result = await runClientGradingNow(sub, asg, user);

    setSubmissions((prev) =>
      prev.map((row) =>
        row.id === sub.id
          ? {
              ...row,
              score: result.score,
              feedback: result.feedback,
              status: result.status,
              gradedAt: result.gradedAt
            }
          : row
      )
    );

    if (result.status === 'GRADED') {
      showToast('success', `Nilai ${sub.studentName}: ${result.score}`);
    } else {
      showToast('info', result.feedback);
    }
    setGradingId(null);
  };

  const handleDeleteAssignment = (id: string) => {
    setAssignments((prev) => prev.filter((a) => a.id !== id));
    if (selectedAssignmentId === id) setSelectedAssignmentId('');
    showToast('info', 'Tugas dihapus dari tampilan.');
  };

  const filteredSubmissions = useMemo(() => {
    if (!selectedAssignmentId) return submissions;
    return submissions.filter((s) => s.assignmentId === selectedAssignmentId);
  }, [submissions, selectedAssignmentId]);

  const gradedCount = useMemo(
    () => submissions.filter((s) => s.status === 'GRADED' && s.score !== null).length,
    [submissions]
  );

  const pendingCount = useMemo(
    () => submissions.filter((s) => s.status !== 'GRADED' || s.score === null).length,
    [submissions]
  );

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900">
      {/* Header */}
      <header className="sticky top-0 z-20 border-b border-slate-200 bg-white/90 backdrop-blur">
        <div className="mx-auto flex max-w-6xl items-center justify-between px-4 py-3">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-emerald-600 text-white shadow-sm">
              <Sparkles className="h-5 w-5" />
            </div>
            <div>
              <h1 className="text-base font-bold tracking-tight text-slate-900">
                SISKOR-SKI
              </h1>
              <p className="text-xs text-slate-500">
                Staging — GAS secure_v2
              </p>
            </div>
          </div>

          <div className="flex items-center gap-3">
            <span
              className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-medium ${
                backendStatus === 'online'
                  ? 'bg-emerald-50 text-emerald-700'
                  : backendStatus === 'offline'
                  ? 'bg-rose-50 text-rose-700'
                  : 'bg-amber-50 text-amber-700'
              }`}
              title={backendMessage}
            >
              {backendStatus === 'online' ? (
                <CheckCircle2 className="h-3.5 w-3.5" />
              ) : backendStatus === 'offline' ? (
                <AlertCircle className="h-3.5 w-3.5" />
              ) : (
                <Clock className="h-3.5 w-3.5" />
              )}
              {backendStatus === 'online'
                ? 'GAS Online'
                : backendStatus === 'offline'
                ? 'GAS Offline'
                : 'Cek GAS...'}
            </span>

            {user && (
              <button
                onClick={handleLogout}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100"
              >
                <LogOut className="h-3.5 w-3.5" />
                Keluar
              </button>
            )}
          </div>
        </div>
      </header>

      {/* Toast */}
      {toast && (
        <div className="fixed right-4 top-20 z-50 max-w-sm rounded-xl border border-slate-200 bg-white px-4 py-3 text-sm shadow-lg">
          <div className="flex items-start gap-2">
            {toast.type === 'success' ? (
              <CheckCircle2 className="mt-0.5 h-4 w-4 text-emerald-600" />
            ) : toast.type === 'error' ? (
              <AlertCircle className="mt-0.5 h-4 w-4 text-rose-600" />
            ) : (
              <ShieldCheck className="mt-0.5 h-4 w-4 text-blue-600" />
            )}
            <span className="text-slate-700">{toast.text}</span>
          </div>
        </div>
      )}

      {/* Main */}
      <main className="mx-auto max-w-6xl px-4 py-6">
        {/* Tabs */}
        <nav className="mb-6 flex flex-wrap gap-2">
          <button
            onClick={() => setActiveTab('dashboard')}
            className={`inline-flex items-center gap-2 rounded-xl px-4 py-2 text-sm font-medium transition ${
              activeTab === 'dashboard'
                ? 'bg-emerald-600 text-white shadow-sm'
                : 'bg-white text-slate-600 hover:bg-slate-100'
            }`}
          >
            <BookOpen className="h-4 w-4" />
            Ringkasan
          </button>
          <button
            onClick={() => setActiveTab('assignments')}
            className={`inline-flex items-center gap-2 rounded-xl px-4 py-2 text-sm font-medium transition ${
              activeTab === 'assignments'
                ? 'bg-emerald-600 text-white shadow-sm'
                : 'bg-white text-slate-600 hover:bg-slate-100'
            }`}
          >
            <ClipboardCheck className="h-4 w-4" />
            Tugas ({assignments.length})
          </button>
          <button
            onClick={() => setActiveTab('submissions')}
            className={`inline-flex items-center gap-2 rounded-xl px-4 py-2 text-sm font-medium transition ${
              activeTab === 'submissions'
                ? 'bg-emerald-600 text-white shadow-sm'
                : 'bg-white text-slate-600 hover:bg-slate-100'
            }`}
          >
            <Users className="h-4 w-4" />
            Pengumpulan ({submissions.length})
          </button>
          <a
            href={`${import.meta.env.BASE_URL}secure-gradebook.html`}
            className="inline-flex items-center gap-2 rounded-xl bg-emerald-50 px-4 py-2 text-sm font-medium text-emerald-800 transition hover:bg-emerald-100"
          >
            <FileSpreadsheet className="h-4 w-4" />
            Gradebook Aman
          </a>
          <a
            href={`${import.meta.env.BASE_URL}student-detail.html`}
            className="inline-flex items-center gap-2 rounded-xl bg-teal-50 px-4 py-2 text-sm font-medium text-teal-800 transition hover:bg-teal-100"
          >
            <Users className="h-4 w-4" />
            Detail Siswa Aman
          </a>
          <button
            onClick={() => setActiveTab('settings')}
            className={`inline-flex items-center gap-2 rounded-xl px-4 py-2 text-sm font-medium transition ${
              activeTab === 'settings'
                ? 'bg-emerald-600 text-white shadow-sm'
                : 'bg-white text-slate-600 hover:bg-slate-100'
            }`}
          >
            <Settings className="h-4 w-4" />
            Pengaturan & Token
          </button>
        </nav>

        {/* Dashboard */}
        {activeTab === 'dashboard' && (
          <div className="space-y-6">
            <div className="grid gap-4 sm:grid-cols-3">
              <div className="rounded-2xl border border-slate-200 bg-white p-5">
                <p className="text-xs font-medium text-slate-500">Total Tugas</p>
                <p className="mt-1 text-2xl font-bold text-slate-900">{assignments.length}</p>
              </div>
              <div className="rounded-2xl border border-slate-200 bg-white p-5">
                <p className="text-xs font-medium text-slate-500">Sudah Dinilai</p>
                <p className="mt-1 text-2xl font-bold text-emerald-600">{gradedCount}</p>
              </div>
              <div className="rounded-2xl border border-slate-200 bg-white p-5">
                <p className="text-xs font-medium text-slate-500">Belum Dinilai</p>
                <p className="mt-1 text-2xl font-bold text-amber-600">{pendingCount}</p>
              </div>
            </div>

            <div className="rounded-2xl border border-slate-200 bg-white p-6">
              <div className="flex flex-wrap items-center justify-between gap-4">
                <div>
                  <h2 className="text-base font-semibold text-slate-900">
                    Koneksi Backend GAS staging
                  </h2>
                  <p className="mt-1 text-xs text-slate-500 break-all">
                    {GAS_SECURE_V2_URL}
                  </p>
                </div>
                <button
                  onClick={() => void loadWorkspace()}
                  disabled={isLoadingWorkspace}
                  className="inline-flex items-center gap-2 rounded-xl bg-emerald-600 px-4 py-2 text-sm font-medium text-white hover:bg-emerald-700 disabled:opacity-60"
                >
                  <RefreshCw className={`h-4 w-4 ${isLoadingWorkspace ? 'animate-spin' : ''}`} />
                  Muat Data (secure_v2)
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Assignments */}
        {activeTab === 'assignments' && (
          <div className="grid gap-6 lg:grid-cols-5">
            <form
              onSubmit={handleCreateAssignment}
              className="space-y-4 rounded-2xl border border-slate-200 bg-white p-5 lg:col-span-2"
            >
              <h2 className="text-sm font-semibold text-slate-900">Buat Tugas Baru</h2>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-600">Judul Tugas</label>
                <input
                  value={newTitle}
                  onChange={(e) => setNewTitle(e.target.value)}
                  placeholder="Contoh: Analisis Peradaban Abbasiyah"
                  className="w-full rounded-xl border border-slate-200 px-3 py-2 text-sm focus:border-emerald-500 focus:outline-none"
                  required
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-600">Kelas</label>
                  <input
                    value={newClass}
                    onChange={(e) => setNewClass(e.target.value)}
                    className="w-full rounded-xl border border-slate-200 px-3 py-2 text-sm focus:border-emerald-500 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-600">Skor Maks</label>
                  <input
                    type="number"
                    min={1}
                    max={1000}
                    value={newMaxScore}
                    onChange={(e) => setNewMaxScore(Number(e.target.value))}
                    className="w-full rounded-xl border border-slate-200 px-3 py-2 text-sm focus:border-emerald-500 focus:outline-none"
                  />
                </div>
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-600">Mata Pelajaran</label>
                <input
                  value={newSubject}
                  onChange={(e) => setNewSubject(e.target.value)}
                  className="w-full rounded-xl border border-slate-200 px-3 py-2 text-sm focus:border-emerald-500 focus:outline-none"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-600">Rubrik / Kriteria</label>
                <textarea
                  rows={4}
                  value={newRubric}
                  onChange={(e) => setNewRubric(e.target.value)}
                  placeholder="Tuliskan rubrik penilaian..."
                  className="w-full rounded-xl border border-slate-200 px-3 py-2 text-sm focus:border-emerald-500 focus:outline-none"
                />
              </div>
              <button
                type="submit"
                className="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-emerald-600 px-4 py-2 text-sm font-medium text-white hover:bg-emerald-700"
              >
                <Upload className="h-4 w-4" />
                Simpan Tugas
              </button>
            </form>

            <div className="space-y-3 lg:col-span-3">
              {assignments.length === 0 ? (
                <div className="rounded-2xl border border-dashed border-slate-300 bg-white p-8 text-center text-sm text-slate-500">
                  Belum ada tugas. Tambahkan di formulir kiri atau muat dari GAS staging.
                </div>
              ) : (
                assignments.map((a) => (
                  <div
                    key={a.id}
                    className="flex items-start justify-between gap-4 rounded-2xl border border-slate-200 bg-white p-4"
                  >
                    <div>
                      <h3 className="text-sm font-semibold text-slate-900">{a.title}</h3>
                      <p className="mt-0.5 text-xs text-slate-500">
                        {a.subject} · Kelas {a.className} · Maks {a.maxScore}
                      </p>
                      {a.rubric && (
                        <p className="mt-2 text-xs text-slate-600">{a.rubric}</p>
                      )}
                    </div>
                    <button
                      onClick={() => handleDeleteAssignment(a.id)}
                      className="rounded-lg p-1.5 text-slate-400 hover:bg-rose-50 hover:text-rose-600"
                      title="Hapus tugas"
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </div>
                ))
              )}
            </div>
          </div>
        )}

        {/* Submissions */}
        {activeTab === 'submissions' && (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-200 bg-white p-4">
              <div className="flex items-center gap-2 text-sm text-slate-600">
                <FileSpreadsheet className="h-4 w-4 text-emerald-600" />
                <span>Filter Tugas:</span>
                <select
                  value={selectedAssignmentId}
                  onChange={(e) => setSelectedAssignmentId(e.target.value)}
                  className="rounded-lg border border-slate-200 px-2.5 py-1 text-sm focus:border-emerald-500 focus:outline-none"
                >
                  <option value="">Semua Tugas</option>
                  {assignments.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.title}
                    </option>
                  ))}
                </select>
              </div>
              <p className="text-xs text-slate-500">
                Nilai tidak akan ditebak otomatis jika server gagal (status tetap Belum Dinilai).
              </p>
            </div>

            {filteredSubmissions.length === 0 ? (
              <div className="rounded-2xl border border-dashed border-slate-300 bg-white p-8 text-center text-sm text-slate-500">
                Belum ada pengumpulan siswa yang dimuat.
              </div>
            ) : (
              <div className="overflow-x-auto rounded-2xl border border-slate-200 bg-white">
                <table className="min-w-full divide-y divide-slate-200 text-sm">
                  <thead className="bg-slate-50 text-left text-xs font-semibold text-slate-600">
                    <tr>
                      <th className="px-4 py-3">Siswa</th>
                      <th className="px-4 py-3">Kelas</th>
                      <th className="px-4 py-3">Jawaban</th>
                      <th className="px-4 py-3">Nilai</th>
                      <th className="px-4 py-3">Status</th>
                      <th className="px-4 py-3 text-right">Aksi</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {filteredSubmissions.map((s) => (
                      <tr key={s.id}>
                        <td className="px-4 py-3 font-medium text-slate-900">{s.studentName}</td>
                        <td className="px-4 py-3 text-slate-600">{s.className}</td>
                        <td className="max-w-xs truncate px-4 py-3 text-slate-600" title={s.answerText}>
                          {s.answerText || s.fileName || '-'}
                        </td>
                        <td className="px-4 py-3 font-semibold text-slate-900">
                          {s.score !== null ? s.score : '-'}
                        </td>
                        <td className="px-4 py-3">
                          <span
                            className={`inline-flex rounded-full px-2.5 py-0.5 text-xs font-medium ${
                              s.status === 'GRADED'
                                ? 'bg-emerald-50 text-emerald-700'
                                : 'bg-amber-50 text-amber-700'
                            }`}
                          >
                            {s.status === 'GRADED' ? 'Dinilai' : 'Belum Dinilai'}
                          </span>
                        </td>
                        <td className="px-4 py-3 text-right">
                          <button
                            onClick={() => void handleGradeSubmission(s)}
                            disabled={gradingId === s.id}
                            className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-emerald-700 disabled:opacity-60"
                          >
                            <Send className="h-3.5 w-3.5" />
                            {gradingId === s.id ? 'Menilai...' : 'Nilai'}
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}

        {/* Settings */}
        {activeTab === 'settings' && (
          <form
            onSubmit={handleSaveSession}
            className="max-w-xl space-y-4 rounded-2xl border border-slate-200 bg-white p-6"
          >
            <h2 className="text-base font-semibold text-slate-900">
              Sesi Firebase & Koneksi GAS staging
            </h2>
            <p className="text-xs text-slate-500">
              Karena semua legacy action di GAS staging sudah dikunci, setiap permintaan{' '}
              <code>secure_v2</code> wajib membawa <code>idToken</code> dari Firebase Auth.
            </p>
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-600">Email Pengguna</label>
              <input
                type="email"
                value={emailInput}
                onChange={(e) => setEmailInput(e.target.value)}
                placeholder="guru@man6jakarta.sch.id"
                className="w-full rounded-xl border border-slate-200 px-3 py-2 text-sm focus:border-emerald-500 focus:outline-none"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-600">Peran</label>
              <select
                value={roleInput}
                onChange={(e) => setRoleInput(e.target.value as 'ADMIN' | 'GURU' | 'SISWA')}
                className="w-full rounded-xl border border-slate-200 px-3 py-2 text-sm focus:border-emerald-500 focus:outline-none"
              >
                <option value="ADMIN">ADMIN</option>
                <option value="GURU">GURU</option>
                <option value="SISWA">SISWA</option>
              </select>
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-600">
                Firebase ID Token (JWT)
              </label>
              <textarea
                rows={4}
                value={tokenInput}
                onChange={(e) => setTokenInput(e.target.value)}
                placeholder="Tempel Firebase ID token untuk pengujian langsung..."
                className="w-full rounded-xl border border-slate-200 px-3 py-2 font-mono text-xs focus:border-emerald-500 focus:outline-none"
              />
            </div>
            <button
              type="submit"
              className="inline-flex items-center gap-2 rounded-xl bg-emerald-600 px-4 py-2 text-sm font-medium text-white hover:bg-emerald-700"
            >
              <ShieldCheck className="h-4 w-4" />
              Simpan Sesi
            </button>
          </form>
        )}
      </main>
    </div>
  );
}
