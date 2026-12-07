import React, { useRef, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  ClipboardList,
  FileSpreadsheet,
  FileText,
  Loader2,
  Trash2,
  Upload,
} from 'lucide-react';
import {
  ClassRoster,
  TemplateSchema,
  UploadedFileReport,
} from '../../shared/types.ts';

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
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function StatusLabel({ status }: { status: UploadedFileReport['status'] }) {
  if (status === 'success') {
    return (
      <span className="inline-flex items-center gap-1 text-xs font-medium text-emerald-700 whitespace-nowrap shrink-0">
        <CheckCircle2 className="w-3.5 h-3.5" />
        Berhasil
      </span>
    );
  }
  if (status === 'partial') {
    return (
      <span className="inline-flex items-center gap-1 text-xs font-medium text-amber-700 whitespace-nowrap shrink-0">
        <AlertCircle className="w-3.5 h-3.5" />
        Sebagian
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1 text-xs font-medium text-rose-700 whitespace-nowrap shrink-0">
      <AlertCircle className="w-3.5 h-3.5" />
      Gagal
    </span>
  );
}

export function ThreeColumnUploadSection({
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
}: ThreeColumnUploadSectionProps) {
  const rosterInputRef = useRef<HTMLInputElement>(null);
  const assignmentInputRef = useRef<HTMLInputElement>(null);
  const asasInputRef = useRef<HTMLInputElement>(null);

  const [dragCol1, setDragCol1] = useState(false);
  const [dragCol2, setDragCol2] = useState(false);
  const [dragCol3, setDragCol3] = useState(false);

  const totalStudents = rosters.reduce((acc, r) => acc + r.students.length, 0);

  return (
    <section id="input-dokumen" className="space-y-4">
      {errorMessage && (
        <div
          role="alert"
          className="flex items-start gap-2.5 bg-rose-50 border border-rose-200 text-rose-900 rounded-xl px-4 py-3 text-sm"
        >
          <AlertCircle className="w-4 h-4 text-rose-700 mt-0.5 shrink-0" />
          <p>{errorMessage}</p>
        </div>
      )}

      {/* Strictly 3 Separate Input Columns */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-5 items-stretch">
        {/* KOLOM 1: Data Siswa & Format Tabel Nilai */}
        <div className="bg-white border border-slate-200 rounded-xl p-5 flex flex-col justify-between gap-4">
          <div className="space-y-4">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h2 className="text-sm font-semibold text-slate-900">
                  1. Data Siswa &amp; Format Tabel
                </h2>
                <p className="text-xs text-slate-500 mt-1">
                  Unggah 1 atau banyak file (5–50+ kelas sekaligus) atau arsip ZIP berisi daftar nama siswa per kelas dan contoh tabel.
                </p>
              </div>
              <FileSpreadsheet className="w-5 h-5 text-teal-700 shrink-0" />
            </div>

            <div
              onDragOver={(e) => {
                e.preventDefault();
                setDragCol1(true);
              }}
              onDragLeave={() => setDragCol1(false)}
              onDrop={(e) => {
                e.preventDefault();
                setDragCol1(false);
                const files = Array.from(e.dataTransfer.files);
                if (files.length > 0) void onUploadRosterFiles(files);
              }}
              onClick={() => rosterInputRef.current?.click()}
              className={`border border-dashed rounded-lg px-4 py-5 text-center cursor-pointer transition-colors ${
                dragCol1
                  ? 'border-teal-600 bg-teal-50/50'
                  : 'border-slate-300 bg-slate-50/60 hover:border-teal-600 hover:bg-slate-50'
              }`}
            >
              <input
                ref={rosterInputRef}
                type="file"
                multiple
                className="hidden"
                onChange={(e) => {
                  const list = Array.from(e.target.files ?? []);
                  if (list.length > 0) void onUploadRosterFiles(list);
                  e.target.value = '';
                }}
              />
              {isUploadingRoster ? (
                <div className="inline-flex items-center gap-2 text-xs font-medium text-teal-800">
                  <Loader2 className="w-4 h-4 animate-spin" />
                  Membaca data siswa multi-kelas...
                </div>
              ) : (
                <div className="space-y-1">
                  <Upload className="w-4 h-4 text-slate-500 mx-auto" />
                  <p className="text-xs font-medium text-slate-800">
                    Pilih / seret file data siswa (multi-kelas)
                  </p>
                  <p className="text-[11px] text-slate-500">.xlsx, .xls, .csv, .docx, atau .zip</p>
                </div>
              )}
            </div>

            {rosterReports.length > 0 ? (
              <div className="space-y-1.5">
                <div className="flex items-center justify-between text-xs text-slate-500">
                  <span className="font-medium text-slate-700">Dokumen Terbaca</span>
                  <span className="tabular-nums">
                    {rosters.length} kelas · {totalStudents} siswa
                  </span>
                </div>
                <div className="divide-y divide-slate-100 border border-slate-200 rounded-lg bg-slate-50/40 max-h-44 overflow-y-auto">
                  {rosterReports.map((rep) => (
                    <div key={rep.id} className="px-3 py-2 flex items-start justify-between gap-2.5">
                      <div className="min-w-0">
                        <p className="text-xs font-medium text-slate-900 truncate">{rep.fileName}</p>
                        <p className="text-[11px] text-slate-500 mt-0.5">
                          {rep.fileType} · {formatBytes(rep.fileSize)} · {rep.summary}
                        </p>
                      </div>
                      <StatusLabel status={rep.status} />
                    </div>
                  ))}
                </div>
              </div>
            ) : (
              <p className="text-xs text-slate-400">Belum ada dokumen data siswa yang diunggah.</p>
            )}
          </div>

          {rosters.length > 0 && (
            <div className="pt-3 border-t border-slate-100 text-xs text-slate-600 max-h-20 overflow-y-auto flex flex-wrap items-center gap-x-2 gap-y-1">
              <span className="font-medium text-slate-800">Kelas ({rosters.length}):</span>
              {rosters.map((r, i) => (
                <React.Fragment key={r.className}>
                  {i > 0 && (
                    <span className="text-slate-300" aria-hidden="true">
                      /
                    </span>
                  )}
                  <span className="tabular-nums">
                    {r.className} ({r.students.length})
                  </span>
                </React.Fragment>
              ))}
              {templateMeta && (
                <>
                  <span className="text-slate-300" aria-hidden="true">
                    ·
                  </span>
                  <span className="text-teal-700 font-medium">Tabel aktif</span>
                </>
              )}
            </div>
          )}
        </div>

        {/* KOLOM 2: Dokumen Tugas Infografis */}
        <div className="bg-white border border-slate-200 rounded-xl p-5 flex flex-col justify-between gap-4">
          <div className="space-y-4">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h2 className="text-sm font-semibold text-slate-900">
                  2. Dokumen Tugas Infografis
                </h2>
                <p className="text-xs text-slate-500 mt-1">
                  Unggah dokumen daftar tugas (.docx, .xlsx, .pdf) berisi tautan Google Drive/Canva atau file gambar/PDF/ZIP karya siswa.
                </p>
              </div>
              <FileText className="w-5 h-5 text-teal-700 shrink-0" />
            </div>

            <div
              onDragOver={(e) => {
                e.preventDefault();
                setDragCol2(true);
              }}
              onDragLeave={() => setDragCol2(false)}
              onDrop={(e) => {
                e.preventDefault();
                setDragCol2(false);
                const files = Array.from(e.dataTransfer.files);
                if (files.length > 0) onAddAssignmentFiles(files);
              }}
              onClick={() => assignmentInputRef.current?.click()}
              className={`border border-dashed rounded-lg px-4 py-5 text-center cursor-pointer transition-colors ${
                dragCol2
                  ? 'border-teal-600 bg-teal-50/50'
                  : 'border-slate-300 bg-slate-50/60 hover:border-teal-600 hover:bg-slate-50'
              }`}
            >
              <input
                ref={assignmentInputRef}
                type="file"
                multiple
                className="hidden"
                onChange={(e) => {
                  const list = Array.from(e.target.files ?? []);
                  if (list.length > 0) onAddAssignmentFiles(list);
                  e.target.value = '';
                }}
              />
              <div className="space-y-1">
                <Upload className="w-4 h-4 text-slate-500 mx-auto" />
                <p className="text-xs font-medium text-slate-800">
                  Pilih / seret dokumen tugas infografis
                </p>
                <p className="text-[11px] text-slate-500">.docx, .xlsx, .csv, .pdf, .jpg/.png, .zip</p>
              </div>
            </div>

            {queuedAssignmentFiles.length > 0 && (
              <div className="space-y-1.5">
                <span className="text-xs font-medium text-slate-700 block">
                  Antrean Tugas ({queuedAssignmentFiles.length})
                </span>
                <div className="divide-y divide-slate-100 border border-slate-200 rounded-lg max-h-32 overflow-y-auto">
                  {queuedAssignmentFiles.map((file, idx) => (
                    <div
                      key={`${file.name}-${idx}`}
                      className="px-3 py-1.5 flex items-center justify-between gap-2"
                    >
                      <div className="min-w-0">
                        <p className="text-xs font-medium text-slate-900 truncate">{file.name}</p>
                        <p className="text-[11px] text-slate-500 tabular-nums">
                          {formatBytes(file.size)}
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onRemoveQueuedAssignmentFile(idx);
                        }}
                        aria-label={`Hapus ${file.name}`}
                        className="p-1 text-slate-400 hover:text-rose-600 transition-colors cursor-pointer"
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
                <span className="text-xs font-medium text-slate-700 block">
                  Status Tugas Terbaca ({assignmentReports.length})
                </span>
                <div className="divide-y divide-slate-100 border border-slate-200 rounded-lg bg-slate-50/40 max-h-40 overflow-y-auto">
                  {assignmentReports.map((rep) => (
                    <div key={rep.id} className="px-3 py-2 flex items-start justify-between gap-2.5">
                      <div className="min-w-0">
                        <p className="text-xs font-medium text-slate-900 truncate">
                          {rep.fileName}
                          {rep.role === 'supplemental' && (
                            <span className="text-teal-700 font-normal"> · Susulan</span>
                          )}
                        </p>
                        <p className="text-[11px] text-slate-500 mt-0.5">
                          {rep.fileType} · {formatBytes(rep.fileSize)} · {rep.summary}
                        </p>
                      </div>
                      <StatusLabel status={rep.status} />
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>

          {isGrading && gradingProgress && (
            <div className="bg-teal-50/70 border border-teal-200 rounded-lg px-3 py-2 space-y-1.5">
              <div className="flex items-center justify-between gap-2 text-[11px] text-teal-900">
                <span className="truncate font-medium">{gradingProgress.message}</span>
                {gradingProgress.total > 0 && (
                  <span className="font-mono tabular-nums shrink-0">
                    {gradingProgress.done}/{gradingProgress.total}
                  </span>
                )}
              </div>
              <div className="w-full h-1.5 bg-teal-100 rounded-full overflow-hidden">
                <div
                  className="h-full bg-teal-700 transition-all duration-200"
                  style={{
                    width: `${
                      gradingProgress.total > 0
                        ? Math.min(100, Math.round((gradingProgress.done / gradingProgress.total) * 100))
                        : 15
                    }%`,
                  }}
                />
              </div>
            </div>
          )}

          <div className="bg-slate-50 border border-slate-200 rounded-lg p-3 space-y-1">
            <p className="text-[11px] font-semibold text-slate-800">
              Batas Waktu Mengikat (WIB · Saling Terkait)
            </p>
            <p className="text-[11px] text-slate-600 leading-relaxed">
              Infografis 1: maks. <strong>10 Sep 2026 23.00 WIB</strong> · Infografis 2 &amp; 3: maks.{' '}
              <strong>30 Nov 2026 23.00 WIB</strong>. Tanpa link/waktu, terkunci (403), 404, atau duplikat otomatis diberi <strong>nilai 0</strong>.
            </p>
          </div>

          <div className="pt-3 border-t border-slate-100 flex items-center justify-between gap-3">
            <span className="text-[11px] text-slate-500">
              {queuedAssignmentFiles.length > 0
                ? `${queuedAssignmentFiles.length} file siap dinilai`
                : 'Multi-kelas paralel · isi ATS'}
            </span>
            <button
              type="button"
              disabled={isGrading || queuedAssignmentFiles.length === 0}
              onClick={() => void onStartGrading()}
              className="px-3.5 py-2 text-xs font-medium text-white bg-teal-700 hover:bg-teal-800 disabled:bg-slate-300 disabled:cursor-not-allowed rounded-lg transition-colors inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
            >
              {isGrading ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  Menilai Cepat...
                </>
              ) : (
                'Baca & Nilai Tugas'
              )}
            </button>
          </div>
        </div>

        {/* KOLOM 3: Dokumen Nilai ASAS */}
        <div className="bg-white border border-slate-200 rounded-xl p-5 flex flex-col justify-between gap-4">
          <div className="space-y-4">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h2 className="text-sm font-semibold text-slate-900">
                  3. Dokumen Nilai ASAS
                </h2>
                <p className="text-xs text-slate-500 mt-1">
                  Impor daftar Nilai ASAS untuk satu atau puluhan kelas sekaligus (Excel banyak sheet, Word banyak tabel, PDF, atau arsip ZIP).
                </p>
              </div>
              <ClipboardList className="w-5 h-5 text-teal-700 shrink-0" />
            </div>

            <div
              onDragOver={(e) => {
                e.preventDefault();
                setDragCol3(true);
              }}
              onDragLeave={() => setDragCol3(false)}
              onDrop={(e) => {
                e.preventDefault();
                setDragCol3(false);
                const files = Array.from(e.dataTransfer.files);
                if (files.length > 0) onAddAsasFiles(files);
              }}
              onClick={() => asasInputRef.current?.click()}
              className={`border border-dashed rounded-lg px-4 py-5 text-center cursor-pointer transition-colors ${
                dragCol3
                  ? 'border-teal-600 bg-teal-50/50'
                  : 'border-slate-300 bg-slate-50/60 hover:border-teal-600 hover:bg-slate-50'
              }`}
            >
              <input
                ref={asasInputRef}
                type="file"
                multiple
                className="hidden"
                onChange={(e) => {
                  const list = Array.from(e.target.files ?? []);
                  if (list.length > 0) onAddAsasFiles(list);
                  e.target.value = '';
                }}
              />
              <div className="space-y-1">
                <Upload className="w-4 h-4 text-slate-500 mx-auto" />
                <p className="text-xs font-medium text-slate-800">
                  Pilih / seret file Nilai ASAS (multi-kelas)
                </p>
                <p className="text-[11px] text-slate-500">.xlsx, .xls, .csv, .docx, .pdf, atau .zip</p>
              </div>
            </div>

            {queuedAsasFiles.length > 0 && (
              <div className="space-y-1.5">
                <span className="text-xs font-medium text-slate-700 block">
                  Antrean ASAS ({queuedAsasFiles.length})
                </span>
                <div className="divide-y divide-slate-100 border border-slate-200 rounded-lg max-h-32 overflow-y-auto">
                  {queuedAsasFiles.map((file, idx) => (
                    <div
                      key={`${file.name}-${idx}`}
                      className="px-3 py-1.5 flex items-center justify-between gap-2"
                    >
                      <div className="min-w-0">
                        <p className="text-xs font-medium text-slate-900 truncate">{file.name}</p>
                        <p className="text-[11px] text-slate-500 tabular-nums">
                          {formatBytes(file.size)}
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onRemoveQueuedAsasFile(idx);
                        }}
                        aria-label={`Hapus ${file.name}`}
                        className="p-1 text-slate-400 hover:text-rose-600 transition-colors cursor-pointer"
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
                <span className="text-xs font-medium text-slate-700 block">
                  Status File ASAS Terbaca ({asasReports.length})
                </span>
                <div className="divide-y divide-slate-100 border border-slate-200 rounded-lg bg-slate-50/40 max-h-40 overflow-y-auto">
                  {asasReports.map((rep) => (
                    <div key={rep.id} className="px-3 py-2 flex items-start justify-between gap-2.5">
                      <div className="min-w-0">
                        <p className="text-xs font-medium text-slate-900 truncate">{rep.fileName}</p>
                        <p className="text-[11px] text-slate-500 mt-0.5">
                          {rep.fileType} · {formatBytes(rep.fileSize)} · {rep.summary}
                        </p>
                      </div>
                      <StatusLabel status={rep.status} />
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>

          {isProcessingAsas && asasProgress && (
            <div className="bg-slate-100 border border-slate-300 rounded-lg px-3 py-2 space-y-1.5">
              <div className="flex items-center justify-between gap-2 text-[11px] text-slate-800">
                <span className="truncate font-medium">{asasProgress.message}</span>
                {asasProgress.total > 0 && (
                  <span className="font-mono tabular-nums shrink-0">
                    {asasProgress.done}/{asasProgress.total}
                  </span>
                )}
              </div>
              <div className="w-full h-1.5 bg-slate-200 rounded-full overflow-hidden">
                <div
                  className="h-full bg-slate-800 transition-all duration-200"
                  style={{
                    width: `${
                      asasProgress.total > 0
                        ? Math.min(100, Math.round((asasProgress.done / asasProgress.total) * 100))
                        : 20
                    }%`,
                  }}
                />
              </div>
            </div>
          )}

          <div className="pt-3 border-t border-slate-100 flex items-center justify-between gap-3">
            <span className="text-[11px] text-slate-500">
              {queuedAsasFiles.length > 0
                ? `${queuedAsasFiles.length} file ASAS siap dibaca`
                : 'Terpisah dari nilai tugas'}
            </span>
            <button
              type="button"
              disabled={isProcessingAsas || queuedAsasFiles.length === 0}
              onClick={() => void onStartAsasUpload()}
              className="px-3.5 py-2 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 disabled:bg-slate-300 disabled:cursor-not-allowed rounded-lg transition-colors inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
            >
              {isProcessingAsas ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  Membaca ASAS...
                </>
              ) : (
                'Baca Nilai ASAS'
              )}
            </button>
          </div>
        </div>
      </div>
    </section>
  );
}
