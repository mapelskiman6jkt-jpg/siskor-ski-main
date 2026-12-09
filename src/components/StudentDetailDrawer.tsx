import { useState, useEffect } from 'react';
import { ExternalLink, Loader2, X, CheckCircle2, AlertCircle, Clock } from 'lucide-react';
import {
  ManualSubmissionTimestampPatch,
  StudentGradeRow,
  SubmissionItem,
} from '../../shared/types.ts';
import { apiGetJson } from '../lib/apiClient.ts';

interface StudentDetailDrawerProps {
  student: StudentGradeRow;
  className: string;
  onClose: () => void;
  onSaveStudentUpdates: (
    studentName: string,
    submissionUpdates: ManualSubmissionTimestampPatch[],
    updatedAsasScore: number | null,
    verificationReason?: string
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
  onClose,
  onSaveStudentUpdates,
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

  useEffect(() => {
    let active = true;
    const fetchFreshStudentDetail = async () => {
      try {
        setIsLoadingDetail(true);
        setLoadDetailError(null);
        const normName = student.name.trim().toLowerCase().replace(/[^a-z0-9]+/g, '_').slice(0, 80);
        const studentKey = `${String(student.no || 0).padStart(3, '0')}_${normName}`;
        const data = await apiGetJson<{ student: StudentGradeRow }>(
          `/api/workspace/assessments/${encodeURIComponent(className)}/students/${encodeURIComponent(studentKey)}`
        );
        if (active && data.student) {
          if (Array.isArray(data.student.submissions) && data.student.submissions.length > 0) {
            setDraftSubs(data.student.submissions);
          }
          if (data.student.asasScore !== undefined) {
            setDraftAsas(data.student.asasScore !== null ? String(data.student.asasScore) : '');
          }
        }
      } catch (err: any) {
        if (active && err?.status !== 404) {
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
        parsedAsas !== null && Number.isFinite(parsedAsas) ? parsedAsas : null
      );
      onClose();
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-slate-900/35 backdrop-blur-[1px]">
      <div className="w-full max-w-2xl bg-white h-full border-l border-slate-200 flex flex-col">
        <div className="px-4 sm:px-6 py-3.5 sm:py-4 border-b border-slate-200 flex items-center justify-between gap-3">
          <div className="min-w-0">
            <h3 className="text-base font-semibold text-slate-900 truncate">{student.name}</h3>
            <p className="text-xs text-slate-500 mt-0.5 tabular-nums">
              Kelas {className}
              {student.nis ? ` · NIS ${student.nis}` : ''} · Nilai ATS:{' '}
              <strong className="text-slate-900">
                {student.atsScore !== null ? student.atsScore : 'Kosong'}
              </strong>{' '}
              · Nilai Rata2 (Raport):{' '}
              <strong className="text-slate-900">
                {student.raportAverage !== null ? student.raportAverage : 'Kosong'}
              </strong>
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Tutup detail siswa"
            className="p-2 min-h-[40px] min-w-[40px] flex items-center justify-center text-slate-500 hover:text-slate-900 rounded-lg hover:bg-slate-100 transition-colors cursor-pointer shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto px-4 sm:px-6 py-4 sm:py-5 space-y-5">
          {isLoadingDetail && (
            <div className="flex items-center gap-2 text-xs text-teal-800 bg-teal-50 border border-teal-200 rounded-lg p-2.5">
              <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
              <span>Memuat rincian bukti waktu terbaru dari server...</span>
            </div>
          )}
          {loadDetailError && (
            <div className="flex items-center gap-2 text-xs text-rose-800 bg-rose-50 border border-rose-200 rounded-lg p-2.5">
              <AlertCircle className="w-3.5 h-3.5 shrink-0" />
              <span>{loadDetailError}</span>
            </div>
          )}
          {/* ASAS & Summary Block */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 border border-slate-200 rounded-lg p-4 bg-slate-50/70">
            <div className="sm:col-span-2 text-xs text-slate-700 space-y-1">
              <span className="font-semibold text-slate-900 block">
                Ringkasan Ketentuan Waktu WIB
              </span>
              <p>{student.deadlineSummary}</p>
            </div>
            <div className="text-xs space-y-1">
              <label className="font-semibold text-slate-900 block">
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
                className="w-full px-2.5 py-1.5 border border-slate-300 rounded bg-white font-mono text-slate-900 focus:outline-none focus:border-teal-600"
              />
            </div>
          </div>

          {draftSubs.length === 0 ? (
            <p className="text-sm text-slate-500 py-8 text-center">
              Belum ada dokumen atau tautan infografis yang terhubung ke siswa ini.
            </p>
          ) : (
            <div className="space-y-4">
              {draftSubs.map((sub) => (
                <div key={sub.id} className="border border-slate-200 rounded-lg p-4 space-y-3">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <p className="text-sm font-semibold text-slate-900">
                        Infografis {sub.infographicIndex}
                        <span className="ml-1.5 text-[11px] font-medium px-1.5 py-0.5 rounded bg-slate-100 text-slate-700 border border-slate-200">
                          {sub.workType === 'document' ? 'Dokumen' : 'Infografis'}
                        </span>
                        <span className="text-xs font-normal text-slate-500">
                          {' '}· {sub.sourceFileName}
                        </span>
                      </p>
                      {sub.sourceUrl && /^https?:\/\//i.test(sub.sourceUrl) && (
                        <a
                          href={sub.sourceUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 text-xs text-teal-700 hover:underline mt-0.5 break-all"
                        >
                          {sub.sourceUrl}
                          <ExternalLink className="w-3 h-3 shrink-0" />
                        </a>
                      )}
                    </div>

                    {sub.eligibilityStatus === 'graded' ? (
                      <span className="inline-flex items-center gap-1 text-xs font-medium text-emerald-700 whitespace-nowrap shrink-0">
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        Dinilai
                      </span>
                    ) : sub.eligibilityStatus === 'zero_deadline_late' ? (
                      <span className="inline-flex items-center gap-1 text-xs font-medium text-rose-700 whitespace-nowrap shrink-0">
                        <AlertCircle className="w-3.5 h-3.5" />
                        Nilai 0 (Terlambat)
                      </span>
                    ) : sub.eligibilityStatus === 'zero_no_link_or_timestamp' ? (
                      <span className="inline-flex items-center gap-1 text-xs font-medium text-rose-700 whitespace-nowrap shrink-0">
                        <AlertCircle className="w-3.5 h-3.5" />
                        Nilai 0
                      </span>
                    ) : sub.aiStatus === 'unreadable' ||
                      sub.aiStatus === 'invalid_response' ||
                      sub.aiStatus === 'api_error' ? (
                      <span className="inline-flex items-center gap-1 text-xs font-medium text-amber-700 whitespace-nowrap shrink-0">
                        <AlertCircle className="w-3.5 h-3.5" />
                        Perlu Pemeriksaan
                      </span>
                    ) : sub.eligibilityStatus === 'empty_not_verified' ? (
                      <span className="inline-flex items-center gap-1 text-xs font-medium text-amber-700 whitespace-nowrap shrink-0">
                        <AlertCircle className="w-3.5 h-3.5" />
                        Perlu Verifikasi
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1 text-xs font-medium text-amber-700 whitespace-nowrap shrink-0">
                        <AlertCircle className="w-3.5 h-3.5" />
                        Dikosongkan
                      </span>
                    )}
                  </div>

                  {sub.visualPreviewDataUrl && (
                    <div className="border border-slate-200 rounded-md overflow-hidden bg-slate-50 max-h-56 flex items-center justify-center">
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
                      <span className="text-slate-500 block">Orisinalitas</span>
                      <span className="font-mono font-semibold text-slate-900 tabular-nums">
                        {sub.originalityScore ?? '—'}
                      </span>
                    </div>
                    <div>
                      <span className="text-slate-500 block">Kesesuaian Tema</span>
                      <span className="font-mono font-semibold text-slate-900 tabular-nums">
                        {sub.themeRelevanceScore ?? '—'}
                      </span>
                    </div>
                    <div className="col-span-2">
                      <label className="text-slate-500 flex items-center justify-between gap-1 mb-1">
                        <span className="inline-flex items-center gap-1">
                          <Clock className="w-3 h-3" />
                          Waktu Kumpul (WIB)
                        </span>
                        {sub.submissionTimestampWIB &&
                          sub.timestampClassification !== 'VERIFIED_SUBMISSION_TIME' && (
                            <button
                              type="button"
                              onClick={() => handleConfirmExistingTimestamp(sub.id)}
                              className="text-[11px] font-medium text-teal-700 hover:text-teal-900 underline cursor-pointer"
                            >
                              Verifikasi Waktu Ini
                            </button>
                          )}
                      </label>
                      <input
                        type="datetime-local"
                        value={toDatetimeLocalInput(sub.submissionTimestampWIB)}
                        onChange={(e) => handleTimestampInput(sub.id, e.target.value)}
                        className="w-full px-2.5 py-1 border border-slate-300 rounded text-xs font-mono text-slate-800 focus:outline-none focus:border-teal-600"
                      />
                    </div>
                  </div>

                  <div className="text-xs text-slate-600 space-y-1 pt-2 border-t border-slate-100">
                    <div className="flex flex-wrap items-center gap-2 text-[11px] text-slate-600">
                      <span
                        className={`px-2 py-0.5 rounded font-medium border ${
                          sub.timestampClassification === 'VERIFIED_SUBMISSION_TIME'
                            ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                            : 'bg-amber-50 text-amber-800 border-amber-200'
                        }`}
                      >
                        {classificationLabel(sub)}
                      </span>
                      {sub.timestampOriginalRaw && (
                        <span className="font-mono text-slate-500">
                          Mentah: {sub.timestampOriginalRaw}
                          {sub.timestampOriginalTimezone ? ` (${sub.timestampOriginalTimezone})` : ''}
                        </span>
                      )}
                    </div>
                    {sub.timestampStatusReason && (
                      <p className="text-slate-700">
                        <strong className="text-slate-800">Bukti Waktu:</strong>{' '}
                        {sub.timestampStatusReason}
                      </p>
                    )}
                    {sub.timestampCandidates && sub.timestampCandidates.length > 0 && (
                      <div className="bg-slate-50 border border-slate-200 rounded px-2.5 py-1.5 space-y-0.5 text-[11px]">
                        <span className="font-medium text-slate-700 block">
                          Riwayat Sumber Waktu ({sub.timestampCandidates.length}):
                        </span>
                        {sub.timestampCandidates.map((c, cIdx) => (
                          <div key={`${c.source}-${cIdx}`} className="text-slate-600 font-mono">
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
                        <p className="text-rose-700">
                          <strong className="text-rose-800">Alasan Nilai 0 / Kosong:</strong>{' '}
                          {sub.zeroReason}
                        </p>
                      )}
                    {sub.verificationNote && (
                      <p className="text-amber-800">
                        <strong className="text-amber-900">Catatan Pemeriksaan:</strong>{' '}
                        {sub.verificationNote}
                      </p>
                    )}
                    <p>
                      <strong className="text-slate-800">Status Akses &amp; Waktu:</strong>{' '}
                      {sub.deadlineNote}
                    </p>
                    {sub.observedVisualElements && (
                      <p>
                        <strong className="text-slate-800">Isi Karya Terbaca:</strong>{' '}
                        {sub.observedVisualElements}
                      </p>
                    )}
                    <p>
                      <strong className="text-slate-800">Catatan Penilaian:</strong> {sub.aiFeedback}
                    </p>
                  </div>

                  {(sub.rubricId ||
                    sub.rubricSnapshot ||
                    (Array.isArray(sub.criterionScores) && sub.criterionScores.length > 0)) && (
                    <div
                      data-testid="custom-rubric-result-panel"
                      className="mt-3 pt-3 border-t border-emerald-200 bg-emerald-50/40 rounded-lg p-3 space-y-2.5 text-xs"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="min-w-0">
                          <p className="font-semibold text-emerald-950 truncate">
                            Rubrik Kustom: {sub.rubricSnapshot?.title || sub.rubricId}
                          </p>
                          <p className="text-[11px] text-slate-600 tabular-nums">
                            Snapshot v{sub.rubricVersion ?? sub.rubricSnapshot?.version ?? 1}
                            {sub.gradedAt ? ` · Dinilai ${sub.gradedAt}` : ''}
                          </p>
                        </div>
                        <div className="text-right tabular-nums shrink-0">
                          <span className="text-[11px] text-slate-600 block">
                            Nilai Akhir Tertimbang
                          </span>
                          <span className="font-mono text-sm font-bold text-emerald-900">
                            {sub.finalScore !== undefined && sub.finalScore !== null
                              ? sub.finalScore
                              : sub.weightedTotal ?? '—'}
                          </span>
                        </div>
                      </div>

                      {sub.reasoning && (
                        <p className="text-[11px] text-slate-700 leading-relaxed">
                          <strong className="text-slate-900">Alasan Penilaian:</strong>{' '}
                          {sub.reasoning}
                        </p>
                      )}
                      {sub.evidence && (
                        <p className="text-[11px] text-slate-700 leading-relaxed">
                          <strong className="text-slate-900">Bukti Karya Siswa:</strong>{' '}
                          {sub.evidence}
                        </p>
                      )}

                      {Array.isArray(sub.criterionScores) && sub.criterionScores.length > 0 ? (
                        <div className="space-y-2 pt-1">
                          <span className="text-[11px] font-semibold text-slate-800 block">
                            Rincian Skor Per Kriteria ({sub.criterionScores.length}):
                          </span>
                          <div className="space-y-2">
                            {sub.criterionScores.map((cs, cIdx) => (
                              <div
                                key={`${cs.criterionId || cs.criterionName}-${cIdx}`}
                                className="bg-white border border-slate-200 rounded-md p-2.5 space-y-1"
                              >
                                <div className="flex flex-wrap items-center justify-between gap-2">
                                  <span className="font-semibold text-slate-900 text-xs">
                                    {cIdx + 1}. {cs.criterionName}
                                  </span>
                                  <span className="font-mono text-[11px] font-semibold tabular-nums text-slate-800">
                                    {cs.gradable && cs.score !== null ? (
                                      <>
                                        {cs.score}/{cs.scaleMax} · Bobot {cs.weight}% · +
                                        {cs.weightedScore}
                                      </>
                                    ) : (
                                      <span className="text-amber-800">
                                        Tidak dapat dinilai (+0) · Bobot {cs.weight}%
                                      </span>
                                    )}
                                  </span>
                                </div>
                                <p className="text-[11px] text-slate-600 tabular-nums">
                                  Skala {cs.scaleMin}–{cs.scaleMax}
                                  {cs.normalizedScore !== null
                                    ? ` · Normalisasi ${cs.normalizedScore}/100`
                                    : ''}
                                </p>
                                <p className="text-[11px] text-slate-700">
                                  <strong className="text-slate-800">Alasan:</strong>{' '}
                                  {cs.reasoning}
                                </p>
                                <p className="text-[11px] text-slate-700">
                                  <strong className="text-slate-800">Bukti:</strong>{' '}
                                  {cs.evidence}
                                </p>
                              </div>
                            ))}
                          </div>
                        </div>
                      ) : (
                        <p className="text-[11px] text-amber-800">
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

        <div className="px-4 sm:px-6 py-3.5 sm:py-4 border-t border-slate-200 flex items-center justify-end gap-3 bg-slate-50">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 min-h-[40px] text-xs font-medium text-slate-700 hover:text-slate-900 border border-slate-300 bg-white rounded-lg cursor-pointer"
          >
            Tutup
          </button>
          <button
            type="button"
            disabled={saving}
            onClick={() => void handleApply()}
            className="px-4 py-2 min-h-[40px] text-xs font-medium text-white bg-teal-700 hover:bg-teal-800 disabled:bg-slate-300 rounded-lg inline-flex items-center gap-2 cursor-pointer"
          >
            {saving && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
            Simpan &amp; Hitung Ulang
          </button>
        </div>
      </div>
    </div>
  );
}
