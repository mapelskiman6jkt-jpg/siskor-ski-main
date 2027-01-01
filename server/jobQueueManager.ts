import crypto from 'node:crypto';
import type { RubricDefinition } from '../shared/rubricTypes.ts';
import type {
  ClassAssessment,
  ClassRoster,
  GlobalQueueBenchmark,
  GradingJobStatus,
  GradingJobSummary,
  SubmissionItem,
  TemplateSchema,
  TimestampCandidate,
  UploadedFileReport,
} from '../shared/types.ts';
import {
  extractAllTimestampDetailsFromText,
  formatNowWIB,
  formatTimestampWIB,
  INF23_DEADLINE_MS,
  parseTimestampDetailed,
  type ResolvedTimestampEvidence,
  resolveSubmissionTimestampEvidence,
} from './deadlineEngine.ts';
import {
  AllKeysExhaustedError,
  getGeminiRotationStats,
  getReadyGeminiKeyCount,
  hasAnyReadyGeminiKey,
  isRateLimitOrQuotaError,
  probeAndRecoverGeminiKeys,
} from './geminiKeyManager.ts';
import {
  gradeInfographicSubmission,
  inspectUrlWithUrlContext,
  resolveAmbiguousDocxMappings,
} from './geminiGrader.ts';
import { processSubmissionWithOptionalCustomRubric } from './customRubricAssignmentRouter.ts';
import { auditAssessmentDesignSimilarity } from './designSimilarityEngine.ts';
import {
  createLinkFetchCache,
  fetchExternalLinkCached,
  getCanonicalLinkKey,
  type LinkFetchCache,
} from './linkFetcher.ts';
import {
  canonicalClassKey,
  type ExtractedAssignmentUnit,
  extractClassFromText,
  inferInfographicNumber,
  matchStudentInRoster,
  unpackAssignmentFiles,
} from './parsers.ts';
import { preprocessFilesForPptx } from './pptxParser.ts';
import { loadSingleRubric, validateRubricInput } from './rubricStore.ts';
import {
  BadRequestError,
  deleteGradingJobDoc,
  loadAllAssessments,
  loadAllRosters,
  loadGradingJobsForWorkspace,
  loadSingleClassAssessment,
  saveAssessments,
  saveGradingJobSnapshot,
  saveSingleStudentSubmissionRealtime,
  saveUploadReports,
  withClassWriteLock,
} from './workspaceStore.ts';

const QUOTA_CHECK_INTERVAL_MS = 60_000;
const MAX_CONCURRENT_JOBS_PER_UID = 3;

interface QueueUnitTask {
  unit: ExtractedAssignmentUnit;
  sourceReportId: string;
  replaceSubmissionId?: string;
  forcedInfographicIndex?: 1 | 2 | 3;
  forcedStudentName?: string;
}

interface InternalGradingJob {
  jobId: string;
  uid: string;
  className: string;
  isSupplemental: boolean;
  replaceExisting: boolean;
  rubricId?: string;
  rubricTitle?: string;
  fileNames: string[];
  reportIds: string[];
  reportStats: Map<
    string,
    {
      fileName: string;
      fileSize: number;
      fileType: string;
      role: 'assignment' | 'supplemental';
      uploadedAtWIB: string;
      detectedCount: number;
      verifiedCount: number;
      needReviewCount: number;
      zeroCount: number;
    }
  >;
  status: GradingJobStatus;
  statusMessage: string;
  totalItems: number;
  completedItems: number;
  successCount: number;
  needReviewCount: number;
  zeroCount: number;
  startedAtMs: number | null;
  pausedAtMs: number | null;
  totalPausedMs: number;
  completedAtMs: number | null;
  pauseIntervals: Array<{ start: number; end: number | null }>;
  nextAutoResumeAtMs: number | null;
  createdAtMs: number;
  createdAtWIB: string;
  startedAtWIB?: string;
  completedAtWIB?: string;
  lastUpdatedEpochMs: number;
  remainingUnits: QueueUnitTask[];
  activeWorkers: number;
  rosters: ClassRoster[];
  templateMeta: TemplateSchema | null;
  linkCache: LinkFetchCache;
  studentsByCanonicalUrl: Map<string, Set<string>>;
  cancelled: boolean;
}

interface WorkspaceQueueState {
  uid: string;
  jobs: InternalGradingJob[];
  quotaMonitorTimer: ReturnType<typeof setInterval> | null;
  pumpScheduled: boolean;
  isPumping: boolean;
  hydratedFromDb: boolean;
}

const workspaceQueues = new Map<string, WorkspaceQueueState>();

function getOrCreateWorkspaceQueue(uid: string): WorkspaceQueueState {
  let state = workspaceQueues.get(uid);
  if (!state) {
    state = {
      uid,
      jobs: [],
      quotaMonitorTimer: null,
      pumpScheduled: false,
      isPumping: false,
      hydratedFromDb: false,
    };
    workspaceQueues.set(uid, state);
  }
  return state;
}

function toDataUrl(buf: Buffer, mime: string): string | undefined {
  const cleanMime = mime.split(';')[0].trim().toLowerCase();
  const normalizedMime = cleanMime === 'image/jpg' ? 'image/jpeg' : cleanMime;
  if (!normalizedMime.startsWith('image/')) return undefined;
  if (buf.length > 200 * 1024) return undefined;
  return `data:${normalizedMime};base64,${buf.toString('base64')}`;
}

function isDocxEmbeddedSource(sourceFileName: string): boolean {
  return /\[[^\]]+\.(?:png|jpe?g|jfif|webp|gif|bmp)\]$/i.test(sourceFileName);
}

function isGenericImageFileName(hint: string): boolean {
  const cleaned = hint.trim().toLowerCase();
  return (
    !cleaned ||
    /^(?:img|image|foto|photo|screenshot|cuplikan|scan|wa\d*|pxl|dsc|dcim|untitled|desain tanpa judul|salinan|copy|infografis|infographic|poster|tugas|file)[\s_\-\d]*$/i.test(
      cleaned
    ) ||
    /^\d+$/.test(cleaned)
  );
}

function isConfirmedRestrictedOrDeleted(
  fetched: Awaited<ReturnType<typeof fetchExternalLinkCached>>
): boolean {
  const rawAccess = String(fetched.accessStatus ?? '').toLowerCase();
  const noteLower = String(fetched.note ?? '').toLowerCase();

  if (
    noteLower.includes('429') ||
    noteLower.includes('rate limit') ||
    noteLower.includes('timeout') ||
    noteLower.includes('jaringan') ||
    noteLower.includes('network') ||
    noteLower.includes('quota')
  ) {
    return false;
  }

  return (
    rawAccess === 'restricted' ||
    rawAccess === 'broken_deleted' ||
    fetched.status === 'restricted'
  );
}

function collectUnitCandidates(
  unit: ExtractedAssignmentUnit,
  fetched?: Awaited<ReturnType<typeof fetchExternalLinkCached>>
): TimestampCandidate[] {
  const candidates: TimestampCandidate[] = [...(unit.timestampCandidates ?? [])];
  if (candidates.length === 0 && unit.timestampWIB) {
    const parsed = parseTimestampDetailed(unit.timestampWIB);
    candidates.push({
      source: unit.timestampSource === 'file_metadata' ? 'file_metadata' : 'document_text',
      classification:
        unit.timestampSource === 'file_metadata'
          ? 'DOCUMENT_MODIFIED_TIME'
          : parsed.hasTime
          ? 'VERIFIED_SUBMISSION_TIME'
          : 'UNKNOWN_OR_AMBIGUOUS_TIME',
      rawValue: parsed.originalRaw ?? unit.timestampWIB,
      normalizedWib: parsed.hasTime ? parsed.normalizedWib : null,
      timezone: parsed.originalTimezone,
      hasTime: parsed.hasTime,
    });
  }
  if (fetched?.createdTimeWIB) {
    const raw = fetched.createdTimeRaw ?? fetched.createdTimeWIB;
    const parsed = parseTimestampDetailed(raw);
    candidates.push({
      source: 'gdrive_api_createdTime',
      classification: 'DOCUMENT_CREATED_TIME',
      rawValue: raw,
      normalizedWib: parsed.hasTime ? parsed.normalizedWib : fetched.createdTimeWIB,
      timezone: parsed.originalTimezone ?? 'UTC',
      hasTime: true,
    });
  }
  if (fetched?.lastModifiedWIB) {
    const raw = fetched.lastModifiedRaw ?? fetched.lastModifiedWIB;
    const parsed = parseTimestampDetailed(raw);
    candidates.push({
      source: fetched.gdriveFileId ? 'gdrive_api_modifiedTime' : 'http_last_modified',
      classification: 'DOCUMENT_MODIFIED_TIME',
      rawValue: raw,
      normalizedWib: parsed.hasTime ? parsed.normalizedWib : fetched.lastModifiedWIB,
      timezone: parsed.originalTimezone ?? 'UTC',
      hasTime: true,
    });
  }
  return candidates;
}

function timestampFieldsFromResolved(resolved: ResolvedTimestampEvidence) {
  return {
    submissionTimestampWIB: resolved.submissionTimestampWIB,
    timestampDisplayWIB: resolved.timestampDisplayWIB,
    timestampSource: resolved.timestampSource,
    timestampClassification: resolved.timestampClassification,
    timestampConfidence: resolved.timestampConfidence,
    timestampOriginalRaw: resolved.timestampOriginalRaw,
    timestampOriginalTimezone: resolved.timestampOriginalTimezone,
    timestampEvidence: resolved.timestampEvidence,
    timestampStatusReason: resolved.timestampStatusReason,
    timestampCandidates: resolved.timestampCandidates,
  };
}

function computeLiveJobDurations(job: InternalGradingJob, now = Date.now()): {
  grossDurationMs: number;
  netDurationMs: number;
} {
  if (!job.startedAtMs) {
    return { grossDurationMs: 0, netDurationMs: 0 };
  }
  const end = job.completedAtMs ?? now;
  const activePauseMs =
    job.pausedAtMs !== null ? Math.max(0, end - job.pausedAtMs) : 0;
  const grossDurationMs = Math.max(0, end - job.startedAtMs);
  const netDurationMs = Math.max(
    0,
    grossDurationMs - job.totalPausedMs - activePauseMs
  );
  return { grossDurationMs, netDurationMs };
}

