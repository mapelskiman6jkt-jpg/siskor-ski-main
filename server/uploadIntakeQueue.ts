import crypto from 'node:crypto';
import { getAdminFirestore } from './firebaseAdmin.ts';
import { enqueueDurableJob, sha256QueuePayload } from './durableQueueStore.ts';
import { createGradingWorkManifest } from './gradingWorkManifestStore.ts';
import { getGradingAssignment } from './gradingAssignmentStore.ts';
import type { PrivateUploadIntentRecord } from './privateUploadIntentStore.ts';

export class UploadIntakeQueueError extends Error {
  constructor(message:string,readonly statusCode:number){super(message);this.name='UploadIntakeQueueError';}
}
function validateId(value:unknown,label:string):string{
  if(typeof value!=='string'||!/^[A-Za-z0-9_-]{8,128}$/.test(value))throw new UploadIntakeQueueError(label+' tidak valid.',400);
  return value;
}
function resolveObjectId(uid:string,objectKey:unknown):{objectKey:string;objectId:string}{
  if(typeof objectKey!=='string')throw new UploadIntakeQueueError('Object key wajib diisi.',400);
  const prefix=`workspaces/${uid}/incoming/`,objectId=objectKey.startsWith(prefix)?objectKey.slice(prefix.length):'';
  if(!/^[a-f0-9-]{36}$/i.test(objectId))throw new UploadIntakeQueueError('Object key bukan milik workspace aktif.',403);
  return {objectKey,objectId};
}
function safeIdFromText(prefix:string,raw:string){return prefix+'_'+crypto.createHash('sha256').update(raw).digest('hex').slice(0,24);}

/** Queue one teacher-uploaded file/batch against the canonical published class.
 * studentId is deliberately null: a class-level upload is not an individual student submission.
 */
export async function enqueueFinalizedUploadForIntake(input:{uid:string;schoolId:string;assignmentId:unknown;requestId:unknown;objectKey:unknown;nowMs?:number}){
  const schoolId=validateId(input.schoolId,'School ID'),assignmentId=validateId(input.assignmentId,'Assignment ID'),requestId=validateId(input.requestId,'Request ID');
  const {objectKey,objectId}=resolveObjectId(input.uid,input.objectKey),assignment=await getGradingAssignment(input.uid,schoolId,assignmentId);
  let classId=assignment.classId;
  if(!classId){
    const normalizedClassKey=assignment.className.trim().toLocaleLowerCase('id-ID').replace(/\s+/g,' ');
    const classSnap=await getAdminFirestore().collection(`schools/${schoolId}/classes`).where('normalizedClassKey','==',normalizedClassKey).limit(2).get();
    if(classSnap.size!==1||classSnap.docs[0].get('status')!=='active'||classSnap.docs[0].get('schoolId')!==schoolId)throw new UploadIntakeQueueError('Kelas kanonis tidak dapat dipastikan secara unik dan aktif.',409);
    classId=classSnap.docs[0].id;
  }
  if(typeof classId!=='string'||!/^[A-Za-z0-9_-]{8,128}$/.test(classId))throw new UploadIntakeQueueError('ID kelas kanonis tidak valid.',409);
  const ref=getAdminFirestore().doc(`workspaces/${input.uid}/uploadIntents/${objectId}`),snap=await ref.get();
  if(!snap.exists)throw new UploadIntakeQueueError('Upload intent tidak ditemukan.',404);
  const file=snap.data() as PrivateUploadIntentRecord;
  if(file.uid!==input.uid||file.objectKey!==objectKey)throw new UploadIntakeQueueError('Kepemilikan upload intent tidak cocok.',403);
  if(file.status!=='finalized'||!Number.isFinite(file.finalizedAtMs))throw new UploadIntakeQueueError('Berkas harus lolos finalisasi dan verifikasi checksum terlebih dahulu.',409);
  const manifestId='manifest_'+crypto.createHash('sha256').update(input.uid+':'+requestId).digest('hex').slice(0,32);
  const manifestResult=await createGradingWorkManifest({uid:input.uid,manifestId,schoolId,assignmentId,requestId,files:[{objectKey:file.objectKey,originalName:file.originalName,contentType:file.contentType,sizeBytes:file.sizeBytes,sha256:file.sha256}],snapshots:assignment.snapshots,nowMs:input.nowMs});
  const idempotencyKey=safeIdFromText('idemp',`${input.uid}:${schoolId}:${assignmentId}:${requestId}`);
  const payload={schemaVersion:2,kind:'finalized_upload_intake',uid:input.uid,schoolId,teacherWorkspaceId:input.uid,classId,studentId:null,className:assignment.className,assignmentId,rubricId:assignment.rubricId??null,isSupplemental:assignment.isSupplemental,replaceExisting:assignment.replaceExisting,requestId,manifestId,manifestHash:manifestResult.manifest.manifestHash,file:{objectKey:file.objectKey,originalName:file.originalName,contentType:file.contentType,sizeBytes:file.sizeBytes,sha256:file.sha256,finalizedAtMs:file.finalizedAtMs}};
  const payloadHash=sha256QueuePayload(payload);
  const queued=await enqueueDurableJob({uid:input.uid,requestId,idempotencyKey,identity:{schoolId,teacherWorkspaceId:input.uid,classId,studentId:null},payloadHash,payload,nowMs:input.nowMs});
  return {jobId:queued.job.jobId,status:queued.job.status,duplicate:queued.duplicate,payloadHash:queued.job.payloadHash,manifestId,manifestHash:manifestResult.manifest.manifestHash,manifestDuplicate:manifestResult.duplicate,gradingScheduled:false};
}
