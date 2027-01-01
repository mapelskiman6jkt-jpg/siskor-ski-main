import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { getAdminFirestore } from '../server/firebaseAdmin.ts';
import { enqueueDurableJob, sha256QueuePayload } from '../server/durableQueueStore.ts';
import { dispatchDueDurableWork } from '../server/durableWorkerDispatcher.ts';

const id = (prefix: string) => prefix + '_' + crypto.randomUUID().replace(/-/g, '');

async function main() {
  if (!process.env.FIRESTORE_EMULATOR_HOST) throw new Error('Tes dispatcher wajib berjalan pada Firestore Emulator.');
  const db = getAdminFirestore();
  const uid = id('worker_dispatch_uid');
  const schoolId = id('worker_dispatch_school');
  const requestId = id('worker_dispatch_req');
  const idempotencyKey = id('worker_dispatch_idemp');
  const payload = { kind: 'dispatcher_test', durable: true };
  const jobRef = db.doc(`workspaces/${uid}/durableGradingQueue/${requestId}`);
  const receiptRef = db.doc(`workspaces/${uid}/durableQueueRequests/${crypto.createHash('sha256').update(idempotencyKey).digest('hex')}`);
  const nowMs = Date.now();

  try {
    await enqueueDurableJob({
      uid, requestId, idempotencyKey,
      identity: { schoolId, teacherWorkspaceId: uid, classId: id('worker_dispatch_class'), studentId: null },
      payloadHash: sha256QueuePayload(payload), payload, nowMs,
    });

    const result = await dispatchDueDurableWork({
      maxWorkspaces: 10,
      maxJobsPerWorkspace: 5,
      nowMs,
      processor: async (job) => ({
        outcome: 'completed',
        result: { dispatched: true, jobId: job.jobId, schoolId: job.schoolId },
      }),
    });

    assert.equal(result.discoveredWorkspaces, 1);
    assert.equal(result.cycles, 1);
    assert.equal(result.processed, 1);
    const saved = (await jobRef.get()).data();
    assert.equal(saved?.status, 'completed');
    assert.equal(saved?.resultRef, `workspaces/${uid}/durableGradingResults/${requestId}`);
    console.log('PASS: durable worker scheduler discovers and drains a queued workspace job (1/1).');
  } finally {
    const resultRef = db.doc(`workspaces/${uid}/durableGradingResults/${requestId}`);
    await Promise.all([jobRef.delete().catch(() => {}), receiptRef.delete().catch(() => {}), resultRef.delete().catch(() => {})]);
  }
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
