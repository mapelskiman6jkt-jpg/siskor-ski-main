import React, { useRef, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  ClipboardList,
  FileSpreadsheet,
  FileText,
  FolderArchive,
  Loader2,
  Sparkles,
  Trash2,
  Upload,
} from 'lucide-react';
import { ClassRoster, TemplateSchema, UploadedFileReport } from '../../shared/types.ts';

interface ThreeColumnUploadSectionProps {
  rosters: ClassRoster[];
  templateMeta: TemplateSchema | null;
  rosterReports: UploadedFileReport[];
  isUploadingRoster: boolean;
  onUploadRosterFiles: (files: File[]) => Promise<void>;

  queuedAssignmentFiles: File[];
  onAddAssignmentFiles: (files: File[]) => void;
  onRemoveQueuedAssignmentFile: (index: number) => void;
  assignmentReports: UploadedFileReport[];
  isGrading: boolean;
  gradingProgress: { done: number; total: number; message: string } | null;
  onStartGrading: () => Promise<void>;

  queuedAsasFiles: File[];
  onAddAsasFiles: (files: File[]) => void;
  onRemoveQueuedAsasFile: (index: number) => void;
  asasReports: UploadedFileReport[];
  isProcessingAsas: boolean;
  asasProgress: { done: number; total: number; message: string } | null;
  onStartAsasUpload: () => Promise<void>;

  errorMessage: string | null;

  onDeleteClass: (className: string) => Promise<void>;
  onDeleteReport: (
    reportId: string,
    resetMode?: 'roster_template' | 'assignment' | 'asas'
  ) => Promise<void>;
  replaceAssignmentMode: boolean;
  onToggleReplaceAssignmentMode: (val: boolean) => void;
}

