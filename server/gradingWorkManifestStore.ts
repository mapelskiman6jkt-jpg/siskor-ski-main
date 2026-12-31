import crypto from 'node:crypto';
import { getAdminFirestore } from './firebaseAdmin.ts';

export interface GradingManifestFile {
  objectKey: string;
  originalName: string;
  contentType: string;
  sizeBytes: number;
  sha256: string;
}
export interface GradingSnapshotRef {
  kind: 'roster' | 'rubric' | 'deadline' | 'assignment';
  snapshotId: string;
  sha256: string;
}
export interface GradingWorkManifest {
  manifestId: string;
  uid: string;
  schoolId?: string;
  assignmentId: string;
  requestId: string;
  files: GradingManifestFile[];
  snapshots: GradingSnapshotRef[];
  createdAtMs: number;
  manifestHash: string;
}
export class GradingManifestError extends Error {
  constructor(message: string, readonly statusCode: number) {
    super(message); this.name = 'GradingManifestError';
  }
}
const SAFE_ID = /^[A-Za-z0-9_-]{8,128}$/;
const SHA256 = /^[a-f0-9]{64}$/i;
function requiredId(value: string, label: string) {
  if (typeof value !== 'string' || !SAFE_ID.test(value)) throw new GradingManifestError(label + ' tidak valid.', 400);
}
function canonicalHash(value: unknown): string {
  return JSON.stringify(value);
}
function validateFile(file: GradingManifestFile, index: number) {
  if (!file || typeof file !== 'object') throw new GradingManifestError('Metadata file ke-' + index + ' tidak valid.', 400);
  if (typeof file.objectKey !== 'string' || file.objectKey.length > 512 ||
      file.objectKey.startsWith('/') || file.objectKey.includes('..') ||
      !/^[A-Za-z0-9_./=-]+$/.test(file.objectKey)) {
    throw new GradingManifestError('Object key file ke-' + index + ' tidak valid.', 400);
  }
  if (!file.originalName || file.originalName.length > 255 || /[\r\n\0]/.test(file.originalName)) {
    throw new GradingManifestError('Nama file ke-' + index + ' tidak valid.', 400);
  }
  if (!file.contentType || file.contentType.length > 128) throw new GradingManifestError('Tipe file ke-' + index + ' tidak valid.', 400);
  if (!Number.isSafeInteger(file.sizeBytes) || file.sizeBytes <= 0 || file.sizeBytes > 100 * 1024 * 1024) {
    throw new GradingManifestError('Ukuran file ke-' + index + ' melewati batas.', 400);
  }
  if (!SHA256.test(file.sha256)) throw new GradingManifestError('Hash file ke-' + index + ' harus SHA-256.', 400);
}
function validateSnapshot(snapshot: GradingSnapshotRef, index: number) {
  if (!snapshot || !['roster','rubric','deadline','assignment'].includes(snapshot.kind)) {
    throw new GradingManifestError('Jenis snapshot ke-' + index + ' tidak dikenal.', 400);
  }
  requiredId(snapshot.snapshotId, 'Snapshot ID');
  if (!SHA256.test(snapshot.sha256)) throw new GradingManifestError('Hash snapshot ke-' + index + ' harus SHA-256.', 400);
}

/**
 * Stores only immutable references and integrity metadata, never binary file data.
 * Object existence/checksum verification must happen in the upload-finalize layer
 * before this manifest is used to enqueue grading.
 */
