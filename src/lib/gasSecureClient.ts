import { getFreshIdToken } from './firebaseClient';

export type GasSecureAction =
  | 'ping'
  | 'identity_self'
  | 'tenant_context'
  | 'school_membership_self'
  | 'school_invite_create'
  | 'school_invite_list'
  | 'school_invite_regenerate'
  | 'school_invite_revoke'
  | 'school_invite_redeem'
  | 'student_activation_issue'
  | 'student_activation_redeem'
  | 'school_roster_preview'
  | 'school_roster_import_create'
  | 'school_roster_import_list'
  | 'school_roster_import_get'
  | 'school_roster_import_correct'
  | 'school_roster_import_decide'
  | 'school_roster_import_publish'
  | 'school_roster_activation_candidates'
  | 'tenant_tasks_submissions'
  | 'grade_update'
  // --- Tahap 4: Rubrik, Detail Siswa, Bukti & Antrean Penilaian ---
  | 'rubric_list'
  | 'rubric_get'
  | 'rubric_create'
  | 'rubric_update'
  | 'rubric_delete'
  | 'student_detail_get'
  | 'student_recalculate'
  | 'submission_replace'
  | 'submission_delete'
  | 'submission_assign_unmatched'
  | 'grading_job_enqueue'
  | 'grading_job_status'
  | 'class_ai_command'
  | 'class_delete'
  | 'isolation_test_write'
  | 'isolation_test_read'
  | 'isolation_test_cleanup';

export interface GasSecureEnvelope {
  action: 'secure_v2';
  secureAction: GasSecureAction;
  [key: string]: unknown;
}

export class GasSecureError extends Error {
  code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = 'GasSecureError';
    this.code = code;
  }
}

function getGasUrl(override?: string): string {
  const url = String(
    override || (import.meta as any)?.env?.VITE_GAS_WEB_APP_URL || ''
  ).trim();

  if (!url) {
    throw new GasSecureError(
      'GAS_URL_NOT_CONFIGURED',
      'URL Web App Google Apps Script belum diatur pada konfigurasi frontend.'
    );
  }

  if (!/^https:\/\/script\.google\.com\/macros\/s\/[^/]+\/exec(?:\?.*)?$/.test(url)) {
    throw new GasSecureError(
      'GAS_URL_INVALID',
      'URL GAS harus berupa URL Web App resmi yang berakhiran /exec.'
    );
  }

  return url;
}

/**
 * Prevent caller payloads from replacing protocol fields or the verified token.
 * This also prevents accidental use of this helper to impersonate another action.
 */
function validatePayload(payload: Record<string, unknown>): void {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new GasSecureError('GAS_PAYLOAD_INVALID', 'Payload GAS harus berupa objek.');
  }

  const reserved = ['action', 'secureAction', 'idToken'];
  const attempted = reserved.find((key) =>
    Object.prototype.hasOwnProperty.call(payload, key)
  );

  if (attempted) {
    throw new GasSecureError(
      'GAS_RESERVED_FIELD',
      'Payload tidak boleh mengirim atau mengganti field protokol: ' + attempted
    );
  }
}

async function sendGasRequest<T>(
  secureAction: GasSecureAction,
  payload: Record<string, unknown> = {},
  includeToken = true,
  forceRefresh = false,
  gasUrlOverride?: string
): Promise<T> {
  validatePayload(payload);

  const url = getGasUrl(gasUrlOverride);
  const idToken = includeToken ? await getFreshIdToken(forceRefresh) : undefined;

  // Protocol fields are assigned after payload and cannot be overridden by it.
  const body: GasSecureEnvelope = {
    ...payload,
    action: 'secure_v2',
    secureAction,
    ...(idToken ? { idToken } : {}),
  };

  let response: Response;
  try {
    response = await fetch(url, {
      method: 'POST',
      redirect: 'follow',
      credentials: 'omit',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify(body),
    });
  } catch {
    throw new GasSecureError(
      'GAS_TRANSPORT_FAILED',
      'Browser tidak dapat membaca respons GAS. Periksa izin Web App dan dukungan CORS/redirect Google Apps Script.'
    );
  }

  let result: any;
  try {
    result = await response.json();
  } catch {
    throw new GasSecureError(
      'GAS_RESPONSE_NOT_JSON',
      'GAS tidak mengembalikan JSON yang dapat dibaca browser. Integrasi belum boleh diaktifkan.'
    );
  }

  if (!response.ok) {
    throw new GasSecureError(
      'GAS_HTTP_ERROR',
      'Permintaan ke GAS gagal dengan HTTP ' + response.status + '.'
    );
  }

  if (result?.ok === false) {
    const code = String(result?.error?.code || 'GAS_REQUEST_REJECTED');

    if (code === 'UNAUTHENTICATED' && includeToken && !forceRefresh) {
      return sendGasRequest<T>(
        secureAction,
        payload,
        includeToken,
        true,
        gasUrlOverride
      );
    }

    throw new GasSecureError(
      code,
      String(result?.error?.message || 'GAS menolak permintaan.')
    );
  }

  return result as T;
}

