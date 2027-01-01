import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { getAdminFirestore } from '../server/firebaseAdmin.ts';
import {
  enqueueDurableJob, claimDurableJob, completeDurableJob, failDurableJob,
  recoverExpiredDurableJobs, saveIdempotentGradingResult, sha256QueuePayload,
} from '../server/durableQueueStore.ts';
import { processSingleDurableJob } from '../server/durableGradingWorker.ts';

const id=(prefix:string)=>prefix+'_'+crypto.randomUUID().replace(/-/g,'');

export async function runStage4VerificationSuite(uid:string,schoolA:string,schoolB:string) {
  if(!process.env.FIRESTORE_EMULATOR_HOST)throw new Error('Tes wajib berjalan pada Firestore Emulator.');
  const db=getAdminFirestore(),now=Date.now(),requestId=id('req_stage4'),idempotencyKey=id('idemp_stage4');
  const basePayload={kind:'test_submission',file:{objectKey:`workspaces/${uid}/incoming/00000000-0000-0000-0000-000000000001`,sizeBytes:100,sha256:'a'.repeat(64)}};
  const payloadHash=sha256QueuePayload(basePayload);
  const identityA={schoolId:schoolA,teacherWorkspaceId:uid,classId:'cls_test_001',studentId:'stu_test_001'};
  const jobRef=db.doc(`workspaces/${uid}/durableGradingQueue/${requestId}`);
  const receiptRef=db.doc(`workspaces/${uid}/durableQueueRequests/${crypto.createHash('sha256').update(idempotencyKey).digest('hex')}`);
  const resultRef=db.doc(`workspaces/${uid}/durableGradingResults/${requestId}`);
  try {
    // 1. First enqueue creates exactly one queued job.
    const first=await enqueueDurableJob({uid,requestId,idempotencyKey,identity:identityA,payloadHash,payload:basePayload,nowMs:now});
    assert.equal(first.duplicate,false);assert.equal(first.job.status,'queued');

    // 2. Exact replay is idempotent.
    const second=await enqueueDurableJob({uid,requestId,idempotencyKey,identity:identityA,payloadHash,payload:basePayload,nowMs:now+1});
    assert.equal(second.duplicate,true);assert.equal(first.job.jobId,second.job.jobId);

    // 3. Same key/request with changed payload must be rejected.
    const changed={kind:'test_submission',changed:true};
    await assert.rejects(()=>enqueueDurableJob({uid,requestId,idempotencyKey,identity:identityA,payloadHash:sha256QueuePayload(changed),payload:changed,nowMs:now+2}));

    // 4. A different identity cannot take over an existing request.
    await assert.rejects(()=>enqueueDurableJob({uid,requestId,idempotencyKey,identity:{...identityA,studentId:'stu_other_002'},payloadHash,payload:basePayload,nowMs:now+3}));

    // 5. Same idempotency key cannot be rebound to another school/request.
    await assert.rejects(()=>enqueueDurableJob({uid,requestId:id('req_other'),idempotencyKey,identity:{...identityA,schoolId:schoolB},payloadHash,payload:basePayload,nowMs:now+4}));

    // 6. Concurrent workers: only one obtains the lease.
    const [w1,w2]=await Promise.all([
      claimDurableJob({uid,jobId:requestId,workerId:'worker_alpha_1',leaseMs:15_000,nowMs:now+100}),
      claimDurableJob({uid,jobId:requestId,workerId:'worker_beta_2',leaseMs:15_000,nowMs:now+100}),
    ]);
    const winners=[w1,w2].filter(Boolean);assert.equal(winners.length,1,'Hanya satu worker boleh memegang lease.');
    const originalClaim=winners[0]!;

    // 7. Expired lease is recovered to retry_wait.
    const recoveryNow=now+20_000;
    const recovered=await recoverExpiredDurableJobs({uid,nowMs:recoveryNow});
    assert.ok(recovered>=1,'Lease kedaluwarsa wajib dipulihkan.');

    // 10. Stale fencing token from the previous owner cannot complete the recovered job.
    assert.equal(await completeDurableJob({uid,jobId:requestId,workerId:originalClaim.leaseOwner!,fencingToken:originalClaim.fencingToken,resultHash:'b'.repeat(64),resultRef:'stale/result',nowMs:recoveryNow+1}),false);

    // 8. AI quota exhaustion moves the claimed job into retry_wait.
    const quotaStatus=await processSingleDurableJob({
      uid,jobId:requestId,workerId:'worker_quota_1',nowMs:recoveryNow+1,
      processor:async()=>{throw new Error('429 RESOURCE_EXHAUSTED quota exceeded');},
    });
    assert.equal(quotaStatus,'retry_wait');

    // Claim after the retry delay for result isolation/idempotency checks.
    const finalNow=recoveryNow+120_000;
    const claimed=await claimDurableJob({uid,jobId:requestId,workerId:'worker_final_1',leaseMs:30_000,nowMs:finalNow});
    assert.ok(claimed);

    // 9. Cross-school attempt to write a result must be rejected.
    await assert.rejects(()=>saveIdempotentGradingResult({
      uid,jobId:requestId,schoolId:schoolB,workerId:'worker_final_1',
      fencingToken:claimed!.fencingToken,result:{score:90},nowMs:finalNow+1,
    }));

    // 11. Saving the same result twice returns the original result (idempotent).
    const res1=await saveIdempotentGradingResult({uid,jobId:requestId,schoolId:schoolA,workerId:'worker_final_1',fencingToken:claimed!.fencingToken,result:{score:90},nowMs:finalNow+2});
    const res2=await saveIdempotentGradingResult({uid,jobId:requestId,schoolId:schoolA,workerId:'worker_final_1',fencingToken:claimed!.fencingToken,result:{score:90},nowMs:finalNow+3});
    assert.equal(res1.resultHash,res2.resultHash);assert.equal(res2.duplicate,true);

    // 12. Completion is idempotent for the same result reference/hash.
    assert.equal(await completeDurableJob({uid,jobId:requestId,workerId:'worker_final_1',fencingToken:claimed!.fencingToken,resultHash:res1.resultHash,resultRef:res1.resultRef,nowMs:finalNow+4}),true);
    assert.equal(await completeDurableJob({uid,jobId:requestId,workerId:'worker_final_1',fencingToken:claimed!.fencingToken,resultHash:res1.resultHash,resultRef:res1.resultRef,nowMs:finalNow+5}),true);
    const saved=(await jobRef.get()).data();assert.equal(saved?.status,'completed');

    console.log('PASS: Stage 4 verification 12/12 scenarios.');
    return {ok:true,passed:12,total:12};
  } finally {
    await Promise.all([jobRef.delete().catch(()=>{}),receiptRef.delete().catch(()=>{}),resultRef.delete().catch(()=>{})]);
    const extraReceipts=await db.collection(`workspaces/${uid}/durableQueueRequests`).get();
    await Promise.all(extraReceipts.docs.map(d=>d.ref.delete().catch(()=>{})));
  }
}

async function main(){
  const uid=id('stage4_test_uid'),schoolA=id('schoolA'),schoolB=id('schoolB');
  const result=await runStage4VerificationSuite(uid,schoolA,schoolB);
  console.log(JSON.stringify(result));
}
main().catch(error=>{console.error(error);process.exitCode=1;});
