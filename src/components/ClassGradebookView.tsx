import { useRef, useState } from 'react';
import {
  AlertCircle,
  Download,
  ExternalLink,
  Eye,
  FilePlus2,
  Loader2,
  Search,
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
    verificationReason?: string
  ) => Promise<void>;
  unmatchedSubmissions: SubmissionItem[];
  onAssignUnmatched: (submissionId: string, targetClass: string, targetStudentName: string) => Promise<void>;
}

function fmtNum(val: number | null): string {
  if (typeof val !== 'number' || !Number.isFinite(val)) return '';
  return Number.isInteger(val) ? String(val) : val.toFixed(2).replace(/\.?0+$/, '');
}

function computeColAvg(values: Array<number | null>): string {
  const nums = values.filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
  if (nums.length === 0) return '—';
  const avg = nums.reduce((a, b) => a + b, 0) / nums.length;
  return fmtNum(Math.round(avg * 100) / 100);
}

function fallbackDescriptionFromScores(st: StudentGradeRow): string {
  if (st.infographicDescription && st.infographicDescription.trim().length > 0) {
    return st.infographicDescription;
  }
  const parts: string[] = [];
  const slots: Array<{ idx: number; orig: number | null; theme: number | null }> = [
    { idx: 1, orig: st.inf1Orig, theme: st.inf1Theme },
    { idx: 2, orig: st.inf2Orig, theme: st.inf2Theme },
    { idx: 3, orig: st.inf3Orig, theme: st.inf3Theme },
  ];
  for (const s of slots) {
    if (s.orig === 0 && s.theme === 0) {
      parts.push(
        st.zeroReasonSummary
          ? `Tugas ${s.idx}: Nilai 0 — ${st.zeroReasonSummary}`
          : `Tugas ${s.idx}: Nilai 0 — Link tidak valid, duplikat, terkunci, tanpa link, atau melewati batas waktu.`
      );
    } else if (typeof s.orig === 'number' && typeof s.theme === 'number') {
      const oTxt =
        s.orig >= 88
          ? `sangat orisinal dan kreatif (${s.orig})`
          : s.orig >= 84
          ? `cukup orisinal (${s.orig})`
          : `orisinalitas dasar (${s.orig})`;
      const tTxt =
        s.theme >= 88
          ? `kesesuaian tema SKI sangat tinggi (${s.theme})`
          : s.theme >= 84
          ? `kesesuaian tema SKI baik (${s.theme})`
          : `kesesuaian tema SKI cukup sesuai (${s.theme})`;
      parts.push(`Infografis ${s.idx}: Karya ${oTxt}, ${tTxt}.`);
    }
  }
  return parts.join(' | ');
}