/** Smoke test transport; does not read or modify school data. */
export function pingGasSecure(): Promise<any> {
  return sendGasRequest('ping', {}, false);
}

/** Return only the caller's own verified Firebase identity; no UID is accepted from the caller. */
export function getGasIdentitySelf<T = any>(): Promise<T> {
  return sendGasRequest<T>('identity_self');
}

/** Resolve school membership from the verified Firebase ID token. */
export function getGasTenantContext<T = any>(schoolId: string): Promise<T> {
  if (!schoolId.trim()) {
    throw new GasSecureError('SCHOOL_ID_REQUIRED', 'School ID wajib diisi.');
  }
  return sendGasRequest<T>('tenant_context', { schoolId });
}

/** Read only tasks/submissions already linked to the verified tenant. */
export function getGasTenantTasksAndSubmissions<T = any>(
  schoolId: string
): Promise<T> {
  if (!schoolId.trim()) {
    throw new GasSecureError('SCHOOL_ID_REQUIRED', 'School ID wajib diisi.');
  }
  return sendGasRequest<T>('tenant_tasks_submissions', { schoolId });
}

/** Grade mutation is server-authorized and audited; callers must supply the idempotency requestId. */
export function updateGasTenantGrade<T = any>(
  schoolId: string,
  input: Record<string, unknown>
): Promise<T> {
  if (!schoolId.trim()) {
    throw new GasSecureError('SCHOOL_ID_REQUIRED', 'School ID wajib diisi.');
  }
  if (!String(input.requestId || '').trim()) {
    throw new GasSecureError(
      'REQUEST_ID_REQUIRED',
      'requestId idempotensi wajib diisi.'
    );
  }
  return sendGasRequest<T>('grade_update', { ...input, schoolId });
}

/** Test-only isolated workspace access; requires an explicit separate GAS deployment URL. */
export function runGasIsolationTest<T = any>(
  operation:
    | 'isolation_test_write'
    | 'isolation_test_read'
    | 'isolation_test_cleanup',
  payload: Record<string, unknown>,
  gasUrl: string
): Promise<T> {
  if (!gasUrl.trim()) {
    throw new GasSecureError(
      'GAS_TEST_URL_REQUIRED',
      'Masukkan URL deployment GAS khusus pengujian.'
    );
  }
  return sendGasRequest<T>(operation, payload, true, false, gasUrl.trim());
}

export type GasSchoolMembership = { schoolId: string; schoolName: string; role: 'school_admin' | 'teacher' | 'student' };
export type GasSchoolInvite = { inviteId: string; role: 'teacher' | 'student'; status: string; createdAt: string | null; expiresAt: string | null; maxUses: number; useCount: number; version: number };
export type GasSchoolInviteLink = { inviteId: string; schoolId: string; schoolName: string; role: string; url: string; expiresAt: string; maxUses?: number };