function serializeJobSummary(job: InternalGradingJob, now = Date.now()): GradingJobSummary {
  const { grossDurationMs, netDurationMs } = computeLiveJobDurations(job, now);
  return {
    jobId: job.jobId,
    className: job.className,
    isSupplemental: job.isSupplemental,
    replaceExisting: job.replaceExisting,
    ...(job.rubricId ? { rubricId: job.rubricId } : {}),
    ...(job.rubricTitle ? { rubricTitle: job.rubricTitle } : {}),
    fileNames: [...job.fileNames],
    status: job.status,
    statusMessage: job.statusMessage,
    totalItems: job.totalItems,
    completedItems: job.completedItems,
    successCount: job.successCount,
    needReviewCount: job.needReviewCount,
    zeroCount: job.zeroCount,
    startedAtMs: job.startedAtMs,
    pausedAtMs: job.pausedAtMs,
    totalPausedMs:
      job.totalPausedMs +
      (job.pausedAtMs !== null ? Math.max(0, (job.completedAtMs ?? now) - job.pausedAtMs) : 0),
    completedAtMs: job.completedAtMs,
    netDurationMs,
    grossDurationMs,
    nextAutoResumeAtMs: job.nextAutoResumeAtMs,
    createdAtMs: job.createdAtMs,
    createdAtWIB: job.createdAtWIB,
    ...(job.startedAtWIB ? { startedAtWIB: job.startedAtWIB } : {}),
    ...(job.completedAtWIB ? { completedAtWIB: job.completedAtWIB } : {}),
    lastUpdatedEpochMs: job.lastUpdatedEpochMs,
  };
}

function mergeIntervals(
  intervals: Array<{ start: number; end: number }>
): Array<{ start: number; end: number }> {
  if (intervals.length === 0) return [];
  const sorted = [...intervals].sort((a, b) => a.start - b.start);
  const merged: Array<{ start: number; end: number }> = [sorted[0]];
  for (let i = 1; i < sorted.length; i++) {
    const prev = merged[merged.length - 1];
    const curr = sorted[i];
    if (curr.start <= prev.end) {
      prev.end = Math.max(prev.end, curr.end);
    } else {
      merged.push({ ...curr });
    }
  }
  return merged;
}

export function computeGlobalBenchmark(
  summaries: GradingJobSummary[],
  pauseIntervalsSource?: InternalGradingJob[],
  now = Date.now()
): GlobalQueueBenchmark {
  if (summaries.length === 0) {
    return {
      totalJobs: 0,
      queuedJobs: 0,
      runningJobs: 0,
      pausedJobs: 0,
      completedJobs: 0,
      totalItems: 0,
      completedItems: 0,
      overallStatus: 'idle',
      startedAtMs: null,
      completedAtMs: null,
      totalPausedMs: 0,
      netDurationMs: 0,
      grossDurationMs: 0,
      nextAutoResumeAtMs: null,
    };
  }

  let queuedJobs = 0;
  let runningJobs = 0;
  let pausedJobs = 0;
  let completedJobs = 0;
  let totalItems = 0;
  let completedItems = 0;
  let minStartedAtMs: number | null = null;
  let maxCompletedAtMs: number | null = null;
  let earliestAutoResumeAtMs: number | null = null;

  for (const j of summaries) {
    if (j.status === 'queued') queuedJobs += 1;
    else if (j.status === 'running') runningJobs += 1;
    else if (j.status === 'waiting_quota_reset') pausedJobs += 1;
    else if (j.status === 'completed' || j.status === 'cancelled') completedJobs += 1;

    totalItems += j.totalItems;
    completedItems += j.completedItems;

    if (j.startedAtMs !== null) {
      minStartedAtMs =
        minStartedAtMs === null ? j.startedAtMs : Math.min(minStartedAtMs, j.startedAtMs);
    }
    if (j.completedAtMs !== null) {
      maxCompletedAtMs =
        maxCompletedAtMs === null
          ? j.completedAtMs
          : Math.max(maxCompletedAtMs, j.completedAtMs);
    }
    if (j.status === 'waiting_quota_reset' && j.nextAutoResumeAtMs !== null) {
      earliestAutoResumeAtMs =
        earliestAutoResumeAtMs === null
          ? j.nextAutoResumeAtMs
          : Math.min(earliestAutoResumeAtMs, j.nextAutoResumeAtMs);
    }
  }

  const hasActive = runningJobs > 0 || queuedJobs > 0;
  const hasPaused = pausedJobs > 0;
  const overallStatus: GlobalQueueBenchmark['overallStatus'] = hasActive
    ? hasPaused && runningJobs === 0 && queuedJobs === 0
      ? 'waiting_quota_reset'
      : 'running'
    : hasPaused
    ? 'waiting_quota_reset'
    : 'completed';

  const endAnchor =
    overallStatus === 'completed' && maxCompletedAtMs !== null ? maxCompletedAtMs : now;

  let totalPausedMs = 0;
  if (pauseIntervalsSource && pauseIntervalsSource.length > 0) {
    const rawIntervals: Array<{ start: number; end: number }> = [];
    for (const job of pauseIntervalsSource) {
      for (const iv of job.pauseIntervals) {
        const end = iv.end ?? endAnchor;
        if (end > iv.start) {
          rawIntervals.push({ start: iv.start, end });
        }
      }
    }
    for (const m of mergeIntervals(rawIntervals)) {
      totalPausedMs += Math.max(0, m.end - m.start);
    }
  } else {
    totalPausedMs = summaries.reduce((maxP, s) => Math.max(maxP, s.totalPausedMs), 0);
  }

  const grossDurationMs =
    minStartedAtMs !== null ? Math.max(0, endAnchor - minStartedAtMs) : 0;
  const netDurationMs = Math.max(0, grossDurationMs - totalPausedMs);

  return {
    totalJobs: summaries.length,
    queuedJobs,
    runningJobs,
    pausedJobs,
    completedJobs,
    totalItems,
    completedItems,
    overallStatus,
    startedAtMs: minStartedAtMs,
    completedAtMs: overallStatus === 'completed' ? maxCompletedAtMs : null,
    totalPausedMs,
    netDurationMs,
    grossDurationMs,
    nextAutoResumeAtMs: earliestAutoResumeAtMs,
  };
}

function openPauseInterval(job: InternalGradingJob, now: number): void {
  if (job.pausedAtMs !== null) return;
  job.pausedAtMs = now;
  job.pauseIntervals.push({ start: now, end: null });
}

function closePauseInterval(job: InternalGradingJob, now: number): void {
  if (job.pausedAtMs === null) return;
  const delta = Math.max(0, now - job.pausedAtMs);
  job.totalPausedMs += delta;
  job.pausedAtMs = null;
  const openIv = [...job.pauseIntervals].reverse().find((iv) => iv.end === null);
  if (openIv) {
    openIv.end = now;
  }
}

function pauseAllActiveJobsForQuotaReset(uid: string, reasonMessage: string): void {
  const ws = getOrCreateWorkspaceQueue(uid);
  const now = Date.now();
  const nextResumeMs = now + QUOTA_CHECK_INTERVAL_MS;

  for (const job of ws.jobs) {
    if (job.status === 'running' || job.status === 'queued') {
      job.status = 'waiting_quota_reset';
      job.statusMessage =
        reasonMessage ||
        'Menunggu Reset Kuota (Auto-Resume) — Sistem mengecek API Key otomatis setiap 60 detik.';
      openPauseInterval(job, now);
      job.nextAutoResumeAtMs = nextResumeMs;
      job.lastUpdatedEpochMs = now;
      saveGradingJobSnapshot(uid, serializeJobSummary(job, now)).catch(() => {});
    }
  }

  ensureQuotaRecoveryMonitor(uid);
}

function ensureQuotaRecoveryMonitor(uid: string): void {
  const ws = getOrCreateWorkspaceQueue(uid);
  if (ws.quotaMonitorTimer) return;

  ws.quotaMonitorTimer = setInterval(async () => {
    const waitingJobs = ws.jobs.filter(
      (j) => j.status === 'waiting_quota_reset' && !j.cancelled
    );
    if (waitingJobs.length === 0) {
      if (ws.quotaMonitorTimer) {
        clearInterval(ws.quotaMonitorTimer);
        ws.quotaMonitorTimer = null;
      }
      return;
    }

    try {
      const probe = await probeAndRecoverGeminiKeys();
      const now = Date.now();

      if (probe.readyCount > 0) {
        for (const job of waitingJobs) {
          closePauseInterval(job, now);
          job.nextAutoResumeAtMs = null;
          job.status = 'queued';
          job.statusMessage = `Kuota API pulih (${probe.readyCount} kunci siap). Melanjutkan dari item ${job.completedItems + 1}/${job.totalItems}...`;
          job.lastUpdatedEpochMs = now;
          saveGradingJobSnapshot(uid, serializeJobSummary(job, now)).catch(() => {});
        }
        if (ws.quotaMonitorTimer) {
          clearInterval(ws.quotaMonitorTimer);
          ws.quotaMonitorTimer = null;
        }
        scheduleQueuePump(uid);
      } else {
        const nextResume = now + QUOTA_CHECK_INTERVAL_MS;
        for (const job of waitingJobs) {
          job.nextAutoResumeAtMs = nextResume;
          job.lastUpdatedEpochMs = now;
        }
      }
    } catch {
      const now = Date.now();
      for (const job of waitingJobs) {
        job.nextAutoResumeAtMs = now + QUOTA_CHECK_INTERVAL_MS;
      }
    }
  }, QUOTA_CHECK_INTERVAL_MS);
}

