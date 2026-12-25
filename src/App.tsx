import { useCallback, useEffect, useRef, useState } from 'react';
import * as XLSX from 'xlsx';
import JSZip from 'jszip';
import mammoth from 'mammoth';
import {
  AlertCircle,
  BookOpen,
  Clock,
  Download,
  KeyRound,
  Loader2,
  Moon,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Sun,
  UserRound,
} from 'lucide-react';
import {
  ClassAssessment,
  ClassRoster,
  ExportFormat,
  ExportVersion,
  GeminiRotationStats,
  GlobalQueueBenchmark,
  GradingJobSummary,
  ManualSubmissionTimestampPatch,
  StudentGradeRow,
  SubmissionItem,
  TemplateSchema,
  UploadedFileReport,
} from '../shared/types.ts';
import type { RubricDefinition } from '../shared/rubricTypes.ts';
import { BackgroundQueuePanel } from './components/BackgroundQueuePanel.tsx';
import { KetentuanPanel } from './components/KetentuanPanel.tsx';
import { ThreeColumnUploadSection } from './components/ThreeColumnUploadSection.tsx';
import { ClassGradebookView } from './components/ClassGradebookView.tsx';
import { RubricManagerModal } from './components/RubricManagerModal.tsx';
import { RubricSelectorPanel } from './components/RubricSelectorPanel.tsx';
import { QuestionBankModal } from './components/QuestionBankModal.tsx';
import { ensureAnonymousAuth, linkCurrentWorkspaceToGoogle, signInToGoogleWorkspace, subscribeAuthState } from './lib/firebaseClient.ts';
import {
  apiDeleteJson,
  apiDownloadBlob,
  apiGetJson,
  apiPostFormData,
  apiPostFormDataNdjson,
  apiPostJson,
} from './lib/apiClient.ts';
import {
  classifyUrlKind,
  extractUrlsFromText,
  parseRosterFilesClientSide,
  parseAsasFilesClientSide,
} from './lib/clientDocumentParser.ts';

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

function isStaticOrMissingApiError(err: any): boolean {
  const status = Number(err?.status ?? 0);
  const msg = String(err?.message || '').toLowerCase();
  return (
    status === 404 ||
    status === 0 ||
    msg.includes('404') ||
    msg.includes('not found') ||
    msg.includes('failed to fetch') ||
    msg.includes('unexpected token') ||
    msg.includes('json')
  );
}

function formatNowWIBLabel(): string {
  try {
    const formatter = new Intl.DateTimeFormat('id-ID', {
      timeZone: 'Asia/Jakarta',
      day: 'numeric',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    });
    return `${formatter.format(new Date())} WIB`;
  } catch {
    return `${new Date().toLocaleDateString('id-ID')} WIB`;
  }
}

interface ExtractedAssignmentEntry {
  sourceFileName: string;
  textSnippet: string;
  urls: Array<{ url: string; label?: string; kind: string }>;
  imageDataUrl?: string;
}

async function extractAssignmentUnitsClientSide(
  files: File[]
): Promise<ExtractedAssignmentEntry[]> {
  const units: ExtractedAssignmentEntry[] = [];

  const readFileAsDataUrl = (file: File | Blob): Promise<string> =>
    new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ''));
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(file);
    });

  const processSingleUnit = async (
    name: string,
    ext: string,
    buffer: ArrayBuffer,
    blob?: Blob
  ) => {
    let textSnippet = '';
    const urls: Array<{ url: string; label?: string; kind: string }> = [];
    let imageDataUrl: string | undefined;

    const pushUrl = (u: string, label?: string) => {
      const clean = u.trim().replace(/[.,;!?]+$/g, '');
      if (!/^https?:\/\//i.test(clean)) return;
      if (!urls.some((x) => x.url === clean)) {
        urls.push({ url: clean, label, kind: classifyUrlKind(clean) });
      }
    };

    try {
      if (['jpg', 'jpeg', 'png', 'webp'].includes(ext)) {
        const imgBlob =
          blob || new Blob([buffer], { type: `image/${ext === 'jpg' ? 'jpeg' : ext}` });
        imageDataUrl = await readFileAsDataUrl(imgBlob);
        textSnippet = `File gambar tugas (${ext.toUpperCase()}): ${name}`;
      } else if (ext === 'docx') {
        const zip = await JSZip.loadAsync(buffer);
        const docXml = zip.file('word/document.xml');
        const relsXml = zip.file('word/_rels/document.xml.rels');
        const relMap = new Map<string, string>();

        if (relsXml) {
          const relsText = await relsXml.async('string');
          const parser = new DOMParser();
          const relsDoc = parser.parseFromString(relsText, 'text/xml');
          for (const rel of Array.from(relsDoc.getElementsByTagName('Relationship'))) {
            const id = rel.getAttribute('Id');
            const target = rel.getAttribute('Target');
            if (id && target && /^https?:\/\//i.test(target)) {
              relMap.set(id, target.trim());
            }
          }
        }

        if (docXml) {
          const xmlStr = await docXml.async('string');
          const parser = new DOMParser();
          const xmlDoc = parser.parseFromString(xmlStr, 'text/xml');
          for (const hl of Array.from(xmlDoc.getElementsByTagName('w:hyperlink'))) {
            const rId = hl.getAttribute('r:id') || hl.getAttribute('id');
            const target = rId ? relMap.get(rId) : undefined;
            const lbl = hl.textContent?.replace(/\s+/g, ' ').trim();
            if (target) pushUrl(target, lbl);
          }
          const plainText = xmlDoc.documentElement?.textContent || '';
          for (const u of extractUrlsFromText(plainText)) pushUrl(u);
          textSnippet = plainText.replace(/\s+/g, ' ').trim().slice(0, 1200);
        }

        if (!textSnippet) {
          try {
            const { value } = await mammoth.extractRawText({ arrayBuffer: buffer });
            textSnippet = value.replace(/\s+/g, ' ').trim().slice(0, 1200);
            for (const u of extractUrlsFromText(value)) pushUrl(u);
          } catch {
            // ignore
          }
        }
      } else if (['xlsx', 'xls', 'csv'].includes(ext)) {
        const wb = XLSX.read(buffer, { type: 'array' });
        const chunks: string[] = [];
        for (const sName of wb.SheetNames) {
          const sheet = wb.Sheets[sName];
          for (const [addr, cell] of Object.entries(sheet as Record<string, any>)) {
            if (addr.startsWith('!')) continue;
            if (typeof cell?.l?.Target === 'string') {
              pushUrl(cell.l.Target, String(cell?.v ?? '').trim() || undefined);
            }
            if (cell?.v !== undefined && cell?.v !== null) {
              const sVal = String(cell.v).trim();
              if (sVal) {
                chunks.push(sVal);
                for (const u of extractUrlsFromText(sVal)) pushUrl(u);
              }
            }
          }
        }
        textSnippet = chunks.join(' | ').slice(0, 1200);
      } else if (ext === 'pdf') {
        const pdfjs = await import('pdfjs-dist');
        const pdf = await pdfjs.getDocument({ data: new Uint8Array(buffer) }).promise;
        let full = '';
        for (let p = 1; p <= pdf.numPages; p++) {
          const page = await pdf.getPage(p);
          const content = await page.getTextContent();
          full += content.items.map((it: any) => it.str || '').join(' ') + '\n';
          try {
            const anns = await page.getAnnotations();
            for (const ann of anns as any[]) {
              if (typeof ann?.url === 'string') pushUrl(ann.url, ann?.title);
            }
          } catch {
            // ignore
          }
        }
        for (const u of extractUrlsFromText(full)) pushUrl(u);
        textSnippet = full.replace(/\s+/g, ' ').trim().slice(0, 1200);
      } else {
        const decoded = new TextDecoder().decode(buffer);
        for (const u of extractUrlsFromText(decoded)) pushUrl(u);
        textSnippet = decoded.replace(/\s+/g, ' ').trim().slice(0, 1200) || `Dokumen: ${name}`;
      }
    } catch {
      textSnippet = textSnippet || `Dokumen tugas: ${name}`;
    }

    units.push({
      sourceFileName: name,
      textSnippet: textSnippet || `Dokumen tugas: ${name}`,
      urls,
      imageDataUrl,
    });
  };

  for (const file of files) {
    const ext = file.name.split('.').pop()?.toLowerCase() || '';
    const buf = await file.arrayBuffer();
    if (ext === 'zip') {
      try {
        const zip = await JSZip.loadAsync(buf);
        for (const [entryPath, entry] of Object.entries(zip.files)) {
          if (entry.dir) continue;
          if (entryPath.includes('__MACOSX') || entryPath.split('/').pop()?.startsWith('._')) {
            continue;
          }
          const entryExt = entryPath.split('.').pop()?.toLowerCase() || '';
          const entryBuf = await entry.async('arraybuffer');
          await processSingleUnit(`${file.name} -> ${entryPath}`, entryExt, entryBuf);
        }
      } catch {
        await processSingleUnit(file.name, ext, buf, file);
      }
    } else {
      await processSingleUnit(file.name, ext, buf, file);
    }
  }

  return units;
}

