import { useState, useEffect, useRef } from 'react';
import {
  ExternalLink,
  Loader2,
  X,
  CheckCircle2,
  AlertCircle,
  Clock,
  Edit3,
  Trash2,
  RefreshCw,
  Upload,
} from 'lucide-react';
import {
  ManualSubmissionTimestampPatch,
  StudentGradeRow,
  SubmissionItem,
} from '../../shared/types.ts';
import { getGasStudentDetail } from '../lib/gasSecureClient.ts';

interface StudentDetailDrawerProps {
  student: StudentGradeRow;
  className: string;
  expectedVersion: number;
  onClose: () => void;
  onSaveStudentUpdates: (
    studentName: string,
    submissionUpdates: ManualSubmissionTimestampPatch[],
    updatedAsasScore: number | null,
    expectedVersion: number,
    verificationReason?: string
  ) => Promise<void>;
  onReplaceSingleSubmission: (
    studentNo: number,
    studentName: string,
    submissionId: string,
    payload: { file?: File; sourceUrl?: string; infographicIndex?: 1 | 2 | 3 }
  ) => Promise<void>;
  onDeleteSingleSubmission: (
    studentNo: number,
    studentName: string,
    submissionId: string
  ) => Promise<void>;
}

function toDatetimeLocalInput(isoWib: string | null): string {
  if (!isoWib) return '';
  const m = isoWib.match(/^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})/);
  return m ? `${m[1]}T${m[2]}` : '';
}

