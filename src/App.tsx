import { useCallback, useEffect, useRef, useState } from 'react';
import { AlertCircle, Clock, Download, Loader2, RefreshCw, ShieldCheck } from 'lucide-react';
import {
  ClassAssessment,
  ClassRoster,
  ExportFormat,
  ExportVersion,
  ManualSubmissionTimestampPatch,
  SubmissionItem,
  TemplateSchema,
  UploadedFileReport,
} from '../shared/types.ts';
import type { RubricDefinition } from '../shared/rubricTypes.ts';
import { KetentuanPanel } from './components/KetentuanPanel.tsx';
import { ThreeColumnUploadSection } from './components/ThreeColumnUploadSection.tsx';
import { ClassGradebookView } from './components/ClassGradebookView.tsx';
import { RubricManagerModal } from './components/RubricManagerModal.tsx';
import { RubricSelectorPanel } from './components/RubricSelectorPanel.tsx';
import { ensureAnonymousAuth, subscribeAuthState } from './lib/firebaseClient.ts';
import {
  apiDownloadBlob,
  apiGetJson,
  apiPostFormData,
  apiPostFormDataNdjson,
  apiPostJson,
} from './lib/apiClient.ts';
import { getAuth } from 'firebase/auth';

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

function isQuotaOrNetworkError(err: any): boolean {
  const status = err?.status;
  const msg = String(err?.message || '').toLowerCase();
  if (status === 429 || status === 502 || status === 503 || status === 504) return true;
  if (!navigator.onLine) return true;
  return (
    msg.includes('quota') ||
    msg.includes('rate limit') ||
    msg.includes('429') ||
    msg.includes('resource exhausted') ||
    msg.includes('failed to fetch') ||
    msg.includes('network') ||
    msg.includes('offline') ||
    msg.includes('timeout') ||
    msg.includes('aborted')
  );
}

async function apiDeleteWorkspaceJson<T>(url: string): Promise<T> {
  await ensureAnonymousAuth();
  const token = await getAuth().currentUser?.getIdToken();
  const resp = await fetch(url, {
    method: 'DELETE',
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  });
  if (!resp.ok) {
    let errMsg = `HTTP ${resp.status}`;
    try {
      const parsed = await resp.json();
      if (parsed?.error) errMsg = parsed.error;
    } catch {
      const txt = await resp.text();
      if (txt) errMsg = txt;
    }
    throw new Error(errMsg);
  }
  return resp.json() as Promise<T>;
}

interface PendingSupplementalBatch {
  className: string;
  files: File[];
}

