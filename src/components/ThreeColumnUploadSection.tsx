import React, { useRef, useState } from 'react';
import {
  AlertCircle,
  Check,
  CheckCircle2,
  ClipboardList,
  Edit3,
  FileSpreadsheet,
  FileText,
  Image as ImageIcon,
  Link2,
  Loader2,
  Plus,
  RefreshCw,
  Sparkles,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { ClassRoster, TemplateSchema, UploadedFileReport } from '../../shared/types.ts';

interface ThreeColumnUploadSectionProps {
  rosters: ClassRoster[];
  templateMeta: TemplateSchema | null;
  rosterReports: UploadedFileReport[];
  isUploadingRoster: boolean;
  onUploadRosterFiles: (files: File[]) => Promise<void>;
  onReplaceRosterReport: (reportId: string, files: File[]) => Promise<void>;

  queuedAssignmentFiles: File[];
  onAddAssignmentFiles: (files: File[]) => void;
  onAddAssignmentLink: (url: string, label?: string) => void;
  onRemoveQueuedAssignmentFile: (index: number) => void;
  onReplaceQueuedAssignmentFile: (index: number, nextFile: File) => void;
  selectedTargetClass: string;
  onSelectTargetClass: (cls: string) => void;
  assignmentReports: UploadedFileReport[];
  onReplaceAssignmentReport: (
    reportId: string,
    files: File[],
    targetClassName?: string
  ) => Promise<void>;
  isGrading: boolean;
  gradingProgress: { done: number; total: number; message: string } | null;
  onStartGrading: () => Promise<void>;

  queuedAsasFiles: File[];
  onAddAsasFiles: (files: File[]) => void;
  onRemoveQueuedAsasFile: (index: number) => void;
  onReplaceQueuedAsasFile: (index: number, nextFile: File) => void;
  asasReports: UploadedFileReport[];
  onReplaceAsasReport: (reportId: string, files: File[]) => Promise<void>;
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

type PendingConfirmation =
  | { type: 'class'; className: string }
  | {
      type: 'report';
      report: UploadedFileReport;
      resetMode: 'roster_template' | 'assignment' | 'asas';
    }
  | {
      type: 'replace_assignment_report';
      report: UploadedFileReport;
      files: File[];
    };

function StatusLabel({ status }: { status: UploadedFileReport['status'] }) {
  if (status === 'error') {
    return (
      <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-rose-700 dark:text-rose-400 shrink-0">
        <AlertCircle className="w-3 h-3" /> Gagal
      </span>
    );
  }
  if (status === 'partial') {
    return (
      <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-amber-800 dark:text-amber-400 shrink-0">
        <AlertCircle className="w-3 h-3" /> Parsial
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-emerald-700 dark:text-emerald-400 shrink-0">
      <CheckCircle2 className="w-3 h-3" /> Terbaca
    </span>
  );
}

function ProgressIndicator({
  progress,
}: {
  progress: { done: number; total: number; message: string };
}) {
  const pct =
    progress.total > 0
      ? Math.min(100, Math.max(4, Math.round((progress.done / progress.total) * 100)))
      : 15;
  return (
    <div className="crystal-card rounded-2xl px-3 py-2.5 space-y-1.5 text-[11px] text-teal-900 dark:text-teal-200">
      <div className="flex items-center justify-between gap-2">
        <span className="inline-flex items-center gap-1.5 font-semibold truncate">
          <Loader2 className="w-3.5 h-3.5 animate-spin text-teal-700 dark:text-teal-400 shrink-0" />
          <span className="truncate">{progress.message}</span>
        </span>
        {progress.total > 0 && (
          <span className="font-mono font-semibold tabular-nums text-teal-800 dark:text-teal-300 shrink-0">
            {progress.done}/{progress.total}
          </span>
        )}
      </div>
      <div className="crystal-progress-track h-1.5 w-full rounded-full overflow-hidden">
        <div
          className="h-full bg-gradient-to-r from-teal-600 to-sky-600 rounded-full transition-all duration-200"
          style={{ width: `${pct}%` }}
        />
      </div>
    </div>
  );
}

export const ThreeColumnUploadSection: React.FC<ThreeColumnUploadSectionProps> = ({
  rosters,
  templateMeta,
  rosterReports,
  isUploadingRoster,
  onUploadRosterFiles,
  onReplaceRosterReport,
  queuedAssignmentFiles,
  onAddAssignmentFiles,
  onAddAssignmentLink,
  onRemoveQueuedAssignmentFile,
  onReplaceQueuedAssignmentFile,
  selectedTargetClass,
  onSelectTargetClass,
  assignmentReports,
  onReplaceAssignmentReport,
  isGrading,
  gradingProgress,
  onStartGrading,
  queuedAsasFiles,
  onAddAsasFiles,
  onRemoveQueuedAsasFile,
  onReplaceQueuedAsasFile,
  asasReports,
  onReplaceAsasReport,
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

  const replaceRosterInputRef = useRef<HTMLInputElement | null>(null);
  const replaceQueuedAssignInputRef = useRef<HTMLInputElement | null>(null);
  const replaceAssignReportInputRef = useRef<HTMLInputElement | null>(null);
  const replaceQueuedAsasInputRef = useRef<HTMLInputElement | null>(null);
  const replaceAsasReportInputRef = useRef<HTMLInputElement | null>(null);

  const [replaceTargetId, setReplaceTargetId] = useState<string | null>(null);
  const [replaceQueueIdx, setReplaceQueueIdx] = useState<number | null>(null);
  const [replacingId, setReplacingId] = useState<string | null>(null);

  const [dragCol, setDragCol] = useState<1 | 2 | 3 | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [pendingConfirm, setPendingConfirm] = useState<PendingConfirmation | null>(null);

  // Quick link entry for Column 2 (Drive / Canva)
  const [showLinkInput, setShowLinkInput] = useState(false);
  const [linkUrlInput, setLinkUrlInput] = useState('');
  const [linkLabelInput, setLinkLabelInput] = useState('');
  const [linkError, setLinkError] = useState<string | null>(null);

  // Inline edit link for queued .txt link items
  const [editingQueuedLinkIdx, setEditingQueuedLinkIdx] = useState<number | null>(null);
  const [editingQueuedLinkUrl, setEditingQueuedLinkUrl] = useState('');
  const [editingQueuedLinkLabel, setEditingQueuedLinkLabel] = useState('');
  const [editingQueuedLinkError, setEditingQueuedLinkError] = useState<string | null>(null);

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

  const handleSubmitQuickLink = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = linkUrlInput.trim();
    if (!/^https?:\/\/\S+/i.test(trimmed)) {
      setLinkError('Masukkan tautan lengkap yang diawali http:// atau https://.');
      return;
    }
    setLinkError(null);
    onAddAssignmentLink(trimmed, linkLabelInput.trim() || undefined);
    setLinkUrlInput('');
    setLinkLabelInput('');
    setShowLinkInput(false);
  };

  const startEditingQueuedLink = async (idx: number, file: File) => {
    setEditingQueuedLinkError(null);
    try {
      const text = await file.text();
      const urlMatch = text.match(/https?:\/\/\S+/i);
      const url = urlMatch ? urlMatch[0] : '';
      const beforeUrl = urlMatch
        ? text.slice(0, text.indexOf(urlMatch[0])).replace(/[—\-:\s]+$/g, '').trim()
        : file.name.replace(/\.txt$/i, '');
      setEditingQueuedLinkIdx(idx);
      setEditingQueuedLinkUrl(url);
      setEditingQueuedLinkLabel(beforeUrl);
    } catch {
      setEditingQueuedLinkIdx(idx);
      setEditingQueuedLinkUrl('');
      setEditingQueuedLinkLabel(file.name.replace(/\.txt$/i, ''));
    }
  };

  const saveEditedQueuedLink = (idx: number) => {
    const trimmedUrl = editingQueuedLinkUrl.trim();
    if (!/^https?:\/\/\S+/i.test(trimmedUrl)) {
      setEditingQueuedLinkError('Link harus diawali http:// atau https://.');
      return;
    }
    const label = editingQueuedLinkLabel.trim();
    const safeLabel = (label || 'Tautan_Tugas').replace(/[^a-zA-Z0-9_-]+/g, '_');
    const content = `${label ? `${label} — ` : ''}${trimmedUrl}\n`;
    const nextFile = new File([content], `${safeLabel}.txt`, { type: 'text/plain' });
    onReplaceQueuedAssignmentFile(idx, nextFile);
    setEditingQueuedLinkIdx(null);
    setEditingQueuedLinkError(null);
  };

  const executeConfirmedAction = async () => {
    if (!pendingConfirm) return;
    const target = pendingConfirm;
    setPendingConfirm(null);

    if (target.type === 'class') {
      setDeletingId(`class:${target.className}`);
      try {
        await onDeleteClass(target.className);
      } finally {
        setDeletingId(null);
      }
      return;
    }

    if (target.type === 'replace_assignment_report') {
      setReplacingId(`assignment:${target.report.id}`);
      try {
        await onReplaceAssignmentReport(
          target.report.id,
          target.files,
          selectedTargetClass || undefined
        );
      } finally {
        setReplacingId(null);
      }
      return;
    }

    setDeletingId(`report:${target.report.id}`);
    try {
      await onDeleteReport(target.report.id, target.resetMode);
    } finally {
      setDeletingId(null);
    }
  };

  const resetReasonText = (mode: 'roster_template' | 'assignment' | 'asas') => {
    switch (mode) {
      case 'roster_template':
        return 'daftar siswa dan kelas yang hanya berasal dari dokumen ini akan dihapus agar Anda dapat mengganti struktur kelas dengan bersih.';
      case 'assignment':
        return 'nilai tugas yang berasal dari dokumen ini akan dihapus secara spesifik tanpa mengganggu nilai tugas atau ASAS dari dokumen lain.';
      case 'asas':
        return 'seluruh nilai ASAS yang berasal dari file ini akan dikosongkan dan rata-rata raport siswa dihitung ulang otomatis.';
    }
  };

  return (
    <section id="input-dokumen" className="space-y-4">
      {/* Hidden single/multi replacement file inputs */}
      <input
        ref={replaceRosterInputRef}
        type="file"
        multiple
        accept=".docx,.xlsx,.xls,.csv,.pdf,.zip"
        className="hidden"
        onChange={async (e) => {
          const files = Array.from(e.target.files || []);
          const targetId = replaceTargetId;
          e.target.value = '';
          setReplaceTargetId(null);
          if (files.length > 0 && targetId) {
            setReplacingId(`roster:${targetId}`);
            try {
              await onReplaceRosterReport(targetId, files);
            } finally {
              setReplacingId(null);
            }
          }
        }}
      />
      <input
        ref={replaceQueuedAssignInputRef}
        type="file"
        accept=".docx,.pdf,.xlsx,.xls,.csv,.txt,.png,.jpg,.jpeg,.webp,.zip"
        className="hidden"
        onChange={(e) => {
          const files = Array.from(e.target.files || []);
          const idx = replaceQueueIdx;
          e.target.value = '';
          setReplaceQueueIdx(null);
          if (files[0] && idx !== null) {
            onReplaceQueuedAssignmentFile(idx, files[0]);
          }
        }}
      />
      <input
        ref={replaceAssignReportInputRef}
        type="file"
        multiple
        accept=".docx,.pdf,.xlsx,.xls,.csv,.txt,.png,.jpg,.jpeg,.webp,.zip"
        className="hidden"
        onChange={(e) => {
          const files = Array.from(e.target.files || []);
          const targetId = replaceTargetId;
          e.target.value = '';
          setReplaceTargetId(null);
          if (files.length > 0 && targetId) {
            const report = assignmentReports.find((r) => r.id === targetId);
            if (report) {
              setPendingConfirm({
                type: 'replace_assignment_report',
                report,
                files,
              });
            }
          }
        }}
      />
      <input
        ref={replaceQueuedAsasInputRef}
        type="file"
        accept=".xlsx,.xls,.csv,.docx,.pdf,.zip"
        className="hidden"
        onChange={(e) => {
          const files = Array.from(e.target.files || []);
          const idx = replaceQueueIdx;
          e.target.value = '';
          setReplaceQueueIdx(null);
          if (files[0] && idx !== null) {
            onReplaceQueuedAsasFile(idx, files[0]);
          }
        }}
      />
      <input
        ref={replaceAsasReportInputRef}
        type="file"
        multiple
        accept=".xlsx,.xls,.csv,.docx,.pdf,.zip"
        className="hidden"
        onChange={async (e) => {
          const files = Array.from(e.target.files || []);
          const targetId = replaceTargetId;
          e.target.value = '';
          setReplaceTargetId(null);
          if (files.length > 0 && targetId) {
            setReplacingId(`asas:${targetId}`);
            try {
              await onReplaceAsasReport(targetId, files);
            } finally {
              setReplacingId(null);
            }
          }
        }}
      />

      {errorMessage && (
        <div className="crystal-panel rounded-2xl p-3.5 text-xs text-rose-900 dark:text-rose-200 border-rose-300/80 dark:border-rose-700/70 bg-rose-50/80 dark:bg-rose-950/50 flex items-start gap-2.5">
          <AlertCircle className="w-4 h-4 text-rose-700 dark:text-rose-400 shrink-0 mt-0.5" />
          <div className="leading-relaxed">{errorMessage}</div>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4 items-stretch">
        {/* KOLOM 1: Data Siswa & Template Tabel */}
        <div className="crystal-panel rounded-2xl p-4 sm:p-4.5 flex flex-col justify-between gap-3.5">
          <div className="space-y-3">
            <div className="flex items-start gap-2.5">
              <span className="w-6 h-6 rounded-lg bg-teal-600 text-white text-xs font-bold flex items-center justify-center shrink-0 mt-0.5 shadow-2xs tabular-nums">
                1
              </span>
              <div className="space-y-0.5 min-w-0">
                <h2 className="text-sm font-bold text-slate-900 dark:text-white">
                  Data Siswa &amp; Template Tabel
                </h2>
                <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
                  Unggah file Word (.docx), Excel (.xlsx/.xls/.csv), PDF, atau ZIP berisi daftar nama siswa per kelas.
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
              className={`crystal-well rounded-2xl p-3.5 text-center cursor-pointer transition-all ${
                dragCol === 1 ? 'border-teal-600 bg-teal-50/75 dark:bg-teal-950/50 scale-[0.995]' : ''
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
                <div className="py-2 flex flex-col items-center gap-1.5 text-teal-800 dark:text-teal-300">
                  <Loader2 className="w-5 h-5 animate-spin" />
                  <span className="text-xs font-semibold">Membaca struktur kelas &amp; siswa...</span>
                </div>
              ) : (
                <div className="py-1 flex flex-col items-center gap-1.5">
                  <div className="w-8 h-8 rounded-xl bg-white/90 dark:bg-slate-800/90 border border-slate-200/80 dark:border-slate-700/70 text-teal-700 dark:text-teal-300 flex items-center justify-center shadow-2xs">
                    <FileSpreadsheet className="w-4 h-4" />
                  </div>
                  <div className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                    Pilih atau tarik file Data Siswa
                  </div>
                  <div className="text-[11px] text-slate-500 dark:text-slate-400">
                    Mendukung multi-file sekaligus (.docx, .xlsx, .pdf, .zip)
                  </div>
                </div>
              )}
            </div>

            {rosterReports.length > 0 && (
              <div className="space-y-1.5 pt-0.5">
                <div className="flex items-center justify-between text-[11px] font-semibold text-slate-700 dark:text-slate-300">
                  <span>File Data Siswa Aktif ({rosterReports.length}):</span>
                </div>
                <div className="max-h-40 overflow-y-auto space-y-1.5 pr-1">
                  {rosterReports.map((r) => {
                    const isBusy =
                      deletingId === `report:${r.id}` || replacingId === `roster:${r.id}`;
                    return (
                      <div
                        key={r.id}
                        className="crystal-card rounded-xl px-2.5 py-2 space-y-1.5 text-xs"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span
                            className="truncate text-slate-900 dark:text-slate-100 font-semibold"
                            title={r.summary || r.fileName}
                          >
                            {r.fileName}
                          </span>
                          <StatusLabel status={r.status} />
                        </div>
                        <div className="flex items-center justify-end gap-1.5">
                          <button
                            type="button"
                            disabled={isBusy || isUploadingRoster}
                            onClick={() => {
                              setReplaceTargetId(r.id);
                              replaceRosterInputRef.current?.click();
                            }}
                            className="px-2 py-1 rounded-lg text-[11px] font-semibold text-teal-800 dark:text-teal-300 bg-teal-50/80 dark:bg-teal-950/60 hover:bg-teal-100 dark:hover:bg-teal-900/60 border border-teal-200/80 dark:border-teal-700/60 inline-flex items-center gap-1 transition-colors disabled:opacity-50 cursor-pointer"
                          >
                            {replacingId === `roster:${r.id}` ? (
                              <Loader2 className="w-3 h-3 animate-spin" />
                            ) : (
                              <RefreshCw className="w-3 h-3" />
                            )}
                            <span>Ubah / Ganti File</span>
                          </button>
                          <button
                            type="button"
                            disabled={isBusy || isUploadingRoster}
                            onClick={() =>
                              setPendingConfirm({
                                type: 'report',
                                report: r,
                                resetMode: 'roster_template',
                              })
                            }
                            aria-label={`Hapus data siswa ${r.fileName}`}
                            className="px-2 py-1 rounded-lg text-[11px] font-semibold text-rose-700 dark:text-rose-300 bg-rose-50/75 dark:bg-rose-950/50 hover:bg-rose-100 dark:hover:bg-rose-900/60 border border-rose-200/80 dark:border-rose-800/60 inline-flex items-center gap-1 transition-colors disabled:opacity-50 cursor-pointer"
                          >
                            {deletingId === `report:${r.id}` ? (
                              <Loader2 className="w-3 h-3 animate-spin" />
                            ) : (
                              <Trash2 className="w-3 h-3" />
                            )}
                            <span>Hapus</span>
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
          </div>

          {/* Ringkasan Kelas Terdeteksi dengan Tombol Hapus Per Kelas */}
          <div className="pt-2.5 border-t border-slate-200/60 dark:border-slate-700/60 text-xs space-y-2">
            {rosters.length > 0 ? (
              <>
                <div className="flex items-center justify-between text-slate-800 dark:text-slate-200 font-semibold">
                  <span>Kelas terdeteksi ({rosters.length})</span>
                  <span className="tabular-nums text-teal-800 dark:text-teal-300">
                    {totalStudents} siswa
                  </span>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {rosters.map((r) => (
                    <div
                      key={r.className}
                      className="crystal-card inline-flex items-center gap-1.5 pl-2.5 pr-1.5 py-1 text-[11px] font-semibold text-slate-800 dark:text-slate-100 rounded-xl"
                    >
                      <span className="tabular-nums">
                        {r.className} ({r.students.length})
                      </span>
                      <button
                        type="button"
                        disabled={deletingId === `class:${r.className}`}
                        onClick={() =>
                          setPendingConfirm({ type: 'class', className: r.className })
                        }
                        title={`Hapus kelas ${r.className}`}
                        aria-label={`Hapus kelas ${r.className}`}
                        className="text-slate-400 dark:text-slate-400 hover:text-rose-700 dark:hover:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/60 rounded-md p-0.5 transition-colors disabled:opacity-50 cursor-pointer"
                      >
                        {deletingId === `class:${r.className}` ? (
                          <Loader2 className="w-3 h-3 animate-spin" />
                        ) : (
                          <Trash2 className="w-3 h-3" />
                        )}
                      </button>
                    </div>
                  ))}
                </div>
                {templateMeta?.homeroomTeacher && (
                  <div className="text-[11px] text-slate-600 dark:text-slate-300">
                    Wali Kelas terdeteksi:{' '}
                    <span className="text-slate-900 dark:text-white font-semibold">
                      {templateMeta.homeroomTeacher}
                    </span>
                  </div>
                )}
              </>
            ) : (
              <div className="text-[11px] text-slate-600 dark:text-slate-400 leading-relaxed">
                Belum ada file daftar nama siswa diunggah. (Opsional jika daftar nama sudah ada di dalam dokumen tugas).
              </div>
            )}
          </div>
        </div>

        {/* KOLOM 2: Tugas Infografis, Dokumen, Gambar & Link Drive/Canva */}
        <div className="crystal-panel rounded-2xl p-4 sm:p-4.5 flex flex-col justify-between gap-3.5">
          <div className="space-y-3">
            <div className="flex items-start gap-2.5">
              <span className="w-6 h-6 rounded-lg bg-teal-600 text-white text-xs font-bold flex items-center justify-center shrink-0 mt-0.5 shadow-2xs tabular-nums">
                2
              </span>
              <div className="space-y-0.5 min-w-0">
                <h2 className="text-sm font-bold text-slate-900 dark:text-white">
                  Tugas Infografis, Gambar &amp; Link Drive/Canva
                </h2>
                <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
                  Baca gambar langsung (JPG, PNG, WEBP) serta ekstrak tautan Google Drive &amp; Canva dari Word (.docx), Excel (.xlsx), PDF, atau ZIP.
                </p>
              </div>
            </div>

            {rosters.length > 0 && (
              <div className="flex items-center justify-between gap-2 text-xs">
                <label
                  htmlFor="target-class-select"
                  className="text-[11px] font-semibold text-slate-700 dark:text-slate-300 shrink-0"
                >
                  Target Kelas:
                </label>
                <select
                  id="target-class-select"
                  value={selectedTargetClass}
                  onChange={(e) => onSelectTargetClass(e.target.value)}
                  className="crystal-input flex-1 text-xs rounded-xl px-2.5 py-1.5 focus:outline-none"
                >
                  <option value="">Auto-deteksi dari dokumen / nama</option>
                  {rosters.map((r) => (
                    <option key={r.className} value={r.className}>
                      Kelas {r.className} ({r.students.length} siswa)
                    </option>
                  ))}
                </select>
              </div>
            )}

            <div
              onDragOver={(e) => {
                e.preventDefault();
                setDragCol(2);
              }}
              onDragLeave={() => setDragCol(null)}
              onDrop={handleDropCol2}
              onClick={() => assignInputRef.current?.click()}
              className={`crystal-well rounded-2xl p-3.5 text-center cursor-pointer transition-all ${
                dragCol === 2 ? 'border-teal-600 bg-teal-50/75 dark:bg-teal-950/50 scale-[0.995]' : ''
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
              <div className="py-1 flex flex-col items-center gap-1.5">
                <div className="w-8 h-8 rounded-xl bg-teal-50/90 dark:bg-teal-950/70 border border-teal-200/80 dark:border-teal-700/60 text-teal-700 dark:text-teal-300 flex items-center justify-center shadow-2xs">
                  <Upload className="w-4 h-4" />
                </div>
                <div className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                  Pilih atau tarik dokumen / gambar tugas
                </div>
                <div className="inline-flex items-center gap-1 text-[11px] text-slate-500 dark:text-slate-400">
                  <ImageIcon className="w-3 h-3 text-teal-700 dark:text-teal-400 shrink-0" />
                  <span>JPG, PNG, WEBP · .docx, .xlsx, .pdf, .zip</span>
                </div>
              </div>
            </div>

            {/* Quick Link Entry (Drive / Canva) */}
            {!showLinkInput ? (
              <button
                type="button"
                onClick={() => setShowLinkInput(true)}
                className="crystal-card w-full px-3 py-1.5 rounded-xl text-[11px] font-semibold text-teal-800 dark:text-teal-300 hover:text-teal-950 dark:hover:text-teal-200 inline-flex items-center justify-center gap-1.5 cursor-pointer transition-colors"
              >
                <Link2 className="w-3.5 h-3.5" />
                <span>+ Tambah Link Drive / Canva Langsung</span>
              </button>
            ) : (
              <form
                onSubmit={handleSubmitQuickLink}
                className="crystal-card rounded-xl p-2.5 space-y-2 text-xs"
              >
                <div className="flex items-center justify-between">
                  <span className="text-[11px] font-semibold text-slate-800 dark:text-slate-100 inline-flex items-center gap-1">
                    <Link2 className="w-3.5 h-3.5 text-teal-700 dark:text-teal-400" />
                    Tambah Tautan Tugas
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      setShowLinkInput(false);
                      setLinkError(null);
                    }}
                    className="text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 p-0.5 cursor-pointer"
                    aria-label="Tutup form link"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
                <input
                  type="url"
                  value={linkUrlInput}
                  onChange={(e) => setLinkUrlInput(e.target.value)}
                  placeholder="https://drive.google.com/... atau https://canva.com/..."
                  className="crystal-input w-full px-2.5 py-1.5 rounded-lg text-xs focus:outline-none"
                />
                <input
                  type="text"
                  value={linkLabelInput}
                  onChange={(e) => setLinkLabelInput(e.target.value)}
                  placeholder="Nama siswa / keterangan (opsional)"
                  className="crystal-input w-full px-2.5 py-1.5 rounded-lg text-xs focus:outline-none"
                />
                {linkError && (
                  <p className="text-[11px] text-rose-700 dark:text-rose-400">{linkError}</p>
                )}
                <div className="flex justify-end gap-1.5">
                  <button
                    type="submit"
                    className="px-2.5 py-1 rounded-lg text-[11px] font-semibold text-white bg-teal-700 hover:bg-teal-800 dark:bg-teal-600 dark:hover:bg-teal-500 inline-flex items-center gap-1 cursor-pointer"
                  >
                    <Plus className="w-3 h-3" />
                    <span>Masukkan ke Antrean</span>
                  </button>
                </div>
              </form>
            )}

            {queuedAssignmentFiles.length > 0 && (
              <div className="space-y-1.5">
                <div className="text-[11px] font-semibold text-slate-700 dark:text-slate-300 tabular-nums">
                  Antrean Siap Dinilai ({queuedAssignmentFiles.length} item):
                </div>
                <div className="max-h-36 overflow-y-auto space-y-1.5 pr-1">
                  {queuedAssignmentFiles.map((f, idx) => {
                    const isTxtLink = f.type === 'text/plain' || f.name.toLowerCase().endsWith('.txt');
                    const isEditingThis = editingQueuedLinkIdx === idx;
                    return (
                      <div
                        key={`${f.name}-${idx}`}
                        className="crystal-card rounded-xl px-2.5 py-1.5 text-xs space-y-1.5"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="truncate text-slate-800 dark:text-slate-100 font-medium">
                            {f.name}
                          </span>
                          <div className="flex items-center gap-1 shrink-0">
                            {isTxtLink && (
                              <button
                                type="button"
                                onClick={() => void startEditingQueuedLink(idx, f)}
                                title="Edit link / nama"
                                className="px-2 py-0.5 rounded-md text-[11px] font-semibold text-sky-800 dark:text-sky-300 hover:bg-sky-50 dark:hover:bg-sky-950/60 inline-flex items-center gap-1 transition-colors cursor-pointer"
                              >
                                <Link2 className="w-3 h-3" />
                                <span>Link</span>
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => {
                                setReplaceQueueIdx(idx);
                                replaceQueuedAssignInputRef.current?.click();
                              }}
                              title="Ubah / ganti file"
                              className="px-2 py-0.5 rounded-md text-[11px] font-semibold text-teal-800 dark:text-teal-300 hover:bg-teal-50 dark:hover:bg-teal-950/60 inline-flex items-center gap-1 transition-colors cursor-pointer"
                            >
                              <Edit3 className="w-3 h-3" />
                              <span>Ubah</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => onRemoveQueuedAssignmentFile(idx)}
                              className="text-slate-400 hover:text-rose-700 dark:hover:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/60 rounded-md p-1 transition-colors cursor-pointer"
                              title="Hapus dari antrean"
                              aria-label={`Hapus ${f.name} dari antrean`}
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </div>

                        {isEditingThis && (
                          <div className="pt-1.5 border-t border-slate-200/60 dark:border-slate-700/60 space-y-1.5">
                            <input
                              type="url"
                              value={editingQueuedLinkUrl}
                              onChange={(e) => setEditingQueuedLinkUrl(e.target.value)}
                              placeholder="https://drive.google.com/..."
                              className="crystal-input w-full px-2 py-1 rounded-lg text-[11px] focus:outline-none"
                            />
                            <input
                              type="text"
                              value={editingQueuedLinkLabel}
                              onChange={(e) => setEditingQueuedLinkLabel(e.target.value)}
                              placeholder="Nama siswa / label"
                              className="crystal-input w-full px-2 py-1 rounded-lg text-[11px] focus:outline-none"
                            />
                            {editingQueuedLinkError && (
                              <p className="text-[11px] text-rose-700 dark:text-rose-400">
                                {editingQueuedLinkError}
                              </p>
                            )}
                            <div className="flex items-center justify-end gap-1.5">
                              <button
                                type="button"
                                onClick={() => setEditingQueuedLinkIdx(null)}
                                className="px-2 py-0.5 rounded-md text-[11px] text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                              >
                                Batal
                              </button>
                              <button
                                type="button"
                                onClick={() => saveEditedQueuedLink(idx)}
                                className="px-2 py-0.5 rounded-md text-[11px] font-semibold text-white bg-teal-700 hover:bg-teal-800 inline-flex items-center gap-1 cursor-pointer"
                              >
                                <Check className="w-3 h-3" />
                                <span>Simpan Link</span>
                              </button>
                            </div>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {assignmentReports.length > 0 && (
              <div className="space-y-1.5">
                <div className="text-[11px] font-semibold text-slate-700 dark:text-slate-300 tabular-nums">
                  Laporan Penilaian Tugas ({assignmentReports.length}):
                </div>
                <div className="max-h-40 overflow-y-auto space-y-1.5 pr-1">
                  {assignmentReports.map((r) => {
                    const isBusy =
                      deletingId === `report:${r.id}` || replacingId === `assignment:${r.id}`;
                    return (
                      <div
                        key={r.id}
                        className="crystal-card rounded-xl px-2.5 py-2 space-y-1.5 text-xs"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span
                            className="truncate text-slate-900 dark:text-slate-100 font-semibold"
                            title={r.summary || r.fileName}
                          >
                            {r.fileName}
                          </span>
                          <StatusLabel status={r.status} />
                        </div>
                        <div className="flex items-center justify-end gap-1.5 flex-wrap">
                          <button
                            type="button"
                            disabled={isBusy || isGrading}
                            onClick={() => {
                              setReplaceTargetId(r.id);
                              replaceAssignReportInputRef.current?.click();
                            }}
                            className="px-2 py-1 rounded-lg text-[11px] font-semibold text-amber-800 dark:text-amber-300 bg-amber-50/80 dark:bg-amber-950/50 hover:bg-amber-100 dark:hover:bg-amber-900/60 border border-amber-200/80 dark:border-amber-700/60 inline-flex items-center gap-1 transition-colors disabled:opacity-50 cursor-pointer"
                          >
                            {replacingId === `assignment:${r.id}` ? (
                              <Loader2 className="w-3 h-3 animate-spin" />
                            ) : (
                              <RefreshCw className="w-3 h-3" />
                            )}
                            <span>Timpa / Perbarui Nilai</span>
                          </button>
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() =>
                              setPendingConfirm({
                                type: 'report',
                                report: r,
                                resetMode: 'assignment',
                              })
                            }
                            aria-label={`Hapus laporan tugas ${r.fileName}`}
                            className="px-2 py-1 rounded-lg text-[11px] font-semibold text-rose-700 dark:text-rose-300 bg-rose-50/75 dark:bg-rose-950/50 hover:bg-rose-100 dark:hover:bg-rose-900/60 border border-rose-200/80 dark:border-rose-800/60 inline-flex items-center gap-1 transition-colors disabled:opacity-50 cursor-pointer"
                          >
                            {deletingId === `report:${r.id}` ? (
                              <Loader2 className="w-3 h-3 animate-spin" />
                            ) : (
                              <Trash2 className="w-3 h-3" />
                            )}
                            <span>Hapus</span>
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
          </div>

          <div className="pt-2.5 border-t border-slate-200/60 dark:border-slate-700/60 space-y-2">
            {isGrading && gradingProgress && <ProgressIndicator progress={gradingProgress} />}

            {(assignmentReports.length > 0 || queuedAssignmentFiles.length > 0) && (
              <label className="crystal-card flex items-start gap-2.5 text-[11px] text-slate-800 dark:text-slate-200 border-amber-200/80 dark:border-amber-700/60 bg-amber-50/60 dark:bg-amber-950/35 rounded-xl px-2.5 py-2 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={replaceAssignmentMode}
                  onChange={(e) => onToggleReplaceAssignmentMode(e.target.checked)}
                  className="mt-0.5 rounded border-slate-300 dark:border-slate-600 text-teal-700 focus:ring-teal-600 cursor-pointer"
                />
                <span className="leading-relaxed">
                  <strong className="text-slate-900 dark:text-white">Timpa/ganti tugas lama</strong> — reset riwayat tugas sebelumnya saat menilai unggahan baru agar nilai tidak tercampur.
                </span>
              </label>
            )}

            <button
              type="button"
              disabled={queuedAssignmentFiles.length === 0 || isGrading}
              onClick={() => void onStartGrading()}
              className="w-full py-2 px-3 text-xs font-semibold text-white bg-teal-700 hover:bg-teal-800 dark:bg-teal-600 dark:hover:bg-teal-500 disabled:bg-slate-200/90 dark:disabled:bg-slate-800 disabled:text-slate-500 dark:disabled:text-slate-500 disabled:cursor-not-allowed rounded-xl transition-all flex items-center justify-center gap-1.5 cursor-pointer shadow-xs"
            >
              {isGrading ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  <span>Memasukkan ke Antrean Server...</span>
                </>
              ) : (
                <>
                  <Sparkles className="w-3.5 h-3.5" />
                  <span className="tabular-nums">
                    Baca &amp; Nilai Tugas ({queuedAssignmentFiles.length})
                  </span>
                </>
              )}
            </button>
          </div>
        </div>

        {/* KOLOM 3: Nilai ASAS (Opsional) */}
        <div className="crystal-panel rounded-2xl p-4 sm:p-4.5 flex flex-col justify-between gap-3.5">
          <div className="space-y-3">
            <div className="flex items-start gap-2.5">
              <span className="w-6 h-6 rounded-lg bg-sky-600 text-white text-xs font-bold flex items-center justify-center shrink-0 mt-0.5 shadow-2xs tabular-nums">
                3
              </span>
              <div className="space-y-0.5 min-w-0">
                <div className="flex items-center gap-2 flex-wrap">
                  <h2 className="text-sm font-bold text-slate-900 dark:text-white">Nilai ASAS</h2>
                  <span className="text-[11px] font-medium text-slate-500 dark:text-slate-400">· Opsional</span>
                </div>
                <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
                  Unggah file Nilai ASAS untuk dipasangkan ke nama siswa dan dihitung rata-rata raport bersama Nilai ATS secara otomatis.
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
              className={`crystal-well rounded-2xl p-3.5 text-center cursor-pointer transition-all ${
                dragCol === 3 ? 'border-teal-600 bg-teal-50/75 dark:bg-teal-950/50 scale-[0.995]' : ''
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
              <div className="py-1 flex flex-col items-center gap-1.5">
                <div className="w-8 h-8 rounded-xl bg-white/90 dark:bg-slate-800/90 border border-slate-200/80 dark:border-slate-700/70 text-sky-700 dark:text-sky-300 flex items-center justify-center shadow-2xs">
                  <ClipboardList className="w-4 h-4" />
                </div>
                <div className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                  Pilih atau tarik file Nilai ASAS
                </div>
                <div className="text-[11px] text-slate-500 dark:text-slate-400">
                  Mendukung Excel (.xlsx), Word (.docx), PDF, atau ZIP multi-kelas
                </div>
              </div>
            </div>

            {queuedAsasFiles.length > 0 && (
              <div className="space-y-1.5">
                <div className="text-[11px] font-semibold text-slate-700 dark:text-slate-300 tabular-nums">
                  File ASAS Siap Diproses ({queuedAsasFiles.length}):
                </div>
                <div className="max-h-28 overflow-y-auto space-y-1.5 pr-1">
                  {queuedAsasFiles.map((f, idx) => (
                    <div
                      key={`${f.name}-${idx}`}
                      className="crystal-card flex items-center justify-between gap-2 text-xs rounded-xl px-2.5 py-1.5"
                    >
                      <span className="truncate text-slate-800 dark:text-slate-100 font-medium">{f.name}</span>
                      <div className="flex items-center gap-1 shrink-0">
                        <button
                          type="button"
                          onClick={() => {
                            setReplaceQueueIdx(idx);
                            replaceQueuedAsasInputRef.current?.click();
                          }}
                          title="Ubah file ASAS"
                          className="px-2 py-0.5 rounded-md text-[11px] font-semibold text-sky-800 dark:text-sky-300 hover:bg-sky-50 dark:hover:bg-sky-950/60 inline-flex items-center gap-1 transition-colors cursor-pointer"
                        >
                          <Edit3 className="w-3 h-3" />
                          <span>Ubah</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => onRemoveQueuedAsasFile(idx)}
                          aria-label={`Hapus ${f.name} dari antrean ASAS`}
                          className="text-slate-400 hover:text-rose-700 dark:hover:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/60 rounded-md p-1 transition-colors cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {asasReports.length > 0 && (
              <div className="space-y-1.5">
                <div className="text-[11px] font-semibold text-slate-700 dark:text-slate-300 tabular-nums">
                  File ASAS Aktif ({asasReports.length}):
                </div>
                <div className="max-h-40 overflow-y-auto space-y-1.5 pr-1">
                  {asasReports.map((r) => {
                    const isBusy =
                      deletingId === `report:${r.id}` || replacingId === `asas:${r.id}`;
                    return (
                      <div
                        key={r.id}
                        className="crystal-card rounded-xl px-2.5 py-2 space-y-1.5 text-xs"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span
                            className="truncate text-slate-900 dark:text-slate-100 font-semibold"
                            title={r.summary || r.fileName}
                          >
                            {r.fileName}
                          </span>
                          <StatusLabel status={r.status} />
                        </div>
                        <div className="flex items-center justify-end gap-1.5 flex-wrap">
                          <button
                            type="button"
                            disabled={isBusy || isProcessingAsas}
                            onClick={() => {
                              setReplaceTargetId(r.id);
                              replaceAsasReportInputRef.current?.click();
                            }}
                            className="px-2 py-1 rounded-lg text-[11px] font-semibold text-sky-800 dark:text-sky-300 bg-sky-50/80 dark:bg-sky-950/60 hover:bg-sky-100 dark:hover:bg-sky-900/60 border border-sky-200/80 dark:border-sky-700/60 inline-flex items-center gap-1 transition-colors disabled:opacity-50 cursor-pointer"
                          >
                            {replacingId === `asas:${r.id}` ? (
                              <Loader2 className="w-3 h-3 animate-spin" />
                            ) : (
                              <RefreshCw className="w-3 h-3" />
                            )}
                            <span>Ubah File ASAS</span>
                          </button>
                          <button
                            type="button"
                            disabled={isBusy || isProcessingAsas}
                            onClick={() =>
                              setPendingConfirm({
                                type: 'report',
                                report: r,
                                resetMode: 'asas',
                              })
                            }
                            aria-label={`Hapus nilai ASAS dari ${r.fileName}`}
                            className="px-2 py-1 rounded-lg text-[11px] font-semibold text-rose-700 dark:text-rose-300 bg-rose-50/75 dark:bg-rose-950/50 hover:bg-rose-100 dark:hover:bg-rose-900/60 border border-rose-200/80 dark:border-rose-800/60 inline-flex items-center gap-1 transition-colors disabled:opacity-50 cursor-pointer"
                          >
                            {deletingId === `report:${r.id}` ? (
                              <Loader2 className="w-3 h-3 animate-spin" />
                            ) : (
                              <Trash2 className="w-3 h-3" />
                            )}
                            <span>Hapus Nilai ASAS</span>
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
          </div>

          <div className="pt-2.5 border-t border-slate-200/60 dark:border-slate-700/60 space-y-2">
            {isProcessingAsas && asasProgress && <ProgressIndicator progress={asasProgress} />}
            <button
              type="button"
              disabled={queuedAsasFiles.length === 0 || isProcessingAsas}
              onClick={() => void onStartAsasUpload()}
              className="w-full py-2 px-3 text-xs font-semibold text-white bg-slate-900 hover:bg-slate-800 dark:bg-sky-600 dark:hover:bg-sky-500 disabled:bg-slate-200/90 dark:disabled:bg-slate-800 disabled:text-slate-500 dark:disabled:text-slate-500 disabled:cursor-not-allowed rounded-xl transition-all flex items-center justify-center gap-1.5 cursor-pointer shadow-xs"
            >
              {isProcessingAsas ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  <span>Memasangkan Nilai ASAS...</span>
                </>
              ) : (
                <>
                  <FileText className="w-3.5 h-3.5" />
                  <span className="tabular-nums">
                    Masukkan Nilai ASAS ({queuedAsasFiles.length})
                  </span>
                </>
              )}
            </button>
          </div>
        </div>
      </div>

      {/* Crystal Glass Confirmation Modal */}
      {pendingConfirm && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Konfirmasi Aksi Dokumen"
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 backdrop-blur-xs p-4"
        >
          <div className="crystal-modal rounded-2xl max-w-md w-full p-5 space-y-4">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <div
                  className={`w-9 h-9 rounded-xl border flex items-center justify-center shrink-0 ${
                    pendingConfirm.type === 'replace_assignment_report'
                      ? 'bg-amber-50 dark:bg-amber-950/60 border-amber-200 dark:border-amber-800/70 text-amber-700 dark:text-amber-300'
                      : 'bg-rose-50 dark:bg-rose-950/60 border-rose-200 dark:border-rose-800/70 text-rose-700 dark:text-rose-300'
                  }`}
                >
                  {pendingConfirm.type === 'replace_assignment_report' ? (
                    <RefreshCw className="w-4 h-4" />
                  ) : (
                    <Trash2 className="w-4 h-4" />
                  )}
                </div>
                <h3 className="text-sm sm:text-base font-bold text-slate-900 dark:text-white">
                  {pendingConfirm.type === 'class'
                    ? `Hapus Kelas ${pendingConfirm.className}?`
                    : pendingConfirm.type === 'replace_assignment_report'
                      ? 'Timpa & Perbarui Nilai Tugas?'
                      : pendingConfirm.resetMode === 'asas'
                        ? 'Hapus Nilai ASAS?'
                        : pendingConfirm.resetMode === 'roster_template'
                          ? 'Hapus File Data Siswa?'
                          : 'Hapus Item Tugas Ini?'}
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setPendingConfirm(null)}
                aria-label="Tutup konfirmasi"
                className="p-1.5 text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white rounded-xl hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <p className="text-xs sm:text-sm text-slate-700 dark:text-slate-300 leading-relaxed">
              {pendingConfirm.type === 'class' ? (
                <>
                  Seluruh data daftar siswa, kiriman infografis, nilai ATS, dan nilai ASAS pada{' '}
                  <strong className="text-slate-900 dark:text-white">Kelas {pendingConfirm.className}</strong>{' '}
                  akan dihapus permanen dari ruang kerja Anda.
                </>
              ) : pendingConfirm.type === 'replace_assignment_report' ? (
                <>
                  Nilai tugas lama dari{' '}
                  <strong className="text-slate-900 dark:text-white">"{pendingConfirm.report.fileName}"</strong>{' '}
                  akan dihapus bersih lalu diganti dan dinilai ulang di antrean server menggunakan{' '}
                  <strong className="text-slate-900 dark:text-white">
                    {pendingConfirm.files.map((f) => f.name).join(', ')}
                  </strong>
                  . Tugas lain tetap aman.
                </>
              ) : (
                <>
                  Dokumen{' '}
                  <strong className="text-slate-900 dark:text-white">"{pendingConfirm.report.fileName}"</strong>{' '}
                  akan dihapus dan {resetReasonText(pendingConfirm.resetMode)}
                </>
              )}
            </p>

            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setPendingConfirm(null)}
                className="crystal-card px-4 py-2 min-h-[36px] rounded-xl text-xs font-semibold text-slate-700 dark:text-slate-200 hover:text-slate-950 dark:hover:text-white cursor-pointer"
              >
                Batal
              </button>
              <button
                type="button"
                onClick={() => void executeConfirmedAction()}
                className={`px-4 py-2 min-h-[36px] rounded-xl text-xs font-semibold text-white cursor-pointer shadow-xs ${
                  pendingConfirm.type === 'replace_assignment_report'
                    ? 'bg-amber-600 hover:bg-amber-700'
                    : 'bg-rose-700 hover:bg-rose-800'
                }`}
              >
                {pendingConfirm.type === 'replace_assignment_report'
                  ? 'Ya, Timpa & Nilai Ulang'
                  : 'Ya, Hapus Sekarang'}
              </button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
};