export function ClassGradebookView({
  assessments,
  activeClass,
  onSelectClass,
  onAddSupplementalFiles,
  isAddingSupplemental,
  onExportClassFile,
  onExportClassZip,
  onExportAllZip,
  isExportingZip,
  onRecalculateStudent,
  unmatchedSubmissions,
  onAssignUnmatched,
}: ClassGradebookViewProps) {
  const classNames = Object.keys(assessments);
  const current = assessments[activeClass] ?? assessments[classNames[0]];
  const supplementalInputRef = useRef<HTMLInputElement>(null);

  const [searchQuery, setSearchQuery] = useState('');
  const [selectedStudentName, setSelectedStudentName] = useState<string | null>(null);
  const [exportingKey, setExportingKey] = useState<string | null>(null);
  const [assignMap, setAssignMap] = useState<Record<string, { cls: string; student: string }>>({});

  const selectedStudent = selectedStudentName
    ? current?.students.find((s) => s.name === selectedStudentName) ?? null
    : null;

  if (!current) {
    return (
      <section
        id="hasil-penilaian"
        className="bg-white border border-slate-200 rounded-xl px-6 py-12 text-center space-y-2"
      >
        <h3 className="text-base font-semibold text-slate-900">
          Tabel Penilaian Per Kelas Belum Terbentuk
        </h3>
        <p className="text-sm text-slate-500 max-w-xl mx-auto">
          Unggah data siswa &amp; format tabel pada Kolom 1, dokumen tugas infografis pada Kolom 2, dan file nilai ASAS pada Kolom 3 untuk menghasilkan tabel penilaian F4 Landscape dalam format Word, Excel, maupun PDF.
        </p>
      </section>
    );
  }

  const rawOtherCols = (current.templateMeta?.otherTaskColumns ?? []).filter(
    (c) => !/\brata/i.test(c)
  );
  const atsColLabel = rawOtherCols.find((c) => /\bats\b/i.test(c)) ?? 'Nilai ATS';
  const lksCols = rawOtherCols.filter((c) => !/\bats\b/i.test(c)).slice(0, 2);
  if (lksCols.length === 0) {
    lksCols.push('Nilai LKS + Buku Paket / Resume');
  }

  const filteredStudents = current.students.filter((st) =>
    st.name.toLowerCase().includes(searchQuery.trim().toLowerCase())
  );

  const gradedCount = current.students.filter((s) => s.raportAverage !== null).length;
  const homeroom = current.homeroomTeacher ?? current.templateMeta?.homeroomTeacher;
  const activeClassRubricSub = current.students
    .flatMap((s) => s.submissions || [])
    .find((sub) => sub.rubricId || sub.rubricSnapshot);

  const handleExport = async (version: ExportVersion, format: ExportFormat) => {
    const key = `${version}-${format}`;
    setExportingKey(key);
    try {
      await onExportClassFile(current, version, format);
    } finally {
      setExportingKey(null);
    }
  };

  return (
    <section id="hasil-penilaian" className="space-y-4">
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        {/* Top Class Tabs + Actions Bar */}
        <div className="px-4 sm:px-6 py-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3 sm:gap-4">
          <div className="flex flex-wrap items-center gap-2 min-w-0 flex-1">
            {classNames.length > 6 && (
              <select
                value={current.className}
                onChange={(e) => onSelectClass(e.target.value)}
                aria-label="Pilih kelas"
                className="px-2.5 py-1.5 text-xs font-semibold border border-slate-300 rounded-lg bg-white text-slate-900 focus:outline-none focus:border-teal-600 shrink-0"
              >
                {classNames.map((cls) => (
                  <option key={cls} value={cls}>
                    Kelas {cls} ({assessments[cls]?.students.length ?? 0} siswa)
                  </option>
                ))}
              </select>
            )}
            <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg overflow-x-auto max-w-full">
              {classNames.map((cls) => (
                <button
                  key={cls}
                  type="button"
                  onClick={() => onSelectClass(cls)}
                  className={`px-3 py-1.5 min-h-[34px] text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    cls === current.className
                      ? 'bg-white text-slate-900 shadow-sm'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {cls}
                </button>
              ))}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2.5 w-full sm:w-auto">
            <div className="relative flex-1 sm:flex-initial">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Cari nama siswa..."
                className="pl-8 pr-3 py-2 text-xs border border-slate-300 rounded-lg bg-white text-slate-800 focus:outline-none focus:border-teal-600 w-full sm:w-44"
              />
            </div>

            <input
              ref={supplementalInputRef}
              type="file"
              multiple
              className="hidden"
              onChange={(e) => {
                const list = Array.from(e.target.files ?? []);
                if (list.length > 0) {
                  void onAddSupplementalFiles(current.className, list);
                }
                e.target.value = '';
              }}
            />
            <button
              type="button"
              disabled={isAddingSupplemental}
              onClick={() => supplementalInputRef.current?.click()}
              className="px-3 py-2 min-h-[38px] text-xs font-medium text-teal-800 bg-teal-50 hover:bg-teal-100 border border-teal-200 rounded-lg transition-colors inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
            >
              {isAddingSupplemental ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  Menilai Susulan...
                </>
              ) : (
                <>
                  <FilePlus2 className="w-3.5 h-3.5" />
                  Tambah Dokumen Tugas Menyusul
                </>
              )}
            </button>
          </div>
        </div>

        {/* Dedicated F4 Landscape Download Strip for Versi Siswa & Versi Guru */}
        <div className="px-4 sm:px-6 py-3 bg-slate-50 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3 sm:gap-4">
          <div className="flex flex-wrap items-center gap-2 text-xs text-slate-600 tabular-nums">
            <span className="font-semibold text-slate-900">Kelas {current.className}</span>
            {homeroom && (
              <>
                <span aria-hidden="true">·</span>
                <span>Wali Kelas: {homeroom}</span>
              </>
            )}
            <span aria-hidden="true">·</span>
            <span>{current.students.length} siswa</span>
            <span aria-hidden="true">·</span>
            <span>{gradedCount} bernilai</span>
            <span aria-hidden="true">·</span>
            <span className="text-slate-500">Kertas F4 Landscape</span>
            {activeClassRubricSub && (
              <>
                <span aria-hidden="true">·</span>
                <span className="font-semibold text-emerald-800">
                  Rubrik Kustom:{' '}
                  {activeClassRubricSub.rubricSnapshot?.title || activeClassRubricSub.rubricId} (v
                  {activeClassRubricSub.rubricVersion ??
                    activeClassRubricSub.rubricSnapshot?.version ??
                    1}
                  )
                </span>
              </>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-4">
            {/* Versi Siswa (tanpa Nilai Raport) */}
            <div className="flex items-center gap-1.5">
              <span className="text-xs font-medium text-slate-700 whitespace-nowrap mr-1">
                Unduh Versi Siswa:
              </span>
              {(['docx', 'xlsx', 'pdf'] as const).map((fmt) => {
                const key = `siswa-${fmt}`;
                const label = fmt === 'docx' ? 'Word' : fmt === 'xlsx' ? 'Excel' : 'PDF';
                return (
                  <button
                    key={key}
                    type="button"
                    disabled={exportingKey !== null}
                    onClick={() => void handleExport('siswa', fmt)}
                    className="px-2.5 py-1.5 text-xs font-medium text-slate-800 bg-white hover:bg-slate-100 border border-slate-300 rounded-md transition-colors inline-flex items-center gap-1 whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-60"
                  >
                    {exportingKey === key ? (
                      <Loader2 className="w-3 h-3 animate-spin" />
                    ) : (
                      <Download className="w-3 h-3" />
                    )}
                    {label}
                  </button>
                );
              })}
            </div>

            {/* Versi Guru (dengan Nilai Raport & lampiran) */}
            <div className="flex items-center gap-1.5">
              <span className="text-xs font-medium text-slate-900 whitespace-nowrap mr-1">
                Unduh Versi Guru:
              </span>
              {(['docx', 'xlsx', 'pdf'] as const).map((fmt) => {
                const key = `guru-${fmt}`;
                const label = fmt === 'docx' ? 'Word' : fmt === 'xlsx' ? 'Excel' : 'PDF';
                return (
                  <button
                    key={key}
                    type="button"
                    disabled={exportingKey !== null}
                    onClick={() => void handleExport('guru', fmt)}
                    className="px-2.5 py-1.5 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 rounded-md transition-colors inline-flex items-center gap-1 whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-60"
                  >
                    {exportingKey === key ? (
                      <Loader2 className="w-3 h-3 animate-spin" />
                    ) : (
                      <Download className="w-3 h-3" />
                    )}
                    {label}
                  </button>
                );
              })}
            </div>

            {/* Per-class ZIP & All-classes ZIP */}
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                disabled={exportingKey !== null}
                onClick={async () => {
                  setExportingKey('class-zip');
                  try {
                    await onExportClassZip(current);
                  } finally {
                    setExportingKey(null);
                  }
                }}
                className="px-2.5 py-1.5 text-xs font-medium text-teal-800 bg-teal-50 hover:bg-teal-100 border border-teal-200 rounded-md transition-colors inline-flex items-center gap-1 whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-60"
              >
                {exportingKey === 'class-zip' ? (
                  <Loader2 className="w-3 h-3 animate-spin" />
                ) : (
                  <Download className="w-3 h-3" />
                )}
                ZIP Kelas {current.className}
              </button>

              {classNames.length > 1 && (
                <button
                  type="button"
                  disabled={isExportingZip}
                  onClick={() => void onExportAllZip()}
                  className="px-2.5 py-1.5 text-xs font-medium text-white bg-teal-700 hover:bg-teal-800 rounded-md transition-colors inline-flex items-center gap-1 whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-60"
                >
                  {isExportingZip ? (
                    <Loader2 className="w-3 h-3 animate-spin" />
                  ) : (
                    <Download className="w-3 h-3" />
                  )}
                  ZIP Semua ({classNames.length} Kelas)
                </button>
              )}
            </div>
          </div>
        </div>

        {/* Gradebook Table matching 2-row Infografis Orisinalitas/Kesesuaian + Deskripsi + Rata2 Infografis -> ATS */}
        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-left text-xs">
            <thead>
              <tr className="bg-slate-100 text-slate-800 border-b border-slate-200">
                <th
                  rowSpan={2}
                  className="px-3 py-2.5 font-semibold text-center border-r border-slate-200 w-12"
                >
                  Nomor
                </th>
                <th
                  rowSpan={2}
                  className="px-4 py-2.5 font-semibold border-r border-slate-200 min-w-[180px]"
                >
                  Nama Siswa
                </th>
                <th
                  rowSpan={2}
                  className="px-3 py-2.5 font-semibold text-left border-r border-slate-200 min-w-[140px]"
                >
                  Link Asli
                </th>
                <th
                  rowSpan={2}
                  className="px-3 py-2.5 font-semibold text-center border-r border-slate-200 whitespace-nowrap"
                >
                  Jenis Tugas
                </th>
                <th
                  rowSpan={2}
                  className="px-3 py-2.5 font-semibold text-center border-r border-slate-200 min-w-[125px]"
                >
                  Tanggal Upload
                </th>
                <th
                  colSpan={2}
                  className="px-2.5 py-2 font-semibold text-center border-r border-slate-200 border-b border-slate-200"
                >
                  Tugas / Infografis 1
                </th>
                <th
                  colSpan={2}
                  className="px-2.5 py-2 font-semibold text-center border-r border-slate-200 border-b border-slate-200"
                >
                  Tugas / Infografis 2
                </th>
                <th
                  colSpan={2}
                  className="px-2.5 py-2 font-semibold text-center border-r border-slate-200 border-b border-slate-200"
                >
                  Tugas / Infografis 3
                </th>
                <th
                  rowSpan={2}
                  className="px-3 py-2.5 font-semibold text-left border-r border-slate-200 min-w-[260px]"
                >
                  Deskripsi &amp; Alasan Nilai Kosong/Nol
                </th>
                <th
                  rowSpan={2}
                  className="px-3 py-2.5 font-semibold text-center border-r border-slate-200 bg-slate-100 text-slate-900"
                >
                  Nilai Rata2
                  <span className="block text-[10px] font-normal text-slate-500">
                    (Infografis)
                  </span>
                </th>
                {lksCols.map((col) => (
                  <th
                    key={col}
                    rowSpan={2}
                    className="px-3 py-2.5 font-semibold text-center border-r border-slate-200 text-slate-500 max-w-[130px]"
                  >
                    {col}
                  </th>
                ))}
                <th
                  rowSpan={2}
                  className="px-3 py-2.5 font-semibold text-center border-r border-slate-200"
                >
                  {atsColLabel}
                </th>
                <th
                  rowSpan={2}
                  className="px-3 py-2.5 font-semibold text-center border-r border-slate-200"
                >
                  Nilai ASAS
                </th>
                <th
                  rowSpan={2}
                  className="px-3 py-2.5 font-semibold text-center border-r border-slate-200 bg-teal-50/70 text-teal-900"
                >
                  Nilai Rata2
                  <span className="block text-[10px] font-normal text-teal-700">
                    (Raport Guru)
                  </span>
                </th>
                <th rowSpan={2} className="px-3 py-2.5 font-semibold text-center w-20">
                  Detail
                </th>
              </tr>
              <tr className="bg-slate-50 text-slate-700 border-b border-slate-200 text-[11px]">
                <th className="px-2 py-1.5 font-medium text-center border-r border-slate-200 whitespace-nowrap">
                  Orisinalitas
                </th>
                <th className="px-2 py-1.5 font-medium text-center border-r border-slate-200 whitespace-nowrap">
                  Kesesuaian
                </th>
                <th className="px-2 py-1.5 font-medium text-center border-r border-slate-200 whitespace-nowrap">
                  Orisinalitas
                </th>
                <th className="px-2 py-1.5 font-medium text-center border-r border-slate-200 whitespace-nowrap">
                  Kesesuaian
                </th>
                <th className="px-2 py-1.5 font-medium text-center border-r border-slate-200 whitespace-nowrap">
                  Orisinalitas
                </th>
                <th className="px-2 py-1.5 font-medium text-center border-r border-slate-200 whitespace-nowrap">
                  Kesesuaian
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200">
              {filteredStudents.map((st, idx) => {
                const descText = fallbackDescriptionFromScores(st);
                const compVals: Array<number | null> = [
                  st.inf1Orig,
                  st.inf1Theme,
                  st.inf2Orig,
                  st.inf2Theme,
                  st.inf3Orig,
                  st.inf3Theme,
                ];

                return (
                  <tr
                    key={`${st.name}-${idx}`}
                    className={`hover:bg-slate-50/90 transition-colors ${
                      st.isSupplementalUpdated ? 'bg-teal-50/35' : ''
                    }`}
                  >
                    <td className="px-3 py-2.5 text-center font-mono text-slate-500 tabular-nums border-r border-slate-100">
                      {st.no || idx + 1}
                    </td>
                    <td className="px-4 py-2.5 font-medium text-slate-900 border-r border-slate-100">
                      <span>{st.name}</span>
                      {st.isSupplementalUpdated && (
                        <span className="ml-2 text-[11px] font-normal text-teal-700">
                          · Diperbarui
                        </span>
                      )}
                    </td>

                    <td className="px-3 py-2 text-[11px] border-r border-slate-100 max-w-[170px] truncate">
                      {st.primaryLink && /^https?:\/\//i.test(st.primaryLink) ? (
                        <a
                          href={st.primaryLink}
                          target="_blank"
                          rel="noopener noreferrer"
                          title={st.primaryLink}
                          className="inline-flex items-center gap-1 text-teal-700 hover:underline truncate max-w-full"
                        >
                          <span className="truncate">{st.primaryLink.replace(/^https?:\/\//i, '')}</span>
                          <ExternalLink className="w-3 h-3 shrink-0" />
                        </a>
                      ) : (
                        <span className="text-slate-300">—</span>
                      )}
                    </td>

                    <td className="px-3 py-2 text-center text-[11px] border-r border-slate-100 whitespace-nowrap">
                      {st.workTypeSummary && st.workTypeSummary !== 'Tidak Ada' ? (
                        <span
                          className={`inline-block px-2 py-0.5 rounded font-medium ${
                            st.workTypeSummary === 'Dokumen'
                              ? 'bg-sky-50 text-sky-800'
                              : 'bg-teal-50 text-teal-800'
                          }`}
                        >
                          {st.workTypeSummary}
                        </span>
                      ) : (
                        <span className="text-slate-300">—</span>
                      )}
                    </td>

                    <td className="px-3 py-2 text-center text-[11px] tabular-nums border-r border-slate-100">
                      {st.latestUploadDateWIB ? (
                        <span
                          className={
                            st.latestUploadDateWIB.includes('Perlu Verifikasi')
                              ? 'text-amber-800 font-medium'
                              : 'text-slate-600'
                          }
                        >
                          {st.latestUploadDateWIB}
                        </span>
                      ) : (
                        <span className="text-slate-300">—</span>
                      )}
                    </td>

                    {compVals.map((val, cIdx) => (
                      <td
                        key={cIdx}
                        className={`px-2 py-2.5 text-center font-mono tabular-nums border-r border-slate-100 ${
                          val === 0
                            ? 'text-rose-700 font-semibold'
                            : val !== null
                            ? 'text-slate-900 font-medium'
                            : 'text-slate-300'
                        }`}
                      >
                        {val !== null ? fmtNum(val) : '—'}
                      </td>
                    ))}

                    <td className="px-3 py-2 text-[11px] leading-snug text-slate-700 border-r border-slate-100 min-w-[260px] max-w-[360px]">
                      {st.zeroReasonSummary && (
                        <div className="text-rose-700 font-medium mb-0.5">
                          {st.zeroReasonSummary}
                        </div>
                      )}
                      {st.verificationNoteSummary && (
                        <div className="text-amber-800 font-medium mb-0.5">
                          {st.verificationNoteSummary}
                        </div>
                      )}
                      {st.submissions
                        .filter(
                          (sub) =>
                            sub.rubricId ||
                            (Array.isArray(sub.criterionScores) && sub.criterionScores.length > 0)
                        )
                        .map((sub) => (
                          <div
                            key={`crit-${sub.id}`}
                            className="mb-1.5 rounded border border-emerald-200 bg-emerald-50/50 p-1.5 text-[10px] space-y-0.5"
                          >
                            <div className="font-semibold text-emerald-900 tabular-nums">
                              {sub.rubricSnapshot?.title || sub.rubricId} (v
                              {sub.rubricVersion ?? sub.rubricSnapshot?.version ?? 1}) · Skor Akhir:{' '}
                              {sub.finalScore ?? sub.weightedTotal ?? '—'}
                            </div>
                            {Array.isArray(sub.criterionScores) &&
                              sub.criterionScores.map((cs, cIdx) => (
                                <div
                                  key={`${sub.id}-cs-${cIdx}`}
                                  className="text-slate-700 tabular-nums"
                                >
                                  • {cs.criterionName}:{' '}
                                  {cs.gradable && cs.score !== null ? (
                                    <strong>
                                      {cs.score}/{cs.scaleMax} (+{cs.weightedScore})
                                    </strong>
                                  ) : (
                                    <span className="text-amber-800 font-medium">
                                      Tidak dapat dinilai (+0)
                                    </span>
                                  )}
                                </div>
                              ))}
                          </div>
                        ))}
                      {descText ? (
                        <span>{descText}</span>
                      ) : !st.zeroReasonSummary && !st.verificationNoteSummary ? (
                        <span className="text-slate-300">—</span>
                      ) : null}
                    </td>

                    <td className="px-3 py-2.5 text-center font-mono font-semibold tabular-nums text-slate-900 bg-slate-50/60 border-r border-slate-100">
                      {st.atsScore !== null ? (
                        fmtNum(st.atsScore)
                      ) : (
                        <span className="text-slate-300 font-normal">—</span>
                      )}
                    </td>
                    {lksCols.map((col) => (
                      <td
                        key={col}
                        className="px-3 py-2.5 text-center text-slate-300 border-r border-slate-100"
                      >
                        {/* Kolom LKS dibiarkan kosong */}
                      </td>
                    ))}
                    <td className="px-3 py-2.5 text-center font-mono tabular-nums text-slate-900 border-r border-slate-100">
                      {st.atsScore !== null ? (
                        <span className="font-medium">{fmtNum(st.atsScore)}</span>
                      ) : (
                        <span className="text-slate-300">—</span>
                      )}
                    </td>
                    <td className="px-3 py-2.5 text-center font-mono tabular-nums text-slate-900 border-r border-slate-100">
                      {st.asasScore !== null ? (
                        <span className="font-medium">{fmtNum(st.asasScore)}</span>
                      ) : (
                        <span className="text-slate-300">—</span>
                      )}
                    </td>
                    <td className="px-3 py-2.5 text-center font-mono font-semibold tabular-nums text-teal-900 bg-teal-50/40 border-r border-slate-100">
                      {st.raportAverage !== null ? (
                        fmtNum(st.raportAverage)
                      ) : (
                        <span className="text-slate-300 font-normal">—</span>
                      )}
                    </td>
                    <td className="px-3 py-2.5 text-center">
                      <button
                        type="button"
                        onClick={() => setSelectedStudentName(st.name)}
                        className="inline-flex items-center gap-1 text-xs font-medium text-teal-700 hover:text-teal-900 whitespace-nowrap shrink-0 cursor-pointer"
                      >
                        <Eye className="w-3.5 h-3.5" />
                        Periksa
                      </button>
                    </td>
                  </tr>
                );
              })}
              {/* Bottom Summary Row: RATA-RATA KELAS */}
              <tr className="bg-slate-100/90 font-semibold text-slate-900 border-t-2 border-slate-300">
                <td colSpan={5} className="px-4 py-2.5 text-center border-r border-slate-200">
                  RATA-RATA KELAS
                </td>
                <td className="px-2 py-2.5 text-center font-mono tabular-nums border-r border-slate-200">
                  {computeColAvg(current.students.map((s) => s.inf1Orig))}
                </td>
                <td className="px-2 py-2.5 text-center font-mono tabular-nums border-r border-slate-200">
                  {computeColAvg(current.students.map((s) => s.inf1Theme))}
                </td>
                <td className="px-2 py-2.5 text-center font-mono tabular-nums border-r border-slate-200">
                  {computeColAvg(current.students.map((s) => s.inf2Orig))}
                </td>
                <td className="px-2 py-2.5 text-center font-mono tabular-nums border-r border-slate-200">
                  {computeColAvg(current.students.map((s) => s.inf2Theme))}
                </td>
                <td className="px-2 py-2.5 text-center font-mono tabular-nums border-r border-slate-200">
                  {computeColAvg(current.students.map((s) => s.inf3Orig))}
                </td>
                <td className="px-2 py-2.5 text-center font-mono tabular-nums border-r border-slate-200">
                  {computeColAvg(current.students.map((s) => s.inf3Theme))}
                </td>
                <td className="px-3 py-2.5 text-center text-slate-400 font-normal border-r border-slate-200">
                  —
                </td>
                <td className="px-3 py-2.5 text-center font-mono tabular-nums border-r border-slate-200">
                  {computeColAvg(current.students.map((s) => s.atsScore))}
                </td>
                {lksCols.map((col) => (
                  <td
                    key={col}
                    className="px-3 py-2.5 text-center text-slate-400 font-normal border-r border-slate-200"
                  >
                    —
                  </td>
                ))}
                <td className="px-3 py-2.5 text-center font-mono tabular-nums border-r border-slate-200">
                  {computeColAvg(current.students.map((s) => s.atsScore))}
                </td>
                <td className="px-3 py-2.5 text-center font-mono tabular-nums border-r border-slate-200">
                  {computeColAvg(current.students.map((s) => s.asasScore))}
                </td>
                <td className="px-3 py-2.5 text-center font-mono tabular-nums text-teal-900 bg-teal-50/70 border-r border-slate-200">
                  {computeColAvg(current.students.map((s) => s.raportAverage))}
                </td>
                <td className="px-3 py-2.5" />
              </tr>
            </tbody>
          </table>
        </div>
      </div>

      {unmatchedSubmissions.length > 0 && (
        <div className="bg-white border border-amber-200 rounded-xl p-5 space-y-3">
          <div className="flex items-start gap-2.5">
            <AlertCircle className="w-4 h-4 text-amber-700 mt-0.5 shrink-0" />
            <div>
              <h3 className="text-sm font-semibold text-slate-900">
                Karya Belum Cocok Otomatis ke Daftar Siswa ({unmatchedSubmissions.length})
              </h3>
              <p className="text-xs text-slate-600">
                Pilih kelas dan nama siswa tujuan agar nilai langsung masuk ke tabel penilaian kelas.
              </p>
            </div>
          </div>

          <div className="divide-y divide-slate-100 border border-slate-200 rounded-lg">
            {unmatchedSubmissions.map((sub) => {
              const sel = assignMap[sub.id] ?? {
                cls: classNames[0] ?? '',
                student: assessments[classNames[0]]?.students[0]?.name ?? '',
              };
              const clsStudents = assessments[sel.cls]?.students ?? [];

              return (
                <div
                  key={sub.id}
                  className="px-4 py-3 flex flex-wrap items-center justify-between gap-3 text-xs"
                >
                  <div className="min-w-0">
                    <p className="font-medium text-slate-900">
                      {sub.studentNameRaw || 'Tanpa Nama'} · Infografis {sub.infographicIndex}
                    </p>
                    <p className="text-slate-500 tabular-nums">
                      {sub.sourceFileName} · Orisinalitas: {sub.originalityScore ?? '—'} / Kesesuaian:{' '}
                      {sub.themeRelevanceScore ?? '—'}
                      {sub.rubricId
                        ? ` · Rubrik ${sub.rubricSnapshot?.title || sub.rubricId}: ${
                            sub.finalScore ?? sub.weightedTotal ?? '—'
                          }`
                        : ''}
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <select
                      value={sel.cls}
                      onChange={(e) => {
                        const newCls = e.target.value;
                        setAssignMap((prev) => ({
                          ...prev,
                          [sub.id]: {
                            cls: newCls,
                            student: assessments[newCls]?.students[0]?.name ?? '',
                          },
                        }));
                      }}
                      className="px-2.5 py-1.5 min-h-[36px] border border-slate-300 rounded-md bg-white text-slate-800"
                    >
                      {classNames.map((c) => (
                        <option key={c} value={c}>
                          {c}
                        </option>
                      ))}
                    </select>

                    <select
                      value={sel.student}
                      onChange={(e) =>
                        setAssignMap((prev) => ({
                          ...prev,
                          [sub.id]: { ...sel, student: e.target.value },
                        }))
                      }
                      className="px-2.5 py-1.5 min-h-[36px] border border-slate-300 rounded-md bg-white text-slate-800 max-w-[200px]"
                    >
                      {clsStudents.map((st) => (
                        <option key={st.name} value={st.name}>
                          {st.name}
                        </option>
                      ))}
                    </select>

                    <button
                      type="button"
                      disabled={!sel.cls || !sel.student}
                      onClick={() => void onAssignUnmatched(sub.id, sel.cls, sel.student)}
                      className="px-3 py-1.5 min-h-[36px] text-xs font-medium text-white bg-teal-700 hover:bg-teal-800 rounded-md cursor-pointer"
                    >
                      Masukkan Nilai
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {selectedStudent && (
        <StudentDetailDrawer
          student={selectedStudent}
          className={current.className}
          onClose={() => setSelectedStudentName(null)}
          onSaveStudentUpdates={(studentName, submissionUpdates, updatedAsas, verificationReason) =>
            onRecalculateStudent(
              current.className,
              studentName,
              submissionUpdates,
              updatedAsas,
              verificationReason
            )
          }
        />
      )}
    </section>
  );
}