async function evaluateSingleUnitTask(params: {
  uid: string;
  task: QueueUnitTask;
  rosters: ClassRoster[];
  templateMeta: TemplateSchema | null;
  linkCache: LinkFetchCache;
  studentsByCanonicalUrl: Map<string, Set<string>>;
  rubric?: RubricDefinition;
  preferredClassName?: string;
}): Promise<{
  item: SubmissionItem;
  resolvedClassName: string;
  targetStudentName: string;
  nestedFollowUpUnits?: QueueUnitTask[];
}> {
  const {
    uid,
    task,
    rosters,
    templateMeta,
    linkCache,
    studentsByCanonicalUrl,
    rubric,
    preferredClassName,
  } = params;
  const unit = task.unit;

  const effectiveClassHint =
    preferredClassName && preferredClassName !== 'Kelas Umum' && unit.classNameHint === 'Kelas Umum'
      ? preferredClassName
      : unit.classNameHint;

  const rosterMatch = task.forcedStudentName
    ? matchStudentInRoster(task.forcedStudentName, rosters, effectiveClassHint) ?? {
        className: preferredClassName || effectiveClassHint,
        studentName: task.forcedStudentName,
      }
    : matchStudentInRoster(unit.studentNameHint, rosters, effectiveClassHint);

  let resolvedClass =
    rosterMatch?.className ??
    (preferredClassName && preferredClassName !== 'Kelas Umum'
      ? preferredClassName
      : effectiveClassHint || 'Kelas Umum');

  const studentDisplay =
    task.forcedStudentName ?? rosterMatch?.studentName ?? unit.studentNameHint;
  const infIndex: 1 | 2 | 3 =
    task.forcedInfographicIndex ?? unit.infographicIndexHint ?? 1;
  const subId = task.replaceSubmissionId || crypto.randomUUID();
  const knownClasses = rosters.map((r) => r.className);

  // Case 1: Missing link
  if (unit.kind === 'no_link') {
    const resolvedTs = resolveSubmissionTimestampEvidence(collectUnitCandidates(unit));
    const reason = 'Tidak ada link pengumpulan pada dokumen tugas.';
    return {
      resolvedClassName: resolvedClass,
      targetStudentName: studentDisplay,
      item: {
        id: subId,
        sourceReportId: task.sourceReportId,
        sourceFileName: unit.sourceFileName,
        studentNameRaw: unit.studentNameHint,
        matchedStudentName: rosterMatch?.studentName ?? null,
        className: resolvedClass,
        infographicIndex: infIndex,
        ...timestampFieldsFromResolved(resolvedTs),
        contentType: 'no_link',
        accessibilityStatus: 'broken',
        accessStatus: 'no_link',
        accessibilityNote: reason,
        originalityScore: 0,
        themeRelevanceScore: 0,
        eligibilityStatus: 'zero_no_link_or_timestamp',
        zeroReason: reason,
        deadlineNote: reason,
        aiFeedback: reason,
        ...(rubric
          ? {
              submissionId: subId,
              actorUid: uid,
              rubricId: rubric.rubricId,
              rubricVersion: rubric.version,
              rubricSnapshot: JSON.parse(JSON.stringify(rubric)),
              criterionScores: [],
              weightedTotal: 0,
              finalScore: 0,
              reasoning: reason,
              evidence: reason,
              gradedAt: formatNowWIB(),
            }
          : {}),
      },
    };
  }

  // Case 2: External URL (Drive / Canva / Web)
  if (unit.kind === 'url' && unit.url) {
    const canonicalKey = getCanonicalLinkKey(unit.url);
    const dupStudents = studentsByCanonicalUrl.get(canonicalKey);
    const studentKey = studentDisplay.trim().toLowerCase();
    const isDuplicate = Boolean(dupStudents && dupStudents.size > 1);
    const otherStudents = dupStudents
      ? Array.from(dupStudents).filter((s) => s !== studentKey)
      : [];

    let fetched: Awaited<ReturnType<typeof fetchExternalLinkCached>>;
    try {
      fetched = await fetchExternalLinkCached(unit.url, linkCache);
    } catch (err) {
      fetched = {
        status: 'unverified',
        note: `Kendala jaringan saat membuka tautan: ${
          err instanceof Error ? err.message : 'Kesalahan jaringan'
        }`,
        contentType: 'url',
        finalUrl: unit.url,
      };
    }

    // Expand nested ZIP/folder entries if returned dynamically
    if (
      fetched.status === 'verified' &&
      fetched.nestedFiles &&
      fetched.nestedFiles.length > 0 &&
      !task.replaceSubmissionId
    ) {
      const parentCandidates = collectUnitCandidates(unit, fetched);
      const followUps: QueueUnitTask[] = fetched.nestedFiles.map((nf) => {
        const nfClass = extractClassFromText(nf.name, knownClasses) ?? unit.classNameHint;
        const nfInf = inferInfographicNumber(nf.name) ?? unit.infographicIndexHint;
        const nfMatch = matchStudentInRoster(
          nf.name.replace(/[_-]+/g, ' '),
          rosters,
          nfClass
        );
        const nfCandidates = [...parentCandidates];
        if (nf.date && nf.date.getFullYear() >= 2020) {
          const parsedNfDate = parseTimestampDetailed(nf.date);
          if (parsedNfDate.hasTime && parsedNfDate.normalizedWib) {
            nfCandidates.push({
              source: 'zip_entry_date',
              classification: 'DOCUMENT_MODIFIED_TIME',
              rawValue: parsedNfDate.originalRaw ?? nf.date.toISOString(),
              normalizedWib: parsedNfDate.normalizedWib,
              timezone: parsedNfDate.originalTimezone ?? 'UTC',
              hasTime: true,
            });
          }
        }
        return {
          sourceReportId: task.sourceReportId,
          unit: {
            sourceFileName: `${unit.sourceFileName} → ${nf.name}`,
            studentNameHint: nfMatch?.studentName ?? unit.studentNameHint,
            classNameHint: nfMatch?.className ?? nfClass,
            infographicIndexHint: nfInf,
            timestampWIB: unit.timestampWIB,
            timestampSource: unit.timestampSource,
            timestampCandidates: nfCandidates,
            kind: 'buffer',
            buffer: nf.buffer,
            mimeType: nf.mimeType,
            contextText: `${unit.contextText} | Folder/Arsip entry: ${nf.name}`,
          },
        };
      });

      const firstFollowUp = followUps.shift()!;
      const evaluated = await evaluateSingleUnitTask({
        uid,
        task: firstFollowUp,
        rosters,
        templateMeta,
        linkCache,
        studentsByCanonicalUrl,
        rubric,
        preferredClassName,
      });
      return {
        ...evaluated,
        nestedFollowUpUnits: followUps,
      };
    }

    const resolvedTs = resolveSubmissionTimestampEvidence(
      collectUnitCandidates(unit, fetched)
    );

    if (isDuplicate && !task.replaceSubmissionId) {
      const dupMsg = `Link duplikat dengan siswa lain${
        otherStudents.length > 0 ? ` (${otherStudents.slice(0, 3).join(', ')})` : ''
      }`;
      return {
        resolvedClassName: resolvedClass,
        targetStudentName: studentDisplay,
        item: {
          id: subId,
          sourceReportId: task.sourceReportId,
          sourceFileName: unit.sourceFileName,
          studentNameRaw: unit.studentNameHint,
          matchedStudentName: rosterMatch?.studentName ?? null,
          className: resolvedClass,
          infographicIndex: infIndex,
          ...timestampFieldsFromResolved(resolvedTs),
          contentType: fetched.contentType,
          sourceUrl: unit.url,
          cleanCanonicalUrl: canonicalKey,
          gdriveFileId: fetched.gdriveFileId,
          isDuplicateLink: true,
          duplicateWithStudent: otherStudents.slice(0, 3).join(', '),
          accessibilityStatus: fetched.status,
          accessStatus: fetched.accessStatus,
          accessibilityNote: dupMsg,
          originalityScore: 0,
          themeRelevanceScore: 0,
          eligibilityStatus: 'zero_no_link_or_timestamp',
          zeroReason: dupMsg,
          deadlineNote: dupMsg,
          aiFeedback: dupMsg,
        },
      };
    }

    if (fetched.status !== 'verified') {
      const confirmedLockedOrDeleted = isConfirmedRestrictedOrDeleted(fetched);
      if (!confirmedLockedOrDeleted) {
        const safeNote =
          fetched.note ||
          'Tautan/folder belum terbaca otomatis oleh sistem (bukan restricted). Nilai dikosongkan sementara untuk pemeriksaan.';
        return {
          resolvedClassName: resolvedClass,
          targetStudentName: studentDisplay,
          item: {
            id: subId,
            sourceReportId: task.sourceReportId,
            sourceFileName: unit.sourceFileName,
            studentNameRaw: unit.studentNameHint,
            matchedStudentName: rosterMatch?.studentName ?? null,
            className: resolvedClass,
            infographicIndex: infIndex,
            ...timestampFieldsFromResolved(resolvedTs),
            contentType: fetched.contentType,
            sourceUrl: unit.url,
            cleanCanonicalUrl: canonicalKey,
            gdriveFileId: fetched.gdriveFileId,
            accessibilityStatus: 'unverified',
            accessibilityNote: safeNote,
            aiStatus: 'api_error',
            originalityScore: null,
            themeRelevanceScore: null,
            rawAiOriginalityScore: null,
            rawAiThemeRelevanceScore: null,
            eligibilityStatus: 'empty_not_verified',
            verificationNote: safeNote,
            deadlineNote:
              'Perlu pemeriksaan: tautan/folder belum dapat diambil otomatis (tidak diberi 0).',
            aiFeedback: safeNote,
          },
        };
      }

      return {
        resolvedClassName: resolvedClass,
        targetStudentName: studentDisplay,
        item: {
          id: subId,
          sourceReportId: task.sourceReportId,
          sourceFileName: unit.sourceFileName,
          studentNameRaw: unit.studentNameHint,
          matchedStudentName: rosterMatch?.studentName ?? null,
          className: resolvedClass,
          infographicIndex: infIndex,
          ...timestampFieldsFromResolved(resolvedTs),
          contentType: fetched.contentType,
          sourceUrl: unit.url,
          cleanCanonicalUrl: canonicalKey,
          gdriveFileId: fetched.gdriveFileId,
          accessibilityStatus: fetched.status,
          accessStatus: fetched.accessStatus,
          accessibilityNote: fetched.note,
          originalityScore: 0,
          themeRelevanceScore: 0,
          eligibilityStatus: 'zero_no_link_or_timestamp',
          zeroReason: fetched.note,
          deadlineNote: fetched.note,
          aiFeedback: fetched.note,
        },
      };
    }

    const tsMs = resolvedTs.submissionTimestampWIB
      ? new Date(resolvedTs.submissionTimestampWIB).getTime()
      : NaN;
    if (
      resolvedTs.timestampClassification === 'VERIFIED_SUBMISSION_TIME' &&
      Number.isFinite(tsMs) &&
      tsMs > INF23_DEADLINE_MS
    ) {
      const lateReason = `Terlambat: dikumpulkan ${formatTimestampWIB(
        resolvedTs.submissionTimestampWIB
      )}, melewati batas akhir 30 Nov 2026 23.00 WIB.`;
      return {
        resolvedClassName: resolvedClass,
        targetStudentName: studentDisplay,
        item: {
          id: subId,
          sourceReportId: task.sourceReportId,
          sourceFileName: unit.sourceFileName,
          studentNameRaw: unit.studentNameHint,
          matchedStudentName: rosterMatch?.studentName ?? null,
          className: resolvedClass,
          infographicIndex: infIndex,
          ...timestampFieldsFromResolved(resolvedTs),
          contentType: fetched.contentType,
          sourceUrl: unit.url,
          cleanCanonicalUrl: canonicalKey,
          gdriveFileId: fetched.gdriveFileId,
          accessibilityStatus: 'verified',
          accessStatus: 'verified',
          accessibilityNote: fetched.note,
          originalityScore: 0,
          themeRelevanceScore: 0,
          eligibilityStatus: 'zero_deadline_late',
          zeroReason: lateReason,
          deadlineNote: `${lateReason} [Bukti waktu: ${resolvedTs.timestampEvidence}]`,
          aiFeedback: lateReason,
        },
      };
    }

    let extraUrlText = fetched.extractedText ?? '';
    const mediaBuf = fetched.buffer ?? fetched.previewImageBuffer;
    const mediaMime = fetched.mimeType ?? fetched.previewImageMimeType;
    let urlContextError: string | null = null;

    if (!mediaBuf && fetched.needsUrlContextFallback) {
      try {
        const ctxSummary = await inspectUrlWithUrlContext(unit.url);
        if (ctxSummary) {
          extraUrlText = `${extraUrlText}\n\nRingkasan URL Context:\n${ctxSummary}`.trim();
        } else {
          urlContextError =
            'Respons URL Context dari AI kosong sehingga isi tautan tidak dapat diverifikasi.';
        }
      } catch (err) {
        if (err instanceof AllKeysExhaustedError) {
          throw err;
        }
        urlContextError =
          err instanceof Error
            ? `Gagal memeriksa isi tautan via AI URL Context: ${err.message}`
            : 'Gagal memeriksa isi tautan via AI URL Context.';
      }
    }

    if (!mediaBuf && extraUrlText.trim().length < 80 && urlContextError) {
      return {
        resolvedClassName: resolvedClass,
        targetStudentName: studentDisplay,
        item: {
          id: subId,
          sourceReportId: task.sourceReportId,
          sourceFileName: unit.sourceFileName,
          studentNameRaw: unit.studentNameHint,
          matchedStudentName: rosterMatch?.studentName ?? null,
          className: resolvedClass,
          infographicIndex: infIndex,
          ...timestampFieldsFromResolved(resolvedTs),
          contentType: fetched.contentType,
          sourceUrl: unit.url,
          cleanCanonicalUrl: canonicalKey,
          gdriveFileId: fetched.gdriveFileId,
          accessibilityStatus: 'unverified',
          accessStatus: fetched.accessStatus,
          accessibilityNote: urlContextError,
          aiStatus: 'api_error',
          originalityScore: null,
          themeRelevanceScore: null,
          rawAiOriginalityScore: null,
          rawAiThemeRelevanceScore: null,
          eligibilityStatus: 'empty_not_verified',
          verificationNote: urlContextError,
          deadlineNote: 'Perlu pemeriksaan: gagal memeriksa isi tautan melalui API AI.',
          aiFeedback: urlContextError,
        },
      };
    }

    // Custom Rubric Path
    if (rubric) {
      const rubricPatch = await processSubmissionWithOptionalCustomRubric({
        actorUid: uid,
        studentName: studentDisplay,
        className: resolvedClass,
        sourceDescription: `Tautan eksternal (${unit.url}) dari file ${unit.sourceFileName}`,
        mediaBuffer: mediaBuf,
        mediaMimeType: mediaMime,
        extractedText: extraUrlText,
        rubricId: rubric.rubricId,
        defaultFallbackGradeFn: async () => ({}),
      });

      const isGraded = rubricPatch.aiStatus === 'graded';
      return {
        resolvedClassName: resolvedClass,
        targetStudentName: studentDisplay,
        item: {
          id: subId,
          sourceReportId: task.sourceReportId,
          sourceFileName: unit.sourceFileName,
          studentNameRaw: unit.studentNameHint,
          matchedStudentName: rosterMatch?.studentName ?? null,
          className: resolvedClass,
          infographicIndex: infIndex,
          ...timestampFieldsFromResolved(resolvedTs),
          contentType: fetched.contentType,
          workType: 'infographic',
          sourceUrl: unit.url,
          cleanCanonicalUrl: canonicalKey,
          gdriveFileId: fetched.gdriveFileId,
          accessibilityStatus: isGraded ? 'verified' : 'unverified',
          accessStatus: isGraded ? 'verified' : 'broken_empty',
          accessibilityNote: isGraded
            ? fetched.note
            : rubricPatch.verificationNote || 'Karya tidak terbaca.',
          eligibilityStatus: isGraded ? 'graded' : 'empty_not_verified',
          deadlineNote: isGraded
            ? 'Karya valid dan dinilai menggunakan rubrik kustom.'
            : 'Perlu pemeriksaan: karya pada tautan tidak terbaca.',
          visualPreviewDataUrl:
            isGraded && mediaBuf && mediaMime ? toDataUrl(mediaBuf, mediaMime) : undefined,
          ...rubricPatch,
          originalityScore: rubricPatch.originalityScore ?? null,
          themeRelevanceScore: rubricPatch.themeRelevanceScore ?? null,
          aiFeedback: rubricPatch.aiFeedback ?? '',
        },
      };
    }

    // Standard Infographic AI Grading Path (propagates AllKeysExhaustedError!)
    const grade = await gradeInfographicSubmission({
      studentName: studentDisplay,
      className: resolvedClass,
      infographicIndex: infIndex,
      sourceDescription: `Tautan eksternal (${unit.url}) dari file ${unit.sourceFileName}`,
      mediaBuffer: mediaBuf,
      mediaMimeType: mediaMime,
      extractedText: extraUrlText,
      extraCriteriaNotes: templateMeta?.extraCriteriaNotes,
    });

    const finalMatch =
      !rosterMatch && grade.detectedStudentName
        ? matchStudentInRoster(
            grade.detectedStudentName,
            rosters,
            grade.detectedClassName ?? resolvedClass
          )
        : rosterMatch;

    const finalClass = finalMatch?.className ?? resolvedClass;
    const finalTargetName =
      task.forcedStudentName ?? finalMatch?.studentName ?? studentDisplay;
    const finalInfIndex = task.forcedInfographicIndex ?? grade.detectedInfographicNumber ?? infIndex;

    if (
      grade.aiStatus !== 'graded' ||
      !grade.isReadableWork ||
      typeof grade.originalityScore !== 'number' ||
      typeof grade.themeRelevanceScore !== 'number'
    ) {
      const effectiveAiStatus = grade.aiStatus === 'graded' ? 'invalid_response' : grade.aiStatus;
      const note =
        grade.unreadableReason ||
        grade.feedback ||
        (effectiveAiStatus === 'unreadable'
          ? 'Karya pada tautan tidak terbaca atau kosong.'
          : 'Respons AI tidak valid sehingga perlu pemeriksaan guru.');

      return {
        resolvedClassName: finalClass,
        targetStudentName: finalTargetName,
        item: {
          id: subId,
          sourceReportId: task.sourceReportId,
          sourceFileName: unit.sourceFileName,
          studentNameRaw: unit.studentNameHint,
          matchedStudentName: finalMatch?.studentName ?? null,
          className: finalClass,
          infographicIndex: finalInfIndex,
          ...timestampFieldsFromResolved(resolvedTs),
          contentType: fetched.contentType,
          workType: grade.workType,
          sourceUrl: unit.url,
          cleanCanonicalUrl: canonicalKey,
          gdriveFileId: fetched.gdriveFileId,
          accessibilityStatus: 'unverified',
          accessStatus:
            effectiveAiStatus === 'unreadable' ? 'broken_empty' : fetched.accessStatus,
          accessibilityNote: note,
          aiStatus: effectiveAiStatus,
          originalityScore: null,
          themeRelevanceScore: null,
          rawAiOriginalityScore: null,
          rawAiThemeRelevanceScore: null,
          eligibilityStatus: 'empty_not_verified',
          verificationNote: note,
          deadlineNote:
            effectiveAiStatus === 'unreadable'
              ? 'Perlu pemeriksaan: karya pada tautan tidak terbaca.'
              : 'Perlu pemeriksaan: respons AI tidak valid.',
          aiFeedback: grade.feedback || note,
          observedVisualElements: grade.observedVisualElements,
        },
      };
    }

    return {
      resolvedClassName: finalClass,
      targetStudentName: finalTargetName,
      item: {
        id: subId,
        sourceReportId: task.sourceReportId,
        sourceFileName: unit.sourceFileName,
        studentNameRaw: unit.studentNameHint,
        matchedStudentName: finalMatch?.studentName ?? null,
        className: finalClass,
        infographicIndex: finalInfIndex,
        ...timestampFieldsFromResolved(resolvedTs),
        contentType: fetched.contentType,
        workType: grade.workType ?? 'infographic',
        sourceUrl: unit.url,
        cleanCanonicalUrl: canonicalKey,
        gdriveFileId: fetched.gdriveFileId,
        accessibilityStatus: 'verified',
        accessStatus: 'verified',
        accessibilityNote: fetched.note,
        aiStatus: 'graded',
        originalityScore: grade.originalityScore,
        themeRelevanceScore: grade.themeRelevanceScore,
        rawAiOriginalityScore: grade.originalityScore,
        rawAiThemeRelevanceScore: grade.themeRelevanceScore,
        eligibilityStatus: 'graded',
        deadlineNote: 'Karya valid dan siap dievaluasi.',
        aiFeedback: grade.feedback,
        observedVisualElements: grade.observedVisualElements,
        visualPreviewDataUrl:
          mediaBuf && mediaMime ? toDataUrl(mediaBuf, mediaMime) : undefined,
      },
    };
  }

  // Case 3: Direct Buffer (image JPG/PNG/WEBP, pdf, docx_embedded)
  const bufContentType: SubmissionItem['contentType'] =
    unit.mimeType === 'application/pdf'
      ? 'pdf'
      : isDocxEmbeddedSource(unit.sourceFileName)
      ? 'docx_embedded'
      : 'image';

  const resolvedTs = resolveSubmissionTimestampEvidence(collectUnitCandidates(unit));
  const bufTsMs = resolvedTs.submissionTimestampWIB
    ? new Date(resolvedTs.submissionTimestampWIB).getTime()
    : NaN;
  if (
    resolvedTs.timestampClassification === 'VERIFIED_SUBMISSION_TIME' &&
    Number.isFinite(bufTsMs) &&
    bufTsMs > INF23_DEADLINE_MS
  ) {
    const lateReason = `Terlambat: dikumpulkan ${formatTimestampWIB(
      resolvedTs.submissionTimestampWIB
    )}, melewati batas akhir 30 Nov 2026 23.00 WIB.`;
    return {
      resolvedClassName: resolvedClass,
      targetStudentName: studentDisplay,
      item: {
        id: subId,
        sourceReportId: task.sourceReportId,
        sourceFileName: unit.sourceFileName,
        studentNameRaw: unit.studentNameHint,
        matchedStudentName: rosterMatch?.studentName ?? null,
        className: resolvedClass,
        infographicIndex: infIndex,
        ...timestampFieldsFromResolved(resolvedTs),
        contentType: bufContentType,
        accessibilityStatus: 'verified',
        accessStatus: 'verified',
        accessibilityNote: 'File terbaca; melewati batas waktu 30 November 2026 23.00 WIB.',
        originalityScore: 0,
        themeRelevanceScore: 0,
        eligibilityStatus: 'zero_deadline_late',
        zeroReason: lateReason,
        deadlineNote: `${lateReason} [Bukti waktu: ${resolvedTs.timestampEvidence}]`,
        aiFeedback: lateReason,
      },
    };
  }

  if (rubric) {
    const rubricPatch = await processSubmissionWithOptionalCustomRubric({
      actorUid: uid,
      studentName: studentDisplay,
      className: resolvedClass,
      sourceDescription: `Lampiran langsung (${unit.sourceFileName})`,
      mediaBuffer: unit.buffer,
      mediaMimeType: unit.mimeType,
      extractedText: unit.contextText,
      rubricId: rubric.rubricId,
      defaultFallbackGradeFn: async () => ({}),
    });

    const isGraded = rubricPatch.aiStatus === 'graded';
    return {
      resolvedClassName: resolvedClass,
      targetStudentName: studentDisplay,
      item: {
        id: subId,
        sourceReportId: task.sourceReportId,
        sourceFileName: unit.sourceFileName,
        studentNameRaw: unit.studentNameHint,
        matchedStudentName: rosterMatch?.studentName ?? null,
        className: resolvedClass,
        infographicIndex: infIndex,
        ...timestampFieldsFromResolved(resolvedTs),
        contentType: bufContentType,
        workType: unit.mimeType === 'application/pdf' ? 'document' : 'infographic',
        accessibilityStatus: isGraded ? 'verified' : 'unverified',
        accessStatus: isGraded ? 'verified' : 'broken_empty',
        accessibilityNote: isGraded
          ? 'File karya berhasil diperiksa dengan rubrik kustom.'
          : rubricPatch.verificationNote || 'Karya tidak terbaca.',
        eligibilityStatus: isGraded ? 'graded' : 'empty_not_verified',
        deadlineNote: isGraded
          ? 'Karya valid dan dinilai menggunakan rubrik kustom.'
          : 'Perlu pemeriksaan: karya tidak terbaca.',
        visualPreviewDataUrl:
          isGraded && unit.buffer && unit.mimeType
            ? toDataUrl(unit.buffer, unit.mimeType)
            : undefined,
        ...rubricPatch,
        originalityScore: rubricPatch.originalityScore ?? null,
        themeRelevanceScore: rubricPatch.themeRelevanceScore ?? null,
        aiFeedback: rubricPatch.aiFeedback ?? '',
      },
    };
  }

  const grade = await gradeInfographicSubmission({
    studentName: studentDisplay,
    className: resolvedClass,
    infographicIndex: infIndex,
    sourceDescription: `Lampiran langsung (${unit.sourceFileName})`,
    mediaBuffer: unit.buffer,
    mediaMimeType: unit.mimeType,
    extractedText: unit.contextText,
    extraCriteriaNotes: templateMeta?.extraCriteriaNotes,
  });

  const finalMatch =
    !rosterMatch && grade.detectedStudentName
      ? matchStudentInRoster(
          grade.detectedStudentName,
          rosters,
          grade.detectedClassName ?? resolvedClass
        )
      : rosterMatch;

  const effectiveRawStudentName =
    !finalMatch &&
    grade.detectedStudentName &&
    isGenericImageFileName(unit.studentNameHint)
      ? grade.detectedStudentName
      : unit.studentNameHint;

  const effectiveClassName =
    finalMatch?.className ??
    (resolvedClass === 'Kelas Umum' && !preferredClassName && grade.detectedClassName
      ? grade.detectedClassName
      : resolvedClass);

  const finalTargetName =
    task.forcedStudentName ?? finalMatch?.studentName ?? effectiveRawStudentName;
  const finalInfIndex =
    task.forcedInfographicIndex ?? grade.detectedInfographicNumber ?? infIndex;

  if (
    grade.aiStatus !== 'graded' ||
    !grade.isReadableWork ||
    typeof grade.originalityScore !== 'number' ||
    typeof grade.themeRelevanceScore !== 'number'
  ) {
    const effectiveAiStatus = grade.aiStatus === 'graded' ? 'invalid_response' : grade.aiStatus;
    const note =
      grade.unreadableReason ||
      grade.feedback ||
      (effectiveAiStatus === 'unreadable'
        ? 'Karya tidak terbaca atau kosong.'
        : 'Respons AI tidak valid sehingga perlu pemeriksaan guru.');

    return {
      resolvedClassName: effectiveClassName,
      targetStudentName: finalTargetName,
      item: {
        id: subId,
        sourceReportId: task.sourceReportId,
        sourceFileName: unit.sourceFileName,
        studentNameRaw: effectiveRawStudentName,
        matchedStudentName: finalMatch?.studentName ?? null,
        className: effectiveClassName,
        infographicIndex: finalInfIndex,
        ...timestampFieldsFromResolved(resolvedTs),
        contentType: bufContentType,
        workType: grade.workType,
        accessibilityStatus: 'unverified',
        accessStatus: effectiveAiStatus === 'unreadable' ? 'broken_empty' : 'verified',
        accessibilityNote: note,
        aiStatus: effectiveAiStatus,
        originalityScore: null,
        themeRelevanceScore: null,
        rawAiOriginalityScore: null,
        rawAiThemeRelevanceScore: null,
        eligibilityStatus: 'empty_not_verified',
        verificationNote: note,
        deadlineNote:
          effectiveAiStatus === 'unreadable'
            ? 'Perlu pemeriksaan: karya tidak terbaca.'
            : 'Perlu pemeriksaan: respons AI tidak valid.',
        aiFeedback: grade.feedback || note,
        observedVisualElements: grade.observedVisualElements,
      },
    };
  }

  return {
    resolvedClassName: effectiveClassName,
    targetStudentName: finalTargetName,
    item: {
      id: subId,
      sourceReportId: task.sourceReportId,
      sourceFileName: unit.sourceFileName,
      studentNameRaw: effectiveRawStudentName,
      matchedStudentName: finalMatch?.studentName ?? null,
      className: effectiveClassName,
      infographicIndex: finalInfIndex,
      ...timestampFieldsFromResolved(resolvedTs),
      contentType: bufContentType,
      workType:
        grade.workType ?? (unit.mimeType === 'application/pdf' ? 'document' : 'infographic'),
      accessibilityStatus: 'verified',
      accessStatus: 'verified',
      accessibilityNote: 'File karya berhasil diperiksa langsung.',
      aiStatus: 'graded',
      originalityScore: grade.originalityScore,
      themeRelevanceScore: grade.themeRelevanceScore,
      rawAiOriginalityScore: grade.originalityScore,
      rawAiThemeRelevanceScore: grade.themeRelevanceScore,
      eligibilityStatus: 'graded',
      deadlineNote: 'Karya valid dan telah dinilai.',
      aiFeedback: grade.feedback,
      observedVisualElements: grade.observedVisualElements,
      visualPreviewDataUrl:
        unit.buffer && unit.mimeType ? toDataUrl(unit.buffer, unit.mimeType) : undefined,
    },
  };
}

