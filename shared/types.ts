import type { CriterionScoreResult, RubricDefinition } from './rubricTypes.ts';

export type FileProcessStatus = 'success' | 'partial' | 'error';

export type ExportVersion = 'guru' | 'siswa';
export type ExportFormat = 'docx' | 'xlsx' | 'pdf';

export interface UploadedFileReport {
  id: string;
  fileName: string;
  fileSize: number;
  fileType: string;
  role: 'roster_template' | 'assignment' | 'supplemental' | 'asas';
  status: FileProcessStatus;
  summary: string;
  details?: string[];
  classesDetected?: string[];
  studentsDetected?: number;
  submissionsDetected?: number;
  uploadedAtWIB: string;
}

export interface StudentEntry {
  no: number;
  name: string;
  nis?: string;
  initialAsasScore?: number | null;
}

export interface TemplateSchema {
  sourceFileName: string;
  titleLines: string[];
  homeroomTeacher?: string;
  tableHeaders: string[];
  otherTaskColumns: string[];
  extraCriteriaNotes: string[];
  hasInfographicColumns: boolean;
}

export interface ClassRoster {
  className: string;
  homeroomTeacher?: string;
  students: StudentEntry[];
  templateMeta?: TemplateSchema;
}

export type AiStatus = 'graded' | 'unreadable' | 'invalid_response' | 'api_error';
export type AccessibilityStatus = 'verified' | 'restricted' | 'broken' | 'unverified';
export type EligibilityStatus =
  | 'graded'
  | 'zero_no_link_or_timestamp'
  | 'zero_deadline_late'
  | 'empty_deadline_missed'
  | 'empty_not_verified'
  | 'empty_missing';

export type TimestampClassification =
  | 'VERIFIED_SUBMISSION_TIME'
  | 'DOCUMENT_CREATED_TIME'
  | 'DOCUMENT_MODIFIED_TIME'
  | 'ACCESS_TIME'
  | 'DECLARED_SUBMISSION_TIME'
  | 'UNKNOWN_OR_AMBIGUOUS_TIME';

export interface TimestampCandidate {
  source: string;
  classification: TimestampClassification;
  rawValue: string;
  normalizedWib: string | null;
  timezone?: string | null;
  hasTime: boolean;
  note?: string;
}

export interface SubmissionItem {
  id: string;
  /** Legacy React submission fields retained for backward-compatible workspace hydration. */
  fileName?: string;
  submittedAtWIB?: string;
  isLate?: boolean;
  score?: number | null;
  notes?: string;
  sourceFileName: string;
  studentNameRaw: string;
  matchedStudentName: string | null;
  className: string;
  infographicIndex: 1 | 2 | 3;
  submissionTimestampWIB: string | null;
  timestampDisplayWIB: string;
  timestampSource: 'document_text' | 'file_metadata' | 'gdrive_api' | 'manual' | 'missing';
  timestampClassification?: TimestampClassification;
  timestampConfidence?: 'high' | 'medium' | 'low' | 'conflict' | 'missing';
  timestampOriginalRaw?: string | null;
  timestampOriginalTimezone?: string | null;
  timestampEvidence?: string;
  timestampStatusReason?: string;
  timestampCandidates?: TimestampCandidate[];
  contentType: 'image' | 'pdf' | 'gdrive' | 'canva' | 'url' | 'docx_embedded' | 'text' | 'no_link';
  workType?: 'infographic' | 'document';
  sourceUrl?: string;
  cleanCanonicalUrl?: string;
  gdriveFileId?: string;
  isDuplicateLink?: boolean;
  duplicateWithStudent?: string;
  accessibilityStatus: AccessibilityStatus;
  accessStatus?: 'verified' | 'locked_private' | 'not_found_404' | 'broken_empty' | 'no_link';
  accessibilityNote: string;
  aiStatus?: AiStatus;
  originalityScore: number | null;
  themeRelevanceScore: number | null;
  rawAiOriginalityScore?: number | null;
  rawAiThemeRelevanceScore?: number | null;
  eligibilityStatus: EligibilityStatus;
  deadlineNote: string;
  zeroReason?: string;
  verificationNote?: string;
  aiFeedback: string;
  observedVisualElements?: string;
  visualPreviewDataUrl?: string;
  submissionId?: string;
  actorUid?: string;
  rubricId?: string;
  rubricVersion?: number;
  rubricSnapshot?: RubricDefinition;
  criterionScores?: CriterionScoreResult[];
  reasoning?: string;
  evidence?: string;
  weightedTotal?: number;
  finalScore?: number | null;
  gradedAt?: string;
  similarityScore?: number;
  similarityMatchWith?: string | null;
  similarityDetails?: string;
  isDesignPlagiarism?: boolean;
  sourceReportId?: string;
}

