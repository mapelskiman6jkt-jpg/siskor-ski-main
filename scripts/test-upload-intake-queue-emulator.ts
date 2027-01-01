import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { getAdminFirestore } from '../server/firebaseAdmin.ts';
import { enqueueFinalizedUploadForIntake, UploadIntakeQueueError } from '../server/uploadIntakeQueue.ts';

async function main() {
  if (!process.env.FIRESTORE_EMULATOR_HOST) throw new Error('Tes wajib memakai Firestore Emulator.');
  const db = getAdminFirestore();
  const uid = 'intake-test-' + crypto.randomUUID().replace(/-/g, '');
  const schoolId = 'school-test-' + crypto.randomUUID().replace(/-/g, '');
  const assignmentId = 'assignment-' + crypto.randomUUID().replace(/-/g, '');
  const requestId = 'request-' + crypto.randomUUID().replace(/-/g, '');
  const objectId = crypto.randomUUID();
  const objectKey = `workspaces/${uid}/incoming/${objectId}`;
  const intentRef = db.doc(`workspaces/${uid}/uploadIntents/${objectId}`);
  const queueRef = db.doc(`workspaces/${uid}/durableGradingQueue/${requestId}`);
  const requestRef = db.doc(`workspaces/${uid}/durableQueueRequests/${requestId}`);
  const file = {
    uid, objectKey, originalName: 'tugas-infografis.pdf',
    contentType: 'application/pdf', sizeBytes: 4096, sha256: 'a'.repeat(64),
    status: 'finalized' as const, createdAtMs: 1000, expiresAtMs: 301000, finalizedAtMs: 2000,
  };
  try {
    await intentRef.create(file);
    const first = await enqueueFinalizedUploadForIntake({
      uid, schoolId, assignmentId, requestId, objectKey, nowMs: 3000,
    });
    assert.equal(first.status, 'queued');
    assert.equal(first.duplicate, false);
    assert.equal(first.manifestRequired, true);
    assert.equal(first.gradingScheduled, false);

    const replay = await enqueueFinalizedUploadForIntake({
      uid, schoolId, assignmentId, requestId, objectKey, nowMs: 4000,
    });
    assert.equal(replay.duplicate, true);
    assert.equal(replay.jobId, requestId);

    await assert.rejects(
      () => enqueueFinalizedUploadForIntake({
        uid, schoolId: 'another-school-123456', assignmentId, requestId, objectKey, nowMs: 5000,
      }),
      (error: unknown) => error instanceof Error && /payload berbeda/.test(error.message)
    );

    const unfinalizedId = crypto.randomUUID();
    const unfinalizedKey = `workspaces/${uid}/incoming/${unfinalizedId}`;
    await db.doc(`workspaces/${uid}/uploadIntents/${unfinalizedId}`).create({
      ...file, objectKey: unfinalizedKey, status: 'issued', finalizedAtMs: undefined,
    });
    await assert.rejects(
      () => enqueueFinalizedUploadForIntake({
        uid, schoolId, assignmentId, requestId: 'request-unfinalized-123', objectKey: unfinalizedKey,
      }),
      (error: unknown) => error instanceof UploadIntakeQueueError && error.statusCode === 409
    );

    await assert.rejects(
      () => enqueueFinalizedUploadForIntake({
        uid: 'other-tenant-user-123456', schoolId, assignmentId,
        requestId: 'request-cross-tenant-123', objectKey,
      }),
      (error: unknown) => error instanceof UploadIntakeQueueError && error.statusCode === 403
    );

    console.log('PASS: finalized-only intake, tenant-scoped object ownership, durable queue receipt, idempotent retry, and payload conflict.');
  } finally {
    await Promise.all([intentRef.delete().catch(() => {}), queueRef.delete().catch(() => {}), requestRef.delete().catch(() => {})]);
    const extra = await db.collection(`workspaces/${uid}/uploadIntents`).get();
    await Promise.all(extra.docs.map(doc => doc.ref.delete()));
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