export function StudentDetailDrawer({
  student,
  className,
  expectedVersion,
  onClose,
  onSaveStudentUpdates,
  onReplaceSingleSubmission,
  onDeleteSingleSubmission,
}: StudentDetailDrawerProps) {
  const [draftSubs, setDraftSubs] = useState<SubmissionItem[]>(student.submissions);
  const [touchedPatches, setTouchedPatches] = useState<
    Record<string, ManualSubmissionTimestampPatch>
  >({});
  const [draftAsas, setDraftAsas] = useState<string>(
    student.asasScore !== null ? String(student.asasScore) : ''
  );
  const [saving, setSaving] = useState(false);
  const [isLoadingDetail, setIsLoadingDetail] = useState(false);
  const [loadDetailError, setLoadDetailError] = useState<string | null>(null);

  // Per-submission Edit/Replace & Delete state
  const [editingSubId, setEditingSubId] = useState<string | null>(null);
  const [editSubIndex, setEditSubIndex] = useState<1 | 2 | 3>(1);
  const [editSubUrl, setEditSubUrl] = useState('');
  const [editSubFile, setEditSubFile] = useState<File | null>(null);
  const [editSubError, setEditSubError] = useState<string | null>(null);
  const [replacingSubId, setReplacingSubId] = useState<string | null>(null);
  const [subNotice, setSubNotice] = useState<string | null>(null);

  const [confirmDeleteSubId, setConfirmDeleteSubId] = useState<string | null>(null);
  const [deletingSubId, setDeletingSubId] = useState<string | null>(null);
  const singleFileInputRef = useRef<HTMLInputElement | null>(null);

  // Sync draft state whenever parent assessment updates after replace/delete
  useEffect(() => {
    setDraftSubs(student.submissions);
  }, [student.submissions]);

  useEffect(() => {
    setDraftAsas(student.asasScore !== null ? String(student.asasScore) : '');
  }, [student.asasScore]);

  useEffect(() => {
    let active = true;
    const fetchFreshStudentDetail = async () => {
      try {
        setIsLoadingDetail(true);
        setLoadDetailError(null);
        const studentKey = `${student.no}_${student.name}`;
        const res = await getGasStudentDetail(className, studentKey);
        const freshStudent = res.data?.student;
        if (active && freshStudent) {
          if (Array.isArray(freshStudent.submissions)) {
            setDraftSubs(freshStudent.submissions);
          }
          if (freshStudent.asasScore !== undefined) {
            setDraftAsas(freshStudent.asasScore !== null ? String(freshStudent.asasScore) : '');
          }
        }
      } catch (err: any) {
        if (active && err?.code !== 'NOT_FOUND') {
          setLoadDetailError(err?.message || 'Gagal memuat rincian terbaru dari server.');
        }
      } finally {
        if (active) setIsLoadingDetail(false);
      }
    };

    fetchFreshStudentDetail();
    return () => {
      active = false;
    };
  }, [student.name, student.no, className]);

  const ensurePriorSnapshot = (s: SubmissionItem) => {
    const existing = Array.isArray(s.timestampCandidates) ? [...s.timestampCandidates] : [];
    if (
      s.submissionTimestampWIB &&
      s.timestampSource !== 'manual' &&
      !existing.some(
        (c) =>
          c.normalizedWib === s.submissionTimestampWIB ||
          (s.timestampOriginalRaw && c.rawValue === s.timestampOriginalRaw)
      )
    ) {
      existing.push({
        source: s.timestampSource,
        classification: s.timestampClassification ?? 'UNKNOWN_OR_AMBIGUOUS_TIME',
        rawValue: s.timestampOriginalRaw ?? s.submissionTimestampWIB,
        normalizedWib: s.submissionTimestampWIB,
        timezone: s.timestampOriginalTimezone ?? null,
        hasTime: true,
      });
    }
    return existing;
  };

  const handleTimestampInput = (subId: string, val: string) => {
    setTouchedPatches((prev) => ({
      ...prev,
      [subId]: val
        ? {
            submissionId: subId,
            action: 'set_manual',
            submissionTimestampWIB: `${val}:00+07:00`,
          }
        : {
            submissionId: subId,
            action: 'clear_timestamp',
            submissionTimestampWIB: null,
          },
    }));
    setDraftSubs((prev) =>
      prev.map((s) => {
        if (s.id !== subId) return s;
        const preservedCandidates = ensurePriorSnapshot(s);
        if (!val) {
          return {
            ...s,
            submissionTimestampWIB: null,
            timestampSource: 'missing',
            timestampClassification: 'UNKNOWN_OR_AMBIGUOUS_TIME',
            timestampCandidates: preservedCandidates,
          };
        }
        return {
          ...s,
          submissionTimestampWIB: `${val}:00+07:00`,
          timestampSource: 'manual',
          timestampClassification: 'VERIFIED_SUBMISSION_TIME',
          timestampConfidence: 'high',
          timestampCandidates: preservedCandidates,
        };
      })
    );
  };

  const handleConfirmExistingTimestamp = (subId: string) => {
    const currentSub = draftSubs.find((s) => s.id === subId);
    if (!currentSub || !currentSub.submissionTimestampWIB) return;
    setTouchedPatches((prev) => ({
      ...prev,
      [subId]: {
        submissionId: subId,
        action: 'confirm_existing',
        submissionTimestampWIB: currentSub.submissionTimestampWIB,
      },
    }));
    setDraftSubs((prev) =>
      prev.map((s) => {
        if (s.id !== subId || !s.submissionTimestampWIB) return s;
        const preservedCandidates = ensurePriorSnapshot(s);
        return {
          ...s,
          timestampSource: 'manual',
          timestampClassification: 'VERIFIED_SUBMISSION_TIME',
          timestampConfidence: 'high',
          timestampStatusReason: 'Waktu pengumpulan diverifikasi secara manual oleh guru.',
          timestampCandidates: preservedCandidates,
        };
      })
    );
  };

  const classificationLabel = (sub: SubmissionItem): string => {
    switch (sub.timestampClassification) {
      case 'VERIFIED_SUBMISSION_TIME':
        return 'Waktu Pengumpulan Terverifikasi';
      case 'DOCUMENT_CREATED_TIME':
        return 'Waktu Pembuatan File (Pendukung)';
      case 'DOCUMENT_MODIFIED_TIME':
        return 'Waktu Modifikasi File (Pendukung)';
      case 'DECLARED_SUBMISSION_TIME':
        return 'Tanggal Tertulis pada Karya';
      case 'ACCESS_TIME':
        return 'Waktu Akses Sistem';
      case 'UNKNOWN_OR_AMBIGUOUS_TIME':
      default:
        return 'Waktu Tidak Lengkap / Perlu Verifikasi';
    }
  };

  const openEditSubmission = (sub: SubmissionItem) => {
    setConfirmDeleteSubId(null);
    setEditSubError(null);
    setSubNotice(null);
    setEditingSubId(sub.id);
    setEditSubIndex(sub.infographicIndex);
    setEditSubUrl(sub.sourceUrl || '');
    setEditSubFile(null);
  };

  const handleSubmitReplaceSubmission = async (sub: SubmissionItem) => {
    const trimmedUrl = editSubUrl.trim();
    if (!editSubFile && !trimmedUrl) {
      setEditSubError('Pilih file pengganti atau masukkan tautan Google Drive / Canva.');
      return;
    }
    if (!editSubFile && trimmedUrl && !/^https?:\/\/\S+/i.test(trimmedUrl)) {
      setEditSubError('Tautan harus diawali http:// atau https://.');
      return;
    }
    setEditSubError(null);
    setReplacingSubId(sub.id);
    try {
      await onReplaceSingleSubmission(student.no, student.name, sub.id, {
        file: editSubFile || undefined,
        sourceUrl: !editSubFile ? trimmedUrl : undefined,
        infographicIndex: editSubIndex,
      });
      setEditingSubId(null);
      setEditSubFile(null);
      setSubNotice(
        editSubFile
          ? `Tugas pengganti untuk Infografis ${editSubIndex} dimasukkan ke antrean penilaian server.`
          : `Link Infografis ${editSubIndex} berhasil diperbarui dan dinilai ulang.`
      );
    } catch (err: any) {
      setEditSubError(err?.message || 'Gagal memperbarui item tugas.');
    } finally {
      setReplacingSubId(null);
    }
  };

  const handleConfirmDeleteSubmission = async (subId: string) => {
    setDeletingSubId(subId);
    setEditSubError(null);
    setSubNotice(null);
    try {
      await onDeleteSingleSubmission(student.no, student.name, subId);
      setConfirmDeleteSubId(null);
      setSubNotice('Item tugas berhasil dihapus dan nilai siswa dihitung ulang.');
    } catch (err: any) {
      setLoadDetailError(err?.message || 'Gagal menghapus item tugas.');
    } finally {
      setDeletingSubId(null);
    }
  };

  const handleApply = async () => {
    setSaving(true);
    try {
      const parsedAsas =
        draftAsas.trim() === ''
          ? null
          : Math.min(100, Math.max(0, Math.round(Number(draftAsas) * 100) / 100));
      await onSaveStudentUpdates(
        student.name,
        Object.values(touchedPatches),
        parsedAsas !== null && Number.isFinite(parsedAsas) ? parsedAsas : null,
        expectedVersion
      );
      onClose();
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-slate-900/45 backdrop-blur-xs">
      <div className="crystal-modal w-full max-w-2xl h-full border-l border-white/90 dark:border-white/10 flex flex-col">
        <div className="px-4 sm:px-6 py-3.5 sm:py-4 border-b border-slate-200/60 dark:border-slate-700/60 bg-white/55 dark:bg-slate-900/50 flex items-center justify-between gap-3">
          <div className="min-w-0">
            <h3 className="text-base font-bold text-slate-900 dark:text-white truncate">{student.name}</h3>
            <p className="text-xs text-slate-600 dark:text-slate-300 mt-0.5 tabular-nums">
              Kelas {className}
              {student.nis ? ` · NIS ${student.nis}` : ''} · Nilai ATS:{' '}
              <strong className="text-slate-900 dark:text-white">
                {student.atsScore !== null ? student.atsScore : 'Kosong'}
              </strong>{' '}
              · Nilai Rata2 (Raport):{' '}
              <strong className="text-slate-900 dark:text-white">
                {student.raportAverage !== null ? student.raportAverage : 'Kosong'}
              </strong>
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Tutup detail siswa"
            className="crystal-card p-2 min-h-[38px] min-w-[38px] flex items-center justify-center text-slate-600 dark:text-slate-300 hover:text-slate-950 dark:hover:text-white rounded-xl transition-colors cursor-pointer shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto px-4 sm:px-6 py-4 sm:py-5 space-y-4">
          {isLoadingDetail && (
            <div className="crystal-card flex items-center gap-2 text-xs text-teal-900 dark:text-teal-200 bg-teal-50/75 dark:bg-teal-950/50 border-teal-200/80 dark:border-teal-700/60 rounded-2xl p-3">
              <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0 text-teal-700 dark:text-teal-400" />
              <span>Memuat rincian bukti waktu terbaru dari server...</span>
            </div>
          )}
          {loadDetailError && (
            <div className="crystal-card flex items-center gap-2 text-xs text-rose-900 dark:text-rose-200 bg-rose-50/80 dark:bg-rose-950/50 border-rose-200/80 dark:border-rose-700/60 rounded-2xl p-3">
              <AlertCircle className="w-3.5 h-3.5 shrink-0 text-rose-700 dark:text-rose-400" />
              <span>{loadDetailError}</span>
            </div>
          )}
          {subNotice && (
            <div className="crystal-card flex items-center justify-between gap-2 text-xs text-emerald-900 dark:text-emerald-200 bg-emerald-50/80 dark:bg-emerald-950/50 border-emerald-200/80 dark:border-emerald-700/60 rounded-2xl p-3">
              <span className="inline-flex items-center gap-2">
                <CheckCircle2 className="w-3.5 h-3.5 shrink-0 text-emerald-700 dark:text-emerald-400" />
                <span>{subNotice}</span>
              </span>
              <button
                type="button"
                onClick={() => setSubNotice(null)}
                className="text-emerald-700 dark:text-emerald-300 p-0.5 cursor-pointer"
                aria-label="Tutup pemberitahuan"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          <input
            ref={singleFileInputRef}
            type="file"
            accept=".docx,.pdf,.xlsx,.xls,.csv,.txt,.png,.jpg,.jpeg,.webp,.zip"
            className="hidden"
            onChange={(e) => {
              const file = e.target.files?.[0] || null;
              e.target.value = '';
              if (file) {
                setEditSubFile(file);
                setEditSubError(null);
              }
            }}
          />

          {/* ASAS & Summary Block */}
          <div className="crystal-card grid grid-cols-1 sm:grid-cols-3 gap-4 rounded-2xl p-4">
            <div className="sm:col-span-2 text-xs text-slate-700 dark:text-slate-300 space-y-1">
              <span className="font-bold text-slate-900 dark:text-white block">
                Ringkasan Ketentuan Waktu WIB
              </span>
              <p className="leading-relaxed">{student.deadlineSummary}</p>
            </div>
            <div className="text-xs space-y-1">
              <label className="font-bold text-slate-900 dark:text-white block">
                Nilai ASAS {student.asasSourceFile ? `(${student.asasSourceFile})` : ''}
              </label>
              <input
                type="number"
                min={0}
                max={100}
                step="0.01"
                placeholder="Kosong"
                value={draftAsas}
                onChange={(e) => setDraftAsas(e.target.value)}
                className="crystal-input w-full px-2.5 py-1.5 rounded-xl font-mono focus:outline-none"
              />
            </div>
          </div>

          {draftSubs.length === 0 ? (
            <p className="text-sm text-slate-500 dark:text-slate-400 py-8 text-center">
              Belum ada dokumen atau tautan infografis yang terhubung ke siswa ini.
            </p>
          ) : (
            <div className="space-y-4">
              {draftSubs.map((sub) => (
                <div key={sub.id} className="crystal-card rounded-2xl p-4 space-y-3">
                  <div className="flex items-start justify-between gap-3 flex-wrap">
                    <div className="min-w-0 flex-1">
                      <p className="text-sm font-semibold text-slate-900 dark:text-white">
                        Infografis {sub.infographicIndex}
                        <span className="ml-1.5 text-[11px] font-medium px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 border border-slate-200 dark:border-slate-700">
                          {sub.workType === 'document' ? 'Dokumen' : 'Infografis'}
                        </span>
                        <span className="text-xs font-normal text-slate-500 dark:text-slate-400">
                          {' '}· {sub.sourceFileName}
                        </span>
                      </p>
                      {sub.sourceUrl && /^https?:\/\//i.test(sub.sourceUrl) && (
                        <a
                          href={sub.sourceUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 text-xs text-teal-700 dark:text-teal-300 hover:underline mt-0.5 break-all"
                        >
                          {sub.sourceUrl}
                          <ExternalLink className="w-3 h-3 shrink-0" />
                        </a>
                      )}
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0 flex-wrap">
                      {sub.eligibilityStatus === 'graded' ? (
                        <span className="inline-flex items-center gap-1 text-xs font-medium text-emerald-700 dark:text-emerald-400 whitespace-nowrap">
                          <CheckCircle2 className="w-3.5 h-3.5" />
                          Dinilai
                        </span>
                      ) : sub.eligibilityStatus === 'zero_deadline_late' ? (
                        <span className="inline-flex items-center gap-1 text-xs font-medium text-rose-700 dark:text-rose-400 whitespace-nowrap">
                          <AlertCircle className="w-3.5 h-3.5" />
                          Nilai 0 (Terlambat)
                        </span>
                      ) : sub.eligibilityStatus === 'zero_no_link_or_timestamp' ? (
                        <span className="inline-flex items-center gap-1 text-xs font-medium text-rose-700 dark:text-rose-400 whitespace-nowrap">
                          <AlertCircle className="w-3.5 h-3.5" />
                          Nilai 0
                        </span>
                      ) : sub.aiStatus === 'unreadable' ||
                        sub.aiStatus === 'invalid_response' ||
                        sub.aiStatus === 'api_error' ? (
                        <span className="inline-flex items-center gap-1 text-xs font-medium text-amber-700 dark:text-amber-300 whitespace-nowrap">
                          <AlertCircle className="w-3.5 h-3.5" />
                          Perlu Pemeriksaan
                        </span>
                      ) : sub.eligibilityStatus === 'empty_not_verified' ? (
                        <span className="inline-flex items-center gap-1 text-xs font-medium text-amber-700 dark:text-amber-300 whitespace-nowrap">
                          <AlertCircle className="w-3.5 h-3.5" />
                          Perlu Verifikasi
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 text-xs font-medium text-amber-700 dark:text-amber-300 whitespace-nowrap">
                          <AlertCircle className="w-3.5 h-3.5" />
                          Dikosongkan
                        </span>
                      )}

                      <button
                        type="button"
                        onClick={() =>
                          editingSubId === sub.id
                            ? setEditingSubId(null)
                            : openEditSubmission(sub)
                        }
                        className="px-2 py-1 rounded-lg text-[11px] font-semibold text-teal-800 dark:text-teal-300 bg-teal-50/80 dark:bg-teal-950/60 hover:bg-teal-100 dark:hover:bg-teal-900/60 border border-teal-200/80 dark:border-teal-700/60 inline-flex items-center gap-1 cursor-pointer"
                      >
                        <Edit3 className="w-3 h-3" />
                        <span>Ubah</span>
                      </button>

                      <button
                        type="button"
                        disabled={deletingSubId === sub.id}
                        onClick={() => {
                          setEditingSubId(null);
                          setConfirmDeleteSubId((prev) => (prev === sub.id ? null : sub.id));
                        }}
                        className="px-2 py-1 rounded-lg text-[11px] font-semibold text-rose-700 dark:text-rose-300 bg-rose-50/80 dark:bg-rose-950/50 hover:bg-rose-100 dark:hover:bg-rose-900/60 border border-rose-200/80 dark:border-rose-800/60 inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
                      >
                        {deletingSubId === sub.id ? (
                          <Loader2 className="w-3 h-3 animate-spin" />
                        ) : (
                          <Trash2 className="w-3 h-3" />
                        )}
                        <span>Hapus</span>
                      </button>
                    </div>
                  </div>

                  {/* Inline Confirmation Bar for Deleting This Submission */}
                  {confirmDeleteSubId === sub.id && (
                    <div className="rounded-xl p-2.5 bg-rose-50/90 dark:bg-rose-950/50 border border-rose-200 dark:border-rose-800/70 flex flex-wrap items-center justify-between gap-2 text-xs">
                      <span className="text-rose-900 dark:text-rose-200 font-medium">
                        Hapus item tugas ini saja? Nilai tugas lain dan ASAS tetap aman.
                      </span>
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteSubId(null)}
                          className="crystal-card px-2.5 py-1 rounded-lg text-[11px] font-semibold text-slate-700 dark:text-slate-200 cursor-pointer"
                        >
                          Batal
                        </button>
                        <button
                          type="button"
                          disabled={deletingSubId === sub.id}
                          onClick={() => void handleConfirmDeleteSubmission(sub.id)}
                          className="px-2.5 py-1 rounded-lg text-[11px] font-semibold text-white bg-rose-700 hover:bg-rose-800 inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
                        >
                          {deletingSubId === sub.id && (
                            <Loader2 className="w-3 h-3 animate-spin" />
                          )}
                          <span>Ya, Hapus</span>
                        </button>
                      </div>
                    </div>
                  )}

                  {/* Inline Replace / Re-grade Panel */}
                  {editingSubId === sub.id && (
                    <div className="rounded-xl p-3 bg-slate-50/85 dark:bg-slate-900/60 border border-teal-200/80 dark:border-teal-800/60 space-y-2.5 text-xs">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-semibold text-slate-900 dark:text-white">
                          Ganti File atau Edit Link &amp; Perbarui Nilai
                        </span>
                        <button
                          type="button"
                          onClick={() => setEditingSubId(null)}
                          className="text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 cursor-pointer"
                          aria-label="Tutup panel ubah tugas"
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                        <div>
                          <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-300 mb-1">
                            Slot Tugas
                          </label>
                          <select
                            value={editSubIndex}
                            onChange={(e) =>
                              setEditSubIndex(Number(e.target.value) as 1 | 2 | 3)
                            }
                            className="crystal-input w-full px-2.5 py-1.5 rounded-lg text-xs focus:outline-none"
                          >
                            <option value={1}>Infografis 1</option>
                            <option value={2}>Infografis 2</option>
                            <option value={3}>Infografis 3</option>
                          </select>
                        </div>

                        <div className="sm:col-span-2">
                          <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-300 mb-1">
                            Link Drive / Canva (jika bukan unggah file)
                          </label>
                          <input
                            type="url"
                            disabled={!!editSubFile}
                            value={editSubUrl}
                            onChange={(e) => setEditSubUrl(e.target.value)}
                            placeholder="https://drive.google.com/... atau https://canva.com/..."
                            className="crystal-input w-full px-2.5 py-1.5 rounded-lg text-xs focus:outline-none disabled:opacity-55"
                          />
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2 min-w-0">
                          <button
                            type="button"
                            onClick={() => singleFileInputRef.current?.click()}
                            className="crystal-card px-2.5 py-1.5 rounded-lg text-[11px] font-semibold text-slate-800 dark:text-slate-100 inline-flex items-center gap-1.5 cursor-pointer"
                          >
                            <Upload className="w-3 h-3 text-teal-700 dark:text-teal-400" />
                            <span>{editSubFile ? 'Ganti File Terpilih' : 'Pilih File Pengganti'}</span>
                          </button>
                          {editSubFile && (
                            <span className="inline-flex items-center gap-1 text-[11px] text-teal-800 dark:text-teal-300 font-medium truncate max-w-[200px]">
                              <span className="truncate">{editSubFile.name}</span>
                              <button
                                type="button"
                                onClick={() => setEditSubFile(null)}
                                className="text-slate-400 hover:text-rose-600 cursor-pointer"
                                aria-label="Batalkan file terpilih"
                              >
                                <X className="w-3 h-3" />
                              </button>
                            </span>
                          )}
                        </div>

                        <button
                          type="button"
                          disabled={replacingSubId === sub.id}
                          onClick={() => void handleSubmitReplaceSubmission(sub)}
                          className="px-3 py-1.5 rounded-lg text-[11px] font-semibold text-white bg-amber-600 hover:bg-amber-700 inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50 shadow-2xs"
                        >
                          {replacingSubId === sub.id ? (
                            <Loader2 className="w-3 h-3 animate-spin" />
                          ) : (
                            <RefreshCw className="w-3 h-3" />
                          )}
                          <span>Timpa / Perbarui Nilai</span>
                        </button>
                      </div>

                      {editSubError && (
                        <p className="text-[11px] text-rose-700 dark:text-rose-400">{editSubError}</p>
                      )}
                    </div>
                  )}

                  {sub.visualPreviewDataUrl && (
                    <div className="border border-slate-200 dark:border-slate-700 rounded-xl overflow-hidden bg-slate-50 dark:bg-slate-900/70 max-h-56 flex items-center justify-center">
                      <img
                        src={sub.visualPreviewDataUrl}
                        alt={`Pratinjau Infografis ${sub.infographicIndex} - ${student.name}`}
                        referrerPolicy="no-referrer"
                        className="max-h-56 w-auto object-contain"
                      />
                    </div>
                  )}

                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 pt-1 text-xs">
                    <div>
                      <span className="text-slate-500 dark:text-slate-400 block">Orisinalitas</span>
                      <span className="font-mono font-semibold text-slate-900 dark:text-white tabular-nums">
                        {sub.originalityScore ?? '—'}
                      </span>
                    </div>
                    <div>
                      <span className="text-slate-500 dark:text-slate-400 block">Kesesuaian Tema</span>
                      <span className="font-mono font-semibold text-slate-900 dark:text-white tabular-nums">
                        {sub.themeRelevanceScore ?? '—'}
                      </span>
                    </div>
                    <div className="col-span-2">
                      <label className="text-slate-500 dark:text-slate-400 flex items-center justify-between gap-1 mb-1">
                        <span className="inline-flex items-center gap-1">
                          <Clock className="w-3 h-3" />
                          Waktu Kumpul (WIB)
                        </span>
                        {sub.submissionTimestampWIB &&
                          sub.timestampClassification !== 'VERIFIED_SUBMISSION_TIME' && (
                            <button
                              type="button"
                              onClick={() => handleConfirmExistingTimestamp(sub.id)}
                              className="text-[11px] font-medium text-teal-700 dark:text-teal-300 hover:text-teal-900 dark:hover:text-teal-200 underline cursor-pointer"
                            >
                              Verifikasi Waktu Ini
                            </button>
                          )}
                      </label>
                      <input
                        type="datetime-local"
                        value={toDatetimeLocalInput(sub.submissionTimestampWIB)}
                        onChange={(e) => handleTimestampInput(sub.id, e.target.value)}
                        className="crystal-input w-full px-2.5 py-1.5 rounded-xl text-xs font-mono focus:outline-none"
                      />
                    </div>
                  </div>

                  <div className="text-xs text-slate-600 dark:text-slate-300 space-y-1 pt-2 border-t border-slate-200/60 dark:border-slate-700/60">
                    <div className="flex flex-wrap items-center gap-2 text-[11px] text-slate-600 dark:text-slate-300">
                      <span
                        className={`px-2 py-0.5 rounded font-medium border ${
                          sub.timestampClassification === 'VERIFIED_SUBMISSION_TIME'
                            ? 'bg-emerald-50 dark:bg-emerald-950/60 text-emerald-800 dark:text-emerald-300 border-emerald-200 dark:border-emerald-700/60'
                            : 'bg-amber-50 dark:bg-amber-950/60 text-amber-800 dark:text-amber-300 border-amber-200 dark:border-amber-700/60'
                        }`}
                      >
                        {classificationLabel(sub)}
                      </span>
                      {sub.timestampOriginalRaw && (
                        <span className="font-mono text-slate-500 dark:text-slate-400">
                          Mentah: {sub.timestampOriginalRaw}
                          {sub.timestampOriginalTimezone ? ` (${sub.timestampOriginalTimezone})` : ''}
                        </span>
                      )}
                    </div>
                    {sub.timestampStatusReason && (
                      <p className="text-slate-700 dark:text-slate-300">
                        <strong className="text-slate-800 dark:text-white">Bukti Waktu:</strong>{' '}
                        {sub.timestampStatusReason}
                      </p>
                    )}
                    {sub.timestampCandidates && sub.timestampCandidates.length > 0 && (
                      <div className="bg-slate-50/90 dark:bg-slate-900/65 border border-slate-200 dark:border-slate-700 rounded-xl px-2.5 py-1.5 space-y-0.5 text-[11px]">
                        <span className="font-medium text-slate-700 dark:text-slate-200 block">
                          Riwayat Sumber Waktu ({sub.timestampCandidates.length}):
                        </span>
                        {sub.timestampCandidates.map((c, cIdx) => (
                          <div key={`${c.source}-${cIdx}`} className="text-slate-600 dark:text-slate-300 font-mono">
                            • [{c.classification}] {c.source}: {c.rawValue}
                            {c.normalizedWib ? ` → ${c.normalizedWib}` : ' (tanpa jam)'}
                          </div>
                        ))}
                      </div>
                    )}
                    {sub.zeroReason &&
                      sub.eligibilityStatus !== 'empty_not_verified' &&
                      sub.aiStatus !== 'unreadable' &&
                      sub.aiStatus !== 'invalid_response' &&
                      sub.aiStatus !== 'api_error' && (
                        <p className="text-rose-700 dark:text-rose-300">
                          <strong className="text-rose-800 dark:text-rose-200">Alasan Nilai 0 / Kosong:</strong>{' '}
                          {sub.zeroReason}
                        </p>
                      )}
                    {sub.verificationNote && (
                      <p className="text-amber-800 dark:text-amber-300">
                        <strong className="text-amber-900 dark:text-amber-200">Catatan Pemeriksaan:</strong>{' '}
                        {sub.verificationNote}
                      </p>
                    )}
                    <p>
                      <strong className="text-slate-800 dark:text-white">Status Akses &amp; Waktu:</strong>{' '}
                      {sub.deadlineNote}
                    </p>
                    {sub.observedVisualElements && (
                      <p>
                        <strong className="text-slate-800 dark:text-white">Isi Karya Terbaca:</strong>{' '}
                        {sub.observedVisualElements}
                      </p>
                    )}
                    <p>
                      <strong className="text-slate-800 dark:text-white">Catatan Penilaian:</strong> {sub.aiFeedback}
                    </p>
                  </div>

                  {(sub.rubricId ||
                    sub.rubricSnapshot ||
                    (Array.isArray(sub.criterionScores) && sub.criterionScores.length > 0)) && (
                    <div
                      data-testid="custom-rubric-result-panel"
                      className="mt-3 pt-3 border-t border-emerald-200 dark:border-emerald-800/60 bg-emerald-50/40 dark:bg-emerald-950/30 rounded-xl p-3 space-y-2.5 text-xs"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="min-w-0">
                          <p className="font-semibold text-emerald-950 dark:text-emerald-200 truncate">
                            Rubrik Kustom: {sub.rubricSnapshot?.title || sub.rubricId}
                          </p>
                          <p className="text-[11px] text-slate-600 dark:text-slate-300 tabular-nums">
                            Snapshot v{sub.rubricVersion ?? sub.rubricSnapshot?.version ?? 1}
                            {sub.gradedAt ? ` · Dinilai ${sub.gradedAt}` : ''}
                          </p>
                        </div>
                        <div className="text-right tabular-nums shrink-0">
                          <span className="text-[11px] text-slate-600 dark:text-slate-300 block">
                            Nilai Akhir Tertimbang
                          </span>
                          <span className="font-mono text-sm font-bold text-emerald-900 dark:text-emerald-300">
                            {sub.finalScore !== undefined && sub.finalScore !== null
                              ? sub.finalScore
                              : sub.weightedTotal ?? '—'}
                          </span>
                        </div>
                      </div>

                      {sub.reasoning && (
                        <p className="text-[11px] text-slate-700 dark:text-slate-200 leading-relaxed">
                          <strong className="text-slate-900 dark:text-white">Alasan Penilaian:</strong>{' '}
                          {sub.reasoning}
                        </p>
                      )}
                      {sub.evidence && (
                        <p className="text-[11px] text-slate-700 dark:text-slate-200 leading-relaxed">
                          <strong className="text-slate-900 dark:text-white">Bukti Karya Siswa:</strong>{' '}
                          {sub.evidence}
                        </p>
                      )}

                      {Array.isArray(sub.criterionScores) && sub.criterionScores.length > 0 ? (
                        <div className="space-y-2 pt-1">
                          <span className="text-[11px] font-semibold text-slate-800 dark:text-slate-200 block">
                            Rincian Skor Per Kriteria ({sub.criterionScores.length}):
                          </span>
                          <div className="space-y-2">
                            {sub.criterionScores.map((cs, cIdx) => (
                              <div
                                key={`${cs.criterionId || cs.criterionName}-${cIdx}`}
                                className="crystal-card rounded-xl p-2.5 space-y-1"
                              >
                                <div className="flex flex-wrap items-center justify-between gap-2">
                                  <span className="font-semibold text-slate-900 dark:text-white text-xs">
                                    {cIdx + 1}. {cs.criterionName}
                                  </span>
                                  <span className="font-mono text-[11px] font-semibold tabular-nums text-slate-800 dark:text-slate-200">
                                    {cs.gradable && cs.score !== null ? (
                                      <>
                                        {cs.score}/{cs.scaleMax} · Bobot {cs.weight}% · +
                                        {cs.weightedScore}
                                      </>
                                    ) : (
                                      <span className="text-amber-800 dark:text-amber-300">
                                        Tidak dapat dinilai (+0) · Bobot {cs.weight}%
                                      </span>
                                    )}
                                  </span>
                                </div>
                                <p className="text-[11px] text-slate-600 dark:text-slate-300 tabular-nums">
                                  Skala {cs.scaleMin}–{cs.scaleMax}
                                  {cs.normalizedScore !== null
                                    ? ` · Normalisasi ${cs.normalizedScore}/100`
                                    : ''}
                                </p>
                                <p className="text-[11px] text-slate-700 dark:text-slate-200">
                                  <strong className="text-slate-800 dark:text-white">Alasan:</strong>{' '}
                                  {cs.reasoning}
                                </p>
                                <p className="text-[11px] text-slate-700 dark:text-slate-200">
                                  <strong className="text-slate-800 dark:text-white">Bukti:</strong>{' '}
                                  {cs.evidence}
                                </p>
                              </div>
                            ))}
                          </div>
                        </div>
                      ) : (
                        <p className="text-[11px] text-amber-800 dark:text-amber-300">
                          Rincian skor kriteria tidak tersedia (karya belum dinilai atau melewati
                          batas waktu / tanpa tautan).
                        </p>
                      )}
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="px-4 sm:px-6 py-3.5 sm:py-4 border-t border-slate-200/60 dark:border-slate-700/60 flex items-center justify-end gap-3 bg-white/60 dark:bg-slate-900/50">
          <button
            type="button"
            onClick={onClose}
            className="crystal-card px-4 py-2 min-h-[38px] text-xs font-semibold text-slate-700 dark:text-slate-200 hover:text-slate-950 dark:hover:text-white rounded-xl cursor-pointer"
          >
            Tutup
          </button>
          <button
            type="button"
            disabled={saving}
            onClick={() => void handleApply()}
            className="px-4 py-2 min-h-[38px] text-xs font-semibold text-white bg-teal-700 hover:bg-teal-800 dark:bg-teal-600 dark:hover:bg-teal-500 disabled:bg-slate-300 dark:disabled:bg-slate-700 rounded-xl inline-flex items-center gap-2 cursor-pointer shadow-xs"
          >
            {saving && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
            Simpan &amp; Hitung Ulang
          </button>
        </div>
      </div>
    </div>
  );
}
