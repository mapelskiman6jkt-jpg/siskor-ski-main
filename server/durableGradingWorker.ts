import crypto from 'node:crypto';
import {
  claimDurableJob, completeDurableJob, failDurableJob, heartbeatDurableJob,
  listClaimableDurableJobs, markDurableJobNeedsReview, recoverExpiredDurableJobs,
  saveIdempotentGradingResult, type DurableQueueJob,
} from './durableQueueStore.ts';
import { AllKeysExhaustedError, isRateLimitOrQuotaError } from './geminiKeyManager.ts';
import { verifyPrivateObject } from './objectStorage.ts';

export type DurableWorkerProcessor=(job:DurableQueueJob)=>Promise<{outcome:'completed'|'needs_review';reason?:string;result?:Record<string,unknown>}>;
const DEFAULT_LEASE_MS=90_000, HEARTBEAT_INTERVAL_MS=30_000, QUOTA_RETRY_DELAY_MS=60_000;
export function makeWorkerId(prefix='worker'){return `${prefix}_${crypto.randomBytes(6).toString('hex')}`;}
async function defaultProcessor(job:DurableQueueJob):Promise<{outcome:'completed'|'needs_review';reason?:string;result?:Record<string,unknown>}>{
  const file=job.payload.file as {objectKey:string;sizeBytes:number;sha256:string;originalName:string;contentType:string}|undefined;
  if(!file?.objectKey||!file.sha256||!Number.isSafeInteger(file.sizeBytes))return {outcome:'needs_review',reason:'Metadata file pada job tidak lengkap untuk diverifikasi.'};
  try{await verifyPrivateObject({uid:job.uid,objectKey:file.objectKey,expectedSizeBytes:file.sizeBytes,expectedSha256:file.sha256});}
  catch(err){return {outcome:'needs_review',reason:err instanceof Error?err.message:'Verifikasi checksum file gagal.'};}
  return {outcome:'needs_review',reason:'File terverifikasi dan tersimpan permanen. Menunggu integrasi mesin penilaian; tidak ada nilai otomatis yang dibuat.'};
}
export async function processSingleDurableJob(input:{uid:string;jobId:string;workerId:string;leaseMs?:number;nowMs?:number;processor?:DurableWorkerProcessor}):Promise<'skipped'|'completed'|'needs_review'|'retry_wait'|'dead_letter'>{
  const leaseMs=input.leaseMs??DEFAULT_LEASE_MS,claimed=await claimDurableJob({uid:input.uid,jobId:input.jobId,workerId:input.workerId,leaseMs,nowMs:input.nowMs});
  if(!claimed)return 'skipped';
  const timer=setInterval(()=>{void heartbeatDurableJob({uid:input.uid,jobId:claimed.jobId,workerId:input.workerId,fencingToken:claimed.fencingToken,leaseMs}).catch(err=>console.error('Durable worker heartbeat error:',err));},HEARTBEAT_INTERVAL_MS);
  try{
    const outcome=await (input.processor??defaultProcessor)(claimed);
    if(outcome.outcome==='needs_review'){const ok=await markDurableJobNeedsReview({uid:input.uid,jobId:claimed.jobId,workerId:input.workerId,fencingToken:claimed.fencingToken,reason:outcome.reason||'Hasil penilaian belum dapat diverifikasi.',nowMs:input.nowMs});return ok?'needs_review':'skipped';}
    const saved=await saveIdempotentGradingResult({uid:input.uid,jobId:claimed.jobId,schoolId:claimed.schoolId,workerId:input.workerId,fencingToken:claimed.fencingToken,result:outcome.result??{},nowMs:input.nowMs});
    const done=await completeDurableJob({uid:input.uid,jobId:claimed.jobId,workerId:input.workerId,fencingToken:claimed.fencingToken,resultHash:saved.resultHash,resultRef:saved.resultRef,nowMs:input.nowMs});
    return done?'completed':'skipped';
  }catch(err){const msg=err instanceof Error?err.message:'Kesalahan worker.',quota=err instanceof AllKeysExhaustedError||isRateLimitOrQuotaError(err);
    const status=await failDurableJob({uid:input.uid,jobId:claimed.jobId,workerId:input.workerId,fencingToken:claimed.fencingToken,error:msg,retryAfterMs:quota?QUOTA_RETRY_DELAY_MS:undefined,nowMs:input.nowMs});
    return status==='dead_letter'?'dead_letter':status==='retry_wait'?'retry_wait':'skipped';
  }finally{clearInterval(timer);}
}
export async function runDurableWorkerCycle(input:{uid:string;workerId?:string;maxJobs?:number;leaseMs?:number;processor?:DurableWorkerProcessor}):Promise<{recovered:number;processed:number}>{
  const workerId=input.workerId??makeWorkerId(),recovered=await recoverExpiredDurableJobs({uid:input.uid}),jobs=await listClaimableDurableJobs({uid:input.uid,limit:input.maxJobs??5});let processed=0;
  for(const job of jobs){const status=await processSingleDurableJob({uid:input.uid,jobId:job.jobId,workerId,leaseMs:input.leaseMs,processor:input.processor});if(status!=='skipped')processed++;}
  return {recovered,processed};
}
