import { getAdminFirestore } from './firebaseAdmin.ts';
import {
  createObjectUploadIntent,
  verifyPrivateObject,
  type ObjectStorageError,
} from './objectStorage.ts';

export interface PrivateUploadIntentRecord {
  uid: string;
  objectKey: string;
  originalName: string;
  contentType: string;
  sizeBytes: number;
  sha256: string;
  status: 'issued' | 'finalized';
  createdAtMs: number;
  expiresAtMs: number;
  finalizedAtMs?: number;
}

export class PrivateUploadIntentError extends Error {
  constructor(message: string, readonly statusCode: number) {
    super(message);
    this.name = 'PrivateUploadIntentError';
  }
}

function objectIdFromKey(uid: string, objectKey: string): string {
  const prefix = `workspaces/${uid}/incoming/`;
  const objectId = objectKey.startsWith(prefix) ? objectKey.slice(prefix.length) : '';
  if (!/^[a-f0-9-]{36}$/i.test(objectId)) {
    throw new PrivateUploadIntentError('Object key bukan milik workspace atau formatnya tidak valid.', 403);
  }
  return objectId;
}

function validateOriginalName(value: unknown): string {
  if (typeof value !== 'string') throw new PrivateUploadIntentError('Nama file wajib diisi.', 400);
  const name = value.trim();
  if (!name || name.length > 255 || /[\\r\\n\\0/\\\\]/.test(name) || name === '.' || name === '..') {
    throw new PrivateUploadIntentError('Nama file tidak valid.', 400);
  }
  return name;
}

/** Creates a short-lived upload URL and persists its tenant-scoped verification record. */
export async function createPrivateUploadIntentRecord(input: {
  uid: string;
  originalName: unknown;
  contentType: unknown;
  sizeBytes: unknown;
  sha256: unknown;
  nowMs?: number;
}): Promise<{
  objectKey: string;
  uploadUrl: string;
  method: 'PUT';
  headers: Record<string, string>;
  expiresInSeconds: number;
}> {
  const originalName = validateOriginalName(input.originalName);
  if (typeof input.contentType !== 'string') {
    throw new PrivateUploadIntentError('Content-Type wajib diisi.', 400);
  }
  if (typeof input.sizeBytes !== 'number' || !Number.isSafeInteger(input.sizeBytes)) {
    throw new PrivateUploadIntentError('Ukuran file tidak valid.', 400);
  }
  if (typeof input.sha256 !== 'string') {
    throw new PrivateUploadIntentError('Hash SHA-256 wajib diisi.', 400);
  }

  let intent;
  try {
    intent = createObjectUploadIntent({
      uid: input.uid,
      originalName,
      sizeBytes: input.sizeBytes,
      sha256: input.sha256,
      contentType: input.contentType,
    } as Parameters<typeof createObjectUploadIntent>[0]);
  } catch (error) {
    const e = error as Error & { statusCode?: number };
    throw new PrivateUploadIntentError(e.message || 'Gagal membuat upload intent.', e.statusCode || 503);
  }

  const now = input.nowMs ?? Date.now();
  const objectId = objectIdFromKey(input.uid, intent.objectKey);
  const record: PrivateUploadIntentRecord = {
    uid: input.uid,
    objectKey: intent.objectKey,
    originalName,
    contentType: input.contentType,
    sizeBytes: input.sizeBytes,
    sha256: input.sha256.toLowerCase(),
    status: 'issued',
    createdAtMs: now,
    expiresAtMs: now + intent.expiresInSeconds * 1000,
  };
  await getAdminFirestore()
    .doc(`workspaces/${input.uid}/uploadIntents/${objectId}`)
    .create(record);

  return intent;
}

/** Verifies actual object bytes before atomically marking the intent finalized. */
export async function finalizePrivateUploadIntent(input: {
  uid: string;
  objectKey: string;
  nowMs?: number;
}): Promise<{ file: PrivateUploadIntentRecord; duplicate: boolean }> {
  const objectId = objectIdFromKey(input.uid, input.objectKey);
  const ref = getAdminFirestore().doc(`workspaces/${input.uid}/uploadIntents/${objectId}`);
  const initial = await ref.get();
  if (!initial.exists) throw new PrivateUploadIntentError('Upload intent tidak ditemukan.', 404);
  const prior = initial.data() as PrivateUploadIntentRecord;
  if (prior.uid !== input.uid || prior.objectKey !== input.objectKey) {
    throw new PrivateUploadIntentError('Kepemilikan upload intent tidak cocok.', 403);
  }
  if (prior.status === 'finalized') return { file: prior, duplicate: true };

  const now = input.nowMs ?? Date.now();
  if (prior.expiresAtMs < now) {
    throw new PrivateUploadIntentError('Upload intent sudah kedaluwarsa. Buat intent baru.', 410);
  }

  try {
    await verifyPrivateObject({
      uid: input.uid,
      objectKey: prior.objectKey,
      expectedSizeBytes: prior.sizeBytes,
      expectedSha256: prior.sha256,
    });
  } catch (error) {
    const e = error as Error & { statusCode?: number };
    throw new PrivateUploadIntentError(e.message || 'Verifikasi objek gagal.', e.statusCode || 409);
  }

  return getAdminFirestore().runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) throw new PrivateUploadIntentError('Upload intent tidak ditemukan.', 404);
    const current = snap.data() as PrivateUploadIntentRecord;
    if (current.uid !== input.uid || current.objectKey !== input.objectKey) {
      throw new PrivateUploadIntentError('Kepemilikan upload intent tidak cocok.', 403);
    }
    if (current.status === 'finalized') return { file: current, duplicate: true };
    if (current.expiresAtMs < now) {
      throw new PrivateUploadIntentError('Upload intent kedaluwarsa sebelum finalisasi.', 410);
    }
    const finalized: PrivateUploadIntentRecord = {
      ...current,
      status: 'finalized',
      finalizedAtMs: now,
    };
    tx.update(ref, { status: 'finalized', finalizedAtMs: now });
    return { file: finalized, duplicate: false };
  });
}