/** Resolve only the membership belonging to the verified caller. */
export function getGasSchoolMembershipSelf(): Promise<{ ok: boolean; data: GasSchoolMembership; error?: { code?: string; message?: string } }> {
  return sendGasRequest('school_membership_self');
}
export function listGasSchoolInvites(): Promise<{ ok: boolean; data: GasSchoolInvite[]; error?: { code?: string; message?: string } }> {
  return sendGasRequest('school_invite_list');
}
export function createGasSchoolInvite(input: { role: 'teacher'; expiresInDays: number; maxUses: number }): Promise<{ ok: boolean; data: GasSchoolInviteLink; error?: { code?: string; message?: string } }> {
  return sendGasRequest('school_invite_create', input);
}
export function regenerateGasSchoolInvite(inviteId: string): Promise<{ ok: boolean; data: GasSchoolInviteLink; error?: { code?: string; message?: string } }> {
  return sendGasRequest('school_invite_regenerate', { inviteId });
}
export function revokeGasSchoolInvite(inviteId: string): Promise<{ ok: boolean; data: { inviteId: string; status: string }; error?: { code?: string; message?: string } }> {
  return sendGasRequest('school_invite_revoke', { inviteId });
}
export function redeemGasSchoolInvite(inviteId: string, token: string): Promise<{ ok: boolean; data: { schoolId: string; schoolName?: string; role: string; alreadyMember: boolean }; error?: { code?: string; message?: string } }> {
  return sendGasRequest('school_invite_redeem', { inviteId, token });
}
export function issueGasStudentActivationCode(studentId: string, confirmRosterIdentity: true): Promise<{ ok: boolean; data: { studentId: string; code: string; expiresAt: string; oneTimeDisplay: boolean }; error?: { code?: string; message?: string } }> {
  return sendGasRequest('student_activation_issue', { studentId, confirmRosterIdentity });
}
export function redeemGasStudentActivationCode(code: string): Promise<{ ok: boolean; data: { schoolId: string; schoolName: string; studentId: string; role: string }; error?: { code?: string; message?: string } }> {
  return sendGasRequest('student_activation_redeem', { code });
}


export type GasRosterPreview = {
  ok: boolean; mode: 'read_only_preview'; canWriteFirestore: false; canIssueActivationCodes: false;
  requiresSchoolAdminApproval: true; classes: Array<{sourceIndex:number;className:string;normalizedClassKey:string;status:string;students:Array<{rowIndex:number;no:number;name:string;nis:string|null;normalizedNis:string|null;status:string;issues:string[]}>;issues:string[]}>;
  errors: string[]; summary: {classCount:number;studentCount:number;invalidClassCount:number;invalidStudentCount:number;duplicateNisCount:number;duplicateStudentNumberCount:number};
};
export type GasRosterImportListItem = {importId:string;status:string;createdAt:string|null;createdByUid:string;classCount:number;rowCount:number;summary:GasRosterPreview['summary']|null};
export type GasRosterImportDetail = {importId:string;status:string;createdAt:string|null;createdByUid:string;summary:GasRosterPreview['summary'];preview:GasRosterPreview;correctionRevision:number;sourcePreviewAvailable:boolean;correctionHistory:Array<{revision:number;correctedByUid:string;correctedAt:string|null;payloadHash:string}>;approval:any;rejection:any;published:any};
export type GasRosterImportCreated = {importId:string;status:string;alreadyCreated:boolean;createdAt:string;summary:GasRosterPreview['summary']};
export function previewGasSchoolRoster(rosters: unknown): Promise<{ok:boolean;data:GasRosterPreview;error?:{code?:string;message?:string}}> {
  return sendGasRequest('school_roster_preview',{rosters});
}
export function createGasSchoolRosterImport(rosters: unknown,idempotencyKey:string): Promise<{ok:boolean;data:GasRosterImportCreated;error?:{code?:string;message?:string}}> {
  return sendGasRequest('school_roster_import_create',{rosters,idempotencyKey});
}
export function listGasSchoolRosterImports(): Promise<{ok:boolean;data:GasRosterImportListItem[];error?:{code?:string;message?:string}}> {
  return sendGasRequest('school_roster_import_list');
}
export function getGasSchoolRosterImport(importId:string): Promise<{ok:boolean;data:GasRosterImportDetail;error?:{code?:string;message?:string}}> {
  return sendGasRequest('school_roster_import_get',{importId});
}
export function correctGasSchoolRosterImport(importId:string,expectedRevision:number,rosters:unknown): Promise<{ok:boolean;data:{importId:string;status:string;correctionRevision:number;summary:GasRosterPreview['summary']};error?:{code?:string;message?:string}}> {
  return sendGasRequest('school_roster_import_correct',{importId,expectedRevision,rosters});
}
export function decideGasSchoolRosterImport(importId:string,decision:'approved'|'rejected',reason=''): Promise<{ok:boolean;data:{importId:string;status:string;decidedAt:string};error?:{code?:string;message?:string}}> {
  return sendGasRequest('school_roster_import_decide',{importId,decision,reason});
}

export function publishGasSchoolRosterImport(importId:string): Promise<{ok:boolean;data:{importId:string;status:string;alreadyPublished:boolean;classCount:number;studentCount:number};error?:{code?:string;message?:string}}> {
  return sendGasRequest('school_roster_import_publish',{importId});
}

