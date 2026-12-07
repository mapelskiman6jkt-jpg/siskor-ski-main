import { useState } from 'react';
import { Download, Loader2 } from 'lucide-react';
import {
  ClassAssessment,
  ClassRoster,
  ExportFormat,
  ExportVersion,
  SubmissionItem,
  TemplateSchema,
  UploadedFileReport,
} from '../shared/types.ts';
import { KetentuanPanel } from './components/KetentuanPanel.tsx';
import { ThreeColumnUploadSection } from './components/ThreeColumnUploadSection.tsx';
import { ClassGradebookView } from './components/ClassGradebookView.tsx';

function triggerBlobDownload(blob: Blob, fileName: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

function stripHeavyPreviewsForTransfer(
  map: Record<string, ClassAssessment>
): Record<string, ClassAssessment> {
  const clean: Record<string, ClassAssessment> = {};
  for (const [cls, a] of Object.entries(map)) {
    clean[cls] = {
      ...a,
      sourceDocs: [],
      students: a.students.map((st) => ({
        ...st,
        submissions: st.submissions.map((sub) => ({
          ...sub,
          visualPreviewDataUrl: undefined,
        })),
      })),
    };
  }
  return clean;
}

function mergePreservedPreviews(
  prevMap: Record<string, ClassAssessment>,
  nextMap: Record<string, ClassAssessment>
): Record<string, ClassAssessment> {
  const prevUrlBySubId = new Map<string, string>();
  for (const a of Object.values(prevMap)) {
    for (const st of a.students) {
      for (const sub of st.submissions) {
        if (sub.visualPreviewDataUrl) {
          prevUrlBySubId.set(sub.id, sub.visualPreviewDataUrl);
        }
      }
    }
  }
  if (prevUrlBySubId.size === 0) return nextMap;

  const merged: Record<string, ClassAssessment> = {};
  for (const [cls, a] of Object.entries(nextMap)) {
    merged[cls] = {
      ...a,
      students: a.students.map((st) => ({
        ...st,
        submissions: st.submissions.map((sub) => ({
          ...sub,
          visualPreviewDataUrl: sub.visualPreviewDataUrl ?? prevUrlBySubId.get(sub.id),
        })),
      })),
    };
  }
  return merged;
}

async function postFormWithNdjsonProgress<T>(
  url: string,
  formData: FormData,
  onProgress?: (p: { done: number; total: number; message: string }) => void
): Promise<T> {
  const res = await fetch(url, { method: 'POST', body: formData });
  const ctype = res.headers.get('content-type') ?? '';
  if (!ct hmype.includes('ndjson') || !res.body) {
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Terjadi kesalahan pada server.');
    return data as T;
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let finalResult: T | null = null;

  while (true) {
    const { value, done } = await reader.read();
    if (value) buffer += decoder.decode(value, { stream: true });
    let newlineIdx = buffer.indexOf('\n');
    while (newlineIdx !== -1) {
      const line = buffer.slice(0, newlineIdx).trim();
      buffer = buffer.slice(newlineIdx + 1);
      if (line) {
        const msg = JSON.parse(line);
        if (msg.type === 'progress') {
          onProgress?.({
            done: Number(msg.done ?? 0),
            total: Number(msg.total ?? 0),
            message: String(msg.message ?? 'Memproses...'),
          });
        } else if (msg.type === 'error') {
          throw new Error(msg.error || 'Gagal memproses dokumen.');
        } else if (msg.type === 'result') {
          finalResult = msg.data as T;
        }
      }
      newlineIdx = buffer.indexOf('\n');
    }
    if (done) break;
  }

  if (buffer.trim()) {
    const msg = JSON.parse(buffer.trim());
    if (msg.type === 'error') throw new Error(msg.error || 'Gagal memproses dokumen.');
    if (msg.type === 'result') finalResult = msg.data as T;
  }

  if (!finalResult) {
    throw new Error('Server selesai tanpa mengembalikan hasil penilaian.');
  }
  return finalResult;
}

export default function App() {
  const [rosters, setRosters] = useState<ClassRoster[]>([]);
  const [templateMeta, setTemplateMeta] = useState<TemplateSchema | null>(null);
  const [rosterReports, setRosterReports] = useState<UploadedFileReport[]>([]);
  const [isUploadingRoster, setIsUploadingRoster] = useState(false);

  const [queuedAssignmentFiles, setQueuedAssignmentFiles] = useState<File[]>([]);
  const [assignmentReports, setAssignmentReports] = useState<UploadedFileReport[]>([]);
  const [isGrading, setIsGrading] = useState(false);
  const [gradingProgress, setGradingProgress] = useState<{
    done: number;
    total: number;
    message: string;
  } | null>(null);

  const [queuedAsasFiles, setQueuedAsasFiles] = useState<File[]>([]);
  const [asasReports, setAsasReports] = useState<UploadedFileReport[]>([]);
  const [isProcessingAsas, setIsProcessingAsas] = useState(false);
  const [asasProgress, setAsasProgress] = useState<{
    done: number;
    total: number;
    message: string;
  } | null>(null);

  const [isAddingSupplemental, setIsAddingSupplemental] = useState(false);
  const [isExportingZip, setIsExportingZip] = useState(false);

  const [assessments, setAssessments] = useState<Record<string, ClassAssessment>>({});
  const [activeClass, setActiveClass] = useState<string>('');
  const [unmatchedSubmissions, setUnmatchedSubmissions] = useState<SubmissionItem[]>([]);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const handleUploadRosterFiles = async (files: File[]) => {
    setErrorMessage(null);
    setIsUploadingRoster(true);
    try {
      const formData = new FormData();
      for (const f of files) {
        formData.append('files', f);
      }

      const res = await fetch('/api/rosters/upload', {
        method: 'POST',
        body: formData,
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Gagal memproses file daftar nama & format tabel.');
      }

      const newRosters = (data.rosters ?? []) as ClassRoster[];
      const newTemplate = (data.templateMeta ?? null) as TemplateSchema | null;
      const newReports = (data.reports ?? []) as UploadedFileReport[];

      setRosters((prev) => {
        if (newRosters.length === 0) return prev;
        const merged = new Map<string, ClassRoster>();
        for (const r of prev) merged.set(r.className, r);
        for (const r of newRosters) merged.set(r.className, r);
        return Array.from(merged.values());
      });

      if (newTemplate) {
        setTemplateMeta(newTemplate);
      }
      setRosterReports((prev) => [...prev, ...newReports]);

      if (newRosters.length > 0) {
        setAssessments((prev) => {
          const next = { ...prev };
          for (const r of newRosters) {
            if (!next[r.className]) {
              next[r.className] = {
                className: r.className,
                homeroomTeacher: r.homeroomTeacher ?? newTemplate?.homeroomTeacher,
                students: r.students.map((st) => ({
                  no: st.no,
                  name: st.name,
                  nis: st.nis,
                  inf1Orig: null,
                  inf1Theme: null,
                  inf2Orig: null,
                  inf2Theme: null,
                  inf3Orig: null,
                  inf3Theme: null,
                  inf1Score: null,
                  inf2Score: null,
                  inf3Score: null,
                  atsScore: null,
                  asasScore: st.initialAsasScore ?? null,
                  raportAverage: st.initialAsasScore ?? null,
                  infographicDescription: '',
                  submissions: [],
                  deadlineSummary: 'Belum ada pengumpulan.',
                })),
                templateMeta: newTemplate ?? r.templateMeta,
                updatedAtWIB: newReports[0]?.uploadedAtWIB ?? '',
                sourceDocs: [],
              };
            }
          }
          return next;
        });
        setActiveClass((prev) => prev || newRosters[0].className);
      }
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Gagal membaca file daftar nama.');
    } finally {
      setIsUploadingRoster(false);
    }
  };

  const handleAddAssignmentFiles = (files: File[]) => {
    setErrorMessage(null);
    setQueuedAssignmentFiles((prev) => [...prev, ...files]);
  };

  const handleRemoveQueuedFile = (index: number) => {
    setQueuedAssignmentFiles((prev) => prev.filter((_, i) => i !== index));
  };

  const handleStartGrading = async () => {
    if (queuedAssignmentFiles.length === 0) return;
    setErrorMessage(null);
    setIsGrading(true);
    setGradingProgress({ done: 0, total: queuedAssignmentFiles.length, message: 'Mengunggah dokumen...' });
    try {
      const formData = new FormData();
      for (const f of queuedAssignmentFiles) {
        formData.append('files', f);
      }
      formData.append('rostersJson', JSON.stringify(rosters));
      formData.append('templateMetaJson', JSON.stringify(templateMeta));
      if (Object.keys(assessments).length > 0) {
        formData.append(
          'existingAssessmentsJson',
          JSON.stringify(stripHeavyPreviewsForTransfer(assessments))
        );
      }
      formData.append('isSupplemental', 'false');

      const data = await postFormWithNdjsonProgress<{
        assessments: Record<string, ClassAssessment>;
        fileReports: UploadedFileReport[];
        unmatchedSubmissions: SubmissionItem[];
      }>('/api/assignments/grade?stream=1', formData, setGradingProgress);

      const nextAssessments = mergePreservedPreviews(assessments, data.assessments ?? {});
      const reports = (data.fileReports ?? []) as UploadedFileReport[];
      const unmatched = (data.unmatchedSubmissions ?? []) as SubmissionItem[];

      setAssessments(nextAssessments);
      setAssignmentReports((prev) => [...prev, ...reports]);
      setUnmatchedSubmissions((prev) => [...prev, ...unmatched]);
      setQueuedAssignmentFiles([]);

      const keys = Object.keys(nextAssessments);
      if (keys.length > 0) {
        const currentActiveGradedCount = activeClass && nextAssessments[activeClass]
          ? nextAssessments[activeClass].students.filter(s => s.atsScore !== null || s.submissions?.length > 0).length
          : 0;
        if (currentActiveGradedCount === 0) {
          let bestClass = keys[0];
          let maxGraded = -1;
          for (const k of keys) {
            const count = nextAssessments[k]?.students?.filter(s => s.atsScore !== null || s.submissions?.length > 0).length ?? 0;
            if (count > maxGraded) {
              maxGraded = count;
              bestClass = k;
            }
          }
          setActiveClass(bestClass);
        } else if (!activeClass || !nextAssessments[activeClass]) {
          setActiveClass(keys[0]);
        }
      }
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Kesalahan saat menilai dokumen tugas.');
    } finally {
      setIsGrading(false);
      setGradingProgress(null);
    }
  };

  const handleAddAsasFiles = (files: File[]) => {
    setErrorMessage(null);
    setQueuedAsasFiles((prev) => [...prev, ...files]);
  };

  const handleRemoveQueuedAsasFile = (index: number) => {
    setQueuedAsasFiles((prev) => prev.filter((_, i) => i !== index));
  };

  const handleStartAsasUpload = async () => {
    if (queuedAsasFiles.length === 0) return;
    setErrorMessage(null);
    setIsProcessingAsas(true);
    setAsasProgress({ done: 0, total: queuedAsasFiles.length, message: 'Mengunggah file ASAS...' });
    try {
      const formData = new FormData();
      for (const f of queuedAsasFiles) {
        formData.append('files', f);
      }
      formData.append('rostersJson', JSON.stringify(rosters));
      formData.append('templateMetaJson', JSON.stringify(templateMeta));
      if (Object.keys(assessments).length > 0) {
        formData.append(
          'existingAssessmentsJson',
          JSON.stringify(stripHeavyPreviewsForTransfer(assessments))
        );
      }

      const data = await postFormWithNdjsonProgress<{
        assessments: Record<string, ClassAssessment>;
        fileReports: UploadedFileReport[];
      }>('/api/asas/upload?stream=1', formData, setAsasProgress);

      const nextAssessments = mergePreservedPreviews(assessments, data.assessments ?? {});
      const reports = (data.fileReports ?? []) as UploadedFileReport[];

      setAssessments(nextAssessments);
      setAsasReports((prev) => [...prev, ...reports]);
      setQueuedAsasFiles([]);

      const keys = Object.keys(nextAssessments);
      if (keys.length > 0) {
        const currentActiveAsasCount = activeClass && nextAssessments[activeClass]
          ? nextAssessments[activeClass].students.filter(s => s.asasScore !== null).length
          : 0;
        if (currentActiveAsasCount === 0) {
          let bestClass = keys[0];
          let maxAsas = -1;
          for (const k of keys) {
            const count = nextAssessments[k]?.students?.filter(s => s.asasScore !== null).length ?? 0;
            if (count > maxAsas) {
              maxAsas = count;
              bestClass = k;
            }
          }
          setActiveClass(bestClass);
        } else if (!activeClass || !nextAssessments[activeClass]) {
          setActiveClass(keys[0]);
        }
      }
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Kesalahan saat membaca Nilai ASAS.');
    } finally {
      setIsProcessingAsas(false);
      setAsasProgress(null);
    }
  };

  const handleAddSupplementalFiles = async (className: string, files: File[]) => {
    if (files.length === 0) return;
    setErrorMessage(null);
    setIsAddingSupplemental(true);
    try {
      const formData = new FormData();
      for (const f of files) {
        formData.append('files', f);
      }
      formData.append('rostersJson', JSON.stringify(rosters));
      formData.append('templateMetaJson', JSON.stringify(templateMeta));
      formData.append(
        'existingAssessmentsJson',
        JSON.stringify(stripHeavyPreviewsForTransfer(assessments))
      );
      formData.append('isSupplemental', 'true');
      formData.append('targetClassName', className);

      const data = await postFormWithNdjsonProgress<{
        assessments: Record<string, ClassAssessment>;
        fileReports: UploadedFileReport[];
        unmatchedSubmissions: SubmissionItem[];
      }>('/api/assignments/grade?stream=1', formData);

      setAssessments(mergePreservedPreviews(assessments, data.assessments ?? {}));
      setAssignmentReports((prev) => [...prev, ...((data.fileReports ?? []) as UploadedFileReport[])]);
      setUnmatchedSubmissions((prev) => [
        ...prev,
        ...((data.unmatchedSubmissions ?? []) as SubmissionItem[]),
      ]);
      setActiveClass(className);
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : 'Gagal memproses dokumen tugas menyusul.'
      );
    } finally {
      setIsAddingSupplemental(false);
    }
  };

  const handleRecalculateStudent = async (
    className: string,
    studentName: string,
    updatedSubmissions: SubmissionItem[],
    updatedAsasScore: number | null
  ) => {
    const targetAssessment = assessments[className];
    if (!targetAssessment) return;

    const patched: ClassAssessment = {
      ...targetAssessment,
      students: targetAssessment.students.map((st) =>
        st.name === studentName
          ? { ...st, submissions: updatedSubmissions, asasScore: updatedAsasScore }
          : st
      ),
    };

    const res = await fetch('/api/assessments/recalculate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ assessment: patched }),
    });
    const data = await res.json();
    if (!res.ok) {
      setErrorMessage(data.error || 'Gagal menghitung ulang batas waktu WIB.');
      return;
    }

    setAssessments((prev) => ({
      ...prev,
      [className]: data as ClassAssessment,
    }));
  };

  const handleAssignUnmatched = async (
    submissionId: string,
    targetClass: string,
    targetStudentName: string
  ) => {
    const sub = unmatchedSubmissions.find((u) => u.id === submissionId);
    const clsAssessment = assessments[targetClass];
    if (!sub || !clsAssessment) return;

    const updatedSub: SubmissionItem = {
      ...sub,
      className: targetClass,
      matchedStudentName: targetStudentName,
    };

    const patched: ClassAssessment = {
      ...clsAssessment,
      students: clsAssessment.students.map((st) =>
        st.name === targetStudentName
          ? { ...st, submissions: [...st.submissions, updatedSub], isSupplementalUpdated: true }
          : st
      ),
    };

    const res = await fetch('/api/assessments/recalculate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ assessment: patched }),
    });
    const data = await res.json();
    if (!res.ok) {
      setErrorMessage(data.error || 'Gagal memasukkan nilai ke siswa terpilih.');
      return;
    }

    setAssessments((prev) => ({
      ...prev,
      [targetClass]: data as ClassAssessment,
    }));
    setUnmatchedSubmissions((prev) => prev.filter((u) => u.id !== submissionId));
    setActiveClass(targetClass);
  };

  const handleExportClassFile = async (
    assessment: ClassAssessment,
    version: ExportVersion,
    format: ExportFormat
  ) => {
    setErrorMessage(null);
    const leanAssessment = stripHeavyPreviewsForTransfer({ [assessment.className]: assessment })[
      assessment.className
    ];
    const res = await fetch('/api/export/file', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ assessment: leanAssessment, version, format }),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      setErrorMessage(err.error || 'Gagal mengunduh file penilaian.');
      return;
    }
    const blob = await res.blob();
    const safeCls = assessment.className.replace(/[^a-zA-Z0-9_-]+/g, '_');
    const suffix = version === 'siswa' ? 'Versi_Siswa' : 'Versi_Guru';
    triggerBlobDownload(blob, `Penilaian_SKI_Kelas_${safeCls}_${suffix}.${format}`);
  };

  const handleExportClassZip = async (assessment: ClassAssessment) => {
    setErrorMessage(null);
    const leanAssessment = stripHeavyPreviewsForTransfer({ [assessment.className]: assessment })[
      assessment.className
    ];
    const res = await fetch('/api/export/all-zip', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ assessments: [leanAssessment], version: 'both', format: 'all' }),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      setErrorMessage(err.error || 'Gagal membuat ZIP kelas.');
      return;
    }
    const blob = await res.blob();
    const safeCls = assessment.className.replace(/[^a-zA-Z0-9_-]+/g, '_');
    triggerBlobDownload(blob, `Penilaian_SKI_Kelas_${safeCls}.zip`);
  };

  const handleExportAllZip = async () => {
    const list = Object.values(stripHeavyPreviewsForTransfer(assessments));
    if (list.length === 0) return;
    setErrorMessage(null);
    setIsExportingZip(true);
    try {
      const res = await fetch('/api/export/all-zip', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ assessments: list, version: 'both', format: 'all' }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.error || 'Gagal mengunduh seluruh dokumen penilaian.');
      }
      const blob = await res.blob();
      triggerBlobDownload(blob, 'Penilaian_SKI_Semua_Kelas.zip');
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Gagal membuat arsip ZIP.');
    } finally {
      setIsExportingZip(false);
    }
  };

  const assessmentCount = Object.keys(assessments).length;

  return (
    <div className="min-h-screen bg-[#f8fafc] text-slate-900 flex flex-col">
      {/* Strict 3-Zone Top Bar Contract */}
      <header className="bg-white border-b border-slate-200 sticky top-0 z-30">
        <div className="max-w-[1360px] mx-auto px-6 py-3.5 flex items-center justify-between gap-8">
          <a
            href="#input-dokumen"
            className="text-lg font-bold tracking-tight text-slate-900 whitespace-nowrap shrink-0"
          >
            Siskor SKI
          </a>

          <nav className="hidden md:flex items-center gap-6 text-sm font-medium text-slate-600">
            <a
              href="#input-dokumen"
              className="hover:text-slate-900 transition-colors whitespace-nowrap shrink-0"
            >
              Input Dokumen
            </a>
            <a
              href="#ketentuan"
              className="hover:text-slate-900 transition-colors whitespace-nowrap shrink-0"
            >
              Ketentuan WIB
            </a>
            <a
              href="#hasil-penilaian"
              className="hover:text-slate-900 transition-colors whitespace-nowrap shrink-0"
            >
              Hasil Penilaian
            </a>
          </nav>

          <div className="flex items-center shrink-0">
            <button
              type="button"
              disabled={assessmentCount === 0 || isExportingZip}
              onClick={() => void handleExportAllZip()}
              className="px-4 py-2 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 disabled:bg-slate-300 disabled:cursor-not-allowed rounded-lg transition-colors inline-flex items-center gap-2 whitespace-nowrap shrink-0 cursor-pointer"
            >
              {isExportingZip ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Download className="w-3.5 h-3.5" />
              )}
              Unduh Semua Kelas ({assessmentCount || 0}) .zip
            </button>
          </div>
        </div>
      </header>

      <main className="flex-1 max-w-[1360px] w-full mx-auto px-6 py-7 space-y-6">
        <div className="space-y-1.5">
          <h1 className="text-2xl font-bold tracking-tight text-slate-900 text-balance">
            Penilaian Tugas Infografis, ASAS &amp; Dokumen Kelas SKI
          </h1>
          <p className="text-sm text-slate-600 max-w-3xl">
            Proses multi-kelas sekaligus (5 hingga puluhan kelas) dengan cepat untuk data siswa, tugas infografis (Google Drive, Canva, PDF, gambar, ZIP), dan Nilai ASAS, lalu unduh per kelas satu per satu atau seluruh kelas sekaligus dalam satu arsip ZIP.
          </p>
        </div>

        <KetentuanPanel />

        <ThreeColumnUploadSection
          rosters={rosters}
          templateMeta={templateMeta}
          rosterReports={rosterReports}
          isUploadingRoster={isUploadingRoster}
          onUploadRosterFiles={handleUploadRosterFiles}
          queuedAssignmentFiles={queuedAssignmentFiles}
          onAddAssignmentFiles={handleAddAssignmentFiles}
          onRemoveQueuedAssignmentFile={handleRemoveQueuedFile}
          assignmentReports={assignmentReports}
          isGrading={isGrading}
          gradingProgress={gradingProgress}
          onStartGrading={handleStartGrading}
          queuedAsasFiles={queuedAsasFiles}
          onAddAsasFiles={handleAddAsasFiles}
          onRemoveQueuedAsasFile={handleRemoveQueuedAsasFile}
          asasReports={asasReports}
          isProcessingAsas={isProcessingAsas}
          asasProgress={asasProgress}
          onStartAsasUpload={handleStartAsasUpload}
          errorMessage={errorMessage}
        />

        <ClassGradebookView
          assessments={assessments}
          activeClass={activeClass}
          onSelectClass={setActiveClass}
          onAddSupplementalFiles={handleAddSupplementalFiles}
          isAddingSupplemental={isAddingSupplemental}
          onExportClassFile={handleExportClassFile}
          onExportClassZip={handleExportClassZip}
          onExportAllZip={handleExportAllZip}
          isExportingZip={isExportingZip}
          onRecalculateStudent={handleRecalculateStudent}
          unmatchedSubmissions={unmatchedSubmissions}
          onAssignUnmatched={handleAssignUnmatched}
        />
      </main>
    </div>
  );
}