async function runJobWorkers(uid: string, job: InternalGradingJob): Promise<void> {
  let validatedRubric: RubricDefinition | undefined;
  if (job.rubricId) {
    try {
      const raw = await loadSingleRubric(uid, job.rubricId);
      validatedRubric = validateRubricInput(raw);
    } catch {
      validatedRubric = undefined;
    }
  }

  const readyCount = Math.max(1, getReadyGeminiKeyCount());
  const concurrency = Math.min(8, Math.max(2, readyCount));

  const workers = Array.from({ length: concurrency }, async () => {
    while (true) {
      if (job.cancelled || job.status === 'waiting_quota_reset') {
        break;
      }
      if (!hasAnyReadyGeminiKey() && job.remainingUnits.length > 0) {
        pauseAllActiveJobsForQuotaReset(
          uid,
          'Menunggu Reset Kuota (Auto-Resume) — Seluruh API Key sedang cooldown, pengecekan otomatis setiap 60 detik.'
        );
        break;
      }

      const nextTask = job.remainingUnits.shift();
      if (!nextTask) {
        break;
      }

      try {
        const result = await evaluateSingleUnitTask({
          uid,
          task: nextTask,
          rosters: job.rosters,
          templateMeta: job.templateMeta,
          linkCache: job.linkCache,
          studentsByCanonicalUrl: job.studentsByCanonicalUrl,
          rubric: validatedRubric,
          preferredClassName:
            job.className && job.className !== 'Kelas Umum' ? job.className : undefined,
        });

        if (result.nestedFollowUpUnits && result.nestedFollowUpUnits.length > 0) {
          job.remainingUnits.unshift(...result.nestedFollowUpUnits);
          job.totalItems += result.nestedFollowUpUnits.length;
        }

        const targetClassForSave =
          job.className !== 'Kelas Umum' &&
          job.rosters.some((r) => r.className === job.className)
            ? job.className
            : result.resolvedClassName || job.className;

        const matchingRoster = job.rosters.find(
          (r) => canonicalClassKey(r.className) === canonicalClassKey(targetClassForSave)
        );

        await saveSingleStudentSubmissionRealtime({
          uid,
          className: matchingRoster?.className ?? targetClassForSave,
          roster: matchingRoster,
          templateMeta: job.templateMeta,
          targetStudentName: result.targetStudentName,
          submission: result.item,
          replaceSubmissionId: nextTask.replaceSubmissionId,
          isSupplemental: job.isSupplemental,
        });

        job.completedItems += 1;
        if (result.item.eligibilityStatus === 'graded') {
          job.successCount += 1;
        } else if (result.item.eligibilityStatus === 'empty_not_verified') {
          job.needReviewCount += 1;
        } else {
          job.zeroCount += 1;
        }

        const repStat = job.reportStats.get(nextTask.sourceReportId);
        if (repStat) {
          repStat.detectedCount += 1;
          if (result.item.eligibilityStatus === 'graded') repStat.verifiedCount += 1;
          else if (result.item.eligibilityStatus === 'empty_not_verified')
            repStat.needReviewCount += 1;
          else repStat.zeroCount += 1;
        }

        const now = Date.now();
        job.lastUpdatedEpochMs = now;
        job.statusMessage = `Menilai ${job.className}: ${job.completedItems}/${job.totalItems} selesai...`;

        if (job.completedItems % 3 === 0 || job.completedItems === job.totalItems) {
          saveGradingJobSnapshot(uid, serializeJobSummary(job, now)).catch(() => {});
        }
      } catch (err) {
        if (err instanceof AllKeysExhaustedError) {
          // CRITICAL: Re-queue ungraded item at front so ZERO students fail or get lost!
          job.remainingUnits.unshift(nextTask);
          pauseAllActiveJobsForQuotaReset(uid, err.message);
          break;
        }

        // Unexpected per-item non-quota technical issue -> record safely as empty_not_verified
        const errMsg =
          err instanceof Error
            ? `Kendala pemrosesan item siswa: ${err.message}`
            : 'Kendala teknis pemrosesan item siswa.';
        const resolvedTs = resolveSubmissionTimestampEvidence(
          collectUnitCandidates(nextTask.unit)
        );
        const fallbackItem: SubmissionItem = {
          id: nextTask.replaceSubmissionId || crypto.randomUUID(),
          sourceReportId: nextTask.sourceReportId,
          sourceFileName: nextTask.unit.sourceFileName,
          studentNameRaw: nextTask.unit.studentNameHint,
          matchedStudentName: null,
          className: job.className,
          infographicIndex: nextTask.forcedInfographicIndex ?? nextTask.unit.infographicIndexHint ?? 1,
          ...timestampFieldsFromResolved(resolvedTs),
          contentType: nextTask.unit.kind === 'url' ? 'url' : 'image',
          sourceUrl: nextTask.unit.url,
          accessibilityStatus: 'unverified',
          accessibilityNote: errMsg,
          aiStatus: 'api_error',
          originalityScore: null,
          themeRelevanceScore: null,
          eligibilityStatus: 'empty_not_verified',
          verificationNote: errMsg,
          deadlineNote: 'Perlu pemeriksaan: terjadi kendala saat memproses item ini.',
          aiFeedback: errMsg,
        };

        await saveSingleStudentSubmissionRealtime({
          uid,
          className: job.className,
          roster: job.rosters.find((r) => r.className === job.className),
          templateMeta: job.templateMeta,
          targetStudentName: nextTask.unit.studentNameHint,
          submission: fallbackItem,
          replaceSubmissionId: nextTask.replaceSubmissionId,
          isSupplemental: job.isSupplemental,
        }).catch(() => {});

        job.completedItems += 1;
        job.needReviewCount += 1;
        job.lastUpdatedEpochMs = Date.now();
      }
    }
  });

  await Promise.all(workers);
}