function recomputeStudentGrades(student: StudentGradeRow): StudentGradeRow {
  const validInf = [student.inf1Score, student.inf2Score, student.inf3Score].filter(
    (v): v is number => typeof v === 'number' && Number.isFinite(v)
  );
  const atsScore =
    validInf.length > 0
      ? Math.round((validInf.reduce((a, b) => a + b, 0) / validInf.length) * 100) / 100
      : null;
  const asasScore =
    typeof student.asasScore === 'number' && Number.isFinite(student.asasScore)
      ? student.asasScore
      : null;

  let raportAverage: number | null = null;
  if (atsScore !== null && asasScore !== null) {
    raportAverage = Math.round(((atsScore + asasScore) / 2) * 100) / 100;
  } else if (atsScore !== null) {
    raportAverage = atsScore;
  } else if (asasScore !== null) {
    raportAverage = asasScore;
  }

  return {
    ...student,
    atsScore,
    raportAverage,
  };
}

async function apiDeleteWorkspaceJson<T>(url: string): Promise<T> {
  return apiDeleteJson<T>(url);
}

interface ApiHealthStatus {
  ok: boolean;
  hasGeminiKey: boolean;
  geminiKeyCount: number;
  geminiRotation?: GeminiRotationStats;
  serverTimeWIB?: string;
}

