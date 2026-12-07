import { useState } from 'react';
import { ExternalLink, Loader2, X, CheckCircle2, AlertCircle, Clock } from 'lucide-react';
import { StudentGradeRow, SubmissionItem } from '../../shared/types.ts';

interface StudentDetailDrawerProps {
  student: StudentGradeRow;
  className: string;
  onClose: () => void;
  onSaveStudentUpdates: (
    studentName: string,
    updatedSubmissions: SubmissionItem[],
    updatedAsasScore: number | null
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
  const [draftAsas, setDraftAsas] = useState<string>(
    student.asasScore !== null ? String(student.asasScore) : ''
  );
  const [saving, setSaving] = useState(false);

  const handleTimestampInput = (subId: string, val: string) => {
    setDraftSubs((prev) =>
      prev.map((s) => {
        if (s.id !== subId) return s;
        if (!val) {
          return {
            ...s,
            submissionTimestampWIB: null,
            timestampSource: 'missing',
          };
        }
        return {
          ...s,
          submissionTimestampWIB: `${val}:00+07:00`,
          timestampSource: 'manual',
        };
      })
    );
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
        draftSubs,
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
        <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between gap-4">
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
            className="p-2 text-slate-500 hover:text-slate-900 rounded-lg hover:bg-slate-100 transition-colors cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto px-6 py-5 space-y-5">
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
                    ) : sub.eligibilityStatus === 'zero_no_link_or_timestamp' ? (
                      <span className="inline-flex items-center gap-1 text-xs font-medium text-rose-700 whitespace-nowrap shrink-0">
                        <AlertCircle className="w-3.5 h-3.5" />
                        Nilai 0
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
                      <label className="text-slate-500 flex items-center gap-1 mb-1">
                        <Clock className="w-3 h-3" />
                        Waktu Kumpul (WIB)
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
                    {sub.zeroReason && (
                      <p className="text-rose-700">
                        <strong className="text-rose-800">Alasan Nilai 0 / Kosong:</strong>{' '}
                        {sub.zeroReason}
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
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="px-6 py-4 border-t border-slate-200 flex items-center justify-end gap-3 bg-slate-50">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 text-xs font-medium text-slate-700 hover:text-slate-900 border border-slate-300 bg-white rounded-lg cursor-pointer"
          >
            Tutup
          </button>
          <button
            type="button"
            disabled={saving}
            onClick={() => void handleApply()}
            className="px-4 py-2 text-xs font-medium text-white bg-teal-700 hover:bg-teal-800 disabled:bg-slate-300 rounded-lg inline-flex items-center gap-2 cursor-pointer"
          >
            {saving && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
            Simpan &amp; Hitung Ulang
          </button>
        </div>
      </div>
    </div>
  );
}
