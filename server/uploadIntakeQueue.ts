import { getAdminFirestore } from './firebaseAdmin.ts';
import { enqueueDurableJob, sha256QueuePayload } from './durableQueueStore.ts';
import type { PrivateUploadIntentRecord } from './privateUploadIntentStore.ts';

export class UploadIntakeQueueError extends Error {
  constructor(message: string, readonly statusCode: number) {
    super(message);
    this.name = 'UploadIntakeQueueError';
  }
}

function validateId(value: unknown, label: string): string {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{8,128}$/.test(value)) {
    throw new UploadIntakeQueueError(label + ' tidak valid.', 400);
  }
  return value;
}

function resolveObjectId(uid: string, objectKey: unknown): { objectKey: string; objectId: string } {
  if (typeof objectKey !== 'string') {
    throw new UploadIntakeQueueError('Object key wajib diisi.', 400);
  }
  const prefix = `workspaces/${uid}/incoming/`;
  const objectId = objectKey.startsWith(prefix) ? objectKey.slice(prefix.length) : '';
  if (!/^[a-f0-9-]{36}$/i.test(objectId)) {
    throw new UploadIntakeQueueError('Object key bukan milik workspace aktif.', 403);
  }
  return { objectKey, objectId };
}

/**
 * Adds one already-finalized private upload to the durable intake queue.
 * This is not a grading job: the worker must still bind canonical roster,
 * rubric, deadline and assignment snapshots before grading can be scheduled.
 */
export async function enqueueFinalizedUploadForIntake(input: {
  uid: string;
  schoolId: string;
  assignmentId: unknown;
  requestId: unknown;
  objectKey: unknown;
  nowMs?: number;
}) {
  const schoolId = validateId(input.schoolId, 'School ID');
  const assignmentId = validateId(input.assignmentId, 'Assignment ID');
  const requestId = validateId(input.requestId, 'Request ID');
  const { objectKey, objectId } = resolveObjectId(input.uid, input.objectKey);
  const ref = getAdminFirestore().doc(`workspaces/${input.uid}/uploadIntents/${objectId}`);
  const snap = await ref.get();
  if (!snap.exists) throw new UploadIntakeQueueError('Upload intent tidak ditemukan.', 404);
  const file = snap.data() as PrivateUploadIntentRecord;
  if (file.uid !== input.uid || file.objectKey !== objectKey) {
    throw new UploadIntakeQueueError('Kepemilikan upload intent tidak cocok.', 403);
  }
  if (file.status !== 'finalized' || !Number.isFinite(file.finalizedAtMs)) {
    throw new UploadIntakeQueueError('Berkas harus lolos finalisasi dan verifikasi checksum terlebih dahulu.', 409);
  }

  const payload = {
    schemaVersion: 1,
    kind: 'finalized_upload_intake',
    uid: input.uid,
    schoolId,
    assignmentId,
    requestId,
    file: {
      objectKey: file.objectKey,
      originalName: file.originalName,
      contentType: file.contentType,
      sizeBytes: file.sizeBytes,
      sha256: file.sha256,
      finalizedAtMs: file.finalizedAtMs,
    },
  };
  const payloadHash = sha256QueuePayload(payload);
  const queued = await enqueueDurableJob({
    uid: input.uid,
    requestId,
    payloadHash,
    payload,
    nowMs: input.nowMs,
  });
  return {
    jobId: queued.job.jobId,
    status: queued.job.status,
    duplicate: queued.duplicate,
    payloadHash: queued.job.payloadHash,
    manifestRequired: true,
    gradingScheduled: false,
  };
}