function StatusLabel({ status }: { status: UploadedFileReport['status'] }) {
  if (status === 'error') {
    return (
      <span className="inline-flex items-center gap-1 text-[11px] font-medium text-rose-700 shrink-0">
        <AlertCircle className="w-3 h-3" /> Gagal
      </span>
    );
  }
  if (status === 'warning') {
    return (
      <span className="inline-flex items-center gap-1 text-[11px] font-medium text-amber-700 shrink-0">
        <AlertCircle className="w-3 h-3" /> Peringatan
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1 text-[11px] font-medium text-emerald-700 shrink-0">
      <CheckCircle2 className="w-3 h-3" /> Terbaca
    </span>
  );
}

export const ThreeColumnUploadSection: React.FC<ThreeColumnUploadSectionProps> = ({
  rosters,
  templateMeta,
  rosterReports,
  isUploadingRoster,
  onUploadRosterFiles,
  queuedAssignmentFiles,
  onAddAssignmentFiles,
  onRemoveQueuedAssignmentFile,
  assignmentReports,
  isGrading,
  gradingProgress,
  onStartGrading,
  queuedAsasFiles,
  onAddAsasFiles,
  onRemoveQueuedAsasFile,
  asasReports,
  isProcessingAsas,
  asasProgress,
  onStartAsasUpload,
  errorMessage,
  onDeleteClass,
  onDeleteReport,
  replaceAssignmentMode,
  onToggleReplaceAssignmentMode,
}) => {
  const rosterInputRef = useRef<HTMLInputElement | null>(null);
  const assignInputRef = useRef<HTMLInputElement | null>(null);
  const asasInputRef = useRef<HTMLInputElement | null>(null);

  const [dragCol, setDragCol] = useState<1 | 2 | 3 | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  const totalStudents = rosters.reduce((acc, r) => acc + r.students.length, 0);

  const handleDropCol1 = async (e: React.DragEvent) => {
    e.preventDefault();
    setDragCol(null);
    const files = Array.from(e.dataTransfer.files || []);
    if (files.length > 0) await onUploadRosterFiles(files);
  };

  const handleDropCol2 = (e: React.DragEvent) => {
    e.preventDefault();
    setDragCol(null);
    const files = Array.from(e.dataTransfer.files || []);
    if (files.length > 0) onAddAssignmentFiles(files);
  };

  const handleDropCol3 = (e: React.DragEvent) => {
    e.preventDefault();
    setDragCol(null);
    const files = Array.from(e.dataTransfer.files || []);
    if (files.length > 0) onAddAsasFiles(files);
  };

  const triggerDeleteClass = async (className: string) => {
    if (
      !window.confirm(
        `Hapus kelas ${className} beserta seluruh data siswa dan nilainya dari ruang kerja?`
      )
    ) {
      return;
    }
    setDeletingId(`class:${className}`);
    try {
      await onDeleteClass(className);
    } finally {
      setDeletingId(null);
    }
  };

  const triggerDeleteReport = async (
    report: UploadedFileReport,
    resetMode: 'roster_template' | 'assignment' | 'asas'
  ) => {
    const labelMap: Record<'roster_template' | 'assignment' | 'asas', string> = {
      roster_template: 'seluruh daftar kelas & data penilaian terkait',
      assignment: 'seluruh riwayat nilai tugas agar bisa diulang dari bersih',
      asas: 'seluruh nilai ASAS yang sudah masuk',
    };
    if (
      !window.confirm(
        `Hapus dokumen "${report.fileName}" dan reset ${labelMap[resetMode]}?`
      )
    ) {
      return;
    }
    setDeletingId(`report:${report.id}`);
    try {
      await onDeleteReport(report.id, resetMode);
    } finally {
      setDeletingId(null);
    }
  };

  return (
    <section id="input-dokumen" className="space-y-4">
      {errorMessage && (
        <div className="bg-rose-50 border border-rose-200 rounded-xl p-3.5 text-xs text-rose-800 flex items-start gap-2.5">
          <AlertCircle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
          <div>{errorMessage}</div>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4 sm:gap-5 items-stretch">
        {/* KOLOM 1: Daftar Nama Siswa & Template Tabel */}
        <div className="bg-white border border-slate-200 rounded-xl p-4 sm:p-5 flex flex-col justify-between gap-4 shadow-2xs">
          <div className="space-y-3">
            <div className="flex items-start gap-2.5">
              <span className="w-6 h-6 rounded-full bg-teal-50 text-teal-800 border border-teal-200 text-xs font-bold flex items-center justify-center shrink-0 mt-0.5">
                1
              </span>
              <div className="space-y-0.5">
                <h2 className="text-sm font-semibold text-slate-900">
                  Daftar Nama Siswa &amp; Template Tabel
                </h2>
                <p className="text-xs text-slate-500">
                  Unggah file Word (.docx) atau Excel (.xlsx) berisi daftar nama siswa per kelas dan format tabel nilai.
                </p>
              </div>
            </div>

            <div
              onDragOver={(e) => {
                e.preventDefault();
                setDragCol(1);
              }}
              onDragLeave={() => setDragCol(null)}
              onDrop={handleDropCol1}
              onClick={() => rosterInputRef.current?.click()}
              className={`border-2 border-dashed rounded-xl p-4 text-center cursor-pointer transition-colors ${
                dragCol === 1
                  ? 'border-teal-500 bg-teal-50/50'
                  : 'border-slate-200 hover:border-teal-400 hover:bg-slate-50/70'
              }`}
            >
              <input
                ref={rosterInputRef}
                type="file"
                multiple
                accept=".docx,.xlsx,.xls,.csv,.pdf,.zip"
                className="hidden"
                onChange={(e) => {
                  const files = Array.from(e.target.files || []);
                  if (files.length > 0) void onUploadRosterFiles(files);
                  e.target.value = '';
                }}
              />
              {isUploadingRoster ? (
                <div className="py-2 flex flex-col items-center gap-1.5 text-teal-700">
                  <Loader2 className="w-5 h-5 animate-spin" />
                  <span className="text-xs font-medium">Membaca struktur kelas &amp; siswa...</span>
                </div>
              ) : (
                <div className="py-1.5 flex flex-col items-center gap-1.5">
                  <div className="w-8 h-8 rounded-lg bg-slate-100 text-slate-600 flex items-center justify-center">
                    <FileSpreadsheet className="w-4 h-4" />
                  </div>
                  <div className="text-xs font-medium text-slate-800">
                    Pilih atau tarik file Daftar Nama Siswa
                  </div>
                  <div className="text-[11px] text-slate-400">
                    Bisa banyak file sekaligus (.docx, .xlsx, .zip)
                  </div>
                </div>
              )}
            </div>

            {rosterReports.length > 0 && (
              <div className="space-y-1.5 pt-1">
                <div className="text-[11px] font-semibold text-slate-600">Dokumen Terbaca:</div>
                <div className="max-h-28 overflow-y-auto space-y-1 pr-1">
                  {rosterReports.map((r) => (
                    <div
                      key={r.id}
                      className="flex items-center justify-between gap-2 text-xs bg-slate-50 border border-slate-100 rounded-lg px-2.5 py-1.5"
                    >
                      <span className="truncate text-slate-700" title={r.fileName}>
                        {r.fileName}
                      </span>
                      <div className="flex items-center gap-1.5 shrink-0">
                        <StatusLabel status={r.status} />
                        <button
                          type="button"
                          disabled={deletingId === `report:${r.id}`}
                          onClick={() => void triggerDeleteReport(r, 'roster_template')}
                          title="Hapus file daftar siswa ini & reset daftar kelas"
                          className="text-slate-400 hover:text-rose-600 disabled:opacity-50 p-0.5 cursor-pointer"
                        >
                          {deletingId === `report:${r.id}` ? (
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          ) : (
                            <Trash2 className="w-3.5 h-3.5" />
                          )}
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>

          {/* Ringkasan Kelas Terdeteksi dengan Tombol Hapus Per Kelas */}
          <div className="pt-3 border-t border-slate-100 text-xs space-y-1.5">
            {rosters.length > 0 ? (
              <>
                <div className="flex items-center justify-between text-slate-700 font-medium">
                  <span>Kelas terdeteksi: {rosters.length} kelas</span>
                  <span className="tabular-nums text-teal-700 font-semibold">
                    {totalStudents} siswa
                  </span>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {rosters.map((r) => (
                    <span
                      key={r.className}
                      className="inline-flex items-center gap-1 px-2 py-0.5 text-[11px] font-medium bg-slate-100 text-slate-700 rounded border border-slate-200"
                    >
                      <span>
                        {r.className} ({r.students.length})
                      </span>
                      <button
                        type="button"
                        disabled={deletingId === `class:${r.className}`}
                        onClick={() => void triggerDeleteClass(r.className)}
                        title={`Hapus kelas ${r.className}`}
                        className="text-slate-400 hover:text-rose-600 disabled:opacity-50 font-bold leading-none px-0.5 cursor-pointer"
                      >
                        ×
                      </button>
                    </span>
                  ))}
                </div>
                {templateMeta?.homeroomTeacher && (
                  <div className="text-[11px] text-slate-500">
                    Wali Kelas terdeteksi:{' '}
                    <span className="text-slate-700 font-medium">
                      {templateMeta.homeroomTeacher}
                    </span>
                  </div>
                )}
              </>
            ) : (
              <div className="text-[11px] text-slate-400">
                Belum ada file daftar nama siswa diunggah. (Opsional jika daftar nama sudah ada di dalam dokumen tugas).
              </div>
            )}
          </div>
        </div>

        {/* KOLOM 2: Dokumen Tugas Infografis Siswa */}
        <div className="bg-white border border-slate-200 rounded-xl p-4 sm:p-5 flex flex-col justify-between gap-4 shadow-2xs">
          <div className="space-y-3">
            <div className="flex items-start gap-2.5">
              <span className="w-6 h-6 rounded-full bg-teal-50 text-teal-800 border border-teal-200 text-xs font-bold flex items-center justify-center shrink-0 mt-0.5">
                2
              </span>
              <div className="space-y-0.5">
                <h2 className="text-sm font-semibold text-slate-900">
                  Dokumen Tugas Infografis Siswa
                </h2>
                <p className="text-xs text-slate-500">
                  Unggah dokumen rekap link Google Drive/Canva atau file tugas siswa (.docx, .pdf, .xlsx, gambar, .zip).
                </p>
              </div>
            </div>

            <div
              onDragOver={(e) => {
                e.preventDefault();
                setDragCol(2);
              }}
              onDragLeave={() => setDragCol(null)}
              onDrop={handleDropCol2}
              onClick={() => assignInputRef.current?.click()}
              className={`border-2 border-dashed rounded-xl p-4 text-center cursor-pointer transition-colors ${
                dragCol === 2
                  ? 'border-teal-500 bg-teal-50/50'
                  : 'border-slate-200 hover:border-teal-400 hover:bg-slate-50/70'
              }`}
            >
              <input
                ref={assignInputRef}
                type="file"
                multiple
                accept=".docx,.pdf,.xlsx,.xls,.csv,.txt,.png,.jpg,.jpeg,.webp,.zip"
                className="hidden"
                onChange={(e) => {
                  const files = Array.from(e.target.files || []);
                  if (files.length > 0) onAddAssignmentFiles(files);
                  e.target.value = '';
                }}
              />
              <div className="py-1.5 flex flex-col items-center gap-1.5">
                <div className="w-8 h-8 rounded-lg bg-teal-50 text-teal-700 flex items-center justify-center">
                  <Upload className="w-4 h-4" />
                </div>
                <div className="text-xs font-medium text-slate-800">
                  Pilih atau tarik dokumen tugas siswa
                </div>
                <div className="text-[11px] text-slate-400">
                  Mendukung beberapa kelas/bab sekaligus (.docx, .pdf, .xlsx, gambar, .zip)
                </div>
              </div>
            </div>

            {queuedAssignmentFiles.length > 0 && (
              <div className="space-y-1.5">
                <div className="text-[11px] font-semibold text-slate-600">
                  Siap Diproses ({queuedAssignmentFiles.length} file):
                </div>
                <div className="max-h-24 overflow-y-auto space-y-1 pr-1">
                  {queuedAssignmentFiles.map((f, idx) => (
                    <div
                      key={`${f.name}-${idx}`}
                      className="flex items-center justify-between gap-2 text-xs bg-slate-50 border border-slate-200/80 rounded-lg px-2.5 py-1"
                    >
                      <span className="truncate text-slate-700">{f.name}</span>
                      <button
                        type="button"
                        onClick={() => onRemoveQueuedAssignmentFile(idx)}
                        className="text-slate-400 hover:text-rose-600 p-0.5 cursor-pointer"
                        title="Hapus dari antrean"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {assignmentReports.length > 0 && (
              <div className="space-y-1.5">
                <div className="text-[11px] font-semibold text-slate-600">
                  Status Tugas Terbaca:
                </div>
                <div className="max-h-24 overflow-y-auto space-y-1 pr-1">
                  {assignmentReports.map((r) => (
                    <div
                      key={r.id}
                      className="flex items-center justify-between gap-2 text-xs bg-slate-50 border border-slate-100 rounded-lg px-2.5 py-1"
                    >
                      <span className="truncate text-slate-700" title={r.summary}>
                        {r.fileName}
                      </span>
                      <div className="flex items-center gap-1.5 shrink-0">
                        <StatusLabel status={r.status} />
                        <button
                          type="button"
                          disabled={deletingId === `report:${r.id}`}
                          onClick={() => void triggerDeleteReport(r, 'assignment')}
                          title="Hapus file tugas ini & reset nilai tugas"
                          className="text-slate-400 hover:text-rose-600 disabled:opacity-50 p-0.5 cursor-pointer"
                        >
                          {deletingId === `report:${r.id}` ? (
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          ) : (
                            <Trash2 className="w-3.5 h-3.5" />
                          )}
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>

          <div className="pt-2 border-t border-slate-100 space-y-2">
            {isGrading && gradingProgress && (
              <div className="text-[11px] text-teal-800 bg-teal-50 border border-teal-200 rounded-lg px-2.5 py-1.5 flex items-center gap-2">
                <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
                <span className="truncate">{gradingProgress.message}</span>
              </div>
            )}

            {queuedAssignmentFiles.length > 0 && assignmentReports.length > 0 && (
              <label className="flex items-start gap-2 text-[11px] text-slate-700 bg-amber-50/70 border border-amber-200/80 rounded-lg px-2.5 py-1.5 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={replaceAssignmentMode}
                  onChange={(e) => onToggleReplaceAssignmentMode(e.target.checked)}
                  className="mt-0.5 rounded border-slate-300 text-teal-700 focus:ring-teal-600"
                />
                <span>
                  <strong>Timpa/ganti tugas lama</strong> (hapus riwayat tugas sebelumnya agar nilai tidak tercampur)
                </span>
              </label>
            )}

            <button
              type="button"
              disabled={queuedAssignmentFiles.length === 0 || isGrading}
              onClick={() => void onStartGrading()}
              className="w-full py-2 px-3 text-xs font-medium text-white bg-teal-700 hover:bg-teal-800 disabled:bg-slate-200 disabled:text-slate-400 disabled:cursor-not-allowed rounded-lg transition-colors flex items-center justify-center gap-1.5 cursor-pointer"
            >
              {isGrading ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  Menilai &amp; Memeriksa Batas Waktu WIB...
                </>
              ) : (
                <>
                  <Sparkles className="w-3.5 h-3.5" />
                  Baca &amp; Nilai Tugas ({queuedAssignmentFiles.length})
                </>
              )}
            </button>
          </div>
        </div>

        {/* KOLOM 3: Nilai ASAS (Opsional) */}
        <div className="bg-white border border-slate-200 rounded-xl p-4 sm:p-5 flex flex-col justify-between gap-4 shadow-2xs">
          <div className="space-y-3">
            <div className="flex items-start gap-2.5">
              <span className="w-6 h-6 rounded-full bg-slate-100 text-slate-700 border border-slate-200 text-xs font-bold flex items-center justify-center shrink-0 mt-0.5">
                3
              </span>
              <div className="space-y-0.5">
                <div className="flex items-center gap-2">
                  <h2 className="text-sm font-semibold text-slate-900">Nilai ASAS</h2>
                  <span className="px-1.5 py-0.5 text-[10px] font-medium bg-slate-100 text-slate-600 rounded">
                    Opsional
                  </span>
                </div>
                <p className="text-xs text-slate-500">
                  Unggah file Nilai ASAS jika sudah ada. Nilai ASAS akan dipasangkan ke nama siswa dan dirata-rata otomatis dengan ATS.
                </p>
              </div>
            </div>

            <div
              onDragOver={(e) => {
                e.preventDefault();
                setDragCol(3);
              }}
              onDragLeave={() => setDragCol(null)}
              onDrop={handleDropCol3}
              onClick={() => asasInputRef.current?.click()}
              className={`border-2 border-dashed rounded-xl p-4 text-center cursor-pointer transition-colors ${
                dragCol === 3
                  ? 'border-teal-500 bg-teal-50/50'
                  : 'border-slate-200 hover:border-teal-400 hover:bg-slate-50/70'
              }`}
            >
              <input
                ref={asasInputRef}
                type="file"
                multiple
                accept=".xlsx,.xls,.csv,.docx,.pdf,.zip"
                className="hidden"
                onChange={(e) => {
                  const files = Array.from(e.target.files || []);
                  if (files.length > 0) onAddAsasFiles(files);
                  e.target.value = '';
                }}
              />
              <div className="py-1.5 flex flex-col items-center gap-1.5">
                <div className="w-8 h-8 rounded-lg bg-slate-100 text-slate-600 flex items-center justify-center">
                  <ClipboardList className="w-4 h-4" />
                </div>
                <div className="text-xs font-medium text-slate-800">
                  Pilih atau tarik file Nilai ASAS
                </div>
                <div className="text-[11px] text-slate-400">
                  Mendukung Excel (.xlsx), Word (.docx), PDF, atau ZIP multi-kelas
                </div>
              </div>
            </div>

            {queuedAsasFiles.length > 0 && (
              <div className="space-y-1.5">
                <div className="text-[11px] font-semibold text-slate-600">
                  File ASAS Siap Diproses ({queuedAsasFiles.length}):
                </div>
                <div className="max-h-24 overflow-y-auto space-y-1 pr-1">
                  {queuedAsasFiles.map((f, idx) => (
                    <div
                      key={`${f.name}-${idx}`}
                      className="flex items-center justify-between gap-2 text-xs bg-slate-50 border border-slate-200/80 rounded-lg px-2.5 py-1"
                    >
                      <span className="truncate text-slate-700">{f.name}</span>
                      <button
                        type="button"
                        onClick={() => onRemoveQueuedAsasFile(idx)}
                        className="text-slate-400 hover:text-rose-600 p-0.5 cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {asasReports.length > 0 && (
              <div className="space-y-1.5">
                <div className="text-[11px] font-semibold text-slate-600">
                  Status File ASAS Terbaca:
                </div>
                <div className="max-h-24 overflow-y-auto space-y-1 pr-1">
                  {asasReports.map((r) => (
                    <div
                      key={r.id}
                      className="flex items-center justify-between gap-2 text-xs bg-slate-50 border border-slate-100 rounded-lg px-2.5 py-1"
                    >
                      <span className="truncate text-slate-700" title={r.summary}>
                        {r.fileName}
                      </span>
                      <div className="flex items-center gap-1.5 shrink-0">
                        <StatusLabel status={r.status} />
                        <button
                          type="button"
                          disabled={deletingId === `report:${r.id}`}
                          onClick={() => void triggerDeleteReport(r, 'asas')}
                          title="Hapus file ASAS ini & reset nilai ASAS"
                          className="text-slate-400 hover:text-rose-600 disabled:opacity-50 p-0.5 cursor-pointer"
                        >
                          {deletingId === `report:${r.id}` ? (
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          ) : (
                            <Trash2 className="w-3.5 h-3.5" />
                          )}
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>

          <div className="pt-2 border-t border-slate-100 space-y-2">
            {isProcessingAsas && asasProgress && (
              <div className="text-[11px] text-teal-800 bg-teal-50 border border-teal-200 rounded-lg px-2.5 py-1.5 flex items-center gap-2">
                <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
                <span className="truncate">{asasProgress.message}</span>
              </div>
            )}
            <button
              type="button"
              disabled={queuedAsasFiles.length === 0 || isProcessingAsas}
              onClick={() => void onStartAsasUpload()}
              className="w-full py-2 px-3 text-xs font-medium text-slate-800 bg-slate-100 hover:bg-slate-200 disabled:bg-slate-100 disabled:text-slate-400 disabled:cursor-not-allowed rounded-lg transition-colors flex items-center justify-center gap-1.5 cursor-pointer"
            >
              {isProcessingAsas ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  Memasangkan Nilai ASAS...
                </>
              ) : (
                <>
                  <FileText className="w-3.5 h-3.5" />
                  Masukkan Nilai ASAS ({queuedAsasFiles.length})
                </>
              )}
            </button>
          </div>
        </div>
      </div>
    </section>
  );
};
