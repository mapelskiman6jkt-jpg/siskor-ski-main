import React, { useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Archive,
  CheckCircle2,
  Download,
  Eye,
  FilePlus2,
  FileSpreadsheet,
  FileText,
  Filter,
  Loader2,
  Search,
  Sparkles,
  Trash2,
  UserCheck,
  X,
} from 'lucide-react';
import {
  ClassAssessment,
  ExportFormat,
  ExportVersion,
  ManualSubmissionTimestampPatch,
  StudentGradeRow,
  SubmissionItem,
} from '../../shared/types.ts';
import { StudentDetailDrawer } from './StudentDetailDrawer.tsx';

interface ClassGradebookViewProps {
  assessments: Record<string, ClassAssessment>;
  activeClass: string;
  onSelectClass: (className: string) => void;
  onAddSupplementalFiles: (className: string, files: File[]) => Promise<void>;
  isAddingSupplemental: boolean;
  onExportClassFile: (
    assessment: ClassAssessment,
    version: ExportVersion,
    format: ExportFormat
  ) => Promise<void>;
  onExportClassZip: (assessment: ClassAssessment) => Promise<void>;
  onExportAllZip: () => Promise<void>;
  isExportingZip: boolean;
  onRecalculateStudent: (
    className: string,
    studentName: string,
    submissionUpdates: ManualSubmissionTimestampPatch[],
    updatedAsasScore: number | null,
    expectedVersion: number,
    verificationReason?: string
  ) => Promise<void>;
  onReplaceSingleSubmission: (
    className: string,
    studentNo: number,
    studentName: string,
    submissionId: string,
    payload: { file?: File; sourceUrl?: string; infographicIndex?: 1 | 2 | 3 }
  ) => Promise<void>;
  onDeleteSingleSubmission: (
    className: string,
    studentNo: number,
    studentName: string,
    submissionId: string
  ) => Promise<void>;
  unmatchedSubmissions: SubmissionItem[];
  onAssignUnmatched: (
    submissionId: string,
    targetClass: string,
    targetStudentName: string
  ) => Promise<void>;
  onDeleteClass: (className: string) => Promise<void>;
  onRunAiCommand: (className: string, commandText: string) => Promise<{ message: string }>;
}

type StatusFilter = 'all' | 'graded' | 'missing' | 'late';