async function finalizeCompletedJob(uid: string, job: InternalGradingJob): Promise<void> {
  const now = Date.now();
  closePauseInterval(job, now);
  job.nextAutoResumeAtMs = null;
  job.completedAtMs = now;
  job.completedAtWIB = formatNowWIB();
  job.status = job.cancelled ? 'cancelled' : 'completed';
  job.lastUpdatedEpochMs = now;

  const { netDurationMs } = computeLiveJobDurations(job, now);
  const sec = Math.max(1, Math.round(netDurationMs / 1000));
  job.statusMessage = job.cancelled
    ? `Dibatalkan pada ${job.completedItems}/${job.totalItems} item.`
    : `Selesai (${job.successCount} dinilai, ${job.needReviewCount} perlu periksa, ${job.zeroCount} nilai 0) · ${sec} dtk bersih`;

  // Run design similarity audit cleanly under class write lock
  if (!job.cancelled) {
    try {
      await withClassWriteLock(uid, job.className, async () => {
        const clsAss = await loadSingleClassAssessment(uid, job.className);
        if (clsAss) {
          const audited = auditAssessmentDesignSimilarity(clsAss);
          await saveAssessments(uid, { [clsAss.className]: audited });
        }
      });
    } catch {
      // Non-fatal
    }
  }

  // Update upload reports summary once job finishes
  const updatedReports: UploadedFileReport[] = [];
  for (const [repId, st] of job.reportStats.entries()) {
    const parts = [`${st.detectedCount} item diproses · ${st.verifiedCount} dinilai`];
    if (st.needReviewCount > 0) parts.push(`${st.needReviewCount} perlu pemeriksaan`);
    if (st.zeroCount > 0) parts.push(`${st.zeroCount} nilai 0`);
    updatedReports.push({
      id: repId,
      fileName: st.fileName,
      fileSize: st.fileSize,
      fileType: st.fileType,
      role: st.role,
      status:
        st.verifiedCount > 0 && st.needReviewCount === 0
          ? 'success'
          : st.detectedCount > 0
          ? 'partial'
          : 'error',
      summary: parts.join(', '),
      submissionsDetected: st.detectedCount,
      uploadedAtWIB: st.uploadedAtWIB,
    });
  }
  if (updatedReports.length > 0) {
    await saveUploadReports(uid, updatedReports).catch(() => {});
  }

  await saveGradingJobSnapshot(uid, serializeJobSummary(job, now)).catch(() => {});
}

