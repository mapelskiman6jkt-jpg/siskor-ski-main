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
  | 'tenant_tasks_submissions'
  | 'grade_update'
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