export const ClassGradebookView: React.FC<ClassGradebookViewProps> = ({
  assessments,
  activeClass,
  onSelectClass,
  onAddSupplementalFiles,
  isAddingSupplemental,
  onExportClassFile,
  onExportClassZip,
  onRecalculateStudent,
  onReplaceSingleSubmission,
  onDeleteSingleSubmission,
  unmatchedSubmissions,
  onAssignUnmatched,
  onDeleteClass,
  onRunAiCommand,
}) => {
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [selectedStudent, setSelectedStudent] = useState<StudentGradeRow | null>(null);
  const [exportVersion, setExportVersion] = useState<ExportVersion>('guru');
  const [exportingKey, setExportingKey] = useState<string | null>(null);
  const [isDeletingClass, setIsDeletingClass] = useState(false);
  const [confirmDeleteClass, setConfirmDeleteClass] = useState<string | null>(null);

  const [aiCommandText, setAiCommandText] = useState('');
  const [isExecutingAiCommand, setIsExecutingAiCommand] = useState(false);
  const [aiCommandFeedback, setAiCommandFeedback] = useState<string | null>(null);

  const handleRunAiCommand = async () => {
    const text = aiCommandText.trim();
    if (!text || isExecutingAiCommand || !current) return;
    setIsExecutingAiCommand(true);
    setAiCommandFeedback(null);
    try {
      const res = await onRunAiCommand(current.className, text);
      setAiCommandFeedback(res.message || 'Perintah AI berhasil dijalankan.');
      setAiCommandText('');
    } catch (err: any) {
      setAiCommandFeedback(err?.message || 'Gagal menjalankan perintah AI.');
    } finally {
      setIsExecutingAiCommand(false);
    }
  };

  const [assigningId, setAssigningId] = useState<string | null>(null);
  const [selectedAssignClass, setSelectedAssignClass] = useState<Record<string, string>>({});
  const [selectedAssignStudent, setSelectedAssignStudent] = useState<Record<string, string>>({});

  const supplementalInputRef = useRef<HTMLInputElement | null>(null);

  const classList = useMemo(() => {
    return Object.keys(assessments).sort((a, b) =>
      a.localeCompare(b, 'id', { numeric: true })
    );
  }, [assessments]);

  const current: ClassAssessment | undefined =
    (activeClass && assessments[activeClass]) ||
    (classList.length > 0 ? assessments[classList[0]] : undefined);

  const filteredStudents = useMemo(() => {
    if (!current) return [];
    const q = searchQuery.trim().toLowerCase();
    return current.students.filter((st) => {
      if (q && !st.name.toLowerCase().includes(q) && !(st.nis || '').toLowerCase().includes(q)) {
        return false;
      }
      if (statusFilter === 'graded') {
        return st.atsScore !== null && st.atsScore > 0;
      }
      if (statusFilter === 'missing') {
        return st.submissions.length === 0 && (st.atsScore === null || st.atsScore === 0);
      }
      if (statusFilter === 'late') {
        return st.submissions.some(
          (sub) => sub.eligibilityStatus === 'zero_deadline_late'
        );
      }
      return true;
    });
  }, [current, searchQuery, statusFilter]);

  const stats = useMemo(() => {
    if (!current) {
      return { total: 0, submitted: 0, unsubmitted: 0, averageAts: null as number | null };
    }
    const total = current.students.length;
    const submitted = current.students.filter(
      (s) => s.submissions.length > 0 || (s.atsScore !== null && s.atsScore > 0)
    ).length;
    const unsubmitted = total - submitted;
    const atsValues = current.students
      .map((s) => s.atsScore)
      .filter((v): v is number => v !== null && !Number.isNaN(v));
    const averageAts =
      atsValues.length > 0
        ? Math.round((atsValues.reduce((a, b) => a + b, 0) / atsValues.length) * 10) / 10
        : null;
    return { total, submitted, unsubmitted, averageAts };
  }, [current]);

  if (!current) {
    return (
      <section
        id="hasil-penilaian"
        className="crystal-panel rounded-2xl p-8 text-center space-y-2.5"
      >
        <div className="w-10 h-10 rounded-xl bg-white/80 dark:bg-slate-800/80 border border-slate-200/80 dark:border-slate-700/70 text-teal-700 dark:text-teal-300 flex items-center justify-center mx-auto shadow-2xs">
          <FileSpreadsheet className="w-5 h-5" />
        </div>
        <h3 className="text-sm font-bold text-slate-900 dark:text-white">
          Belum Ada Hasil Penilaian Kelas
        </h3>
        <p className="text-xs text-slate-600 dark:text-slate-300 max-w-md mx-auto leading-relaxed">
          Unggah file Daftar Nama Siswa atau Dokumen/Gambar Tugas Infografis di atas untuk melihat daftar nilai per kelas secara otomatis.
        </p>
      </section>
    );
  }

  const runExport = async (format: ExportFormat) => {
    const key = `${current.className}-${exportVersion}-${format}`;
    setExportingKey(key);
    try {
      await onExportClassFile(current, exportVersion, format);
    } finally {
      setExportingKey(null);
    }
  };

  const runZip = async () => {
    const key = `${current.className}-zip`;
    setExportingKey(key);
    try {
      await onExportClassZip(current);
    } finally {
      setExportingKey(null);
    }
  };

  const executeDeleteClass = async () => {
    if (!confirmDeleteClass) return;
    const targetClass = confirmDeleteClass;
    setConfirmDeleteClass(null);
    setIsDeletingClass(true);
    try {
      await onDeleteClass(targetClass);
    } finally {
      setIsDeletingClass(false);
    }
  };

  const liveSelectedStudent = selectedStudent
    ? current.students.find((s) => s.name === selectedStudent.name) || selectedStudent
    : null;

  return (
    <section id="hasil-penilaian" className="space-y-4">
      {/* Unmatched submissions banner if any */}
      {unmatchedSubmissions.length > 0 && (
        <div className="crystal-panel rounded-2xl p-4 border-amber-300/80 dark:border-amber-700/70 bg-amber-50/75 dark:bg-amber-950/45 space-y-3">
          <div className="flex items-start gap-2.5">
            <AlertTriangle className="w-4 h-4 text-amber-800 dark:text-amber-400 shrink-0 mt-0.5" />
            <div className="space-y-0.5">
              <h3 className="text-xs sm:text-sm font-bold text-amber-950 dark:text-amber-100">
                {unmatchedSubmissions.length} Kiriman Tugas Belum Cocok Otomatis ke Daftar Kelas
              </h3>
              <p className="text-[11px] sm:text-xs text-amber-900 dark:text-amber-200">
                Pilih kelas dan nama siswa tujuan agar nilai dan rinciannya langsung dimasukkan ke tabel kelas yang tepat.
              </p>
            </div>
          </div>

          <div className="space-y-2 max-h-56 overflow-y-auto pr-1">
            {unmatchedSubmissions.map((sub) => {
              const targetCls = selectedAssignClass[sub.id] || current.className;
              const targetStudents = assessments[targetCls]?.students || [];
              const targetSt =
                selectedAssignStudent[sub.id] ||
                (targetStudents.length > 0 ? targetStudents[0].name : '');

              return (
                <div
                  key={sub.id}
                  className="crystal-card rounded-xl p-2.5 flex flex-wrap items-center justify-between gap-2 text-xs"
                >
                  <div className="min-w-0 flex-1">
                    <div className="font-semibold text-slate-900 dark:text-white truncate">
                      {sub.studentNameRaw || '(Tanpa Nama)'}{' '}
                      <span className="text-slate-600 dark:text-slate-300 font-normal tabular-nums">
                        ({sub.className || 'Kelas tidak tertulis'} · Infografis {sub.infographicIndex} · Skor{' '}
                        {sub.finalScore ??
                          (typeof sub.originalityScore === 'number' &&
                          typeof sub.themeRelevanceScore === 'number'
                            ? Math.round(((sub.originalityScore + sub.themeRelevanceScore) / 2) * 10) / 10
                            : '-')}
                        )
                      </span>
                    </div>
                    <div className="text-[11px] text-slate-600 dark:text-slate-400 truncate">
                      Sumber: {sub.sourceFileName} · Waktu: {sub.timestampDisplayWIB || 'Tidak terdeteksi'}
                    </div>
                  </div>

                  <div className="flex items-center gap-1.5 flex-wrap">
                    <select
                      value={targetCls}
                      onChange={(e) => {
                        const cls = e.target.value;
                        setSelectedAssignClass((prev) => ({ ...prev, [sub.id]: cls }));
                        const firstSt = assessments[cls]?.students?.[0]?.name || '';
                        setSelectedAssignStudent((prev) => ({ ...prev, [sub.id]: firstSt }));
                      }}
                      className="crystal-input text-xs rounded-xl px-2.5 py-1.5"
                    >
                      {classList.map((c) => (
                        <option key={c} value={c}>
                          {c}
                        </option>
                      ))}
                    </select>

                    <select
                      value={targetSt}
                      onChange={(e) =>
                        setSelectedAssignStudent((prev) => ({
                          ...prev,
                          [sub.id]: e.target.value,
                        }))
                      }
                      className="crystal-input text-xs rounded-xl px-2.5 py-1.5 max-w-[200px]"
                    >
                      {targetStudents.map((st) => (
                        <option key={st.name} value={st.name}>
                          {st.no}. {st.name}
                        </option>
                      ))}
                    </select>

                    <button
                      type="button"
                      disabled={!targetCls || !targetSt || assigningId === sub.id}
                      onClick={async () => {
                        setAssigningId(sub.id);
                        try {
                          await onAssignUnmatched(sub.id, targetCls, targetSt);
                        } finally {
                          setAssigningId(null);
                        }
                      }}
                      className="px-3 py-1.5 text-xs font-semibold text-white bg-teal-700 hover:bg-teal-800 dark:bg-teal-600 dark:hover:bg-teal-500 rounded-xl inline-flex items-center gap-1 cursor-pointer shadow-xs"
                    >
                      <UserCheck className="w-3.5 h-3.5" />
                      <span>Pasangkan</span>
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Main Gradebook Crystal Panel */}
      <div className="crystal-panel rounded-2xl overflow-hidden">
        {/* Top Class Tabs + Supplemental Upload + Delete Class */}
        <div className="border-b border-slate-200/60 dark:border-slate-700/60 px-4 sm:px-5 py-3 flex flex-wrap items-center justify-between gap-3 bg-white/40 dark:bg-slate-900/35">
          <div className="crystal-segmented p-1 rounded-xl flex items-center gap-1 overflow-x-auto max-w-full">
            {classList.map((cls) => {
              const active = cls === current.className;
              const clsData = assessments[cls];
              const gradedCount =
                clsData?.students.filter(
                  (s) => s.submissions.length > 0 || (s.atsScore !== null && s.atsScore > 0)
                ).length || 0;

              return (
                <button
                  key={cls}
                  type="button"
                  onClick={() => onSelectClass(cls)}
                  className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-all whitespace-nowrap flex items-center gap-1.5 cursor-pointer shrink-0 ${
                    active
                      ? 'crystal-segmented-active text-teal-900 dark:text-teal-200'
                      : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
                  }`}
                >
                  <span>Kelas {cls}</span>
                  <span
                    className={`text-[11px] tabular-nums ${
                      active ? 'text-teal-700 dark:text-teal-300 font-bold' : 'text-slate-500 dark:text-slate-400'
                    }`}
                  >
                    {gradedCount}/{clsData?.students.length || 0}
                  </span>
                </button>
              );
            })}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <input
              ref={supplementalInputRef}
              type="file"
              multiple
              accept=".docx,.pdf,.xlsx,.xls,.csv,.txt,.png,.jpg,.jpeg,.webp,.zip"
              className="hidden"
              onChange={(e) => {
                const files = Array.from(e.target.files || []);
                if (files.length > 0) void onAddSupplementalFiles(current.className, files);
                e.target.value = '';
              }}
            />
            <button
              type="button"
              disabled={isAddingSupplemental}
              onClick={() => supplementalInputRef.current?.click()}
              className="crystal-card px-3 py-1.5 min-h-[34px] text-xs font-semibold text-teal-800 dark:text-teal-300 hover:text-teal-950 dark:hover:text-teal-200 border-teal-200/80 dark:border-teal-700/60 rounded-xl transition-all inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
            >
              {isAddingSupplemental ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <FilePlus2 className="w-3.5 h-3.5" />
              )}
              <span>+ Tambah Tugas Menyusul ({current.className})</span>
            </button>

            <button
              type="button"
              disabled={isDeletingClass}
              onClick={() => setConfirmDeleteClass(current.className)}
              title={`Hapus seluruh data kelas ${current.className}`}
              className="crystal-card px-3 py-1.5 min-h-[34px] text-xs font-semibold text-rose-700 dark:text-rose-300 hover:bg-rose-50/90 dark:hover:bg-rose-950/60 border-rose-200/80 dark:border-rose-800/70 disabled:opacity-50 rounded-xl transition-all inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
            >
              {isDeletingClass ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Trash2 className="w-3.5 h-3.5" />
              )}
              <span>Hapus Kelas</span>
            </button>
          </div>
        </div>

        {/* Class Summary Strip & Export Controls */}
        <div className="px-4 sm:px-5 py-3.5 border-b border-slate-200/60 dark:border-slate-700/60 flex flex-col lg:flex-row lg:items-center justify-between gap-3.5">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-base font-bold text-slate-900 dark:text-white">
                Daftar Nilai SKI — Kelas {current.className}
              </h2>
              {current.homeroomTeacher && (
                <span className="text-xs text-slate-600 dark:text-slate-300">
                  · Wali Kelas: <strong className="text-slate-900 dark:text-white">{current.homeroomTeacher}</strong>
                </span>
              )}
            </div>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-600 dark:text-slate-300">
              <span>
                Total Siswa: <strong className="tabular-nums text-slate-900 dark:text-white">{stats.total}</strong>
              </span>
              <span aria-hidden="true">·</span>
              <span>
                Sudah Mengumpulkan:{' '}
                <strong className="tabular-nums text-emerald-700 dark:text-emerald-400">{stats.submitted}</strong>
              </span>
              <span aria-hidden="true">·</span>
              <span>
                Belum Mengumpulkan:{' '}
                <strong className="tabular-nums text-rose-700 dark:text-rose-400">{stats.unsubmitted}</strong>
              </span>
              <span aria-hidden="true">·</span>
              <span>
                Rata-rata Nilai ATS:{' '}
                <strong className="tabular-nums text-teal-800 dark:text-teal-300">
                  {stats.averageAts !== null ? stats.averageAts : '-'}
                </strong>
              </span>
            </div>
          </div>

          {/* Export Version Switch & Format Buttons */}
          <div className="flex flex-wrap items-center gap-2">
            <div className="crystal-segmented inline-flex rounded-xl p-1 text-xs">
              <button
                type="button"
                onClick={() => setExportVersion('guru')}
                className={`px-3 py-1 rounded-lg font-semibold transition-all cursor-pointer whitespace-nowrap ${
                  exportVersion === 'guru'
                    ? 'crystal-segmented-active text-slate-900 dark:text-white'
                    : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                Versi Guru (Lengkap)
              </button>
              <button
                type="button"
                onClick={() => setExportVersion('siswa')}
                className={`px-3 py-1 rounded-lg font-semibold transition-all cursor-pointer whitespace-nowrap ${
                  exportVersion === 'siswa'
                    ? 'crystal-segmented-active text-slate-900 dark:text-white'
                    : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                Versi Siswa (Nilai Saja)
              </button>
            </div>

            <div className="flex items-center gap-1.5">
              {(['docx', 'xlsx', 'pdf'] as ExportFormat[]).map((fmt) => {
                const isBusy = exportingKey === `${current.className}-${exportVersion}-${fmt}`;
                return (
                  <button
                    key={fmt}
                    type="button"
                    disabled={!!exportingKey}
                    onClick={() => void runExport(fmt)}
                    className="crystal-card px-2.5 py-1.5 min-h-[34px] text-xs font-semibold text-slate-800 dark:text-slate-100 hover:text-slate-950 dark:hover:text-white rounded-xl inline-flex items-center gap-1 uppercase cursor-pointer whitespace-nowrap"
                    title={`Unduh ${fmt.toUpperCase()} (${exportVersion === 'guru' ? 'Versi Guru' : 'Versi Siswa'})`}
                  >
                    {isBusy ? (
                      <Loader2 className="w-3 h-3 animate-spin" />
                    ) : (
                      <Download className="w-3 h-3 text-teal-700 dark:text-teal-400" />
                    )}
                    {fmt}
                  </button>
                );
              })}

              <button
                type="button"
                disabled={!!exportingKey}
                onClick={() => void runZip()}
                className="px-3 py-1.5 min-h-[34px] text-xs font-semibold text-white bg-slate-900 hover:bg-slate-800 dark:bg-teal-600 dark:hover:bg-teal-500 rounded-xl inline-flex items-center gap-1 cursor-pointer whitespace-nowrap shadow-xs"
                title="Unduh paket ZIP berisi semua format (Versi Guru & Versi Siswa) untuk kelas ini"
              >
                {exportingKey === `${current.className}-zip` ? (
                  <Loader2 className="w-3 h-3 animate-spin" />
                ) : (
                  <Archive className="w-3 h-3" />
                )}
                <span>ZIP Kelas</span>
              </button>
            </div>
          </div>
        </div>

        {/* Dynamic AI Command Box */}
        <div className="px-4 sm:px-5 py-3 bg-teal-50/50 dark:bg-teal-950/30 border-b border-slate-200/60 dark:border-slate-700/60 space-y-2">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 text-xs font-bold text-teal-900 dark:text-teal-200">
              <Sparkles className="w-4 h-4 text-teal-600 dark:text-teal-400" />
              <span>Dynamic AI Command Box (Perintah Bebas Kelas {current.className})</span>
            </div>
            {aiCommandFeedback && (
              <span className="text-[11px] font-semibold text-emerald-800 dark:text-emerald-300 truncate max-w-md">
                {aiCommandFeedback}
              </span>
            )}
          </div>
          <div className="flex items-center gap-2">
            <input
              type="text"
              value={aiCommandText}
              onChange={(e) => setAiCommandText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !isExecutingAiCommand && aiCommandText.trim()) {
                  void handleRunAiCommand();
                }
              }}
              placeholder="Ketik instruksi bebas (mis: Berikan catatan motivasi untuk siswa di bawah 75, atau sesuaikan nilai)..."
              className="crystal-input flex-1 px-3 py-1.5 text-xs rounded-xl focus:outline-none"
            />
            <button
              type="button"
              disabled={isExecutingAiCommand || !aiCommandText.trim()}
              onClick={handleRunAiCommand}
              className="px-3.5 py-1.5 text-xs font-semibold text-white bg-teal-700 hover:bg-teal-800 dark:bg-teal-600 dark:hover:bg-teal-500 rounded-xl inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50 shrink-0 shadow-xs"
            >
              {isExecutingAiCommand ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Sparkles className="w-3.5 h-3.5" />
              )}
              <span>Jalankan AI</span>
            </button>
          </div>
        </div>

        {/* Filter & Search Bar */}
        <div className="px-4 sm:px-5 py-2.5 bg-white/35 dark:bg-slate-900/25 border-b border-slate-200/60 dark:border-slate-700/60 flex flex-wrap items-center justify-between gap-2.5">
          <div className="relative w-full sm:w-72">
            <Search className="w-3.5 h-3.5 text-slate-400 dark:text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Cari nama siswa atau NIS..."
              className="crystal-input w-full pl-8 pr-3 py-1.5 text-xs rounded-xl focus:outline-none"
            />
          </div>

          <div className="flex items-center gap-1.5 text-xs overflow-x-auto">
            <Filter className="w-3.5 h-3.5 text-slate-500 dark:text-slate-400 mr-0.5 shrink-0" />
            {(
              [
                { id: 'all', label: 'Semua' },
                { id: 'graded', label: 'Sudah Dinilai' },
                { id: 'missing', label: 'Belum Kumpul' },
                { id: 'late', label: 'Terlambat WIB' },
              ] as { id: StatusFilter; label: string }[]
            ).map((f) => (
              <button
                key={f.id}
                type="button"
                onClick={() => setStatusFilter(f.id)}
                className={`px-3 py-1.5 rounded-xl font-semibold transition-all whitespace-nowrap cursor-pointer shrink-0 ${
                  statusFilter === f.id
                    ? 'bg-slate-900 dark:bg-teal-600 text-white shadow-2xs'
                    : 'crystal-card text-slate-700 dark:text-slate-200 hover:text-slate-950 dark:hover:text-white'
                }`}
              >
                {f.label}
              </button>
            ))}
          </div>
        </div>

        {/* Main Table */}
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="bg-white/60 dark:bg-slate-900/55 border-b border-slate-200/70 dark:border-slate-700/70 text-[11px] font-bold text-slate-600 dark:text-slate-300 uppercase tracking-wider">
                <th className="py-2.5 px-3 w-10 text-center">No</th>
                <th className="py-2.5 px-3 min-w-[200px]">Nama Siswa</th>
                <th className="py-2.5 px-2.5 text-center w-20">Inf 1</th>
                <th className="py-2.5 px-2.5 text-center w-20">Inf 2</th>
                <th className="py-2.5 px-2.5 text-center w-20">Inf 3</th>
                <th className="py-2.5 px-2.5 text-center w-24 bg-teal-50/50 dark:bg-teal-950/40 text-teal-900 dark:text-teal-300">
                  Nilai ATS
                </th>
                <th className="py-2.5 px-2.5 text-center w-24">Nilai ASAS</th>
                <th className="py-2.5 px-2.5 text-center w-24 bg-sky-50/40 dark:bg-sky-950/35 text-slate-900 dark:text-sky-200">
                  Rata-rata
                </th>
                <th className="py-2.5 px-3 min-w-[240px]">Ringkasan &amp; Status WIB</th>
                <th className="py-2.5 px-3 text-center w-24">Detail</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200/50 dark:divide-slate-700/50">
              {filteredStudents.map((st) => {
                const hasLate = st.submissions.some(
                  (sub) => sub.eligibilityStatus === 'zero_deadline_late'
                );
                const isZero = st.atsScore === 0 || st.atsScore === null;

                return (
                  <tr
                    key={st.name}
                    className="hover:bg-white/65 dark:hover:bg-slate-800/45 transition-colors"
                  >
                    <td className="py-2 px-3 text-center tabular-nums text-slate-500 dark:text-slate-400 font-medium">
                      {st.no}
                    </td>
                    <td className="py-2 px-3">
                      <div className="font-semibold text-slate-900 dark:text-white">{st.name}</div>
                      {st.nis && (
                        <div className="text-[11px] text-slate-500 dark:text-slate-400 font-mono">
                          NIS: {st.nis}
                        </div>
                      )}
                    </td>

                    {[
                      { score: st.inf1Score, orig: st.inf1Orig },
                      { score: st.inf2Score, orig: st.inf2Orig },
                      { score: st.inf3Score, orig: st.inf3Orig },
                    ].map((cell, idx) => (
                      <td key={idx} className="py-2 px-2.5 text-center tabular-nums font-mono">
                        {cell.score !== null ? (
                          <div className="inline-flex flex-col items-center">
                            <span
                              className={`font-semibold ${
                                cell.score === 0
                                  ? 'text-rose-700 dark:text-rose-400'
                                  : 'text-slate-900 dark:text-slate-100'
                              }`}
                            >
                              {cell.score}
                            </span>
                            {cell.orig !== null && cell.orig !== cell.score && (
                              <span
                                className="text-[10px] text-amber-800 dark:text-amber-300 font-sans"
                                title="Nilai sebelum penalti keterlambatan"
                              >
                                (asli {cell.orig})
                              </span>
                            )}
                          </div>
                        ) : (
                          <span className="text-slate-300 dark:text-slate-600">-</span>
                        )}
                      </td>
                    ))}

                    <td className="py-2 px-2.5 text-center tabular-nums font-mono bg-teal-50/35 dark:bg-teal-950/25">
                      {st.atsScore !== null ? (
                        <span
                          className={`inline-block px-2 py-0.5 rounded-lg font-bold ${
                            st.atsScore >= 75
                              ? 'bg-emerald-100/80 dark:bg-emerald-950/75 text-emerald-900 dark:text-emerald-300'
                              : st.atsScore > 0
                                ? 'bg-amber-100/80 dark:bg-amber-950/75 text-amber-900 dark:text-amber-300'
                                : 'bg-rose-100/80 dark:bg-rose-950/75 text-rose-800 dark:text-rose-300'
                          }`}
                        >
                          {st.atsScore}
                        </span>
                      ) : (
                        <span className="text-slate-300 dark:text-slate-600">-</span>
                      )}
                    </td>

                    <td className="py-2 px-2.5 text-center tabular-nums font-mono font-medium text-slate-800 dark:text-slate-200">
                      {st.asasScore !== null ? (
                        st.asasScore
                      ) : (
                        <span className="text-slate-300 dark:text-slate-600">-</span>
                      )}
                    </td>

                    <td className="py-2 px-2.5 text-center tabular-nums font-mono font-bold text-slate-900 dark:text-white bg-sky-50/30 dark:bg-sky-950/25">
                      {st.raportAverage !== null ? (
                        st.raportAverage
                      ) : (
                        <span className="text-slate-300 dark:text-slate-600">-</span>
                      )}
                    </td>

                    <td className="py-2 px-3 text-[11px] text-slate-700 dark:text-slate-300 max-w-xs">
                      <div className="flex items-start gap-1.5">
                        {hasLate ? (
                          <AlertTriangle className="w-3.5 h-3.5 text-amber-700 dark:text-amber-400 shrink-0 mt-0.5" />
                        ) : !isZero ? (
                          <CheckCircle2 className="w-3.5 h-3.5 text-emerald-700 dark:text-emerald-400 shrink-0 mt-0.5" />
                        ) : (
                          <FileText className="w-3.5 h-3.5 text-slate-300 dark:text-slate-600 shrink-0 mt-0.5" />
                        )}
                        <div className="line-clamp-2 leading-relaxed">
                          {st.infographicDescription || st.deadlineSummary || 'Belum ada pengumpulan.'}
                        </div>
                      </div>
                    </td>

                    <td className="py-2 px-3 text-center">
                      <button
                        type="button"
                        onClick={() => setSelectedStudent(st)}
                        className="crystal-card px-2.5 py-1 text-[11px] font-semibold text-slate-800 dark:text-slate-100 hover:text-teal-900 dark:hover:text-teal-300 rounded-xl inline-flex items-center gap-1 cursor-pointer whitespace-nowrap"
                      >
                        <Eye className="w-3 h-3 text-teal-700 dark:text-teal-400" />
                        <span>Periksa</span>
                      </button>
                    </td>
                  </tr>
                );
              })}

              {filteredStudents.length === 0 && (
                <tr>
                  <td colSpan={10} className="py-8 text-center text-xs text-slate-600 dark:text-slate-400">
                    Tidak ada siswa yang sesuai dengan filter pencarian.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Crystal Glass Confirmation Modal for Hapus Kelas */}
      {confirmDeleteClass && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Konfirmasi Hapus Kelas"
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 backdrop-blur-xs p-4"
        >
          <div className="crystal-modal rounded-2xl max-w-md w-full p-5 space-y-4">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <div className="w-9 h-9 rounded-xl bg-rose-50 dark:bg-rose-950/60 border border-rose-200 dark:border-rose-800/70 text-rose-700 dark:text-rose-300 flex items-center justify-center shrink-0">
                  <Trash2 className="w-4 h-4" />
                </div>
                <h3 className="text-sm sm:text-base font-bold text-slate-900 dark:text-white">
                  Hapus Kelas {confirmDeleteClass}?
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setConfirmDeleteClass(null)}
                aria-label="Tutup konfirmasi"
                className="p-1.5 text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white rounded-xl hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <p className="text-xs sm:text-sm text-slate-700 dark:text-slate-300 leading-relaxed">
              Seluruh data siswa, kiriman tugas, nilai ATS, dan nilai ASAS pada{' '}
              <strong className="text-slate-900 dark:text-white">Kelas {confirmDeleteClass}</strong> akan dihapus permanen.
            </p>
            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setConfirmDeleteClass(null)}
                className="crystal-card px-4 py-2 min-h-[36px] rounded-xl text-xs font-semibold text-slate-700 dark:text-slate-200 hover:text-slate-950 dark:hover:text-white cursor-pointer"
              >
                Batal
              </button>
              <button
                type="button"
                onClick={() => void executeDeleteClass()}
                className="px-4 py-2 min-h-[36px] rounded-xl text-xs font-semibold text-white bg-rose-700 hover:bg-rose-800 cursor-pointer shadow-xs"
              >
                Ya, Hapus Kelas
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Student Detail & Manual WIB Verification Modal */}
      {liveSelectedStudent && (
        <StudentDetailDrawer
          className={current.className}
          expectedVersion={Number(current.version) || 1}
          student={liveSelectedStudent}
          onClose={() => setSelectedStudent(null)}
          onSaveStudentUpdates={(
            studentName,
            submissionUpdates,
            updatedAsasScore,
            expectedVersion,
            verificationReason
          ) =>
            onRecalculateStudent(
              current.className,
              studentName,
              submissionUpdates,
              updatedAsasScore,
              expectedVersion,
              verificationReason
            )
          }
          onReplaceSingleSubmission={(studentNo, studentName, submissionId, payload) =>
            onReplaceSingleSubmission(
              current.className,
              studentNo,
              studentName,
              submissionId,
              payload
            )
          }
          onDeleteSingleSubmission={(studentNo, studentName, submissionId) =>
            onDeleteSingleSubmission(
              current.className,
              studentNo,
              studentName,
              submissionId
            )
          }
        />
      )}
    </section>
  );
};
