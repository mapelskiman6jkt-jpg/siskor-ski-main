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

export type AccessibilityStatus = 'verified' | 'restricted' | 'broken' | 'unverified';
export type EligibilityStatus =
  | 'graded'
  | 'zero_no_link_or_timestamp'
  | 'empty_deadline_missed'
  | 'empty_not_verified'
  | 'empty_missing';

export interface SubmissionItem {
  id: string;
  sourceFileName: string;
  studentNameRaw: string;
  matchedStudentName: string | null;
  className: string;
  infographicIndex: 1 | 2 | 3;
  submissionTimestampWIB: string | null;
  timestampDisplayWIB: string;
  timestampSource: 'document_text' | 'file_metadata' | 'gdrive_api' | 'manual' | 'missing';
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
  originalityScore: number | null;
  themeRelevanceScore: number | null;
  rawAiOriginalityScore?: number | null;
  rawAiThemeRelevanceScore?: number | null;
  eligibilityStatus: EligibilityStatus;
  deadlineNote: string;
  zeroReason?: string;
  aiFeedback: string;
  observedVisualElements?: string;
  visualPreviewDataUrl?: string;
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
}

export interface ClassAssessment {
  className: string;
  homeroomTeacher?: string;
  students: StudentGradeRow[];
  templateMeta?: TemplateSchema;
  updatedAtWIB: string;
  sourceDocs: UploadedFileReport[];
}
