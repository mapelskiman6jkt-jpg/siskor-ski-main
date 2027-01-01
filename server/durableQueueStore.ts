import crypto from 'node:crypto';
import { getAdminFirestore } from './firebaseAdmin.ts';

export type DurableQueueStatus = 'queued' | 'running' | 'retry_wait' | 'completed' | 'needs_review' | 'dead_letter' | 'cancelled';
export interface DurableQueueIdentity {
  schoolId: string;
  teacherWorkspaceId: string;
  classId: string;
  /** Null for teacher-uploaded class/batch intake; never invent a student identity. */
  studentId: string | null;
}
export interface DurableQueueJob extends DurableQueueIdentity {
  schemaVersion: 2; jobId: string; uid: string; requestId: string; idempotencyKey: string;
  payloadHash: string; payload: Record<string, unknown>; status: DurableQueueStatus;
  attempt: number; maxAttempts: number; createdAtMs: number; updatedAtMs: number;
  availableAtMs: number; leaseOwner: string | null; leaseUntilMs: number | null;
  heartbeatAtMs: number | null; fencingToken: number; resultHash: string | null;
  resultRef: string | null; lastError: string | null; completedAtMs: number | null;
}
export class DurableQueueError extends Error {
  constructor(message: string, readonly statusCode: number) { super(message); this.name='DurableQueueError'; }
}
const SAFE_ID=/^[A-Za-z0-9_-]{8,128}$/; const SHA256=/^[a-f0-9]{64}$/i;
const DEFAULT_MAX_ATTEMPTS=6, DEFAULT_LEASE_MS=90_000, MIN_LEASE_MS=10_000, MAX_LEASE_MS=15*60_000;
const BASE_BACKOFF_MS=2_000, MAX_BACKOFF_MS=15*60_000;
function assertId(v:unknown,label:string): asserts v is string { if(typeof v!=='string'||!SAFE_ID.test(v)) throw new DurableQueueError(label+' tidak valid.',400); }
function assertHash(v:unknown,label:string): asserts v is string { if(typeof v!=='string'||!SHA256.test(v)) throw new DurableQueueError(label+' harus SHA-256 hexadecimal.',400); }
function validateIdentity(i:DurableQueueIdentity) {
  assertId(i?.schoolId,'schoolId'); assertId(i?.teacherWorkspaceId,'teacherWorkspaceId'); assertId(i?.classId,'classId');
  if(i?.studentId!==null) assertId(i?.studentId,'studentId');
}
function safeDocPart(v:string){ assertId(v,'ID'); return v; }
function canonicalJson(v:unknown):string {
  if(v===null||typeof v==='string'||typeof v==='boolean') return JSON.stringify(v);
  if(typeof v==='number'){ if(!Number.isFinite(v)) throw new DurableQueueError('Payload mengandung angka tidak valid.',400); return JSON.stringify(v); }
  if(Array.isArray(v)) return '['+v.map(canonicalJson).join(',')+']';
  if(typeof v==='object'){ const p=Object.getPrototypeOf(v); if(p!==Object.prototype&&p!==null) throw new DurableQueueError('Payload harus JSON biasa.',400);
    const r=v as Record<string,unknown>; return '{'+Object.keys(r).sort().map(k=>JSON.stringify(k)+':'+canonicalJson(r[k])).join(',')+'}'; }
  throw new DurableQueueError('Payload hanya boleh berisi data JSON.',400);
}
export function sha256QueuePayload(v:unknown){ return crypto.createHash('sha256').update(canonicalJson(v)).digest('hex'); }
function queueRefs(uid:string,requestId:string,idempotencyKey:string){
  safeDocPart(uid); safeDocPart(requestId); const db=getAdminFirestore();
  return {db,job:db.doc(`workspaces/${uid}/durableGradingQueue/${requestId}`),
    receipt:db.doc(`workspaces/${uid}/durableQueueRequests/${crypto.createHash('sha256').update(idempotencyKey).digest('hex')}`)};
}
export async function enqueueDurableJob(input:{uid:string;requestId:string;idempotencyKey:string;identity:DurableQueueIdentity;payloadHash:string;payload:Record<string,unknown>;maxAttempts?:number;nowMs?:number}):Promise<{job:DurableQueueJob;duplicate:boolean}>{
  safeDocPart(input.uid); safeDocPart(input.requestId); validateIdentity(input.identity); assertId(input.idempotencyKey,'idempotencyKey'); assertHash(input.payloadHash,'payloadHash');
  if(!input.payload||typeof input.payload!=='object'||Array.isArray(input.payload)) throw new DurableQueueError('Payload harus berupa objek.',400);
  const hash=sha256QueuePayload(input.payload); if(hash!==input.payloadHash.toLowerCase()) throw new DurableQueueError('Hash payload tidak cocok.',400);
  const maxAttempts=input.maxAttempts??DEFAULT_MAX_ATTEMPTS; if(!Number.isInteger(maxAttempts)||maxAttempts<1||maxAttempts>20) throw new DurableQueueError('maxAttempts harus 1–20.',400);
  const {db,job:jr,receipt:rr}=queueRefs(input.uid,input.requestId,input.idempotencyKey), now=input.nowMs??Date.now();
  return db.runTransaction(async tx=>{
    const [rs,js]=await Promise.all([tx.get(rr),tx.get(jr)]);
    if(rs.exists||js.exists){
      if(!rs.exists||!js.exists) throw new DurableQueueError('Receipt dan job tidak sinkron; perlu pemeriksaan operator.',500);
      const prior=js.data() as DurableQueueJob, receipt=rs.data() as Record<string,unknown>;
      const same=prior.schoolId===input.identity.schoolId&&prior.teacherWorkspaceId===input.identity.teacherWorkspaceId&&prior.classId===input.identity.classId&&prior.studentId===input.identity.studentId;
      if(receipt.idempotencyKey!==input.idempotencyKey||prior.payloadHash!==hash||!same) throw new DurableQueueError('Idempotency key sudah terikat pada pengiriman atau identitas berbeda.',409);
      return {job:prior,duplicate:true};
    }
    const created:DurableQueueJob={schemaVersion:2,jobId:input.requestId,uid:input.uid,requestId:input.requestId,idempotencyKey:input.idempotencyKey,...input.identity,payloadHash:hash,payload:input.payload,status:'queued',attempt:0,maxAttempts,createdAtMs:now,updatedAtMs:now,availableAtMs:now,leaseOwner:null,leaseUntilMs:null,heartbeatAtMs:null,fencingToken:0,resultHash:null,resultRef:null,lastError:null,completedAtMs:null};
    tx.create(jr,created); tx.create(rr,{schemaVersion:2,idempotencyKey:input.idempotencyKey,requestId:input.requestId,jobId:input.requestId,payloadHash:hash,...input.identity,createdAtMs:now});
    return {job:created,duplicate:false};
  });
}
export async function getDurableJob(uid:string,jobId:string):Promise<DurableQueueJob|null>{
  safeDocPart(uid); safeDocPart(jobId); const s=await getAdminFirestore().doc(`workspaces/${uid}/durableGradingQueue/${jobId}`).get();
  if(!s.exists)return null; const j=s.data() as DurableQueueJob; if(j.uid!==uid||j.jobId!==jobId) throw new DurableQueueError('Kepemilikan job tidak cocok.',403); return j;
}
export async function listClaimableDurableJobs(input:{uid:string;limit?:number;nowMs?:number}):Promise<DurableQueueJob[]>{
  safeDocPart(input.uid); const limit=Math.min(50,Math.max(1,Math.trunc(input.limit??10))),now=input.nowMs??Date.now(),c=getAdminFirestore().collection(`workspaces/${input.uid}/durableGradingQueue`);
  const [a,b]=await Promise.all([c.where('status','==','queued').where('availableAtMs','<=',now).limit(limit).get(),c.where('status','==','retry_wait').where('availableAtMs','<=',now).limit(limit).get()]);
  return [...a.docs,...b.docs].map(d=>d.data() as DurableQueueJob).sort((x,y)=>x.availableAtMs-y.availableAtMs||x.createdAtMs-y.createdAtMs).slice(0,limit);
}
export async function claimDurableJob(input:{uid:string;jobId:string;workerId:string;leaseMs?:number;nowMs?:number}):Promise<DurableQueueJob|null>{
  safeDocPart(input.uid);safeDocPart(input.jobId);assertId(input.workerId,'workerId');const lease=input.leaseMs??DEFAULT_LEASE_MS;
  if(!Number.isInteger(lease)||lease<MIN_LEASE_MS||lease>MAX_LEASE_MS)throw new DurableQueueError('leaseMs di luar batas.',400);
  const db=getAdminFirestore(),ref=db.doc(`workspaces/${input.uid}/durableGradingQueue/${input.jobId}`),now=input.nowMs??Date.now();
  return db.runTransaction(async tx=>{const s=await tx.get(ref);if(!s.exists)return null;const j=s.data() as DurableQueueJob;
    const ok=(j.status==='running'&&(j.leaseUntilMs??0)<=now)||((j.status==='queued'||j.status==='retry_wait')&&j.availableAtMs<=now);if(!ok)return null;
    if(j.attempt>=j.maxAttempts){tx.update(ref,{status:'dead_letter',updatedAtMs:now,lastError:j.lastError||'Batas percobaan habis.',leaseOwner:null,leaseUntilMs:null});return null;}
    const next={...j,status:'running' as const,attempt:j.attempt+1,leaseOwner:input.workerId,leaseUntilMs:now+lease,heartbeatAtMs:now,fencingToken:(j.fencingToken||0)+1,updatedAtMs:now};tx.set(ref,next);return next;});
}
export async function heartbeatDurableJob(input:{uid:string;jobId:string;workerId:string;fencingToken:number;leaseMs?:number;nowMs?:number}):Promise<boolean>{
  const db=getAdminFirestore(),ref=db.doc(`workspaces/${safeDocPart(input.uid)}/durableGradingQueue/${safeDocPart(input.jobId)}`),now=input.nowMs??Date.now(),lease=input.leaseMs??DEFAULT_LEASE_MS;
  if(!Number.isInteger(lease)||lease<MIN_LEASE_MS||lease>MAX_LEASE_MS)throw new DurableQueueError('leaseMs di luar batas.',400);
  return db.runTransaction(async tx=>{const s=await tx.get(ref);if(!s.exists)return false;const j=s.data() as DurableQueueJob;if(j.status!=='running'||j.leaseOwner!==input.workerId||j.fencingToken!==input.fencingToken||(j.leaseUntilMs??0)<=now)return false;tx.update(ref,{heartbeatAtMs:now,leaseUntilMs:now+lease,updatedAtMs:now});return true;});
}
export async function saveIdempotentGradingResult(input:{uid:string;jobId:string;schoolId:string;workerId:string;fencingToken:number;result:Record<string,unknown>;nowMs?:number}):Promise<{resultRef:string;resultHash:string;duplicate:boolean}>{
  safeDocPart(input.uid);safeDocPart(input.jobId);assertId(input.schoolId,'schoolId');assertId(input.workerId,'workerId');const db=getAdminFirestore(),jr=db.doc(`workspaces/${input.uid}/durableGradingQueue/${input.jobId}`),path=`workspaces/${input.uid}/durableGradingResults/${input.jobId}`,rr=db.doc(path),hash=sha256QueuePayload(input.result),now=input.nowMs??Date.now();
  return db.runTransaction(async tx=>{const [s,rs]=await Promise.all([tx.get(jr),tx.get(rr)]);if(!s.exists)throw new DurableQueueError('Job tidak ditemukan.',404);const j=s.data() as DurableQueueJob;if(j.schoolId!==input.schoolId)throw new DurableQueueError('Identitas sekolah tidak cocok.',403);
    if(rs.exists){const p=rs.data() as Record<string,unknown>;if(p.resultHash===hash)return {resultRef:path,resultHash:hash,duplicate:true};throw new DurableQueueError('Hasil penilaian sudah tercatat dengan isi berbeda.',409);}
    if(j.status!=='running'||j.leaseOwner!==input.workerId||j.fencingToken!==input.fencingToken||(j.leaseUntilMs??0)<=now)throw new DurableQueueError('Lease worker tidak valid atau sudah kedaluwarsa.',409);
    tx.create(rr,{schemaVersion:1,jobId:input.jobId,uid:input.uid,schoolId:input.schoolId,fencingToken:input.fencingToken,resultHash:hash,result:input.result,createdAtMs:now});return {resultRef:path,resultHash:hash,duplicate:false};});
}
export async function completeDurableJob(input:{uid:string;jobId:string;workerId:string;fencingToken:number;resultHash:string;resultRef:string;nowMs?:number}):Promise<boolean>{
  assertHash(input.resultHash,'resultHash');if(typeof input.resultRef!=='string'||!input.resultRef||input.resultRef.length>512)throw new DurableQueueError('resultRef tidak valid.',400);
  const db=getAdminFirestore(),ref=db.doc(`workspaces/${safeDocPart(input.uid)}/durableGradingQueue/${safeDocPart(input.jobId)}`),now=input.nowMs??Date.now();
  return db.runTransaction(async tx=>{const s=await tx.get(ref);if(!s.exists)return false;const j=s.data() as DurableQueueJob;if(j.status==='completed'){if(j.resultHash===input.resultHash.toLowerCase()&&j.resultRef===input.resultRef)return true;throw new DurableQueueError('Job telah selesai dengan hasil berbeda.',409);}
    if(j.status!=='running'||j.leaseOwner!==input.workerId||j.fencingToken!==input.fencingToken||(j.leaseUntilMs??0)<=now)return false;
    tx.update(ref,{status:'completed',resultHash:input.resultHash.toLowerCase(),resultRef:input.resultRef,completedAtMs:now,updatedAtMs:now,leaseOwner:null,leaseUntilMs:null,heartbeatAtMs:now});return true;});
}
export async function markDurableJobNeedsReview(input:{uid:string;jobId:string;workerId:string;fencingToken:number;reason:string;nowMs?:number}):Promise<boolean>{
  const db=getAdminFirestore(),ref=db.doc(`workspaces/${safeDocPart(input.uid)}/durableGradingQueue/${safeDocPart(input.jobId)}`),now=input.nowMs??Date.now();
  return db.runTransaction(async tx=>{const s=await tx.get(ref);if(!s.exists)return false;const j=s.data() as DurableQueueJob;if(j.status==='needs_review')return true;
    if(j.status!=='running'||j.leaseOwner!==input.workerId||j.fencingToken!==input.fencingToken||(j.leaseUntilMs??0)<=now)return false;
    tx.update(ref,{status:'needs_review',lastError:String(input.reason||'Bukti tidak dapat diverifikasi.').slice(0,1000),updatedAtMs:now,leaseOwner:null,leaseUntilMs:null});return true;});
}
export async function failDurableJob(input:{uid:string;jobId:string;workerId:string;fencingToken:number;error:string;retryAfterMs?:number;baseDelayMs?:number;maxDelayMs?:number;jitter?:number;nowMs?:number}):Promise<DurableQueueStatus|null>{
  const db=getAdminFirestore(),ref=db.doc(`workspaces/${safeDocPart(input.uid)}/durableGradingQueue/${safeDocPart(input.jobId)}`),now=input.nowMs??Date.now(),jitter=input.jitter??Math.random();
  if(!Number.isFinite(jitter)||jitter<0||jitter>1)throw new DurableQueueError('jitter tidak valid.',400);
  return db.runTransaction(async tx=>{const s=await tx.get(ref);if(!s.exists)return null;const j=s.data() as DurableQueueJob;if(j.status!=='running'||j.leaseOwner!==input.workerId||j.fencingToken!==input.fencingToken||(j.leaseUntilMs??0)<=now)return null;
    const message=String(input.error||'Kesalahan worker').slice(0,1000);if(j.attempt>=j.maxAttempts){tx.update(ref,{status:'dead_letter',lastError:message,updatedAtMs:now,leaseOwner:null,leaseUntilMs:null});return 'dead_letter';}
    const base=Math.max(1000,input.baseDelayMs??BASE_BACKOFF_MS),cap=Math.max(base,input.maxDelayMs??MAX_BACKOFF_MS),exp=Math.min(cap,base*2**Math.max(0,j.attempt-1)),delay=Number.isFinite(input.retryAfterMs)?Math.max(0,Math.min(cap,Number(input.retryAfterMs))):Math.round(exp*(0.5+jitter*0.5));
    tx.update(ref,{status:'retry_wait',lastError:message,availableAtMs:now+delay,updatedAtMs:now,leaseOwner:null,leaseUntilMs:null});return 'retry_wait';});
}
export async function recoverExpiredDurableJobs(input:{uid:string;limit?:number;nowMs?:number}):Promise<number>{
  safeDocPart(input.uid);const limit=Math.min(200,Math.max(1,Math.trunc(input.limit??100))),now=input.nowMs??Date.now(),db=getAdminFirestore();
  const snap=await db.collection(`workspaces/${input.uid}/durableGradingQueue`).where('status','==','running').where('leaseUntilMs','<=',now).limit(limit).get();let count=0;
  for(const d of snap.docs){const changed=await db.runTransaction(async tx=>{const s=await tx.get(d.ref);if(!s.exists)return false;const j=s.data() as DurableQueueJob;if(j.status!=='running'||(j.leaseUntilMs??Infinity)>now)return false;
    if(j.attempt>=j.maxAttempts)tx.update(d.ref,{status:'dead_letter',updatedAtMs:now,leaseOwner:null,leaseUntilMs:null,lastError:j.lastError||'Lease kedaluwarsa dan batas percobaan habis.'});
    else tx.update(d.ref,{status:'retry_wait',availableAtMs:now,updatedAtMs:now,leaseOwner:null,leaseUntilMs:null,lastError:j.lastError||'Worker lease expired; recovered.'});return true;});if(changed)count++;}
  return count;
}
export async function requeueDeadLetterJob(input:{uid:string;jobId:string;operatorId:string;nowMs?:number}):Promise<boolean>{
  assertId(input.operatorId,'operatorId');const db=getAdminFirestore(),ref=db.doc(`workspaces/${safeDocPart(input.uid)}/durableGradingQueue/${safeDocPart(input.jobId)}`),now=input.nowMs??Date.now();
  return db.runTransaction(async tx=>{const s=await tx.get(ref);if(!s.exists)return false;const j=s.data() as DurableQueueJob;if(j.status!=='dead_letter')return false;tx.update(ref,{status:'queued',attempt:0,availableAtMs:now,updatedAtMs:now,leaseOwner:null,leaseUntilMs:null,lastError:`Manual requeue by ${input.operatorId}`});return true;});
}
