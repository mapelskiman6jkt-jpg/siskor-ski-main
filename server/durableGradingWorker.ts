import crypto from 'node:crypto';
import {
  claimDurableJob, completeDurableJob, failDurableJob, heartbeatDurableJob,
  listClaimableDurableJobs, markDurableJobNeedsReview, recoverExpiredDurableJobs,
  saveIdempotentGradingResult, type DurableQueueJob,
} from './durableQueueStore.ts';
import { AllKeysExhaustedError, isRateLimitOrQuotaError } from './geminiKeyManager.ts';
import { processDurableGradingJob } from './durableGradingProcessor.ts';
import { ObjectStorageError } from './objectStorage.ts';

export type DurableWorkerProcessor=(job:DurableQueueJob)=>Promise<{outcome:'completed'|'needs_review';reason?:string;result?:Record<string,unknown>}>;
const DEFAULT_LEASE_MS=90_000, HEARTBEAT_INTERVAL_MS=30_000, QUOTA_RETRY_DELAY_MS=60_000;
export function makeWorkerId(prefix='worker'){return `${prefix}_${crypto.randomBytes(6).toString('hex')}`;}
async function defaultProcessor(job:DurableQueueJob):Promise<{outcome:'completed'|'needs_review';reason?:string;result?:Record<string,unknown>}>{
  const result=await processDurableGradingJob(job);
  return {outcome:'completed',result};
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
    if(err instanceof ObjectStorageError && (err.statusCode===403 || err.statusCode===409 || err.statusCode===413)){
      const reviewed=await markDurableJobNeedsReview({uid:input.uid,jobId:claimed.jobId,workerId:input.workerId,fencingToken:claimed.fencingToken,reason:msg,nowMs:input.nowMs});
      return reviewed?'needs_review':'skipped';
    }
    const status=await failDurableJob({uid:input.uid,jobId:claimed.jobId,workerId:input.workerId,fencingToken:claimed.fencingToken,error:msg,retryAfterMs:quota?QUOTA_RETRY_DELAY_MS:undefined,nowMs:input.nowMs});
    return status==='dead_letter'?'dead_letter':status==='retry_wait'?'retry_wait':'skipped';
  }finally{clearInterval(timer);}
}
export async function runDurableWorkerCycle(input:{uid:string;workerId?:string;maxJobs?:number;leaseMs?:number;processor?:DurableWorkerProcessor}):Promise<{recovered:number;processed:number}>{
  const workerId=input.workerId??makeWorkerId(),recovered=await recoverExpiredDurableJobs({uid:input.uid}),jobs=await listClaimableDurableJobs({uid:input.uid,limit:input.maxJobs??5});let processed=0;
  for(const job of jobs){const status=await processSingleDurableJob({uid:input.uid,jobId:job.jobId,workerId,leaseMs:input.leaseMs,processor:input.processor});if(status!=='skipped')processed++;}
  return {recovered,processed};
}