export default function App() {
  // Authentication & Workspace Bootstrap State
  const [isAuthReady, setIsAuthReady] = useState(false);
  const [isBootstrapping, setIsBootstrapping] = useState(true);
  const [bootstrapError, setBootstrapError] = useState<string | null>(null);

  // Operational Application State
  const [rosters, setRosters] = useState<ClassRoster[]>([]);
  const [templateMeta, setTemplateMeta] = useState<TemplateSchema | null>(null);
  const [rosterReports, setRosterReports] = useState<UploadedFileReport[]>([]);
  const [isUploadingRoster, setIsUploadingRoster] = useState(false);

  const [queuedAssignmentFiles, setQueuedAssignmentFiles] = useState<File[]>([]);
  const [assignmentReports, setAssignmentReports] = useState<UploadedFileReport[]>([]);
  const [replaceAssignmentMode, setReplaceAssignmentMode] = useState(false);
  const [isGrading, setIsGrading] = useState(false);
  const [gradingProgress, setGradingProgress] = useState<{
    done: number;
    total: number;
    message: string;
  } | null>(null);

  // Background Deferred / Auto-Resume Queue State (Tertunda & Pemulihan Otomatis)
  const [deferredStatus, setDeferredStatus] = useState<{
    active: boolean;
    reason: string;
    nextRetryAt: number | null;
  }>({ active: false, reason: '', nextRetryAt: null });
  const [pendingSupplementalQueue, setPendingSupplementalQueue] = useState<
    PendingSupplementalBatch[]
  >([]);
  const [isOnline, setIsOnline] = useState<boolean>(
    typeof navigator !== 'undefined' ? navigator.onLine : true
  );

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
  const [isRubricModalOpen, setIsRubricModalOpen] = useState(false);

  const [rubrics, setRubrics] = useState<RubricDefinition[]>([]);
  const [loadingRubrics, setLoadingRubrics] = useState(false);
  const [rubricLoadError, setRubricLoadError] = useState<string | null>(null);
  const [selectedRubricId, setSelectedRubricId] = useState<string>('');

  const fetchAvailableRubrics = useCallback(async () => {
    setLoadingRubrics(true);
    setRubricLoadError(null);
    try {
      const list = await apiGetJson<RubricDefinition[]>('/api/rubrics');
      const normalized = Array.isArray(list) ? list : [];
      setRubrics(normalized);
      setSelectedRubricId((prev) =>
        prev && !normalized.some((r) => r.rubricId === prev) ? '' : prev
      );
    } catch (err: any) {
      setRubricLoadError(err?.message || 'Gagal memuat daftar rubrik kustom.');
    } finally {
      setLoadingRubrics(false);
    }
  }, []);

  const applyBootstrapSnapshot = useCallback(
    (data: {
      rosters: ClassRoster[];
      templateMeta: TemplateSchema | null;
      assessments: Record<string, ClassAssessment>;
      uploadReports: UploadedFileReport[];
      unmatchedSubmissions: SubmissionItem[];
    }) => {
      setRosters(data.rosters || []);
      setTemplateMeta(data.templateMeta || null);
      setAssessments(data.assessments || {});

      const reports = data.uploadReports || [];
      setRosterReports(reports.filter((r) => r.role === 'roster_template'));
      setAssignmentReports(
        reports.filter((r) => r.role === 'assignment' || r.role === 'supplemental')
      );
      setAsasReports(reports.filter((r) => r.role === 'asas'));
      setUnmatchedSubmissions(data.unmatchedSubmissions || []);

      const assessKeys = Object.keys(data.assessments || {});
      if (assessKeys.length > 0) {
        setActiveClass((prev) => (prev && data.assessments[prev] ? prev : assessKeys[0]));
      } else if (data.rosters && data.rosters.length > 0) {
        setActiveClass((prev) => prev || data.rosters[0].className);
      } else {
        setActiveClass('');
      }
    },
    []
  );

  // -------------------------------------------------------------------------
  // 1. Initial Authentication & Workspace Bootstrap
  // -------------------------------------------------------------------------

  const loadWorkspaceBootstrap = useCallback(async () => {
    setBootstrapError(null);
    setIsBootstrapping(true);
    try {
      await ensureAnonymousAuth();
      const data = await apiGetJson<{
        rosters: ClassRoster[];
        templateMeta: TemplateSchema | null;
        assessments: Record<string, ClassAssessment>;
        uploadReports: UploadedFileReport[];
        unmatchedSubmissions: SubmissionItem[];
      }>('/api/workspace/bootstrap');

      applyBootstrapSnapshot(data);
      void fetchAvailableRubrics();
    } catch (err: any) {
      setBootstrapError(
        err?.message || 'Gagal memuat ruang kerja. Periksa koneksi internet Anda.'
      );
    } finally {
      setIsBootstrapping(false);
    }
  }, [applyBootstrapSnapshot, fetchAvailableRubrics]);

  useEffect(() => {
    let isMounted = true;
    const unsubscribe = subscribeAuthState((user) => {
      if (!isMounted) return;
      if (user) {
        setIsAuthReady(true);
      }
    });

    ensureAnonymousAuth()
      .then(() => {
        if (isMounted) {
          setIsAuthReady(true);
          loadWorkspaceBootstrap();
        }
      })
      .catch((err) => {
        if (isMounted) {
          setBootstrapError(
            err instanceof Error ? err.message : 'Gagal menghubungkan sesi anonim Firebase.'
          );
          setIsBootstrapping(false);
        }
      });

    return () => {
      isMounted = false;
      unsubscribe();
    };
  }, [loadWorkspaceBootstrap]);

  // -------------------------------------------------------------------------
  // 1B. Delete Class / Delete Uploaded File Report & Reset Values
  // -------------------------------------------------------------------------

  const handleDeleteClass = async (className: string) => {
    setErrorMessage(null);
    try {
      const fresh = await apiDeleteWorkspaceJson<{
        rosters: ClassRoster[];
        templateMeta: TemplateSchema | null;
        assessments: Record<string, ClassAssessment>;
        uploadReports: UploadedFileReport[];
        unmatchedSubmissions: SubmissionItem[];
      }>(`/api/workspace/classes/${encodeURIComponent(className)}`);
      applyBootstrapSnapshot(fresh);
    } catch (err: any) {
      setErrorMessage(err?.message || `Gagal menghapus kelas ${className}.`);
    }
  };

  const handleDeleteReport = async (
    reportId: string,
    resetMode?: 'roster_template' | 'assignment' | 'asas'
  ) => {
    setErrorMessage(null);
    try {
      const qs = resetMode ? `?resetMode=${encodeURIComponent(resetMode)}` : '';
      const fresh = await apiDeleteWorkspaceJson<{
        rosters: ClassRoster[];
        templateMeta: TemplateSchema | null;
        assessments: Record<string, ClassAssessment>;
        uploadReports: UploadedFileReport[];
        unmatchedSubmissions: SubmissionItem[];
      }>(`/api/workspace/reports/${encodeURIComponent(reportId)}${qs}`);
      applyBootstrapSnapshot(fresh);
    } catch (err: any) {
      setErrorMessage(err?.message || 'Gagal menghapus dokumen dan mereset nilai.');
    }
  };

  // -------------------------------------------------------------------------
  // 2. Upload Roster Files (Persisted via Backend Workspace)
  // -------------------------------------------------------------------------

  const handleUploadRosterFiles = async (files: File[]) => {
    setErrorMessage(null);
    setIsUploadingRoster(true);
    try {
      const formData = new FormData();
      for (const f of files) {
        formData.append('files', f);
      }

      const data = await apiPostFormData<{
        rosters: ClassRoster[];
        templateMeta: TemplateSchema | null;
        reports: UploadedFileReport[];
      }>('/api/rosters/upload', formData);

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
    } catch (err: any) {
      setErrorMessage(err?.message || 'Gagal membaca file daftar nama siswa.');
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

  // -------------------------------------------------------------------------
  // 3. Grade Assignments (Streaming NDJSON with Checkpoint & Auto-Defer)
  // -------------------------------------------------------------------------

  const handleStartGrading = useCallback(async () => {
    if (queuedAssignmentFiles.length === 0 || isGrading) return;
    setErrorMessage(null);
    setDeferredStatus({ active: false, reason: '', nextRetryAt: null });
    setIsGrading(true);

    const batchSize = 1;
    const filesToProcess = [...queuedAssignmentFiles];
    const totalFiles = filesToProcess.length;
    let processedCount = 0;
    let runningAssessments = assessments;
    const shouldReplaceFirstBatch = replaceAssignmentMode;

    setGradingProgress({
      done: 0,
      total: totalFiles,
      message: 'Memulai penilaian ber-checkpoint di latar belakang...',
    });

    try {
      for (let i = 0; i < filesToProcess.length; i += batchSize) {
        if (!navigator.onLine) {
          throw new Error('Offline: Koneksi internet terputus.');
        }

        const currentBatch = filesToProcess.slice(i, i + batchSize);
        const currentFileName = currentBatch[0]?.name || `Dokumen #${i + 1}`;
        const isFirstAndReplace = shouldReplaceFirstBatch && i === 0;

        const formData = new FormData();
        for (const f of currentBatch) {
          formData.append('files', f);
        }
        formData.append('rostersJson', JSON.stringify(rosters));
        formData.append('templateMetaJson', JSON.stringify(templateMeta));
        if (Object.keys(runningAssessments).length > 0 && !isFirstAndReplace) {
          formData.append(
            'existingAssessmentsJson',
            JSON.stringify(stripHeavyPreviewsForTransfer(runningAssessments))
          );
        }
        formData.append('isSupplemental', 'false');
        formData.append('replaceExisting', isFirstAndReplace ? 'true' : 'false');
        if (selectedRubricId) {
          formData.append('rubricId', selectedRubricId);
        }

        const data = await apiPostFormDataNdjson<{
          assessments: Record<string, ClassAssessment>;
          fileReports: UploadedFileReport[];
          unmatchedSubmissions: SubmissionItem[];
        }>('/api/assignments/grade?stream=1', formData, (subProgress) => {
          setGradingProgress({
            done: processedCount,
            total: totalFiles,
            message: `[${processedCount + 1}/${totalFiles}] ${currentFileName}: ${subProgress.message}`,
          });
        });

        if (isFirstAndReplace) {
          setReplaceAssignmentMode(false);
        }

        runningAssessments = mergePreservedPreviews(
          isFirstAndReplace ? {} : runningAssessments,
          data.assessments ?? {}
        );
        const reports = (data.fileReports ?? []) as UploadedFileReport[];
        const unmatched = (data.unmatchedSubmissions ?? []) as SubmissionItem[];

        setAssessments(runningAssessments);
        setAssignmentReports((prev) =>
          isFirstAndReplace ? [...reports] : [...prev, ...reports]
        );
        setUnmatchedSubmissions((prev) =>
          isFirstAndReplace ? [...unmatched] : [...prev, ...unmatched]
        );
        setQueuedAssignmentFiles((prev) => prev.filter((f) => !currentBatch.includes(f)));

        processedCount += currentBatch.length;
        setGradingProgress({
          done: processedCount,
          total: totalFiles,
          message: `Tersimpan (${processedCount}/${totalFiles} dokumen selesai)`,
        });

        const keys = Object.keys(runningAssessments);
        if (keys.length > 0) {
          setActiveClass((prevActive) => {
            const currentActiveGradedCount =
              prevActive && runningAssessments[prevActive]
                ? runningAssessments[prevActive].students.filter(
                    (s) => s.atsScore !== null || s.submissions?.length > 0
                  ).length
                : 0;
            if (currentActiveGradedCount === 0) {
              let bestClass = keys[0];
              let maxGraded = -1;
              for (const k of keys) {
                const count =
                  runningAssessments[k]?.students?.filter(
                    (s) => s.atsScore !== null || s.submissions?.length > 0
                  ).length ?? 0;
                if (count > maxGraded) {
                  maxGraded = count;
                  bestClass = k;
                }
              }
              return bestClass;
            }
            return prevActive && runningAssessments[prevActive] ? prevActive : keys[0];
          });
        }
      }
    } catch (err: any) {
      if (isQuotaOrNetworkError(err)) {
        const isOfflineNow = !navigator.onLine;
        const retryCooldownMs = isOfflineNow ? 10000 : 65000;
        setErrorMessage(null);
        setDeferredStatus({
          active: true,
          reason: isOfflineNow
            ? 'Tertunda: Koneksi internet terputus. Akan melanjutkan otomatis begitu internet tersambung kembali.'
            : 'Tertunda: Kuota seluruh API Key sedang habis/limit. Sistem berjalan di latar belakang dan otomatis melanjutkan penilaian begitu kuota pulih.',
          nextRetryAt: Date.now() + retryCooldownMs,
        });
      } else {
        setErrorMessage(err?.message || 'Kesalahan saat menilai dokumen tugas.');
      }
    } finally {
      setIsGrading(false);
      setGradingProgress(null);
    }
  }, [
    assessments,
    isGrading,
    queuedAssignmentFiles,
    replaceAssignmentMode,
    rosters,
    selectedRubricId,
    templateMeta,
  ]);

  const handleAddAsasFiles = (files: File[]) => {
    setErrorMessage(null);
    setQueuedAsasFiles((prev) => [...prev, ...files]);
  };

  const handleRemoveQueuedAsasFile = (index: number) => {
    setQueuedAsasFiles((prev) => prev.filter((_, i) => i !== index));
  };

  // -------------------------------------------------------------------------
  // 4. Upload ASAS Files (Streaming NDJSON with ID Token)
  // -------------------------------------------------------------------------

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

      const data = await apiPostFormDataNdjson<{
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
        const currentActiveAsasCount =
          activeClass && nextAssessments[activeClass]
            ? nextAssessments[activeClass].students.filter((s) => s.asasScore !== null).length
            : 0;
        if (currentActiveAsasCount === 0) {
          let bestClass = keys[0];
          let maxAsas = -1;
          for (const k of keys) {
            const count =
              nextAssessments[k]?.students?.filter((s) => s.asasScore !== null).length ?? 0;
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
    } catch (err: any) {
      if (err?.status === 429) {
        setErrorMessage('Operasi pemrosesan file sedang berlangsung. Harap tunggu.');
      } else {
        setErrorMessage(err?.message || 'Kesalahan saat membaca Nilai ASAS.');
      }
    } finally {
      setIsProcessingAsas(false);
      setAsasProgress(null);
    }
  };

  // -------------------------------------------------------------------------
  // 5. Supplemental Assignments (With Auto-Defer & Resume Support)
  // -------------------------------------------------------------------------

  const handleAddSupplementalFiles = useCallback(
    async (className: string, files: File[]) => {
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
        if (selectedRubricId) {
          formData.append('rubricId', selectedRubricId);
        }

        const data = await apiPostFormDataNdjson<{
          assessments: Record<string, ClassAssessment>;
          fileReports: UploadedFileReport[];
          unmatchedSubmissions: SubmissionItem[];
        }>('/api/assignments/grade?stream=1', formData);

        setAssessments(mergePreservedPreviews(assessments, data.assessments ?? {}));
        setAssignmentReports((prev) => [
          ...prev,
          ...((data.fileReports ?? []) as UploadedFileReport[]),
        ]);
        setUnmatchedSubmissions((prev) => [
          ...prev,
          ...((data.unmatchedSubmissions ?? []) as SubmissionItem[]),
        ]);
        setPendingSupplementalQueue((prev) =>
          prev.filter((item) => !(item.className === className && item.files === files))
        );
        setDeferredStatus({ active: false, reason: '', nextRetryAt: null });
        setActiveClass(className);
      } catch (err: any) {
        if (isQuotaOrNetworkError(err)) {
          setPendingSupplementalQueue((prev) => {
            const exists = prev.some(
              (item) => item.className === className && item.files === files
            );
            return exists ? prev : [...prev, { className, files }];
          });
          setDeferredStatus({
            active: true,
            reason: !navigator.onLine
              ? `Tertunda (Tugas Menyusul ${className}): Koneksi internet terputus, otomatis lanjut saat online.`
              : `Tertunda (Tugas Menyusul ${className}): Kuota API sedang limit, otomatis lanjut saat kuota pulih.`,
            nextRetryAt: Date.now() + 65000,
          });
        } else {
          setErrorMessage(err?.message || 'Gagal memproses dokumen tugas menyusul.');
        }
      } finally {
        setIsAddingSupplemental(false);
      }
    },
    [assessments, rosters, selectedRubricId, templateMeta]
  );

  // -------------------------------------------------------------------------
  // 5B. Autonomous Background Watchdog & Network Recovery Listener
  // -------------------------------------------------------------------------

  const resumeRef = useRef({
    handleStartGrading,
    handleAddSupplementalFiles,
    queuedAssignmentFiles,
    pendingSupplementalQueue,
    isGrading,
    isAddingSupplemental,
    deferredStatus,
  });

  useEffect(() => {
    resumeRef.current = {
      handleStartGrading,
      handleAddSupplementalFiles,
      queuedAssignmentFiles,
      pendingSupplementalQueue,
      isGrading,
      isAddingSupplemental,
      deferredStatus,
    };
  }, [
    handleStartGrading,
    handleAddSupplementalFiles,
    queuedAssignmentFiles,
    pendingSupplementalQueue,
    isGrading,
    isAddingSupplemental,
    deferredStatus,
  ]);

  useEffect(() => {
    const attemptAutoResume = () => {
      const cur = resumeRef.current;
      if (!navigator.onLine) return;
      if (cur.isGrading || cur.isAddingSupplemental) return;

      const hasMainQueue = cur.queuedAssignmentFiles.length > 0;
      const hasSuppQueue = cur.pendingSupplementalQueue.length > 0;
      if (!hasMainQueue && !hasSuppQueue) {
        if (cur.deferredStatus.active) {
          setDeferredStatus({ active: false, reason: '', nextRetryAt: null });
        }
        return;
      }

      if (cur.deferredStatus.active) {
        const readyToRetry =
          !cur.deferredStatus.nextRetryAt || Date.now() >= cur.deferredStatus.nextRetryAt;
        if (readyToRetry) {
          if (hasMainQueue) {
            void cur.handleStartGrading();
          } else if (hasSuppQueue) {
            const nextBatch = cur.pendingSupplementalQueue[0];
            void cur.handleAddSupplementalFiles(nextBatch.className, nextBatch.files);
          }
        }
      }
    };

    const handleOnline = () => {
      setIsOnline(true);
      const cur = resumeRef.current;
      if (
        cur.deferredStatus.active ||
        cur.queuedAssignmentFiles.length > 0 ||
        cur.pendingSupplementalQueue.length > 0
      ) {
        setDeferredStatus((prev) => ({
          ...prev,
          nextRetryAt: Date.now(),
        }));
        setTimeout(attemptAutoResume, 1500);
      }
    };

    const handleOffline = () => {
      setIsOnline(false);
      const cur = resumeRef.current;
      if (
        cur.isGrading ||
        cur.isAddingSupplemental ||
        cur.queuedAssignmentFiles.length > 0 ||
        cur.pendingSupplementalQueue.length > 0
      ) {
        setDeferredStatus({
          active: true,
          reason:
            'Tertunda: Koneksi internet terputus. Penilaian otomatis dilanjutkan begitu internet tersambung kembali.',
          nextRetryAt: null,
        });
      }
    };

    const handleVisibility = () => {
      if (document.visibilityState === 'visible') {
        attemptAutoResume();
      }
    };

    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    document.addEventListener('visibilitychange', handleVisibility);

    const watchdogTimer = window.setInterval(attemptAutoResume, 10000);

    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
      document.removeEventListener('visibilitychange', handleVisibility);
      window.clearInterval(watchdogTimer);
    };
  }, []);

  // -------------------------------------------------------------------------
  // 6. Recalculate Student with Optimistic Concurrency & Audit Trail
  // -------------------------------------------------------------------------

  const handleRecalculateStudent = async (
    className: string,
    studentName: string,
    submissionUpdates: ManualSubmissionTimestampPatch[],
    updatedAsasScore: number | null,
    verificationReason?: string
  ) => {
    try {
      const idempotencyKey =
        typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
          ? crypto.randomUUID()
          : `${Date.now()}_${Math.random().toString(36).slice(2)}`;
      const expectedVersion = assessments[className]?.version;

      const data = await apiPostJson<ClassAssessment>('/api/assessments/recalculate', {
        className,
        studentName,
        submissionUpdates,
        updatedAsasScore,
        ...(verificationReason ? { verificationReason } : {}),
        ...(typeof expectedVersion === 'number' ? { expectedVersion } : {}),
        idempotencyKey,
      });

      setAssessments((prev) => ({
        ...prev,
        [className]: data,
      }));
    } catch (err: any) {
      if (err?.status === 409) {
        setErrorMessage(
          'Konflik versi: Data penilaian telah diperbarui di sesi lain. Muat ulang untuk melihat data terbaru.'
        );
        loadWorkspaceBootstrap();
      } else {
        setErrorMessage(err?.message || 'Gagal menghitung ulang batas waktu WIB.');
      }
    }
  };

  // -------------------------------------------------------------------------
  // 7. Assign Unmatched Submissions (Directly Scoped to Workspace)
  // -------------------------------------------------------------------------

  const handleAssignUnmatched = async (
    submissionId: string,
    targetClass: string,
    targetStudentName: string
  ) => {
    try {
      const updatedClassAssessment = await apiPostJson<ClassAssessment>(
        '/api/assessments/unmatched/assign',
        {
          submissionId,
          targetClass,
          targetStudentName,
        }
      );

      setAssessments((prev) => ({
        ...prev,
        [targetClass]: updatedClassAssessment,
      }));
      setUnmatchedSubmissions((prev) => prev.filter((u) => u.id !== submissionId));
      setActiveClass(targetClass);
    } catch (err: any) {
      setErrorMessage(err?.message || 'Gagal memasukkan nilai ke siswa terpilih.');
    }
  };

  // -------------------------------------------------------------------------
  // 8. Authoritative Exports (DOCX, XLSX, PDF, ZIP)
  // -------------------------------------------------------------------------

  const handleExportClassFile = async (
    assessment: ClassAssessment,
    version: ExportVersion,
    format: ExportFormat
  ) => {
    setErrorMessage(null);
    try {
      const blob = await apiDownloadBlob('/api/export/file', {
        classId: assessment.className,
        version,
        format,
      });
      const safeCls = assessment.className.replace(/[^a-zA-Z0-9_-]+/g, '_');
      const suffix = version === 'siswa' ? 'Versi_Siswa' : 'Versi_Guru';
      triggerBlobDownload(blob, `Penilaian_SKI_Kelas_${safeCls}_${suffix}.${format}`);
    } catch (err: any) {
      setErrorMessage(err?.message || 'Gagal mengunduh file penilaian.');
    }
  };

  const handleExportClassZip = async (assessment: ClassAssessment) => {
    setErrorMessage(null);
    try {
      const blob = await apiDownloadBlob('/api/export/all-zip', {
        className: assessment.className,
        classId: assessment.className,
        assessments: [{ className: assessment.className }],
        version: 'both',
        format: 'all',
      });
      const safeCls = assessment.className.replace(/[^a-zA-Z0-9_-]+/g, '_');
      triggerBlobDownload(blob, `Penilaian_SKI_Kelas_${safeCls}.zip`);
    } catch (err: any) {
      setErrorMessage(err?.message || 'Gagal membuat ZIP kelas.');
    }
  };

  const handleExportAllZip = async () => {
    const list = Object.values(assessments);
    if (list.length === 0) return;
    setErrorMessage(null);
    setIsExportingZip(true);
    try {
      const blob = await apiDownloadBlob('/api/export/all-zip', {
        version: 'both',
        format: 'all',
      });
      triggerBlobDownload(blob, 'Penilaian_SKI_Semua_Kelas.zip');
    } catch (err: any) {
      setErrorMessage(err?.message || 'Gagal membuat arsip ZIP.');
    } finally {
      setIsExportingZip(false);
    }
  };

  const assessmentCount = Object.keys(assessments).length;

  // Initial Full-Screen Bootstrap Loading State
  if (isBootstrapping && !isAuthReady) {
    return (
      <div className="min-h-screen bg-[#f8fafc] text-slate-900 flex flex-col justify-center items-center px-4">
        <div className="bg-white border border-slate-200 rounded-2xl p-8 max-w-md w-full shadow-sm text-center space-y-4">
          <div className="w-12 h-12 rounded-full bg-teal-50 border border-teal-200 text-teal-700 flex items-center justify-center mx-auto">
            <Loader2 className="w-6 h-6 animate-spin" />
          </div>
          <div className="space-y-1">
            <h2 className="text-base font-semibold text-slate-900">
              Menghubungkan Ruang Kerja Pribadi...
            </h2>
            <p className="text-xs text-slate-500 leading-relaxed">
              Mempersiapkan sesi mandiri dan memuat data penilaian Anda secara aman tanpa perlu login.
            </p>
          </div>
        </div>
      </div>
    );
  }

  // Bootstrap Failure State with Retry mechanism
  if (bootstrapError && Object.keys(assessments).length === 0 && rosters.length === 0) {
    return (
      <div className="min-h-screen bg-[#f8fafc] text-slate-900 flex flex-col justify-center items-center px-4">
        <div className="bg-white border border-rose-200 rounded-2xl p-8 max-w-md w-full shadow-sm text-center space-y-4">
          <div className="w-12 h-12 rounded-full bg-rose-50 border border-rose-200 text-rose-700 flex items-center justify-center mx-auto">
            <AlertCircle className="w-6 h-6" />
          </div>
          <div className="space-y-1.5">
            <h2 className="text-base font-semibold text-slate-900">Gagal Memuat Ruang Kerja</h2>
            <p className="text-xs text-slate-600 leading-relaxed">{bootstrapError}</p>
          </div>
          <button
            type="button"
            onClick={() => loadWorkspaceBootstrap()}
            className="w-full py-2.5 px-4 text-xs font-medium text-white bg-teal-700 hover:bg-teal-800 rounded-lg inline-flex items-center justify-center gap-2 cursor-pointer transition-colors"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            Coba Hubungkan Kembali
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-[#f8fafc] text-slate-900 flex flex-col">
      {/* Strict 3-Zone Top Bar Contract with Workspace Health Pill */}
      <header className="bg-white border-b border-slate-200 sticky top-0 z-30">
        <div className="max-w-[1360px] mx-auto px-3 sm:px-6 py-3 sm:py-3.5 flex items-center justify-between gap-2 sm:gap-8">
          <div className="flex items-center gap-2 sm:gap-3 shrink-0 min-w-0">
            <a
              href="#input-dokumen"
              className="text-base sm:text-lg font-bold tracking-tight text-slate-900 whitespace-nowrap"
            >
              Siskor SKI
            </a>
            <span className="hidden sm:inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[11px] font-medium bg-emerald-50 text-emerald-800 border border-emerald-200/80">
              <ShieldCheck className="w-3 h-3 text-emerald-600" />
              Ruang Kerja Terisolasi
            </span>
          </div>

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
            <button
              type="button"
              onClick={() => setIsRubricModalOpen(true)}
              className="text-emerald-700 hover:text-emerald-900 font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              Kelola Rubrik
            </button>
          </nav>

          <div className="flex items-center gap-2 sm:gap-3 shrink-0">
            <button
              type="button"
              onClick={() => setIsRubricModalOpen(true)}
              className="md:hidden px-3 py-2 min-h-[38px] text-xs font-semibold text-emerald-700 bg-emerald-50 border border-emerald-200 rounded-lg whitespace-nowrap cursor-pointer"
            >
              Rubrik
            </button>
            <button
              type="button"
              disabled={assessmentCount === 0 || isExportingZip}
              onClick={() => void handleExportAllZip()}
              className="px-3 sm:px-4 py-2 min-h-[38px] text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 disabled:bg-slate-300 disabled:cursor-not-allowed rounded-lg transition-colors inline-flex items-center gap-1.5 sm:gap-2 whitespace-nowrap shrink-0 cursor-pointer"
            >
              {isExportingZip ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Download className="w-3.5 h-3.5" />
              )}
              <span className="sm:hidden">Unduh ({assessmentCount || 0})</span>
              <span className="hidden sm:inline">Unduh Semua Kelas ({assessmentCount || 0}) .zip</span>
            </button>
          </div>
        </div>
      </header>

      <main className="flex-1 max-w-[1360px] w-full mx-auto px-3 sm:px-6 py-5 sm:py-7 space-y-5 sm:space-y-6">
        <div className="space-y-1.5">
          <h1 className="text-xl sm:text-2xl font-bold tracking-tight text-slate-900 text-balance">
            Penilaian Tugas Infografis, ASAS &amp; Dokumen Kelas SKI
          </h1>
          <p className="text-xs sm:text-sm text-slate-600 max-w-3xl">
            Proses multi-kelas sekaligus untuk data siswa, tugas infografis (Google Drive, Canva, PDF, gambar, ZIP), dan Nilai ASAS. Data otomatis tersimpan aman di ruang kerja mandiri Anda.
          </p>
        </div>

        {/* Status Banner Otomatis untuk Antrean Tertunda & Pemulihan Koneksi */}
        {(deferredStatus.active || !isOnline) && (
          <div className="bg-amber-50 border border-amber-300 rounded-xl p-3.5 sm:p-4 flex items-start gap-3 text-amber-900 shadow-xs">
            <Clock className="w-5 h-5 text-amber-600 shrink-0 mt-0.5 animate-pulse" />
            <div className="text-xs sm:text-sm space-y-1">
              <div className="font-semibold">
                Status Penilaian: Tertunda (Berjalan Otomatis di Latar Belakang)
              </div>
              <p className="text-amber-800 leading-relaxed">
                {deferredStatus.reason ||
                  'Koneksi internet terputus. Sisa antrean tidak dihapus dan otomatis dilanjutkan begitu jaringan tersambung kembali.'}
              </p>
              <p className="text-[11px] text-amber-700">
                Sisa dokumen dalam antrean:{' '}
                <strong>
                  {queuedAssignmentFiles.length + pendingSupplementalQueue.length} dokumen
                </strong>
                . Biarkan tab ini terbuka; nilai siswa yang sudah selesai aman tersimpan dan tidak akan diulang dari awal.
              </p>
            </div>
          </div>
        )}

        <KetentuanPanel />

        <RubricSelectorPanel
          rubrics={rubrics}
          loading={loadingRubrics}
          error={rubricLoadError}
          selectedRubricId={selectedRubricId}
          onSelectRubric={setSelectedRubricId}
          onOpenManager={() => setIsRubricModalOpen(true)}
          onRefresh={() => void fetchAvailableRubrics()}
          disabled={isGrading || isAddingSupplemental}
        />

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
          onDeleteClass={handleDeleteClass}
          onDeleteReport={handleDeleteReport}
          replaceAssignmentMode={replaceAssignmentMode}
          onToggleReplaceAssignmentMode={setReplaceAssignmentMode}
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
          onDeleteClass={handleDeleteClass}
        />

        <RubricManagerModal
          isOpen={isRubricModalOpen}
          onClose={() => setIsRubricModalOpen(false)}
          onRubricsChanged={() => {
            void fetchAvailableRubrics();
          }}
        />
      </main>
    </div>
  );
}
