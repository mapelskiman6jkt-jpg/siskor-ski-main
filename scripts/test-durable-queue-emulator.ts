import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { getAdminFirestore } from '../server/firebaseAdmin.ts';
import {
  claimDurableJob, completeDurableJob, enqueueDurableJob, failDurableJob,
  heartbeatDurableJob, sha256QueuePayload,
} from '../server/durableQueueStore.ts';

async function main() {
  if (!process.env.FIRESTORE_EMULATOR_HOST) throw new Error('Tes wajib memakai Firestore Emulator.');
  const db=getAdminFirestore(),uid='queue-test-'+crypto.randomUUID().replace(/-/g,'');
  const workerA='worker-a-'+crypto.randomUUID().replace(/-/g,''),workerB='worker-b-'+crypto.randomUUID().replace(/-/g,'');
  const requestId='request-'+crypto.randomUUID().replace(/-/g,''),retryId='request-'+crypto.randomUUID().replace(/-/g,'');
  const identity={schoolId:'school-test-123456',teacherWorkspaceId:uid,classId:'class-test-123456',studentId:null};
  const payload={assignmentId:'assignment-123456',objectKey:'private/test/file.pdf'};
  const hash=sha256QueuePayload(payload),key='idempotency-'+crypto.randomUUID().replace(/-/g,'');
  const jobRef=db.doc(`workspaces/${uid}/durableGradingQueue/${requestId}`);
  const receiptId=crypto.createHash('sha256').update(key).digest('hex');
  const receiptRef=db.doc(`workspaces/${uid}/durableQueueRequests/${receiptId}`);
  try {
    assert.equal(sha256QueuePayload({beta:2,alpha:1}),sha256QueuePayload({alpha:1,beta:2}));
    const first=await enqueueDurableJob({uid,requestId,idempotencyKey:key,identity,payloadHash:hash,payload,nowMs:1000});
    assert.equal(first.duplicate,false);
    const replay=await enqueueDurableJob({uid,requestId,idempotencyKey:key,identity,payloadHash:hash,payload,nowMs:1001});
    assert.equal(replay.duplicate,true);
    await assert.rejects(()=>enqueueDurableJob({uid,requestId,idempotencyKey:key,identity,payloadHash:sha256QueuePayload({changed:true}),payload:{changed:true}}),/Idempotency key|Hash payload/);
    const [a,b]=await Promise.all([
      claimDurableJob({uid,jobId:requestId,workerId:workerA,nowMs:2000,leaseMs:10000}),
      claimDurableJob({uid,jobId:requestId,workerId:workerB,nowMs:2000,leaseMs:10000}),
    ]);
    assert.equal([a,b].filter(Boolean).length,1);
    const owner=a?workerA:workerB,other=owner===workerA?workerB:workerA,claimed=a??b!;
    assert.equal(await heartbeatDurableJob({uid,jobId:requestId,workerId:other,fencingToken:claimed.fencingToken,nowMs:2500,leaseMs:10000}),false);
    assert.equal(await heartbeatDurableJob({uid,jobId:requestId,workerId:owner,fencingToken:claimed.fencingToken,nowMs:2500,leaseMs:10000}),true);
    const reclaimed=await claimDurableJob({uid,jobId:requestId,workerId:other,nowMs:13000,leaseMs:10000});
    assert.ok(reclaimed);
    assert.equal(reclaimed?.attempt,2);
    assert.equal(await completeDurableJob({uid,jobId:requestId,workerId:owner,fencingToken:claimed.fencingToken,resultHash:'a'.repeat(64),resultRef:'workspaces/result',nowMs:13001}),false);

    const retryKey='idempotency-'+crypto.randomUUID().replace(/-/g,'');
    const retryPayload={assignmentId:'assignment-123456',objectKey:'private/retry.pdf'};
    await enqueueDurableJob({uid,requestId:retryId,idempotencyKey:retryKey,identity,payloadHash:sha256QueuePayload(retryPayload),payload:retryPayload,nowMs:20000});
    const retryClaim=await claimDurableJob({uid,jobId:retryId,workerId:workerA,nowMs:20000,leaseMs:10000});
    assert.ok(retryClaim);
    assert.equal(await failDurableJob({uid,jobId:retryId,workerId:workerA,fencingToken:retryClaim!.fencingToken,error:'temporary',nowMs:20100,jitter:0}),'retry_wait');
    const retryDoc=(await db.doc(`workspaces/${uid}/durableGradingQueue/${retryId}`).get()).data()!;
    assert.equal(retryDoc.availableAtMs,21100);
    assert.equal(await claimDurableJob({uid,jobId:retryId,workerId:workerB,nowMs:21099}),null);
    const retryClaim2=await claimDurableJob({uid,jobId:retryId,workerId:workerB,nowMs:21100,leaseMs:10000});
    assert.ok(retryClaim2);
    assert.equal(await completeDurableJob({uid,jobId:retryId,workerId:workerB,fencingToken:retryClaim2!.fencingToken,resultHash:'b'.repeat(64),resultRef:'workspaces/result-retry',nowMs:21101}),true);
    console.log('PASS: tenant-bound idempotent enqueue, canonical payload hash, single claim, heartbeat ownership, fencing, retry backoff and idempotent completion.');
  } finally {
    const jobs=await db.collection(`workspaces/${uid}/durableGradingQueue`).get();
    const receipts=await db.collection(`workspaces/${uid}/durableQueueRequests`).get();
    await Promise.all([...jobs.docs,...receipts.docs].map(d=>d.ref.delete().catch(()=>{})));
  }
}
main().catch(error=>{console.error(error);process.exitCode=1;});