function scheduleQueuePump(uid: string): void {
  const ws = getOrCreateWorkspaceQueue(uid);
  if (ws.pumpScheduled) return;
  ws.pumpScheduled = true;

  setImmediate(() => {
    ws.pumpScheduled = false;
    void pumpWorkspaceQueue(uid);
  });
}

async function pumpWorkspaceQueue(uid: string): Promise<void> {
  const ws = getOrCreateWorkspaceQueue(uid);
  if (ws.isPumping) return;
  ws.isPumping = true;

  try {
    while (true) {
      const activeRunning = ws.jobs.filter((j) => j.status === 'running');
      const queued = ws.jobs.filter((j) => j.status === 'queued' && !j.cancelled);

      if (queued.length === 0) {
        break;
      }

      if (!hasAnyReadyGeminiKey()) {
        pauseAllActiveJobsForQuotaReset(
          uid,
          'Menunggu Reset Kuota (Auto-Resume) — Pengecekan API Key otomatis setiap 60 detik.'
        );
        break;
      }

      const slotsAvailable = Math.max(0, MAX_CONCURRENT_JOBS_PER_UID - activeRunning.length);
      if (slotsAvailable === 0) {
        break;
      }

      const batchToLaunch = queued.slice(0, slotsAvailable);
      const launchPromises = batchToLaunch.map(async (job) => {
        const now = Date.now();
        closePauseInterval(job, now);
        job.nextAutoResumeAtMs = null;
        if (job.startedAtMs === null) {
          job.startedAtMs = now;
          job.startedAtWIB = formatNowWIB();
        }
        job.status = 'running';
        job.statusMessage = `Memproses ${job.className} (${job.completedItems}/${job.totalItems})...`;
        job.lastUpdatedEpochMs = now;
        await saveGradingJobSnapshot(uid, serializeJobSummary(job, now)).catch(() => {});

        job.activeWorkers += 1;
        try {
          await runJobWorkers(uid, job);
        } finally {
          job.activeWorkers = Math.max(0, job.activeWorkers - 1);
        }

        if (
          job.remainingUnits.length === 0 &&
          (job.status as string) !== 'waiting_quota_reset' &&
          job.activeWorkers === 0
        ) {
          await finalizeCompletedJob(uid, job);
        } else if (job.cancelled && job.activeWorkers === 0) {
          await finalizeCompletedJob(uid, job);
        }
      });

      await Promise.all(launchPromises);

      const stillQueued = ws.jobs.some((j) => j.status === 'queued' && !j.cancelled);
      if (!stillQueued) break;
    }
  } finally {
    ws.isPumping = false;
    const wsAfter = getOrCreateWorkspaceQueue(uid);
    if (
      wsAfter.jobs.some((j) => j.status === 'queued' && !j.cancelled) &&
      hasAnyReadyGeminiKey()
    ) {
      scheduleQueuePump(uid);
    }
  }
}