export interface StudentGradeRow {
  no: number;
  name: string;
  nis?: string;
  // 6 granular infographic components (80-95, or 0 when missing link/timestamp, or null when deadline missed/not submitted)
  inf1Orig: number | null;
  inf1Theme: number | null;
  inf2Orig: number | null;
  inf2Theme: number | null;
  inf3Orig: number | null;
  inf3Theme: number | null;
  // Combined score per infographic = avg(Orig, Theme)
  inf1Score: number | null;
  inf2Score: number | null;
  inf3Score: number | null;
  // Nilai ATS = rata-rata nilai infografis (terisi otomatis jika rata-rata infografis terisi)
  atsScore: number | null;
  // Nilai ASAS (dari Kolom Input 3)
  asasScore: number | null;
  asasSourceFile?: string;
  // Nilai Rata2 (Raport Guru) = rata-rata nilai tugas infografis & ASAS
  raportAverage: number | null;
  infographicDescription?: string;
  submissions: SubmissionItem[];
  deadlineSummary: string;
  isSupplementalUpdated?: boolean;
  primaryLink?: string;
  workTypeSummary?: 'Infografis' | 'Dokumen' | 'Campuran' | 'Tidak Ada';
  latestUploadDateWIB?: string;
  zeroReasonSummary?: string;
  verificationNoteSummary?: string;
}

export interface ManualSubmissionTimestampPatch {
  submissionId: string;
  action: 'set_manual' | 'confirm_existing' | 'clear_timestamp';
  submissionTimestampWIB?: string | null;
}

export interface ClassAssessment {
  className: string;
  homeroomTeacher?: string;
  students: StudentGradeRow[];
  templateMeta?: TemplateSchema;
  updatedAtWIB: string;
  sourceDocs: UploadedFileReport[];
  version?: number;
}

export type GeminiKeyStatus = 'ready' | 'cooldown_minute' | 'daily_exhausted' | 'invalid';

export interface GeminiKeyPoolEntry {
  index: number;
  label: string;
  status: GeminiKeyStatus;
  remainingCooldownSec: number | null;
  successCount: number;
  consecutiveRateLimits: number;
  lastErrorReason?: string;
}

export interface GeminiRotationStats {
  totalKeys: number;
  availableKeys: number;
  coolingKeys: number;
  dailyExhaustedKeys: number;
  invalidKeys: number;
  nextRecoverySec: number | null;
  keys: GeminiKeyPoolEntry[];
}

export type GradingJobStatus =
  | 'queued'
  | 'running'
  | 'waiting_quota_reset'
  | 'completed'
  | 'cancelled';

export interface GradingJobSummary {
  jobId: string;
  className: string;
  isSupplemental: boolean;
  replaceExisting: boolean;
  rubricId?: string;
  rubricTitle?: string;
  fileNames: string[];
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
  netDurationMs: number;
  grossDurationMs: number;
  nextAutoResumeAtMs: number | null;
  createdAtMs: number;
  createdAtWIB: string;
  startedAtWIB?: string;
  completedAtWIB?: string;
  lastUpdatedEpochMs: number;
}

export interface GlobalQueueBenchmark {
  totalJobs: number;
  queuedJobs: number;
  runningJobs: number;
  pausedJobs: number;
  completedJobs: number;
  totalItems: number;
  completedItems: number;
  overallStatus: 'idle' | 'running' | 'waiting_quota_reset' | 'completed';
  startedAtMs: number | null;
  completedAtMs: number | null;
  totalPausedMs: number;
  netDurationMs: number;
  grossDurationMs: number;
  nextAutoResumeAtMs: number | null;
}

