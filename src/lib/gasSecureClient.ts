import { getFreshIdToken } from './firebaseClient';

export type GasSecureAction =
  | 'ping'
  | 'identity_self'
  | 'tenant_context'
  | 'tenant_tasks_submissions'
  | 'grade_update'
  | 'legacy_identity_verify'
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

/**
 * Verify an existing legacy account against a manually provisioned Firebase UID
 * link. This does not create accounts, memberships, or identity links.
 */
export function verifyGasLegacyIdentity<T = any>(
  schoolId: string,
  username: string,
  password: string
): Promise<T> {
  if (!schoolId.trim() || !username.trim() || !password) {
    throw new GasSecureError(
      'LEGACY_CREDENTIALS_REQUIRED',
      'School ID, username, dan password wajib diisi.'
    );
  }
  return sendGasRequest<T>('legacy_identity_verify', {
    schoolId: schoolId.trim(),
    username: username.trim(),
    password,
  });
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