export async function enqueueAssignmentJobs(params: {
  uid: string;
  files: Array<{ originalname: string; buffer: Buffer; mimetype: string }>;
  rosters?: ClassRoster[];
  templateMeta?: TemplateSchema | null;
  targetClassName?: string;
  isSupplemental?: boolean;
  replaceExisting?: boolean;
  rubricId?: string;
  forcedReportId?: string;
}): Promise<{
  jobs: GradingJobSummary[];
  benchmark: GlobalQueueBenchmark;
  fileReports: UploadedFileReport[];
}> {
  const { uid, files, targetClassName, isSupplemental = false, replaceExisting = false, rubricId } =
    params;

  // Replacement currently has no transactional staging/rollback. Reject it before
  // parsing or queue creation rather than deleting valid submissions prematurely.
  if (replaceExisting && !isSupplemental) {
    throw new BadRequestError(
      'Mode ganti tugas sementara dinonaktifkan untuk melindungi nilai lama. Gunakan proses penilaian biasa sampai penggantian atomik tersedia.'
    );
  }

  let rubricTitle: string | undefined;
  if (rubricId) {
    const rawRubric = await loadSingleRubric(uid, rubricId);
    const validated = validateRubricInput(rawRubric);
    rubricTitle = validated.title;
  }

  const preprocessedFiles = await preprocessFilesForPptx(files);
  const storedRosters = await loadAllRosters(uid);
  const rosters =
    params.rosters && params.rosters.length > 0 ? params.rosters : storedRosters;

  const existingAssessments = await loadAllAssessments(uid);
  const nowWib = formatNowWIB();

  // Assign an authoritative reportId per uploaded source file
  const reportIdByFileName = new Map<string, string>();
  const initialFileReports: UploadedFileReport[] = files.map((f, idx) => {
    const repId =
      idx === 0 && params.forcedReportId ? params.forcedReportId : crypto.randomUUID();
    reportIdByFileName.set(f.originalname, repId);
    return {
      id: repId,
      fileName: f.originalname,
      fileSize: f.buffer.length,
      fileType: f.originalname.includes('.')
        ? f.originalname.split('.').pop()?.toUpperCase() || 'FILE'
        : 'FILE',
      role: isSupplemental ? 'supplemental' : 'assignment',
      status: 'partial',
      summary: 'Mengantre di server latar belakang...',
      details: [],
      submissionsDetected: 0,
      uploadedAtWIB: nowWib,
    };
  });

  const knownClasses = rosters.map((r) => r.className);
  const { units, pdfCandidates, docxSummaries, fileParseReports } =
    await unpackAssignmentFiles(preprocessedFiles, knownClasses, rosters, targetClassName);

  for (const cand of pdfCandidates) {
    const classFromName = extractClassFromText(cand.fileName, knownClasses);
    const baseName = cand.fileName.split('/').pop()?.replace(/\.[^.]+$/, '') ?? cand.fileName;
    const matched = matchStudentInRoster(
      baseName.replace(/[_-]+/g, ' '),
      rosters,
      classFromName
    );
    const nameDetails = extractAllTimestampDetailsFromText(cand.fileName);
    const candTimestamps: TimestampCandidate[] = nameDetails
      .filter((d) => Boolean(d.originalRaw))
      .map((d) => ({
        source: 'text_filename',
        classification: d.hasTime ? 'DECLARED_SUBMISSION_TIME' : 'UNKNOWN_OR_AMBIGUOUS_TIME',
        rawValue: d.originalRaw ?? '',
        normalizedWib: d.hasTime ? d.normalizedWib : null,
        timezone: d.originalTimezone,
        hasTime: d.hasTime,
      }));
    if (cand.zipMetaCandidate) {
      candTimestamps.push(cand.zipMetaCandidate);
    }
    const firstTimed = candTimestamps.find((c) => c.hasTime && c.normalizedWib);
    units.push({
      sourceFileName: cand.fileName,
      studentNameHint: matched?.studentName ?? baseName.replace(/[_-]+/g, ' '),
      classNameHint:
        matched?.className ?? classFromName ?? targetClassName ?? 'Kelas Umum',
      infographicIndexHint: inferInfographicNumber(cand.fileName),
      timestampWIB: firstTimed?.normalizedWib ?? null,
      timestampSource:
        nameDetails.length > 0
          ? 'document_text'
          : cand.zipMetaCandidate
          ? 'file_metadata'
          : 'missing',
      timestampCandidates: candTimestamps,
      kind: 'buffer',
      buffer: cand.buffer,
      mimeType: cand.mimeType,
      contextText: `File PDF: ${cand.fileName}`,
    });
  }

  // Best-effort DOCX resolution (never fail enqueue if quota is busy)
  if (docxSummaries.length > 0 && rosters.length > 0 && hasAnyReadyGeminiKey()) {
    const combinedRawText = docxSummaries.map((d) => d.rawText).join('\n\n');
    try {
      const resolved = await resolveAmbiguousDocxMappings(combinedRawText, units, rosters);
      for (const item of resolved) {
        const target = units[item.index];
        if (!target) continue;
        if (item.studentName) target.studentNameHint = item.studentName;
        if (item.className && (!targetClassName || target.classNameHint === 'Kelas Umum')) {
          target.classNameHint = item.className;
        }
        if (item.infographicIndex) target.infographicIndexHint = item.infographicIndex;
        if (item.timestampText && !target.timestampWIB) {
          const parsedDetail = parseTimestampDetailed(item.timestampText);
          if (parsedDetail.originalRaw) {
            target.timestampCandidates = [
              ...(target.timestampCandidates ?? []),
              {
                source: 'document_text (ekstraksi DOCX)',
                classification: parsedDetail.hasTime
                  ? 'DECLARED_SUBMISSION_TIME'
                  : 'UNKNOWN_OR_AMBIGUOUS_TIME',
                rawValue: parsedDetail.originalRaw,
                normalizedWib: parsedDetail.hasTime ? parsedDetail.normalizedWib : null,
                timezone: parsedDetail.originalTimezone,
                hasTime: parsedDetail.hasTime,
              },
            ];
            if (parsedDetail.hasTime && parsedDetail.normalizedWib) {
              target.timestampWIB = parsedDetail.normalizedWib;
              target.timestampSource = 'document_text';
            }
          }
        }
      }
    } catch {
      // Non-fatal
    }
  }

  // Build shared canonical URL duplicate index
  const studentsByCanonicalUrl = new Map<string, Set<string>>();
  for (const cAss of Object.values(existingAssessments)) {
    for (const st of cAss.students) {
      const stLower = st.name.trim().toLowerCase();
      for (const sub of st.submissions) {
        if (sub.sourceUrl) {
          const key = getCanonicalLinkKey(sub.sourceUrl);
          const set = studentsByCanonicalUrl.get(key) ?? new Set<string>();
          set.add(stLower);
          studentsByCanonicalUrl.set(key, set);
        }
      }
    }
  }
  for (const unit of units) {
    if (unit.kind === 'url' && unit.url) {
      const key = getCanonicalLinkKey(unit.url);
      const rosterMatch = matchStudentInRoster(
        unit.studentNameHint,
        rosters,
        unit.classNameHint
      );
      const stName = (rosterMatch?.studentName ?? unit.studentNameHint).trim().toLowerCase();
      if (!stName) continue;
      const set = studentsByCanonicalUrl.get(key) ?? new Set<string>();
      set.add(stName);
      studentsByCanonicalUrl.set(key, set);
    }
  }

  const resolveReportIdForUnit = (sourceFileName: string): string => {
    for (const [fName, rId] of reportIdByFileName.entries()) {
      if (
        sourceFileName === fName ||
        sourceFileName.startsWith(`${fName} → `) ||
        sourceFileName.startsWith(`${fName} [`)
      ) {
        return rId;
      }
    }
    return initialFileReports[0]?.id ?? crypto.randomUUID();
  };

  // Partition units by target class so every class gets its own concurrent background job card
  const unitsByClass = new Map<string, QueueUnitTask[]>();

  for (const unit of units) {
    const sourceReportId = resolveReportIdForUnit(unit.sourceFileName);
    let resolvedClass = targetClassName;

    if (!resolvedClass) {
      const matched = matchStudentInRoster(
        unit.studentNameHint,
        rosters,
        unit.classNameHint
      );
      if (matched) {
        resolvedClass = matched.className;
      } else if (unit.classNameHint && unit.classNameHint !== 'Kelas Umum') {
        const canonicalExisting = rosters.find(
          (r) => canonicalClassKey(r.className) === canonicalClassKey(unit.classNameHint)
        );
        resolvedClass = canonicalExisting?.className ?? unit.classNameHint;
      } else if (rosters.length === 1) {
        resolvedClass = rosters[0].className;
      } else {
        resolvedClass = 'Kelas Umum';
      }
    } else {
      const canonicalExisting = rosters.find(
        (r) => canonicalClassKey(r.className) === canonicalClassKey(resolvedClass!)
      );
      if (canonicalExisting) resolvedClass = canonicalExisting.className;
    }

    const bucket = unitsByClass.get(resolvedClass) ?? [];
    bucket.push({ unit, sourceReportId });
    unitsByClass.set(resolvedClass, bucket);
  }

  if (unitsByClass.size === 0) {
    const fallbackClass =
      targetClassName || (rosters.length === 1 ? rosters[0].className : 'Kelas Umum');
    unitsByClass.set(fallbackClass, []);
  }

  // Enrich & persist initial upload reports
  initialFileReports.forEach((rep, idx) => {
    const parseInfo = fileParseReports[idx];
    if (parseInfo) {
      rep.details = parseInfo.details ?? [];
      rep.summary = `${parseInfo.summary} · Mengantre di server latar belakang`;
      if (!parseInfo.ok && units.length === 0) {
        rep.status = 'error';
      }
    }
  });
  await saveUploadReports(uid, initialFileReports);

  const ws = getOrCreateWorkspaceQueue(uid);
  const sharedLinkCache = createLinkFetchCache();
  const createdNow = Date.now();
  const keysReady = hasAnyReadyGeminiKey();

  for (const [clsName, tasks] of unitsByClass.entries()) {
    const repStatsMap = new Map<
      string,
      {
        fileName: string;
        fileSize: number;
        fileType: string;
        role: 'assignment' | 'supplemental';
        uploadedAtWIB: string;
        detectedCount: number;
        verifiedCount: number;
        needReviewCount: number;
        zeroCount: number;
      }
    >();

    for (const rep of initialFileReports) {
      repStatsMap.set(rep.id, {
        fileName: rep.fileName,
        fileSize: rep.fileSize,
        fileType: rep.fileType,
        role: isSupplemental ? 'supplemental' : 'assignment',
        uploadedAtWIB: nowWib,
        detectedCount: 0,
        verifiedCount: 0,
        needReviewCount: 0,
        zeroCount: 0,
      });
    }

    const isEmptyImmediately = tasks.length === 0;
    const job: InternalGradingJob = {
      jobId: `job_${createdNow}_${crypto.randomBytes(3).toString('hex')}`,
      uid,
      className: clsName,
      isSupplemental,
      replaceExisting,
      ...(rubricId ? { rubricId } : {}),
      ...(rubricTitle ? { rubricTitle } : {}),
      fileNames: files.map((f) => f.originalname),
      reportIds: initialFileReports.map((r) => r.id),
      reportStats: repStatsMap,
      status: isEmptyImmediately
        ? 'completed'
        : keysReady
        ? 'queued'
        : 'waiting_quota_reset',
      statusMessage: isEmptyImmediately
        ? 'Tidak ada item tugas baru yang terdeteksi pada file ini.'
        : keysReady
        ? `Mengantre penilaian ${tasks.length} karya siswa...`
        : 'Menunggu Reset Kuota (Auto-Resume) — Pengecekan otomatis setiap 60 detik.',
      totalItems: tasks.length,
      completedItems: 0,
      successCount: 0,
      needReviewCount: 0,
      zeroCount: 0,
      startedAtMs: isEmptyImmediately ? createdNow : null,
      pausedAtMs: !isEmptyImmediately && !keysReady ? createdNow : null,
      totalPausedMs: 0,
      completedAtMs: isEmptyImmediately ? createdNow : null,
      pauseIntervals:
        !isEmptyImmediately && !keysReady ? [{ start: createdNow, end: null }] : [],
      nextAutoResumeAtMs: !isEmptyImmediately && !keysReady ? createdNow + QUOTA_CHECK_INTERVAL_MS : null,
      createdAtMs: createdNow,
      createdAtWIB: nowWib,
      lastUpdatedEpochMs: createdNow,
      remainingUnits: tasks,
      activeWorkers: 0,
      rosters,
      templateMeta: params.templateMeta ?? null,
      linkCache: sharedLinkCache,
      studentsByCanonicalUrl,
      cancelled: false,
    };

    ws.jobs.unshift(job);
    await saveGradingJobSnapshot(uid, serializeJobSummary(job, createdNow)).catch(() => {});
  }

  // Keep in-memory list capped cleanly
  if (ws.jobs.length > 40) {
    ws.jobs = ws.jobs.filter(
      (j, idx) =>
        idx < 30 ||
        j.status === 'running' ||
        j.status === 'queued' ||
        j.status === 'waiting_quota_reset'
    );
  }

  if (ws.jobs.some((j) => j.status === 'waiting_quota_reset')) {
    ensureQuotaRecoveryMonitor(uid);
  }
  scheduleQueuePump(uid);

  const snapshot = await getWorkspaceJobsSnapshot(uid);
  return {
    ...snapshot,
    fileReports: initialFileReports,
  };
}

export async function runSingleSubmissionReplacement(params: {
  uid: string;
  className: string;
  studentKey: string;
  submissionId: string;
  file?: { originalname: string; buffer: Buffer; mimetype: string };
  sourceUrl?: string;
  infographicIndex?: 1 | 2 | 3;
  rubricId?: string;
}): Promise<
  | { mode: 'immediate'; assessment: ClassAssessment }
  | { mode: 'queued'; jobs: GradingJobSummary[]; benchmark: GlobalQueueBenchmark }