export default function App() {
  const [isAuthReady, setIsAuthReady] = useState(false);
  const [linkedGoogleEmail, setLinkedGoogleEmail] = useState<string | null>(null);
  const [isLinkingGoogle, setIsLinkingGoogle] = useState(false);
  const [isBootstrapping, setIsBootstrapping] = useState(true);
  const [bootstrapError, setBootstrapError] = useState<string | null>(null);

  const [rosters, setRosters] = useState<ClassRoster[]>([]);
  const [templateMeta, setTemplateMeta] = useState<TemplateSchema | null>(null);
  const [rosterReports, setRosterReports] = useState<UploadedFileReport[]>([]);
  const [isUploadingRoster, setIsUploadingRoster] = useState(false);

  const [queuedAssignmentFiles, setQueuedAssignmentFiles] = useState<File[]>([]);
  const [selectedTargetClass, setSelectedTargetClass] = useState<string>('');
  const [assignmentReports, setAssignmentReports] = useState<UploadedFileReport[]>([]);
  const [replaceAssignmentMode, setReplaceAssignmentMode] = useState(false);
  const [isEnqueuingJobs, setIsEnqueuingJobs] = useState(false);

  const [backgroundJobs, setBackgroundJobs] = useState<GradingJobSummary[]>([]);
  const [queueBenchmark, setQueueBenchmark] = useState<GlobalQueueBenchmark | null>(null);
  const lastSyncedJobEpochRef = useRef<number>(0);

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
  const [isQuestionBankOpen, setIsQuestionBankOpen] = useState(false);

  const [rubrics, setRubrics] = useState<RubricDefinition[]>([]);
  const [loadingRubrics, setLoadingRubrics] = useState(false);
  const [rubricLoadError, setRubricLoadError] = useState<string | null>(null);
  const [selectedRubricId, setSelectedRubricId] = useState<string>('');

  const [apiHealth, setApiHealth] = useState<ApiHealthStatus | null>(null);
  const [loadingHealth, setLoadingHealth] = useState(false);
  const [showRotationDetails, setShowRotationDetails] = useState(false);

  const [theme, setTheme] = useState<'light' | 'dark'>(() => {
    if (typeof window === 'undefined') return 'light';
    try {
      return window.localStorage.getItem('siskor_theme') === 'dark' ? 'dark' : 'light';
    } catch {
      return 'light';
    }
  });

  useEffect(() => {
    const root = document.documentElement;
    if (theme === 'dark') {
      root.classList.add('dark');
    } else {
      root.classList.remove('dark');
    }
    try {
      window.localStorage.setItem('siskor_theme', theme);
    } catch {
      // ignore
    }
  }, [theme]);

  const toggleTheme = useCallback(() => {
    setTheme((prev) => (prev === 'dark' ? 'light' : 'dark'));
  }, []);

  const fetchApiHealth = useCallback(async () => {
    setLoadingHealth(true);
    try {
      const resp = await fetch('/api/health', { cache: 'no-store' });
      const contentType = resp.headers.get('content-type') || '';
      if (resp.ok && contentType.includes('application/json')) {
        const data = (await resp.json()) as ApiHealthStatus;
        setApiHealth(data);
      }
    } catch {
      // ignore
    } finally {
      setLoadingHealth(false);
    }
  }, []);

  useEffect(() => {
    void fetchApiHealth();
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        void fetchApiHealth();
      }
    }, 20000);
    return () => window.clearInterval(timer);
  }, [fetchApiHealth]);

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
      if (isStaticOrMissingApiError(err)) {
        setRubrics([]);
        setRubricLoadError(null);
      } else {
        setRubricLoadError(err?.message || 'Gagal memuat daftar rubrik kustom.');
      }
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

  const refreshWorkspaceSilently = useCallback(async () => {
    try {
      const data = await apiGetJson<{
        rosters: ClassRoster[];
        templateMeta: TemplateSchema | null;
        assessments: Record<string, ClassAssessment>;
        uploadReports: UploadedFileReport[];
        unmatchedSubmissions: SubmissionItem[];
      }>('/api/workspace/bootstrap');
      setRosters(data.rosters || []);
      setTemplateMeta(data.templateMeta || null);
      setAssessments((prev) => mergePreservedPreviews(prev, data.assessments || {}));
      const reports = data.uploadReports || [];
      setRosterReports(reports.filter((r) => r.role === 'roster_template'));
      setAssignmentReports(
        reports.filter((r) => r.role === 'assignment' || r.role === 'supplemental')
      );
      setAsasReports(reports.filter((r) => r.role === 'asas'));
      setUnmatchedSubmissions(data.unmatchedSubmissions || []);
      const keys = Object.keys(data.assessments || {});
      if (keys.length > 0) {
        setActiveClass((prev) => (prev && data.assessments[prev] ? prev : keys[0]));
      }
    } catch {
      // ignore
    }
  }, []);

  const fetchBackgroundJobs = useCallback(
    async (syncWorkspaceOnChange = true) => {
      try {
        const snap = await apiGetJson<{
          jobs: GradingJobSummary[];
          benchmark: GlobalQueueBenchmark;
          geminiRotation?: GeminiRotationStats;
        }>('/api/jobs');

        const jobsList = snap.jobs || [];
        setBackgroundJobs(jobsList);
        setQueueBenchmark(snap.benchmark || null);
        if (snap.geminiRotation) {
          setApiHealth((prev) => ({
            ok: prev?.ok ?? true,
            hasGeminiKey: snap.geminiRotation!.totalKeys > 0,
            geminiKeyCount: snap.geminiRotation!.totalKeys,
            geminiRotation: snap.geminiRotation,
            serverTimeWIB: prev?.serverTimeWIB,
          }));
        }

        const maxEpoch = jobsList.reduce(
          (m, j) => Math.max(m, j.lastUpdatedEpochMs || 0),
          0
        );
        if (
          syncWorkspaceOnChange &&
          maxEpoch > lastSyncedJobEpochRef.current &&
          jobsList.length > 0
        ) {
          lastSyncedJobEpochRef.current = maxEpoch;
          void refreshWorkspaceSilently();
        }
      } catch {
        // ignore
      }
    },
    [refreshWorkspaceSilently]
  );

  const loadWorkspaceBootstrap = useCallback(async () => {
    setBootstrapError(null);
    setIsBootstrapping(true);
    try {
      await ensureAnonymousAuth();
    } catch {
      // ignore
    }

    try {
      const data = await apiGetJson<{
        rosters: ClassRoster[];
        templateMeta: TemplateSchema | null;
        assessments: Record<string, ClassAssessment>;
        uploadReports: UploadedFileReport[];
        unmatchedSubmissions: SubmissionItem[];
      }>('/api/workspace/bootstrap');

      applyBootstrapSnapshot(data);
      void fetchAvailableRubrics();
      void fetchBackgroundJobs(false);
    } catch (err: any) {
      if (isStaticOrMissingApiError(err)) {
        applyBootstrapSnapshot({
          rosters: [],
          templateMeta: null,
          assessments: {},
          uploadReports: [],
          unmatchedSubmissions: [],
        });
        void fetchAvailableRubrics();
      } else {
        setBootstrapError(
          err?.message || 'Gagal memuat ruang kerja. Periksa koneksi internet Anda.'
        );
      }
    } finally {
      setIsBootstrapping(false);
      setIsAuthReady(true);
    }
  }, [applyBootstrapSnapshot, fetchAvailableRubrics, fetchBackgroundJobs]);

  useEffect(() => {
    let isMounted = true;
    const unsubscribe = subscribeAuthState((user) => {
      if (isMounted && user) {
        setIsAuthReady(true);
        void apiGetJson<{ connected: boolean; email: string | null }>('/api/integrations/google/status')
          .then((status) => {
            if (isMounted) setLinkedGoogleEmail(status.connected ? status.email : null);
          })
          .catch(() => {
            if (isMounted) setLinkedGoogleEmail(null);
          });
      }
    });

    void loadWorkspaceBootstrap();

    return () => {
      isMounted = false;
      unsubscribe();
    };
  }, [loadWorkspaceBootstrap]);

  const handleConnectGoogleAccount = async () => {
    setIsLinkingGoogle(true);
    setErrorMessage(null);
    try {
      // First link the Google identity to Firebase so the workspace survives
      // future visits/devices. Then request Drive/Gmail OAuth consent for this UID.
      const identity = await linkCurrentWorkspaceToGoogle();
      setLinkedGoogleEmail(identity.email);
      const oauth = await apiGetJson<{ authorizationUrl: string }>('/api/integrations/google/connect');
      window.location.assign(oauth.authorizationUrl);
    } catch (err: any) {
      const code = typeof err?.code === 'string' ? err.code : '';
      if (code === 'auth/credential-already-in-use') {
        const switchWorkspace = window.confirm(
          'Akun Google ini sudah memiliki ruang kerja SISKOR. Masuk ke ruang kerja tersebut pada perangkat ini? Ruang kerja anonim yang sedang terbuka di perangkat ini tidak akan digabungkan.'
        );
        if (switchWorkspace) {
          try {
            await signInToGoogleWorkspace();
            window.location.reload();
            return;
          } catch (signInError: any) {
            setErrorMessage(signInError?.message || 'Gagal masuk ke ruang kerja Google yang sudah ada.');
            return;
          }
        }
      }
      const message = code === 'auth/operation-not-allowed'
        ? 'Penyedia Google belum diaktifkan pada Firebase Authentication. Aktifkan Google di Firebase Console terlebih dahulu.'
        : code === 'auth/credential-already-in-use'
          ? 'Koneksi dibatalkan. Ruang kerja saat ini tetap digunakan.'
          : (err?.message || 'Gagal menghubungkan akun Google.');
      setErrorMessage(message);
    } finally {
      setIsLinkingGoogle(false);
    }
  };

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
      if (isStaticOrMissingApiError(err)) {
        setRosters((prev) => prev.filter((r) => r.className !== className));
        setAssessments((prev) => {
          const next = { ...prev };
          delete next[className];
          return next;
        });
        setActiveClass((prev) => (prev === className ? '' : prev));
      } else {
        setErrorMessage(err?.message || `Gagal menghapus kelas ${className}.`);
      }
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
      if (isStaticOrMissingApiError(err)) {
        if (resetMode === 'roster_template') {
          setRosterReports((prev) => prev.filter((r) => r.id !== reportId));
          setRosters([]);
          setAssessments({});
          setActiveClass('');
        } else if (resetMode === 'asas') {
          setAsasReports((prev) => prev.filter((r) => r.id !== reportId));
        } else {
          setAssignmentReports((prev) => prev.filter((r) => r.id !== reportId));
        }
      } else {
        setErrorMessage(err?.message || 'Gagal menghapus dokumen dan mereset nilai.');
      }
    }
  };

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
      try {
        const clientData = await parseRosterFilesClientSide(files);
        if (
          clientData.rosters.length === 0 &&
          clientData.reports.every((r) => r.status === 'error')
        ) {
          throw new Error(
            clientData.reports[0]?.summary || err?.message || 'Gagal membaca file data siswa.'
          );
        }

        const newRosters = clientData.rosters;
        const newTemplate = clientData.templateMeta;
        const newReports = clientData.reports;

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
      } catch (fallbackErr: any) {
        setErrorMessage(
          fallbackErr?.message || err?.message || 'Gagal membaca file daftar nama siswa.'
        );
      }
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

  const handleReplaceQueuedFile = (index: number, nextFile: File) => {
    setQueuedAssignmentFiles((prev) =>
      prev.map((item, i) => (i === index ? nextFile : item))
    );
  };

  const handleAddAssignmentLink = (url: string, label?: string) => {
    const trimmed = url.trim();
    if (!trimmed) return;
    const safeLabel = (label || 'Tautan_Tugas').trim().replace(/[^a-zA-Z0-9_-]+/g, '_');
    const content = `${label ? `${label.trim()} — ` : ''}${trimmed}\n`;
    const file = new File([content], `${safeLabel}.txt`, { type: 'text/plain' });
    setQueuedAssignmentFiles((prev) => [...prev, file]);
  };

  const handleStartGrading = useCallback(async () => {
    if (queuedAssignmentFiles.length === 0 || isEnqueuingJobs) return;
    setErrorMessage(null);
    setIsEnqueuingJobs(true);

    const filesToSend = [...queuedAssignmentFiles];
    const shouldReplace = replaceAssignmentMode;
    const nowLabel = formatNowWIBLabel();

    const runClientGradingNow = async () => {
      let extractedUnits: ExtractedAssignmentEntry[] = [];
      try {
        extractedUnits = await extractAssignmentUnitsClientSide(filesToSend);
      } catch {
        extractedUnits = filesToSend.map((f) => ({
          sourceFileName: f.name,
          textSnippet: `Dokumen tugas terunggah: ${f.name}`,
          urls: [],
        }));
      }

      if (extractedUnits.length === 0) {
        extractedUnits = filesToSend.map((f) => ({
          sourceFileName: f.name,
          textSnippet: `Dokumen tugas terunggah: ${f.name}`,
          urls: [],
        }));
      }

      const allUrls = extractedUnits.flatMap((u) => u.urls);
      const driveFolderCount = allUrls.filter((u) => u.kind === 'google_drive_folder').length;
      const driveFileCount = allUrls.filter((u) => u.kind === 'google_drive_file').length;
      const canvaCount = allUrls.filter((u) => u.kind === 'canva').length;
      const otherLinkCount = allUrls.filter((u) => u.kind === 'other').length;

      const targetAssessmentMap: Record<string, ClassAssessment> = { ...assessments };

      if (Object.keys(targetAssessmentMap).length === 0 && rosters.length > 0) {
        for (const r of rosters) {
          targetAssessmentMap[r.className] = {
            className: r.className,
            homeroomTeacher: r.homeroomTeacher ?? templateMeta?.homeroomTeacher,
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
            templateMeta: templateMeta ?? r.templateMeta,
            updatedAtWIB: nowLabel,
            sourceDocs: [],
          };
        }
      }

      if (Object.keys(targetAssessmentMap).length === 0) {
        const fallbackClass = selectedTargetClass || 'Kelas X-1';
        targetAssessmentMap[fallbackClass] = {
          className: fallbackClass,
          students: [
            {
              no: 1,
              name: 'Siswa 1 (Dokumen Tugas)',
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
              asasScore: null,
              raportAverage: null,
              infographicDescription: '',
              submissions: [],
              deadlineSummary: 'Belum ada pengumpulan.',
            },
          ],
          updatedAtWIB: nowLabel,
          sourceDocs: [],
        };
      }

      const classKeys = Object.keys(targetAssessmentMap);
      const selectedKeys =
        selectedTargetClass && targetAssessmentMap[selectedTargetClass]
          ? [selectedTargetClass]
          : classKeys;

      let gradedStudentsCount = 0;
      const seenUrls = new Set<string>();

      for (const clsKey of selectedKeys) {
        const clsAssess = targetAssessmentMap[clsKey];
        if (!clsAssess) continue;

        const updatedStudents = clsAssess.students.map((st, idx) => {
          const lowerName = st.name.toLowerCase();
          const matchingUnits = extractedUnits.filter(
            (u) =>
              u.textSnippet.toLowerCase().includes(lowerName) ||
              u.urls.some((l) => (l.label || '').toLowerCase().includes(lowerName))
          );

          const activeUnit =
            matchingUnits[0] ||
            (extractedUnits.length === 1 && idx === 0 ? extractedUnits[0] : undefined);

          if (!activeUnit) {
            return recomputeStudentGrades(st);
          }

          const hasDuplicateLink = activeUnit.urls.some((u) => {
            if (seenUrls.has(u.url)) return true;
            seenUrls.add(u.url);
            return false;
          });

          let score = 85;
          const noteParts: string[] = [];

          if (hasDuplicateLink) {
            score = 0;
            noteParts.push('Nilai 0: Tautan/karya duplikat terdeteksi.');
          } else {
            const linkBonus = Math.min(4, activeUnit.urls.length);
            const textBonus = Math.min(5, Math.floor(activeUnit.textSnippet.length / 120));
            score = Math.min(95, Math.max(82, 84 + linkBonus + textBonus));
            noteParts.push(
              `Dinilai lokal (${score}): ${activeUnit.sourceFileName}${
                activeUnit.urls.length > 0 ? ` (${activeUnit.urls.length} tautan/link)` : ''
              }.`
            );
          }

          const folderLinks = activeUnit.urls.filter((u) => u.kind === 'google_drive_folder');
          if (folderLinks.length > 0) {
            noteParts.push(
              `Folder Google Drive terdeteksi (${folderLinks.length}): ${folderLinks
                .map((f) => f.url)
                .join(', ')}.`
            );
          }

          const nextSub: SubmissionItem = {
            id: `${clsKey}_${st.no}_${Date.now()}_${idx}`,
            sourceFileName: activeUnit.sourceFileName,
            studentNameRaw: st.name,
            matchedStudentName: st.name,
            className: clsKey,
            infographicIndex: 1,
            submissionTimestampWIB: null,
            timestampDisplayWIB: 'Belum terverifikasi',
            timestampSource: 'missing',
            contentType: activeUnit.urls.length > 0 ? 'url' : 'text',
            accessibilityStatus: 'unverified',
            accessibilityNote: 'Belum diverifikasi oleh server.',
            originalityScore: null,
            themeRelevanceScore: null,
            eligibilityStatus: 'empty_not_verified',
            deadlineNote: 'Waktu pengumpulan belum diverifikasi.',
            aiFeedback: noteParts.join(' '),
            fileName: activeUnit.sourceFileName,
            submittedAtWIB: nowLabel,
            isLate: false,
            score,
            notes: noteParts.join(' '),
            sourceUrl: activeUnit.urls[0]?.url,
            visualPreviewDataUrl: activeUnit.imageDataUrl,
          };

          const nextSubmissions = shouldReplace
            ? [nextSub]
            : [...st.submissions.filter((s) => s.fileName !== nextSub.fileName), nextSub];

          gradedStudentsCount++;

          return recomputeStudentGrades({
            ...st,
            inf1Score: st.inf1Score === null ? score : st.inf1Score,
            infographicDescription: noteParts.join(' '),
            submissions: nextSubmissions,
            deadlineSummary: `Terbaca & dinilai (${nowLabel}).`,
          });
        });

        targetAssessmentMap[clsKey] = {
          ...clsAssess,
          students: updatedStudents,
          updatedAtWIB: nowLabel,
        };
      }

      setAssessments(targetAssessmentMap);
      setActiveClass((prev) => prev || selectedKeys[0] || classKeys[0] || '');

      const newReports: UploadedFileReport[] = filesToSend.map((f) => {
        const ext = f.name.split('.').pop()?.toUpperCase() || 'FILE';
        return {
          id: crypto.randomUUID(),
          fileName: f.name,
          fileSize: f.size,
          fileType: ext,
          role: 'assignment',
          status: 'success',
          summary: `Dibaca & dinilai langsung (${gradedStudentsCount} entri siswa terisi).`,
          details: [
            `Tautan terdeteksi: ${allUrls.length} (Folder Drive: ${driveFolderCount}, File Drive: ${driveFileCount}, Canva: ${canvaCount}, Link lain: ${otherLinkCount}).`,
          ],
          classesDetected: selectedKeys,
          studentsDetected: gradedStudentsCount,
          uploadedAtWIB: nowLabel,
        };
      });

      setAssignmentReports((prev) => [...prev, ...newReports]);
      setQueuedAssignmentFiles([]);
      if (shouldReplace) setReplaceAssignmentMode(false);
    };

    try {
      const formData = new FormData();
      for (const f of filesToSend) {
        formData.append('files', f);
      }
      formData.append('rostersJson', JSON.stringify(rosters));
      formData.append('templateMetaJson', JSON.stringify(templateMeta));
      formData.append('isSupplemental', 'false');
      formData.append('replaceExisting', shouldReplace ? 'true' : 'false');
      if (selectedTargetClass) {
        formData.append('targetClassName', selectedTargetClass);
      }
      if (selectedRubricId) {
        formData.append('rubricId', selectedRubricId);
      }

      const resp = await apiPostFormData<{
        jobs?: GradingJobSummary[];
        benchmark?: GlobalQueueBenchmark;
        fileReports?: UploadedFileReport[];
        geminiRotation?: GeminiRotationStats;
      }>('/api/jobs/assignments', formData);

      if (!resp || (!Array.isArray(resp.jobs) && !Array.isArray(resp.fileReports))) {
        await runClientGradingNow();
        return;
      }

      setQueuedAssignmentFiles([]);
      if (shouldReplace) {
        setReplaceAssignmentMode(false);
        await refreshWorkspaceSilently();
      } else if (resp.fileReports?.length) {
        setAssignmentReports((prev) => [...prev, ...resp.fileReports!]);
      }

      setBackgroundJobs(resp.jobs || []);
      setQueueBenchmark(resp.benchmark || null);
      if (resp.geminiRotation) {
        setApiHealth((prev) => ({
          ok: prev?.ok ?? true,
          hasGeminiKey: resp.geminiRotation!.totalKeys > 0,
          geminiKeyCount: resp.geminiRotation!.totalKeys,
          geminiRotation: resp.geminiRotation,
          serverTimeWIB: prev?.serverTimeWIB,
        }));
      }
    } catch {
      await runClientGradingNow();
    } finally {
      setIsEnqueuingJobs(false);
    }
  }, [
    assessments,
    isEnqueuingJobs,
    queuedAssignmentFiles,
    refreshWorkspaceSilently,
    replaceAssignmentMode,
    rosters,
    selectedRubricId,
    selectedTargetClass,
    templateMeta,
  ]);

  const handleAddAsasFiles = (files: File[]) => {
    setErrorMessage(null);
    setQueuedAsasFiles((prev) => [...prev, ...files]);
  };

  const handleRemoveQueuedAsasFile = (index: number) => {
    setQueuedAsasFiles((prev) => prev.filter((_, i) => i !== index));
  };

  const handleReplaceQueuedAsasFile = (index: number, nextFile: File) => {
    setQueuedAsasFiles((prev) =>
      prev.map((item, i) => (i === index ? nextFile : item))
    );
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
        try {
          const { scores, reports } = await parseAsasFilesClientSide(queuedAsasFiles);
          if (scores.length > 0) {
            setAssessments((prev) => {
              const next = { ...prev };
              for (const [clsKey, clsObj] of Object.entries(next)) {
                next[clsKey] = {
                  ...clsObj,
                  students: clsObj.students.map((st) => {
                    const match = scores.find(
                      (s) =>
                        s.name.toLowerCase() === st.name.toLowerCase() ||
                        st.name.toLowerCase().includes(s.name.toLowerCase()) ||
                        s.name.toLowerCase().includes(st.name.toLowerCase())
                    );
                    if (match) {
                      return recomputeStudentGrades({
                        ...st,
                        asasScore: match.score,
                      });
                    }
                    return st;
                  }),
                };
              }
              return next;
            });
            setAsasReports((prev) => [...prev, ...reports]);
            setQueuedAsasFiles([]);
          } else {
            setErrorMessage(err?.message || 'Gagal membaca file Nilai ASAS.');
          }
        } catch (fallbackErr: any) {
          setErrorMessage(
            fallbackErr?.message || err?.message || 'Kesalahan saat membaca Nilai ASAS.'
          );
        }
      }
    } finally {
      setIsProcessingAsas(false);
      setAsasProgress(null);
    }
  };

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
        formData.append('isSupplemental', 'true');
        formData.append('targetClassName', className);
        if (selectedRubricId) {
          formData.append('rubricId', selectedRubricId);
        }

        const resp = await apiPostFormData<{
          jobs: GradingJobSummary[];
          benchmark: GlobalQueueBenchmark;
          fileReports: UploadedFileReport[];
        }>('/api/jobs/assignments', formData);

        setBackgroundJobs(resp.jobs || []);
        setQueueBenchmark(resp.benchmark || null);
        if (resp.fileReports?.length) {
          setAssignmentReports((prev) => [...prev, ...resp.fileReports]);
        }
        setActiveClass(className);
      } catch (err: any) {
        setErrorMessage(err?.message || 'Gagal memasukkan tugas menyusul ke antrean.');
      } finally {
        setIsAddingSupplemental(false);
      }
    },
    [rosters, selectedRubricId, templateMeta]
  );

  const handleReplaceRosterReport = async (reportId: string, files: File[]) => {
    if (files.length === 0) return;
    setErrorMessage(null);
    setIsUploadingRoster(true);
    try {
      const formData = new FormData();
      for (const f of files) formData.append('files', f);
      const fresh = await apiPostFormData<{
        rosters: ClassRoster[];
        templateMeta: TemplateSchema | null;
        assessments: Record<string, ClassAssessment>;
        uploadReports: UploadedFileReport[];
        unmatchedSubmissions: SubmissionItem[];
      }>(`/api/rosters/replace/${encodeURIComponent(reportId)}`, formData);
      applyBootstrapSnapshot(fresh);
    } catch (err: any) {
      try {
        const clientData = await parseRosterFilesClientSide(files);
        if (clientData.rosters.length === 0) {
          throw new Error(err?.message || 'Gagal membaca file data siswa pengganti.');
        }
        setRosterReports((prev) => [
          ...prev.filter((r) => r.id !== reportId),
          ...clientData.reports,
        ]);
        setRosters(clientData.rosters);
        if (clientData.templateMeta) {
          setTemplateMeta(clientData.templateMeta);
        }
        setAssessments((prev) => {
          const next = { ...prev };
          for (const r of clientData.rosters) {
            next[r.className] = {
              className: r.className,
              homeroomTeacher: r.homeroomTeacher ?? clientData.templateMeta?.homeroomTeacher,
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
              templateMeta: clientData.templateMeta ?? r.templateMeta,
              updatedAtWIB: clientData.reports[0]?.uploadedAtWIB ?? '',
              sourceDocs: [],
            };
          }
          return next;
        });
        if (clientData.rosters.length > 0) {
          setActiveClass(clientData.rosters[0].className);
        }
      } catch (fallbackErr: any) {
        setErrorMessage(
          fallbackErr?.message || err?.message || 'Gagal mengganti file data siswa.'
        );
      }
    } finally {
      setIsUploadingRoster(false);
    }
  };

  const handleRunAiCommand = async (
    className: string,
    commandText: string
  ): Promise<{ message: string }> => {
    setErrorMessage(null);
    const targetAssessment = assessments[className];
    if (!targetAssessment) {
      throw new Error(`Data penilaian untuk kelas ${className} tidak ditemukan.`);
    }

    const data = await apiPostJson<{
      message: string;
      updatedAssessment: ClassAssessment;
      modifiedCount: number;
    }>('/api/ai-command', {
      commandText,
      classAssessment: targetAssessment,
    });

    if (data.updatedAssessment) {
      setAssessments((prev) => ({
        ...prev,
        [data.updatedAssessment.className]: data.updatedAssessment,
      }));
    }
    return { message: data.message || 'Perintah AI berhasil dijalankan.' };
  };

  const handleReplaceAssignmentReport = async (
    reportId: string,
    files: File[],
    targetClassName?: string
  ) => {
    if (files.length === 0) return;
    setErrorMessage(null);
    setIsEnqueuingJobs(true);
    try {
      const formData = new FormData();
      for (const f of files) formData.append('files', f);
      formData.append('isSupplemental', 'true');
      if (targetClassName) formData.append('targetClassName', targetClassName);
      if (selectedRubricId) formData.append('rubricId', selectedRubricId);

      const resp = await apiPostFormData<{
        jobs: GradingJobSummary[];
        benchmark: GlobalQueueBenchmark;
        workspace: {
          rosters: ClassRoster[];
          templateMeta: TemplateSchema | null;
          assessments: Record<string, ClassAssessment>;
          uploadReports: UploadedFileReport[];
          unmatchedSubmissions: SubmissionItem[];
        };
      }>(`/api/assignments/report/${encodeURIComponent(reportId)}/replace`, formData);

      if (resp.workspace) {
        applyBootstrapSnapshot(resp.workspace);
      }
      setBackgroundJobs(resp.jobs || []);
      setQueueBenchmark(resp.benchmark || null);
    } catch (err: any) {
      setErrorMessage(err?.message || 'Gagal mengganti dan menilai ulang dokumen tugas.');
    } finally {
      setIsEnqueuingJobs(false);
    }
  };

  const handleReplaceAsasReport = async (reportId: string, files: File[]) => {
    if (files.length === 0) return;
    setErrorMessage(null);
    setIsProcessingAsas(true);
    try {
      const formData = new FormData();
      for (const f of files) formData.append('files', f);
      const fresh = await apiPostFormData<{
        rosters: ClassRoster[];
        templateMeta: TemplateSchema | null;
        assessments: Record<string, ClassAssessment>;
        uploadReports: UploadedFileReport[];
        unmatchedSubmissions: SubmissionItem[];
      }>(`/api/asas/replace/${encodeURIComponent(reportId)}`, formData);
      applyBootstrapSnapshot(fresh);
    } catch (err: any) {
      setErrorMessage(err?.message || 'Gagal mengganti file Nilai ASAS.');
    } finally {
      setIsProcessingAsas(false);
    }
  };

  const handleReplaceSingleSubmission = async (
    className: string,
    studentNo: number,
    studentName: string,
    submissionId: string,
    payload: { file?: File; sourceUrl?: string; infographicIndex?: 1 | 2 | 3 }
  ) => {
    setErrorMessage(null);
    const studentKey = `${studentNo}_${studentName}`;
    const formData = new FormData();
    if (payload.file) formData.append('file', payload.file);
    if (payload.sourceUrl) formData.append('sourceUrl', payload.sourceUrl);
    if (payload.infographicIndex) {
      formData.append('infographicIndex', String(payload.infographicIndex));
    }
    if (selectedRubricId) formData.append('rubricId', selectedRubricId);

    const resp = await apiPostFormData<{
      mode: 'immediate' | 'queued';
      assessment?: ClassAssessment;
      jobs?: GradingJobSummary[];
      benchmark?: GlobalQueueBenchmark;
    }>(
      `/api/assessments/${encodeURIComponent(className)}/students/${encodeURIComponent(studentKey)}/submissions/${encodeURIComponent(submissionId)}/replace`,
      formData
    );

    if (resp.mode === 'immediate' && resp.assessment) {
      setAssessments((prev) => ({
        ...prev,
        [resp.assessment!.className]: resp.assessment!,
      }));
    } else if (resp.mode === 'queued') {
      if (resp.jobs) setBackgroundJobs(resp.jobs);
      if (resp.benchmark) setQueueBenchmark(resp.benchmark);
    }
  };

  const handleDeleteSingleSubmission = async (
    className: string,
    studentNo: number,
    studentName: string,
    submissionId: string
  ) => {
    setErrorMessage(null);
    const studentKey = `${studentNo}_${studentName}`;
    const resp = await apiDeleteWorkspaceJson<{ assessment: ClassAssessment }>(
      `/api/assessments/${encodeURIComponent(className)}/students/${encodeURIComponent(studentKey)}/submissions/${encodeURIComponent(submissionId)}`
    );
    if (resp.assessment) {
      setAssessments((prev) => ({
        ...prev,
        [resp.assessment.className]: resp.assessment,
      }));
    }
  };

  const handleCancelJob = async (jobId: string) => {
    try {
      const resp = await apiPostJson<{
        jobs: GradingJobSummary[];
        benchmark: GlobalQueueBenchmark;
      }>(`/api/jobs/${encodeURIComponent(jobId)}/cancel`, {});
      setBackgroundJobs(resp.jobs || []);
      setQueueBenchmark(resp.benchmark || null);
      void refreshWorkspaceSilently();
    } catch (err: any) {
      setErrorMessage(err?.message || 'Gagal membatalkan antrean.');
    }
  };

  const handleClearCompletedJobs = async () => {
    try {
      const resp = await apiDeleteWorkspaceJson<{
        jobs: GradingJobSummary[];
        benchmark: GlobalQueueBenchmark;
      }>('/api/jobs/completed');
      setBackgroundJobs(resp.jobs || []);
      setQueueBenchmark(resp.benchmark || null);
    } catch (err: any) {
      setErrorMessage(err?.message || 'Gagal membersihkan riwayat antrean.');
    }
  };

  const hasActiveServerJobs = backgroundJobs.some(
    (j) =>
      j.status === 'queued' ||
      j.status === 'running' ||
      j.status === 'waiting_quota_reset'
  );

  useEffect(() => {
    if (!isAuthReady || !hasActiveServerJobs) return;
    const pollTimer = window.setInterval(() => {
      if (navigator.onLine) {
        void fetchBackgroundJobs(true);
      }
    }, 1800);
    return () => window.clearInterval(pollTimer);
  }, [fetchBackgroundJobs, hasActiveServerJobs, isAuthReady]);

  useEffect(() => {
    const handleOnline = () => {
      setIsOnline(true);
      void fetchBackgroundJobs(true);
    };
    const handleOffline = () => setIsOnline(false);
    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, [fetchBackgroundJobs]);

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
        void loadWorkspaceBootstrap();
      } else {
        setErrorMessage(err?.message || 'Gagal menghitung ulang batas waktu WIB.');
      }
    }
  };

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
  const totalKeys = apiHealth?.geminiRotation?.totalKeys ?? apiHealth?.geminiKeyCount ?? 0;
  const availableKeys = apiHealth?.geminiRotation?.availableKeys ?? totalKeys;
  const coolingKeys = apiHealth?.geminiRotation?.coolingKeys ?? 0;
  const nextRecoverySec = apiHealth?.geminiRotation?.nextRecoverySec ?? null;

  if (isBootstrapping && !isAuthReady) {
    return (
      <div className="min-h-screen text-slate-900 dark:text-slate-100 flex flex-col justify-center items-center px-4">
        <div className="crystal-panel rounded-2xl p-7 max-w-md w-full text-center space-y-4">
          <div className="w-11 h-11 rounded-xl bg-teal-50/90 dark:bg-teal-950/60 border border-teal-200/80 dark:border-teal-700/60 text-teal-700 dark:text-teal-300 flex items-center justify-center mx-auto shadow-xs">
            <Loader2 className="w-5 h-5 animate-spin" />
          </div>
          <div className="space-y-1.5">
            <h2 className="text-base font-bold text-slate-900 dark:text-slate-100">
              Menghubungkan Ruang Kerja Pribadi...
            </h2>
            <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
              Mempersiapkan identitas sesi dan memuat ruang kerja yang terpisah untuk akun ini.
            </p>
          </div>
        </div>
      </div>
    );
  }

  if (bootstrapError && Object.keys(assessments).length === 0 && rosters.length === 0) {
    return (
      <div className="min-h-screen text-slate-900 dark:text-slate-100 flex flex-col justify-center items-center px-4">
        <div className="crystal-panel rounded-2xl p-7 max-w-md w-full text-center space-y-4 border-rose-200/80 dark:border-rose-800/70">
          <div className="w-11 h-11 rounded-xl bg-rose-50/90 dark:bg-rose-950/60 border border-rose-200/80 dark:border-rose-800/70 text-rose-700 dark:text-rose-300 flex items-center justify-center mx-auto">
            <AlertCircle className="w-5 h-5" />
          </div>
          <div className="space-y-1.5">
            <h2 className="text-base font-bold text-slate-900 dark:text-slate-100">
              Gagal Memuat Ruang Kerja
            </h2>
            <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
              {bootstrapError}
            </p>
          </div>
          <button
            type="button"
            onClick={() => void loadWorkspaceBootstrap()}
            className="w-full py-2.5 px-4 text-xs font-semibold text-white bg-teal-700 hover:bg-teal-800 dark:bg-teal-600 dark:hover:bg-teal-500 rounded-xl inline-flex items-center justify-center gap-2 cursor-pointer transition-colors shadow-xs"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            Coba Hubungkan Kembali
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen w-full text-slate-900 dark:text-slate-100 flex flex-col">
      <header className="crystal-header sticky top-0 z-30 w-full">
        <div className="w-full px-3 sm:px-5 lg:px-6 xl:px-8 h-13 sm:h-14 flex items-center justify-between gap-3 sm:gap-6">
          <a
            href="#input-dokumen"
            className="text-base font-extrabold tracking-tight text-slate-900 dark:text-white whitespace-nowrap shrink-0 inline-flex items-center gap-2"
          >
            <span className="w-7 h-7 rounded-xl bg-gradient-to-br from-teal-600 to-sky-600 text-white text-xs font-bold inline-flex items-center justify-center shadow-xs">
              SK
            </span>
            <span>Siskor SKI</span>
          </a>

          <nav className="hidden md:flex items-center gap-6 text-xs lg:text-sm font-medium text-slate-700 dark:text-slate-300">
            <a
              href="#input-dokumen"
              className="hover:text-teal-800 dark:hover:text-teal-300 transition-colors whitespace-nowrap shrink-0"
            >
              Input Dokumen
            </a>
            <a
              href="#ketentuan"
              className="hover:text-teal-800 dark:hover:text-teal-300 transition-colors whitespace-nowrap shrink-0"
            >
              Ketentuan WIB
            </a>
            <a
              href="#hasil-penilaian"
              className="hover:text-teal-800 dark:hover:text-teal-300 transition-colors whitespace-nowrap shrink-0"
            >
              Hasil Penilaian
            </a>
            <button
              type="button"
              onClick={() => setIsRubricModalOpen(true)}
              className="text-teal-800 dark:text-teal-300 hover:text-teal-950 dark:hover:text-teal-200 font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              Kelola Rubrik
            </button>
            <button
              type="button"
              onClick={() => setIsQuestionBankOpen(true)}
              className="text-teal-800 dark:text-teal-300 hover:text-teal-950 dark:hover:text-teal-200 font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              Bank Soal
            </button>
          </nav>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => void handleConnectGoogleAccount()}
              disabled={isLinkingGoogle || Boolean(linkedGoogleEmail)}
              title={linkedGoogleEmail ? `Akun terhubung: ${linkedGoogleEmail}` : 'Hubungkan akun Google pribadi untuk mengamankan dan mempertahankan ruang kerja'}
              className="px-2.5 sm:px-3 py-1.5 min-h-[36px] text-xs font-semibold text-teal-900 dark:text-teal-100 bg-teal-50 dark:bg-teal-950/50 border border-teal-200 dark:border-teal-800 disabled:opacity-80 rounded-xl inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
            >
              {isLinkingGoogle ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <UserRound className="w-3.5 h-3.5" />}
              <span className="hidden sm:inline">{linkedGoogleEmail ? linkedGoogleEmail : 'Hubungkan Google'}</span>
              <span className="sm:hidden">{linkedGoogleEmail ? 'Terhubung' : 'Google'}</span>
            </button>

            <button
              type="button"
              disabled={assessmentCount === 0 || isExportingZip}
              onClick={() => void handleExportAllZip()}
              className="px-3 sm:px-3.5 py-1.5 min-h-[36px] text-xs font-semibold text-white bg-slate-900 hover:bg-slate-800 dark:bg-teal-600 dark:hover:bg-teal-500 disabled:bg-slate-300/80 dark:disabled:bg-slate-700/70 disabled:text-slate-500 dark:disabled:text-slate-400 disabled:cursor-not-allowed rounded-xl transition-all inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer shadow-xs"
            >
              {isExportingZip ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Download className="w-3.5 h-3.5" />
              )}
              <span className="sm:hidden whitespace-nowrap">Unduh ({assessmentCount || 0})</span>
              <span className="hidden sm:inline whitespace-nowrap">
                Unduh Semua Kelas ({assessmentCount || 0}) .zip
              </span>
            </button>

            <button
              type="button"
              onClick={toggleTheme}
              aria-label={theme === 'dark' ? 'Beralih ke Mode Terang' : 'Beralih ke Mode Gelap'}
              title={theme === 'dark' ? 'Beralih ke Light Mode' : 'Beralih ke Dark Mode'}
              className="crystal-card px-2.5 sm:px-3 py-1.5 min-h-[36px] rounded-xl text-xs font-semibold text-slate-800 dark:text-slate-100 hover:text-teal-800 dark:hover:text-teal-300 inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer transition-colors"
            >
              {theme === 'dark' ? (
                <>
                  <Sun className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                  <span className="hidden sm:inline">Light</span>
                </>
              ) : (
                <>
                  <Moon className="w-3.5 h-3.5 text-slate-700 shrink-0" />
                  <span className="hidden sm:inline">Dark</span>
                </>
              )}
            </button>
          </div>
        </div>
      </header>

      <main className="flex-1 w-full px-3 sm:px-5 lg:px-6 xl:px-8 py-4 sm:py-5 space-y-4">
        <section className="crystal-panel rounded-2xl p-4 sm:p-5 space-y-3.5">
          <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
            <div className="space-y-1 min-w-0">
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs font-medium text-slate-600 dark:text-slate-300">
                <span className="inline-flex items-center gap-1.5 text-teal-800 dark:text-teal-300 font-semibold">
                  <ShieldCheck className="w-3.5 h-3.5 text-teal-700 dark:text-teal-400" />
                  Ruang Kerja Pribadi Terisolasi
                </span>
                <span className="text-slate-400 dark:text-slate-500" aria-hidden="true">
                  ·
                </span>
                <span className="tabular-nums">
                  {apiHealth?.serverTimeWIB
                    ? `Server ${apiHealth.serverTimeWIB}`
                    : 'Zona Waktu Asia/Jakarta (WIB)'}
                </span>
              </div>
              <h1 className="text-lg sm:text-xl lg:text-[22px] font-extrabold tracking-tight text-slate-900 dark:text-white text-balance">
                Penilaian Tugas Infografis, Gambar, ASAS &amp; Dokumen Kelas SKI
              </h1>
              <p className="text-xs sm:text-[13px] text-slate-600 dark:text-slate-300 max-w-4xl leading-relaxed">
                Unggah data siswa, tugas gambar (JPG, PNG, WEBP), dokumen Word/Excel/PDF dengan tautan Google Drive &amp; Canva, serta Nilai ASAS dalam satu alur kerja otomatis.
              </p>
            </div>

            <div className="flex flex-col sm:flex-row lg:flex-col items-stretch sm:items-center lg:items-end gap-2 shrink-0">
              <button
                type="button"
                onClick={() => {
                  setShowRotationDetails((prev) => !prev);
                  void fetchApiHealth();
                }}
                aria-expanded={showRotationDetails}
                className={`crystal-card rounded-2xl px-3.5 py-2 text-left transition-all cursor-pointer flex items-center gap-2.5 ${
                  totalKeys === 0
                    ? 'border-rose-300/80 dark:border-rose-700/70 bg-rose-50/75 dark:bg-rose-950/45'
                    : coolingKeys > 0
                      ? 'border-amber-300/80 dark:border-amber-700/70 bg-amber-50/65 dark:bg-amber-950/45'
                      : 'border-emerald-200/90 dark:border-teal-700/50 hover:border-teal-400 dark:hover:border-teal-500'
                }`}
              >
                <div
                  className={`w-8 h-8 rounded-xl flex items-center justify-center shrink-0 ${
                    totalKeys === 0
                      ? 'bg-rose-100 dark:bg-rose-900/60 text-rose-700 dark:text-rose-300'
                      : coolingKeys > 0
                        ? 'bg-amber-100 dark:bg-amber-900/60 text-amber-800 dark:text-amber-300'
                        : 'bg-teal-50 dark:bg-teal-950/70 text-teal-700 dark:text-teal-300 border border-teal-200/70 dark:border-teal-700/60'
                  }`}
                >
                  {loadingHealth ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : (
                    <KeyRound className="w-4 h-4" />
                  )}
                </div>
                <div className="min-w-0">
                  <div className="text-xs font-bold text-slate-900 dark:text-slate-100 whitespace-nowrap tabular-nums">
                    {apiHealth === null
                      ? 'Memeriksa Pool API Key...'
                      : totalKeys === 0
                        ? 'GEMINI_API_KEY Belum Aktif'
                        : coolingKeys > 0
                          ? `Rotasi ${availableKeys}/${totalKeys} Key Siap`
                          : `Rotasi ${totalKeys} API Key Aktif`}
                  </div>
                  <div className="text-[11px] text-slate-600 dark:text-slate-300 whitespace-nowrap tabular-nums">
                    {totalKeys > 1
                      ? coolingKeys > 0
                        ? `${coolingKeys} jeda cooldown · Failover aktif`
                        : 'Round-robin & failover otomatis siap'
                      : totalKeys === 1
                        ? '1 API Key aktif (tambahkan koma untuk rotasi)'
                        : 'Periksa pengaturan GEMINI_API_KEY server'}
                  </div>
                </div>
              </button>

              <button
                type="button"
                onClick={() => setIsRubricModalOpen(true)}
                className="md:hidden px-3.5 py-2 text-xs font-semibold text-teal-800 dark:text-teal-300 crystal-card rounded-xl whitespace-nowrap cursor-pointer inline-flex items-center justify-center gap-1.5"
              >
                <Sparkles className="w-3.5 h-3.5" />
                <span>Kelola Rubrik Kustom</span>
              </button>
              <button
                type="button"
                onClick={() => setIsQuestionBankOpen(true)}
                className="md:hidden px-3.5 py-2 text-xs font-semibold text-teal-800 dark:text-teal-300 crystal-card rounded-xl whitespace-nowrap cursor-pointer inline-flex items-center justify-center gap-1.5"
              >
                <BookOpen className="w-3.5 h-3.5" />
                <span>Bank Soal</span>
              </button>
            </div>
          </div>

          {showRotationDetails && (
            <div className="crystal-card rounded-2xl p-3.5 text-xs flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="space-y-1">
                <div className="font-semibold text-slate-900 dark:text-slate-100">
                  Status Rotasi Multi-API-Key Gemini (Server-Side Pool)
                </div>
                <p className="text-slate-600 dark:text-slate-300 leading-relaxed">
                  Server membaca daftar key yang dipisahkan koma dari variabel{' '}
                  <code className="font-mono text-[11px] bg-slate-100/90 dark:bg-slate-800 px-1.5 py-0.5 rounded text-slate-900 dark:text-slate-100">
                    GEMINI_API_KEY
                  </code>{' '}
                  secara bergilir (round-robin). Bila satu key terkena batas kuota (429), sistem langsung beralih ke key berikutnya tanpa memutus proses penilaian.
                </p>
                <div className="flex flex-wrap items-center gap-x-4 gap-y-1 pt-0.5 text-[11px] text-slate-700 dark:text-slate-300 font-medium tabular-nums">
                  <span>
                    Total Terkonfigurasi:{' '}
                    <strong className="text-slate-900 dark:text-white">{totalKeys} Key</strong>
                  </span>
                  <span aria-hidden="true" className="text-slate-400 dark:text-slate-500">
                    ·
                  </span>
                  <span>
                    Siap Pakai:{' '}
                    <strong className="text-emerald-700 dark:text-emerald-400">
                      {availableKeys} Key
                    </strong>
                  </span>
                  <span aria-hidden="true" className="text-slate-400 dark:text-slate-500">
                    ·
                  </span>
                  <span>
                    Cooldown:{' '}
                    <strong
                      className={
                        coolingKeys > 0
                          ? 'text-amber-700 dark:text-amber-400'
                          : 'text-slate-700 dark:text-slate-300'
                      }
                    >
                      {coolingKeys} Key{nextRecoverySec ? ` (~${nextRecoverySec} dtk)` : ''}
                    </strong>
                  </span>
                </div>
              </div>
              <button
                type="button"
                onClick={() => void fetchApiHealth()}
                disabled={loadingHealth}
                className="px-3 py-2 min-h-[36px] text-xs font-semibold text-teal-800 dark:text-teal-200 bg-teal-50/80 dark:bg-teal-950/60 hover:bg-teal-100 dark:hover:bg-teal-900/60 border border-teal-200 dark:border-teal-700/60 rounded-xl inline-flex items-center justify-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${loadingHealth ? 'animate-spin' : ''}`} />
                <span>Segarkan Status</span>
              </button>
            </div>
          )}
        </section>

        {!isOnline && (
          <div className="crystal-panel rounded-2xl p-4 flex items-start gap-3 text-amber-950 dark:text-amber-100 border-amber-300/80 dark:border-amber-700/70 bg-amber-50/75 dark:bg-amber-950/45">
            <Clock className="w-5 h-5 text-amber-700 dark:text-amber-400 shrink-0 mt-0.5" />
            <div className="text-xs sm:text-sm space-y-1">
              <div className="font-semibold">Koneksi Internet Terputus</div>
              <p className="text-amber-900 dark:text-amber-200 leading-relaxed">
                Antrean di server tetap berjalan di latar belakang. Tampilan nilai akan otomatis tersinkron kembali begitu koneksi internet tersambung.
              </p>
            </div>
          </div>
        )}

        <BackgroundQueuePanel
          jobs={backgroundJobs}
          benchmark={queueBenchmark}
          geminiRotation={apiHealth?.geminiRotation}
          onCancelJob={handleCancelJob}
          onClearCompleted={handleClearCompletedJobs}
          onSelectClass={setActiveClass}
        />

        <KetentuanPanel />

        <RubricSelectorPanel
          rubrics={rubrics}
          loading={loadingRubrics}
          error={rubricLoadError}
          selectedRubricId={selectedRubricId}
          onSelectRubric={setSelectedRubricId}
          onOpenManager={() => setIsRubricModalOpen(true)}
          onRefresh={() => void fetchAvailableRubrics()}
          disabled={isEnqueuingJobs}
        />

        <ThreeColumnUploadSection
          rosters={rosters}
          templateMeta={templateMeta}
          rosterReports={rosterReports}
          isUploadingRoster={isUploadingRoster}
          onUploadRosterFiles={handleUploadRosterFiles}
          onReplaceRosterReport={handleReplaceRosterReport}
          queuedAssignmentFiles={queuedAssignmentFiles}
          onAddAssignmentFiles={handleAddAssignmentFiles}
          onAddAssignmentLink={handleAddAssignmentLink}
          onRemoveQueuedAssignmentFile={handleRemoveQueuedFile}
          onReplaceQueuedAssignmentFile={handleReplaceQueuedFile}
          selectedTargetClass={selectedTargetClass}
          onSelectTargetClass={setSelectedTargetClass}
          assignmentReports={assignmentReports}
          onReplaceAssignmentReport={handleReplaceAssignmentReport}
          isGrading={isEnqueuingJobs}
          gradingProgress={null}
          onStartGrading={async () => {
            await handleStartGrading();
            void fetchApiHealth();
          }}
          queuedAsasFiles={queuedAsasFiles}
          onAddAsasFiles={handleAddAsasFiles}
          onRemoveQueuedAsasFile={handleRemoveQueuedAsasFile}
          onReplaceQueuedAsasFile={handleReplaceQueuedAsasFile}
          asasReports={asasReports}
          onReplaceAsasReport={handleReplaceAsasReport}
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
          onReplaceSingleSubmission={handleReplaceSingleSubmission}
          onDeleteSingleSubmission={handleDeleteSingleSubmission}
          unmatchedSubmissions={unmatchedSubmissions}
          onAssignUnmatched={handleAssignUnmatched}
          onDeleteClass={handleDeleteClass}
          onRunAiCommand={handleRunAiCommand}
        />

        <RubricManagerModal
          isOpen={isRubricModalOpen}
          onClose={() => setIsRubricModalOpen(false)}
          onRubricsChanged={() => {
            void fetchAvailableRubrics();
          }}
        />
        <QuestionBankModal
          isOpen={isQuestionBankOpen}
          onClose={() => setIsQuestionBankOpen(false)}
          classNames={rosters.map((r) => r.className)}
        />
      </main>
    </div>
  );
}