export async function createGradingWorkManifest(input: {
  uid: string; manifestId: string; requestId: string; assignmentId: string;
  schoolId?: string; files: GradingManifestFile[]; snapshots: GradingSnapshotRef[];
  nowMs?: number;
}): Promise<{ manifest: GradingWorkManifest; duplicate: boolean }> {
  requiredId(input.uid, 'UID'); requiredId(input.manifestId, 'Manifest ID');
  requiredId(input.requestId, 'Request ID'); requiredId(input.assignmentId, 'Assignment ID');
  if (input.schoolId) requiredId(input.schoolId, 'School ID');
  if (!Array.isArray(input.files) || input.files.length < 1 || input.files.length > 100) {
    throw new GradingManifestError('Manifest harus memiliki 1 sampai 100 file.', 400);
  }
  if (!Array.isArray(input.snapshots) || input.snapshots.length < 1 || input.snapshots.length > 20) {
    throw new GradingManifestError('Manifest harus memiliki 1 sampai 20 snapshot.', 400);
  }
  input.files.forEach(validateFile);
  const expectedObjectKeyPattern = new RegExp(
    '^workspaces/' + input.uid.replace(/[.*+?^${}()|[\\]\\\\]/g, '\\\\  const expectedObjectPrefix = `workspaces/${input.uid}/incoming/`;
  for (const [index, file] of input.files.entries()) {
    if (!file.objectKey.startsWith(expectedObjectPrefix) || file.objectKey.length <= expectedObjectPrefix.length) {
      throw new GradingManifestError('Object key file ke-' + index + ' tidak berada dalam ruang kerja pemilik.', 403);
    }
  }') +
      '/incoming/[a-f0-9-]{36}
  input.snapshots.forEach(validateSnapshot);
  const totalBytes = input.files.reduce((sum, file) => sum + file.sizeBytes, 0);
  if (!Number.isSafeInteger(totalBytes) || totalBytes > 500 * 1024 * 1024) {
    throw new GradingManifestError('Total ukuran manifest melebihi 500 MiB.', 413);
  }
  const base = {
    manifestId: input.manifestId, uid: input.uid, ...(input.schoolId ? { schoolId: input.schoolId } : {}),
    assignmentId: input.assignmentId, requestId: input.requestId,
    files: input.files, snapshots: input.snapshots,
  };
  const serialized = canonicalHash(base);
  if (Buffer.byteLength(serialized, 'utf8') > 700 * 1024) {
    throw new GradingManifestError('Metadata manifest terlalu besar untuk satu dokumen Firestore.', 413);
  }
  const manifestHash = crypto.createHash('sha256').update(serialized).digest('hex');
  const manifest: GradingWorkManifest = { ...base, createdAtMs: input.nowMs ?? Date.now(), manifestHash };
  const ref = getAdminFirestore().doc(`workspaces/${input.uid}/gradingWorkManifests/${input.manifestId}`);
  return getAdminFirestore().runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (snap.exists) {
      const prior = snap.data() as GradingWorkManifest;
      if (prior.manifestHash !== manifestHash || prior.requestId !== input.requestId) {
        throw new GradingManifestError('Manifest ID sudah digunakan untuk data berbeda.', 409);
      }
      return { manifest: prior, duplicate: true };
    }
    tx.create(ref, manifest);
    return { manifest, duplicate: false };
  });
}

export async function getGradingWorkManifest(uid: string, manifestId: string): Promise<GradingWorkManifest | null> {
  requiredId(uid, 'UID'); requiredId(manifestId, 'Manifest ID');
  const snap = await getAdminFirestore().doc(`workspaces/${uid}/gradingWorkManifests/${manifestId}`).get();
  if (!snap.exists) return null;
  const manifest = snap.data() as GradingWorkManifest;
  if (manifest.uid !== uid || manifest.manifestId !== manifestId) {
    throw new GradingManifestError('Kepemilikan manifest tidak cocok.', 403);
  }
  return manifest;
}
,
    'i'
  );
  for (const [index, file] of input.files.entries()) {
    if (!expectedObjectKeyPattern.test(file.objectKey)) {
      throw new GradingManifestError('Object key file ke-' + index + ' tidak sesuai format objek privat milik workspace.', 403);
    }
  }
  input.snapshots.forEach(validateSnapshot);
  const totalBytes = input.files.reduce((sum, file) => sum + file.sizeBytes, 0);
  if (!Number.isSafeInteger(totalBytes) || totalBytes > 500 * 1024 * 1024) {
    throw new GradingManifestError('Total ukuran manifest melebihi 500 MiB.', 413);
  }
  const base = {
    manifestId: input.manifestId, uid: input.uid, ...(input.schoolId ? { schoolId: input.schoolId } : {}),
    assignmentId: input.assignmentId, requestId: input.requestId,
    files: input.files, snapshots: input.snapshots,
  };
  const serialized = canonicalHash(base);
  if (Buffer.byteLength(serialized, 'utf8') > 700 * 1024) {
    throw new GradingManifestError('Metadata manifest terlalu besar untuk satu dokumen Firestore.', 413);
  }
  const manifestHash = crypto.createHash('sha256').update(serialized).digest('hex');
  const manifest: GradingWorkManifest = { ...base, createdAtMs: input.nowMs ?? Date.now(), manifestHash };
  const ref = getAdminFirestore().doc(`workspaces/${input.uid}/gradingWorkManifests/${input.manifestId}`);
  return getAdminFirestore().runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (snap.exists) {
      const prior = snap.data() as GradingWorkManifest;
      if (prior.manifestHash !== manifestHash || prior.requestId !== input.requestId) {
        throw new GradingManifestError('Manifest ID sudah digunakan untuk data berbeda.', 409);
      }
      return { manifest: prior, duplicate: true };
    }
    tx.create(ref, manifest);
    return { manifest, duplicate: false };
  });
}

export async function getGradingWorkManifest(uid: string, manifestId: string): Promise<GradingWorkManifest | null> {
  requiredId(uid, 'UID'); requiredId(manifestId, 'Manifest ID');
  const snap = await getAdminFirestore().doc(`workspaces/${uid}/gradingWorkManifests/${manifestId}`).get();
  if (!snap.exists) return null;
  const manifest = snap.data() as GradingWorkManifest;
  if (manifest.uid !== uid || manifest.manifestId !== manifestId) {
    throw new GradingManifestError('Kepemilikan manifest tidak cocok.', 403);
  }
  return manifest;
}