export type GasRosterActivationCandidate = {studentId:string;displayName:string;className:string;activationStatus:string;identityStatus:string};
export function listGasSchoolRosterActivationCandidates(): Promise<{ok:boolean;data:GasRosterActivationCandidate[];error?:{code?:string;message?:string}}> {
  return sendGasRequest('school_roster_activation_candidates');
}

/**
 * Tahap 4 secure_v2 contracts.
 * schoolId sengaja tidak tersedia pada argumen frontend: tenant ditentukan
 * oleh GAS dari Firebase ID token + membership terverifikasi.
 */
export type GasMutationRequest = {
  /** Wajib unik per operasi logis untuk idempotensi dan audit. */
  requestId: string;
};

function requireRequestId(input: { requestId: string }): void {
  if (!String(input?.requestId || '').trim()) {
    throw new GasSecureError('REQUEST_ID_REQUIRED', 'requestId idempotensi wajib diisi.');
  }
}

export type GasRubricRecord = {
  rubricId: string;
  name: string;
  description?: string;
  criteria: Array<{ criterionId: string; name: string; description?: string; weight: number; [key: string]: unknown }>;
  visibility?: 'private' | 'school';
  version?: number;
  [key: string]: unknown;
};

export function listGasRubrics<T = GasRubricRecord[]>(): Promise<T> {
  return sendGasRequest<T>('rubric_list');
}
export function getGasRubric<T = GasRubricRecord>(rubricId: string): Promise<T> {
  return sendGasRequest<T>('rubric_get', { rubricId });
}
export function createGasRubric<T = GasRubricRecord>(
  input: GasMutationRequest & Omit<GasRubricRecord, 'rubricId' | 'version'>
): Promise<T> {
  requireRequestId(input);
  return sendGasRequest<T>('rubric_create', input as Record<string, unknown>);
}
export function updateGasRubric<T = GasRubricRecord>(
  input: GasMutationRequest & GasRubricRecord
): Promise<T> {
  requireRequestId(input);
  return sendGasRequest<T>('rubric_update', input as Record<string, unknown>);
}
export function deleteGasRubric<T = { rubricId: string; deleted: boolean }>(
  input: GasMutationRequest & { rubricId: string; expectedVersion?: number }
): Promise<T> {
  requireRequestId(input);
  return sendGasRequest<T>('rubric_delete', input);
}

export function getGasStudentDetail<T = unknown>(studentId: string): Promise<T> {
  return sendGasRequest<T>('student_detail_get', { studentId });
}
export function recalculateGasStudent<T = unknown>(
  input: GasMutationRequest & { studentId: string; reason?: string }
): Promise<T> {
  requireRequestId(input);
  return sendGasRequest<T>('student_recalculate', input);
}

export type GasSubmissionEvidence = {
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  contentBase64?: string;
  driveFileId?: string;
  sourceUrl?: string;
  [key: string]: unknown;
};
export function replaceGasSubmission<T = unknown>(
  input: GasMutationRequest & { submissionId: string; evidence: GasSubmissionEvidence; note?: string }
): Promise<T> {
  requireRequestId(input);
  return sendGasRequest<T>('submission_replace', input);
}
export function deleteGasSubmission<T = unknown>(
  input: GasMutationRequest & { submissionId: string; reason?: string }
): Promise<T> {
  requireRequestId(input);
  return sendGasRequest<T>('submission_delete', input);
}
export function assignGasUnmatchedSubmission<T = unknown>(
  input: GasMutationRequest & { submissionId: string; studentId: string; assignmentId?: string; reason: string }
): Promise<T> {
  requireRequestId(input);
  return sendGasRequest<T>('submission_assign_unmatched', input);
}

export function enqueueGasGradingJob<T = unknown>(
  input: GasMutationRequest & { submissionIds: string[]; rubricId?: string; forceRegrade?: boolean }
): Promise<T> {
  requireRequestId(input);
  return sendGasRequest<T>('grading_job_enqueue', input);
}
export function getGasGradingJobStatus<T = unknown>(jobId: string): Promise<T> {
  return sendGasRequest<T>('grading_job_status', { jobId });
}
export function runGasClassAiCommand<T = unknown>(
  input: GasMutationRequest & { classId: string; command: string; parameters?: Record<string, unknown> }
): Promise<T> {
  requireRequestId(input);
  return sendGasRequest<T>('class_ai_command', input);
}
export function deleteGasClass<T = unknown>(
  input: GasMutationRequest & { classId: string; confirmation: string }
): Promise<T> {
  requireRequestId(input);
  return sendGasRequest<T>('class_delete', input);
}