> {
  const {
    uid,
    className,
    studentKey,
    submissionId,
    file,
    sourceUrl,
    infographicIndex,
    rubricId,
  } = params;

  const clsAssessment = await loadSingleClassAssessment(uid, className);
  if (!clsAssessment) {
    throw new Error(`Kelas "${className}" tidak ditemukan.`);
  }

  const sanitizedKey = studentKey.trim().replace(/[^a-zA-Z0-9_-]+/g, '_').replace(/^_+|_+$/g, '');
  const student = clsAssessment.students.find((st) => {
    const docKey = `${st.no}_${st.name}`.replace(/[^a-zA-Z0-9_-]+/g, '_').replace(/^_+|_+$/g, '');
    const normName = st.name
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')
      .slice(0, 80);
    const paddedKey = `${String(st.no || 0).padStart(3, '0')}_${normName}`;
    return (
      docKey === studentKey ||
      docKey === sanitizedKey ||
      paddedKey === studentKey ||
      st.name.toLowerCase() === studentKey.toLowerCase()
    );
  });

  if (!student) {
    throw new Error(`Siswa tidak ditemukan di kelas ${className}.`);
  }

  const existingSub = student.submissions.find((s) => s.id === submissionId);
  if (!existingSub) {
    throw new Error('Dokumen tugas yang akan diperbarui tidak ditemukan pada siswa ini.');
  }

  const rosters = await loadAllRosters(uid);
  const effectiveInfIndex: 1 | 2 | 3 = infographicIndex ?? existingSub.infographicIndex ?? 1;
  const targetReportId = existingSub.sourceReportId || crypto.randomUUID();

  let unit: ExtractedAssignmentUnit;
  if (file) {
    const preprocessed = await preprocessFilesForPptx([file]);
    const unpacked = await unpackAssignmentFiles(
      preprocessed,
      rosters.map((r) => r.className),
      rosters,
      clsAssessment.className
    );
    const firstUnit = unpacked.units[0];
    const mappedTsSource: 'document_text' | 'file_metadata' | 'missing' =
      existingSub.timestampSource === 'document_text' ||
      existingSub.timestampSource === 'file_metadata'
        ? existingSub.timestampSource
        : 'missing';
    if (firstUnit) {
      unit = {
        ...firstUnit,
        studentNameHint: student.name,
        classNameHint: clsAssessment.className,
        infographicIndexHint: effectiveInfIndex,
      };
    } else if (unpacked.pdfCandidates[0]) {
      const cand = unpacked.pdfCandidates[0];
      unit = {
        sourceFileName: cand.fileName,
        studentNameHint: student.name,
        classNameHint: clsAssessment.className,
        infographicIndexHint: effectiveInfIndex,
        timestampWIB: existingSub.submissionTimestampWIB,
        timestampSource: mappedTsSource,
        timestampCandidates: existingSub.timestampCandidates,
        kind: 'buffer',
        buffer: cand.buffer,
        mimeType: cand.mimeType,
        contextText: `File PDF pengganti: ${cand.fileName}`,
      };
    } else {
      unit = {
        sourceFileName: file.originalname,
        studentNameHint: student.name,
        classNameHint: clsAssessment.className,
        infographicIndexHint: effectiveInfIndex,
        timestampWIB: existingSub.submissionTimestampWIB ?? formatNowWIB(),
        timestampSource: mappedTsSource === 'missing' ? 'file_metadata' : mappedTsSource,
        kind: 'buffer',
        buffer: file.buffer,
        mimeType: file.mimetype,
        contextText: `Penggantian dokumen oleh guru (${file.originalname})`,
      };
    }
  } else if (sourceUrl && sourceUrl.trim()) {
    const trimmedUrl = sourceUrl.trim();
    const mappedUrlTsSource: 'document_text' | 'file_metadata' | 'missing' =
      existingSub.timestampSource === 'document_text' ||
      existingSub.timestampSource === 'file_metadata'
        ? existingSub.timestampSource
        : 'missing';
    unit = {
      sourceFileName: existingSub.sourceFileName || `Link_Tugas_${student.name}`,
      studentNameHint: student.name,
      classNameHint: clsAssessment.className,
      infographicIndexHint: effectiveInfIndex,
      timestampWIB: existingSub.submissionTimestampWIB,
      timestampSource: mappedUrlTsSource,
      timestampCandidates: existingSub.timestampCandidates,
      kind: 'url',
      url: trimmedUrl,
      contextText: `Link pengganti oleh guru: ${trimmedUrl}`,
    };
  } else {
    throw new Error('Wajib melampirkan file baru atau tautan Drive/Canva baru.');
  }

  let validatedRubric: RubricDefinition | undefined;
  if (rubricId) {
    const rawRubric = await loadSingleRubric(uid, rubricId);
    validatedRubric = validateRubricInput(rawRubric);
  }

  const task: QueueUnitTask = {
    unit,
    sourceReportId: targetReportId,
    replaceSubmissionId: submissionId,
    forcedInfographicIndex: effectiveInfIndex,
    forcedStudentName: student.name,
  };

  try {
    const evaluated = await evaluateSingleUnitTask({
      uid,
      task,
      rosters,
      templateMeta: clsAssessment.templateMeta ?? null,
      linkCache: createLinkFetchCache(),
      studentsByCanonicalUrl: new Map(),
      rubric: validatedRubric,
      preferredClassName: clsAssessment.className,
    });

    const saved = await saveSingleStudentSubmissionRealtime({
      uid,
      className: clsAssessment.className,
      roster: rosters.find((r) => r.className === clsAssessment.className),
      templateMeta: clsAssessment.templateMeta ?? null,
      targetStudentName: student.name,
      submission: evaluated.item,
      replaceSubmissionId: submissionId,
      isSupplemental: true,
    });

    return { mode: 'immediate', assessment: saved.assessment };
  } catch (err) {
    if (err instanceof AllKeysExhaustedError) {
      // Queue single-slot replacement cleanly into waiting_quota_reset so auto-resume completes it
      const ws = getOrCreateWorkspaceQueue(uid);
      const now = Date.now();
      const job: InternalGradingJob = {
        jobId: `job_${now}_${crypto.randomBytes(3).toString('hex')}`,
        uid,
        className: clsAssessment.className,
        isSupplemental: true,
        replaceExisting: false,
        ...(rubricId ? { rubricId } : {}),
        ...(validatedRubric ? { rubricTitle: validatedRubric.title } : {}),
        fileNames: [unit.sourceFileName],
        reportIds: [targetReportId],
        reportStats: new Map(),
        status: 'waiting_quota_reset',
        statusMessage: err.message,
        totalItems: 1,
        completedItems: 0,
        successCount: 0,
        needReviewCount: 0,
        zeroCount: 0,
        startedAtMs: now,
        pausedAtMs: now,
        totalPausedMs: 0,
        completedAtMs: null,
        pauseIntervals: [{ start: now, end: null }],
        nextAutoResumeAtMs: now + QUOTA_CHECK_INTERVAL_MS,
        createdAtMs: now,
        createdAtWIB: formatNowWIB(),
        startedAtWIB: formatNowWIB(),
        lastUpdatedEpochMs: now,
        remainingUnits: [task],
        activeWorkers: 0,
        rosters,
        templateMeta: clsAssessment.templateMeta ?? null,
        linkCache: createLinkFetchCache(),
        studentsByCanonicalUrl: new Map(),
        cancelled: false,
      };
      ws.jobs.unshift(job);
      ensureQuotaRecoveryMonitor(uid);
      await saveGradingJobSnapshot(uid, serializeJobSummary(job, now)).catch(() => {});
      const snap = await getWorkspaceJobsSnapshot(uid);
      return { mode: 'queued', jobs: snap.jobs, benchmark: snap.benchmark };
    }
    throw err;
  }
}

export async function getWorkspaceJobsSnapshot(uid: string): Promise<{
  jobs: GradingJobSummary[];
  benchmark: GlobalQueueBenchmark;
  geminiRotation: ReturnType<typeof getGeminiRotationStats>;
}> {
  const ws = getOrCreateWorkspaceQueue(uid);
  const now = Date.now();

  if (!ws.hydratedFromDb && ws.jobs.length === 0) {
    ws.hydratedFromDb = true;
    const saved = await loadGradingJobsForWorkspace(uid);
    for (const s of saved) {
      // Any persisted job that was 'running'/'queued' before a process restart stays visible as completed/cancelled summary
      const normalizedStatus: GradingJobStatus =
        s.status === 'running' || s.status === 'queued' || s.status === 'waiting_quota_reset'
          ? 'cancelled'
          : s.status;
      ws.jobs.push({
        jobId: s.jobId,
        uid,
        className: s.className,
        isSupplemental: Boolean(s.isSupplemental),
        replaceExisting: Boolean(s.replaceExisting),
        rubricId: s.rubricId,
        rubricTitle: s.rubricTitle,
        fileNames: Array.isArray(s.fileNames) ? s.fileNames : [],
        reportIds: [],
        reportStats: new Map(),
        status: normalizedStatus,
        statusMessage:
          normalizedStatus === 'cancelled' && s.status !== 'cancelled'
            ? 'Sesi server sebelumnya dimulai ulang sebelum selesai.'
            : s.statusMessage,
        totalItems: s.totalItems,
        completedItems: s.completedItems,
        successCount: s.successCount,
        needReviewCount: s.needReviewCount,
        zeroCount: s.zeroCount,
        startedAtMs: s.startedAtMs,
        pausedAtMs: null,
        totalPausedMs: s.totalPausedMs,
        completedAtMs: s.completedAtMs ?? now,
        pauseIntervals: [],
        nextAutoResumeAtMs: null,
        createdAtMs: s.createdAtMs,
        createdAtWIB: s.createdAtWIB,
        startedAtWIB: s.startedAtWIB,
        completedAtWIB: s.completedAtWIB,
        lastUpdatedEpochMs: s.lastUpdatedEpochMs,
        remainingUnits: [],
        activeWorkers: 0,
        rosters: [],
        templateMeta: null,
        linkCache: createLinkFetchCache(),
        studentsByCanonicalUrl: new Map(),
        cancelled: normalizedStatus === 'cancelled',
      });
    }
  }

  const summaries = ws.jobs.map((j) => serializeJobSummary(j, now));
  const benchmark = computeGlobalBenchmark(summaries, ws.jobs, now);
  return {
    jobs: summaries,
    benchmark,
    geminiRotation: getGeminiRotationStats(),
  };
}

export async function cancelWorkspaceJob(
  uid: string,
  jobId: string
): Promise<{ jobs: GradingJobSummary[]; benchmark: GlobalQueueBenchmark }> {
  const ws = getOrCreateWorkspaceQueue(uid);
  const job = ws.jobs.find((j) => j.jobId === jobId);
  if (job && (job.status === 'queued' || job.status === 'running' || job.status === 'waiting_quota_reset')) {
    const now = Date.now();
    job.cancelled = true;
    job.remainingUnits = [];
    closePauseInterval(job, now);
    job.nextAutoResumeAtMs = null;
    if (job.activeWorkers === 0) {
      await finalizeCompletedJob(uid, job);
    } else {
      job.status = 'cancelled';
      job.statusMessage = 'Membatalkan tugas...';
      job.lastUpdatedEpochMs = now;
    }
  }
  const snap = await getWorkspaceJobsSnapshot(uid);
  return { jobs: snap.jobs, benchmark: snap.benchmark };
}

export async function clearCompletedWorkspaceJobs(
  uid: string
): Promise<{ jobs: GradingJobSummary[]; benchmark: GlobalQueueBenchmark }> {
  const ws = getOrCreateWorkspaceQueue(uid);
  const toDelete = ws.jobs.filter(
    (j) => j.status === 'completed' || j.status === 'cancelled'
  );
  ws.jobs = ws.jobs.filter(
    (j) => j.status === 'queued' || j.status === 'running' || j.status === 'waiting_quota_reset'
  );
  await Promise.all(toDelete.map((j) => deleteGradingJobDoc(uid, j.jobId)));
  const snap = await getWorkspaceJobsSnapshot(uid);
  return { jobs: snap.jobs, benchmark: snap.benchmark };
}
