import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { getAdminFirestore } from '../server/firebaseAdmin.ts';
import {
  claimDurableJob, completeDurableJob, enqueueDurableJob, failDurableJob,
  heartbeatDurableJob, sha256QueuePayload,
} from '../server/durableQueueStore.ts';

async function main() {
  if (!process.env.FIRESTORE_EMULATOR_HOST) throw new Error('Tes wajib memakai Firestore Emulator.');
  const db = getAdminFirestore();
  const uid = 'queue-test-' + crypto.randomUUID().replace(/-/g, '');
  const workerA = 'worker-a-' + crypto.randomUUID().replace(/-/g, '');
  const workerB = 'worker-b-' + crypto.randomUUID().replace(/-/g, '');
  const requestId = 'request-' + crypto.randomUUID().replace(/-/g, '');
  const payload = { assignmentId: 'assignment-1', objectKey: 'private/test/file.pdf' };
  const hash = sha256QueuePayload(payload);
  const resultHash = 'a'.repeat(64);
  assert.equal(
    sha256QueuePayload({ beta: 2, alpha: 1 }),
    sha256QueuePayload({ alpha: 1, beta: 2 }),
    'hash payload harus stabil meskipun urutan properti objek berbeda'
  );
  const jobRef = db.doc(`workspaces/${uid}/durableGradingQueue/${requestId}`);
  const requestRef = db.doc(`workspaces/${uid}/durableQueueRequests/${requestId}`);
  try {
    const first = await enqueueDurableJob({ uid, requestId, payloadHash: hash, payload, nowMs: 1_000 });
    assert.equal(first.duplicate, false);
    const retry = await enqueueDurableJob({ uid, requestId, payloadHash: hash, payload, nowMs: 1_001 });
    assert.equal(retry.duplicate, true);
    await assert.rejects(
      () => enqueueDurableJob({ uid, requestId, payloadHash: hash, payload: { changed: true } }),
      /Hash payload tidak cocok/
    );
    await assert.rejects(
      () => enqueueDurableJob({ uid, requestId, payloadHash: sha256QueuePayload({ changed: true }), payload: { changed: true } }),
      /payload berbeda/
    );

    const [claimA, claimB] = await Promise.all([
      claimDurableJob({ uid, jobId: requestId, workerId: workerA, nowMs: 2_000, leaseMs: 5_000 }),
      claimDurableJob({ uid, jobId: requestId, workerId: workerB, nowMs: 2_000, leaseMs: 5_000 }),
    ]);
    assert.equal([claimA, claimB].filter(Boolean).length, 1, 'hanya satu worker boleh mengklaim job');
    const owner = claimA ? workerA : workerB;
    const other = owner === workerA ? workerB : workerA;
    assert.equal(await heartbeatDurableJob({ uid, jobId: requestId, workerId: other, nowMs: 2_500 }), false);
    assert.equal(await heartbeatDurableJob({ uid, jobId: requestId, workerId: owner, nowMs: 2_500, leaseMs: 5_000 }), true);

    const reclaimed = await claimDurableJob({ uid, jobId: requestId, workerId: other, nowMs: 8_000, leaseMs: 5_000 });
    assert.ok(reclaimed, 'lease kedaluwarsa harus bisa direbut worker lain');
    assert.equal(reclaimed?.attempt, 2);
    assert.equal(await completeDurableJob({ uid, jobId: requestId, workerId: owner, resultHash, nowMs: 8_100 }), false,
      'worker lama tidak boleh commit setelah lease berpindah');
    assert.equal(await completeDurableJob({ uid, jobId: requestId, workerId: other, resultHash, nowMs: 8_100 }), true);
    assert.equal(await completeDurableJob({ uid, jobId: requestId, workerId: other, resultHash, nowMs: 8_200 }), true,
      'commit hasil identik harus idempotent');

    const retryId = 'request-' + crypto.randomUUID().replace(/-/g, '');
    const retryJobRef = db.doc(`workspaces/${uid}/durableGradingQueue/${retryId}`);
    await enqueueDurableJob({ uid, requestId: retryId, payloadHash: hash, payload, nowMs: 10_000 });
    const retryClaim = await claimDurableJob({ uid, jobId: retryId, workerId: workerA, nowMs: 10_000, leaseMs: 5_000 });
    assert.ok(retryClaim);
    assert.equal(await failDurableJob({ uid, jobId: retryId, workerId: workerA, error: 'temporary', nowMs: 10_100, jitter: 0 }), 'queued');
    const queued = (await retryJobRef.get()).data()!;
    assert.equal(queued.nextAttemptAtMs, 11_100);
    assert.equal(await claimDurableJob({ uid, jobId: retryId, workerId: workerB, nowMs: 11_099 }), null);
    assert.ok(await claimDurableJob({ uid, jobId: retryId, workerId: workerB, nowMs: 11_100 }));

    console.log('PASS: idempotent enqueue, canonical payload hash, hash integrity, payload conflict, single atomic claim, heartbeat ownership, expired lease recovery, stale worker rejection, idempotent completion, retry backoff.');
  } finally {
    await Promise.all([jobRef.delete().catch(() => {}), requestRef.delete().catch(() => {})]);
    const retrySnap = await db.collection(`workspaces/${uid}/durableGradingQueue`).get();
    await Promise.all(retrySnap.docs.map(d => d.ref.delete()));
    const reqSnap = await db.collection(`workspaces/${uid}/durableQueueRequests`).get();
    await Promise.all(reqSnap.docs.map(d => d.ref.delete()));
  }
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
