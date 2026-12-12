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
  Trash2,
  UserCheck,
} from 'lucide-react';
import {
  ClassAssessment,
  ExportFormat,
  ExportVersion,
  ManualSubmissionTimestampPatch,
  StudentAssessment,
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
    verificationReason?: string
  ) => Promise<void>;
  unmatchedSubmissions: SubmissionItem[];
  onAssignUnmatched: (
    submissionId: string,
    targetClass: string,
    targetStudentName: string
  ) => Promise<void>;
  onDeleteClass: (className: string) => Promise<void>;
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
  unmatchedSubmissions,
  onAssignUnmatched,
  onDeleteClass,
}) => {
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [selectedStudent, setSelectedStudent] = useState<StudentAssessment | null>(null);
  const [exportVersion, setExportVersion] = useState<ExportVersion>('guru');
  const [exportingKey, setExportingKey] = useState<string | null>(null);
  const [isDeletingClass, setIsDeletingClass] = useState(false);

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
          (sub) =>
            sub.deadlineCategory === 'late_penalty' ||
            sub.deadlineCategory === 'late_zero'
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
        className="bg-white border border-slate-200 rounded-xl p-10 text-center space-y-2 shadow-2xs"
      >
        <div className="w-10 h-10 rounded-full bg-slate-100 text-slate-400 flex items-center justify-center mx-auto">
          <FileSpreadsheet className="w-5 h-5" />
        </div>
        <h3 className="text-sm font-semibold text-slate-800">
          Belum Ada Hasil Penilaian Kelas
        </h3>
        <p className="text-xs text-slate-500 max-w-md mx-auto">
          Unggah file Daftar Nama Siswa atau Dokumen Tugas Infografis di atas untuk melihat daftar nilai per kelas secara otomatis.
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

  const handleDeleteActiveClass = async () => {
    if (
      !window.confirm(
        `Hapus kelas ${current.className} beserta seluruh data siswa dan nilainya?`
      )
    ) {
      return;
    }
    setIsDeletingClass(true);
    try {
      await onDeleteClass(current.className);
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
        <div className="bg-amber-50 border border-amber-200 rounded-xl p-4 space-y-3">
          <div className="flex items-start gap-2.5">
            <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
            <div className="space-y-0.5">
              <h3 className="text-xs font-semibold text-amber-900">
                {unmatchedSubmissions.length} Kiriman Tugas Belum Cocok Otomatis ke Daftar Kelas
              </h3>
              <p className="text-[11px] text-amber-800">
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
                  className="bg-white border border-amber-200/80 rounded-lg p-2.5 flex flex-wrap items-center justify-between gap-2 text-xs"
                >
                  <div className="min-w-0 flex-1">
                    <div className="font-medium text-slate-900 truncate">
                      {sub.rawStudentName || '(Tanpa Nama)'}{' '}
                      <span className="text-slate-400 font-normal">
                        ({sub.rawClassName || 'Kelas tidak tertulis'} • Infografis {sub.infographicNumber} • Skor {sub.finalScore})
                      </span>
                    </div>
                    <div className="text-[11px] text-slate-500 truncate">
                      Sumber: {sub.sourceFileName} • Waktu: {sub.uploadDateWIB || 'Tidak terdeteksi'}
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
                      className="text-xs border border-slate-300 rounded-md px-2 py-1 bg-white"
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
                      className="text-xs border border-slate-300 rounded-md px-2 py-1 bg-white max-w-[200px]"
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
                      className="px-2.5 py-1 text-xs font-medium text-white bg-teal-700 hover:bg-teal-800 rounded-md inline-flex items-center gap-1 cursor-pointer"
                    >
                      <UserCheck className="w-3.5 h-3.5" />
                      Pasangkan
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Main Gradebook Card */}
      <div className="bg-white border border-slate-200 rounded-xl shadow-2xs overflow-hidden">
        {/* Top Class Tabs + Supplemental Upload */}
        <div className="border-b border-slate-200 px-3 sm:px-5 py-3 flex flex-wrap items-center justify-between gap-2 sm:gap-3 bg-slate-50/70">
          <div className="flex items-center gap-1.5 overflow-x-auto pb-1 sm:pb-0">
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
                  className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-colors whitespace-nowrap flex items-center gap-1.5 cursor-pointer ${
                    active
                      ? 'bg-teal-700 text-white shadow-2xs'
                      : 'bg-white text-slate-700 border border-slate-200 hover:bg-slate-100'
                  }`}
                >
                  <span>Kelas {cls}</span>
                  <span
                    className={`text-[10px] px-1.5 py-0.2 rounded-full tabular-nums ${
                      active ? 'bg-teal-800 text-teal-100' : 'bg-slate-100 text-slate-600'
                    }`}
                  >
                    {gradedCount}/{clsData?.students.length || 0}
                  </span>
                </button>
              );
            })}
          </div>

          <div className="flex items-center gap-2">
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
              className="px-3 py-1.5 text-xs font-medium text-teal-800 bg-teal-50 hover:bg-teal-100 border border-teal-200 rounded-lg transition-colors inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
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
              onClick={() => void handleDeleteActiveClass()}
              title={`Hapus seluruh data kelas ${current.className}`}
              className="px-2.5 py-1.5 text-xs font-medium text-rose-700 bg-rose-50 hover:bg-rose-100 disabled:opacity-50 border border-rose-200 rounded-lg transition-colors inline-flex items-center gap-1 whitespace-nowrap cursor-pointer"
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
        <div className="px-3 sm:px-5 py-3.5 border-b border-slate-200 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-base font-bold text-slate-900">
                Daftar Nilai SKI — Kelas {current.className}
              </h2>
              {current.homeroomTeacher && (
                <span className="text-xs text-slate-500">
                  • Wali Kelas: <strong className="text-slate-700">{current.homeroomTeacher}</strong>
                </span>
              )}
            </div>
            <div className="flex flex-wrap items-center gap-3 text-xs text-slate-600">
              <span>
                Total Siswa: <strong className="tabular-nums text-slate-900">{stats.total}</strong>
              </span>
              <span>•</span>
              <span>
                Sudah Mengumpulkan:{' '}
                <strong className="tabular-nums text-emerald-700">{stats.submitted}</strong>
              </span>
              <span>•</span>
              <span>
                Belum Mengumpulkan:{' '}
                <strong className="tabular-nums text-rose-700">{stats.unsubmitted}</strong>
              </span>
              <span>•</span>
              <span>
                Rata-rata Nilai ATS:{' '}
                <strong className="tabular-nums text-teal-800">
                  {stats.averageAts !== null ? stats.averageAts : '-'}
                </strong>
              </span>
            </div>
          </div>

          {/* Export Version Switch & Format Buttons */}
          <div className="flex flex-wrap items-center gap-2">
            <div className="inline-flex rounded-lg border border-slate-200 bg-slate-50 p-0.5 text-xs">
              <button
                type="button"
                onClick={() => setExportVersion('guru')}
                className={`px-2.5 py-1 rounded-md font-medium transition-colors cursor-pointer ${
                  exportVersion === 'guru'
                    ? 'bg-white text-slate-900 shadow-2xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                Versi Guru (Lengkap)
              </button>
              <button
                type="button"
                onClick={() => setExportVersion('siswa')}
                className={`px-2.5 py-1 rounded-md font-medium transition-colors cursor-pointer ${
                  exportVersion === 'siswa'
                    ? 'bg-white text-slate-900 shadow-2xs'
                    : 'text-slate-600 hover:text-slate-900'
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
                    className="px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-white hover:bg-slate-50 border border-slate-200 rounded-lg inline-flex items-center gap-1 uppercase cursor-pointer"
                    title={`Unduh ${fmt.toUpperCase()} (${exportVersion === 'guru' ? 'Versi Guru' : 'Versi Siswa'})`}
                  >
                    {isBusy ? (
                      <Loader2 className="w-3 h-3 animate-spin" />
                    ) : (
                      <Download className="w-3 h-3 text-slate-500" />
                    )}
                    {fmt}
                  </button>
                );
              })}

              <button
                type="button"
                disabled={!!exportingKey}
                onClick={() => void runZip()}
                className="px-2.5 py-1.5 text-xs font-medium text-white bg-slate-800 hover:bg-slate-900 rounded-lg inline-flex items-center gap-1 cursor-pointer"
                title="Unduh paket ZIP berisi semua format (Versi Guru & Versi Siswa) untuk kelas ini"
              >
                {exportingKey === `${current.className}-zip` ? (
                  <Loader2 className="w-3 h-3 animate-spin" />
                ) : (
                  <Archive className="w-3 h-3" />
                )}
                ZIP Kelas
              </button>
            </div>
          </div>
        </div>

        {/* Filter & Search Bar */}
        <div className="px-3 sm:px-5 py-2.5 bg-slate-50/50 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2.5">
          <div className="relative w-full sm:w-72">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Cari nama siswa atau NIS..."
              className="w-full pl-8 pr-3 py-1.5 text-xs bg-white border border-slate-200 rounded-lg focus:outline-none focus:border-teal-600"
            />
          </div>

          <div className="flex items-center gap-1.5 text-xs overflow-x-auto">
            <Filter className="w-3.5 h-3.5 text-slate-400 mr-0.5 shrink-0" />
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
                className={`px-2.5 py-1 rounded-md font-medium transition-colors whitespace-nowrap cursor-pointer ${
                  statusFilter === f.id
                    ? 'bg-slate-800 text-white'
                    : 'bg-white text-slate-600 border border-slate-200 hover:bg-slate-100'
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
              <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-semibold text-slate-600 uppercase tracking-wider">
                <th className="py-2.5 px-3 w-10 text-center">No</th>
                <th className="py-2.5 px-3 min-w-[200px]">Nama Siswa</th>
                <th className="py-2.5 px-2.5 text-center w-20">Inf 1</th>
                <th className="py-2.5 px-2.5 text-center w-20">Inf 2</th>
                <th className="py-2.5 px-2.5 text-center w-20">Inf 3</th>
                <th className="py-2.5 px-2.5 text-center w-24 bg-teal-50/60 text-teal-900">
                  Nilai ATS
                </th>
                <th className="py-2.5 px-2.5 text-center w-24">Nilai ASAS</th>
                <th className="py-2.5 px-2.5 text-center w-24 bg-slate-100/70 text-slate-900">
                  Rata-rata
                </th>
                <th className="py-2.5 px-3 min-w-[240px]">Ringkasan &amp; Status WIB</th>
                <th className="py-2.5 px-3 text-center w-24">Detail</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {filteredStudents.map((st) => {
                const hasLate = st.submissions.some(
                  (sub) =>
                    sub.deadlineCategory === 'late_penalty' ||
                    sub.deadlineCategory === 'late_zero'
                );
                const isZero = st.atsScore === 0 || st.atsScore === null;

                return (
                  <tr key={st.name} className="hover:bg-slate-50/80 transition-colors">
                    <td className="py-2.5 px-3 text-center tabular-nums text-slate-500">
                      {st.no}
                    </td>
                    <td className="py-2.5 px-3">
                      <div className="font-medium text-slate-900">{st.name}</div>
                      {st.nis && <div className="text-[11px] text-slate-400">NIS: {st.nis}</div>}
                    </td>

                    {[
                      { score: st.inf1Score, orig: st.inf1Orig },
                      { score: st.inf2Score, orig: st.inf2Orig },
                      { score: st.inf3Score, orig: st.inf3Orig },
                    ].map((cell, idx) => (
                      <td key={idx} className="py-2.5 px-2.5 text-center tabular-nums">
                        {cell.score !== null ? (
                          <div className="inline-flex flex-col items-center">
                            <span
                              className={`font-semibold ${
                                cell.score === 0 ? 'text-rose-600' : 'text-slate-800'
                              }`}
                            >
                              {cell.score}
                            </span>
                            {cell.orig !== null && cell.orig !== cell.score && (
                              <span
                                className="text-[10px] text-amber-700"
                                title="Nilai sebelum penalti keterlambatan"
                              >
                                (asli {cell.orig})
                              </span>
                            )}
                          </div>
                        ) : (
                          <span className="text-slate-300">-</span>
                        )}
                      </td>
                    ))}

                    <td className="py-2.5 px-2.5 text-center tabular-nums bg-teal-50/30">
                      {st.atsScore !== null ? (
                        <span
                          className={`inline-block px-2 py-0.5 rounded font-bold ${
                            st.atsScore >= 75
                              ? 'bg-emerald-50 text-emerald-800'
                              : st.atsScore > 0
                                ? 'bg-amber-50 text-amber-800'
                                : 'bg-rose-50 text-rose-700'
                          }`}
                        >
                          {st.atsScore}
                        </span>
                      ) : (
                        <span className="text-slate-300">-</span>
                      )}
                    </td>

                    <td className="py-2.5 px-2.5 text-center tabular-nums font-medium text-slate-700">
                      {st.asasScore !== null ? st.asasScore : <span className="text-slate-300">-</span>}
                    </td>

                    <td className="py-2.5 px-2.5 text-center tabular-nums font-bold text-slate-900 bg-slate-50/70">
                      {st.raportAverage !== null ? (
                        st.raportAverage
                      ) : (
                        <span className="text-slate-300">-</span>
                      )}
                    </td>

                    <td className="py-2.5 px-3 text-[11px] text-slate-600 max-w-xs">
                      <div className="flex items-start gap-1.5">
                        {hasLate ? (
                          <AlertTriangle className="w-3.5 h-3.5 text-amber-600 shrink-0 mt-0.5" />
                        ) : !isZero ? (
                          <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0 mt-0.5" />
                        ) : (
                          <FileText className="w-3.5 h-3.5 text-slate-300 shrink-0 mt-0.5" />
                        )}
                        <div className="line-clamp-2">
                          {st.infographicDescription || st.deadlineSummary || 'Belum ada pengumpulan.'}
                        </div>
                      </div>
                    </td>

                    <td className="py-2.5 px-3 text-center">
                      <button
                        type="button"
                        onClick={() => setSelectedStudent(st)}
                        className="px-2.5 py-1 text-[11px] font-medium text-slate-700 bg-white hover:bg-slate-100 border border-slate-200 rounded-md inline-flex items-center gap-1 cursor-pointer"
                      >
                        <Eye className="w-3 h-3 text-teal-700" />
                        Periksa
                      </button>
                    </td>
                  </tr>
                );
              })}

              {filteredStudents.length === 0 && (
                <tr>
                  <td colSpan={10} className="py-8 text-center text-xs text-slate-500">
                    Tidak ada siswa yang sesuai dengan filter pencarian.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Student Detail & Manual WIB Verification Modal */}
      {liveSelectedStudent && (
        <StudentDetailDrawer
          className={current.className}
          student={liveSelectedStudent}
          onClose={() => setSelectedStudent(null)}
          onRecalculate={onRecalculateStudent}
        />
      )}
    </section>
  );
};
