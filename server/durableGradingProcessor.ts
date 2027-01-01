import crypto from 'node:crypto';
import { getAdminFirestore } from './firebaseAdmin.ts';
import { processAndGradeAssignments } from './assessmentEngine.ts';
import { processAssignmentsWithCustomRubric } from './customRubricAssignmentRouter.ts';
import { getGradingAssignment, type GradingAssignmentRecord } from './gradingAssignmentStore.ts';
import { getGradingWorkManifest, type GradingManifestFile, type GradingWorkManifest } from './gradingWorkManifestStore.ts';
import { loadSingleRubric } from './rubricStore.ts';
import { downloadVerifiedPrivateObject } from './objectStorage.ts';
import type { ClassRoster, TemplateSchema } from '../shared/types.ts';
import type { DurableQueueJob } from './durableQueueStore.ts';

function stable(value: unknown): string {
  if (Array.isArray(value)) return '[' + value.map(stable).join(',') + ']';
  if (value && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b));
    return '{' + entries.map(([k, v]) => JSON.stringify(k) + ':' + stable(v)).join(',') + '}';
  }
  return JSON.stringify(value) ?? 'null';
}
function sha256(value: string): string {
  return crypto.createHash('sha256').update(value).digest('hex');
}
function requireString(value: unknown, label: string): string {
  if (typeof value !== 'string' || !value.trim()) throw new Error(label + ' tidak tersedia pada job.');
  return value;
}
function verifyManifestHash(manifest: GradingWorkManifest): void {
  const base = {
    manifestId: manifest.manifestId,
    uid: manifest.uid,
    ...(manifest.schoolId ? { schoolId: manifest.schoolId } : {}),
    assignmentId: manifest.assignmentId,
    requestId: manifest.requestId,
    files: manifest.files,
    snapshots: manifest.snapshots,
  };
  if (sha256(JSON.stringify(base)) !== manifest.manifestHash) {
    throw new Error('Integritas manifest tugas tidak cocok; pekerjaan ditahan.');
  }
}
async function readSnapshot(uid: string, ref: GradingAssignmentRecord['snapshots'][number]): Promise<any> {
  const snap = await getAdminFirestore().doc(`workspaces/${uid}/gradingSnapshots/${ref.snapshotId}`).get();
  if (!snap.exists || snap.get('kind') !== ref.kind || snap.get('sha256') !== ref.sha256) {
    throw new Error('Snapshot ' + ref.kind + ' tidak ditemukan atau hash-nya berubah.');
  }
  const payload = snap.get('payload');
  if (sha256(stable(payload)) !== ref.sha256) throw new Error('Isi snapshot ' + ref.kind + ' tidak lolos verifikasi hash.');
  return payload;
}

export interface DurableGradingProcessorDependencies {
  getManifest: typeof getGradingWorkManifest;
  getAssignment: typeof getGradingAssignment;
  readSnapshot: (uid: string, ref: GradingAssignmentRecord['snapshots'][number]) => Promise<any>;
  download: typeof downloadVerifiedPrivateObject;
  loadRubric: typeof loadSingleRubric;
  processStandard: typeof processAndGradeAssignments;
  processCustom: typeof processAssignmentsWithCustomRubric;
}
const defaultDependencies: DurableGradingProcessorDependencies = {
  getManifest: getGradingWorkManifest,
  getAssignment: getGradingAssignment,
  readSnapshot,
  download: downloadVerifiedPrivateObject,
  loadRubric: loadSingleRubric,
  processStandard: processAndGradeAssignments,
  processCustom: processAssignmentsWithCustomRubric,
};

function validateRosterSnapshot(payload: any, assignment: GradingAssignmentRecord): ClassRoster {
  if (!payload || payload.classId !== assignment.classId || payload.className !== assignment.className ||
      !Array.isArray(payload.students) || payload.students.length < 1) {
    throw new Error('Snapshot roster tidak cocok dengan tugas kanonis.');
  }
  const students = payload.students.map((student: any) => ({
    no: Number(student?.no),
    name: typeof student?.name === 'string' ? student.name.trim() : '',
  }));
  if (students.some((student: any) => !Number.isSafeInteger(student.no) || student.no < 1 || !student.name)) {
    throw new Error('Snapshot roster berisi identitas siswa yang tidak valid.');
  }
  return {
    className: assignment.className,
    homeroomTeacher: typeof payload.homeroomTeacher === 'string' ? payload.homeroomTeacher : undefined,
    students,
    templateMeta: payload.templateMeta && typeof payload.templateMeta === 'object' ? payload.templateMeta as TemplateSchema : undefined,
  };
}
function stripInlinePreviews(value: any): any {
  if (Array.isArray(value)) return value.map(stripInlinePreviews);
  if (!value || typeof value !== 'object') return value;
  const out: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value)) {
    if (key === 'visualPreviewDataUrl') continue;
    out[key] = stripInlinePreviews(item);
  }
  return out;
}
function verifyJobAssignment(job: DurableQueueJob, assignment: GradingAssignmentRecord, manifest: GradingWorkManifest): void {
  const payload = job.payload as Record<string, any>;
  if (assignment.uid !== job.uid || assignment.schoolId !== job.schoolId ||
      assignment.assignmentId !== manifest.assignmentId || assignment.assignmentId !== payload.assignmentId ||
      assignment.classId !== payload.classId || assignment.className !== payload.className ||
      (assignment.rubricId ?? null) !== (payload.rubricId ?? null) ||
      manifest.uid !== job.uid || manifest.schoolId !== job.schoolId ||
      manifest.assignmentId !== assignment.assignmentId || manifest.requestId !== job.requestId) {
    throw new Error('Identitas job, manifest, sekolah, atau tugas tidak saling cocok.');
  }
}
function verifyManifestFiles(job: DurableQueueJob, files: GradingManifestFile[]): void {
  if (!Array.isArray(files) || files.length < 1 || files.length > 100) throw new Error('Daftar file manifest tidak valid.');
  const payloadFile = (job.payload as Record<string, any>).file;
  if (!payloadFile || !files.some(file => file.objectKey === payloadFile.objectKey &&
      file.sizeBytes === payloadFile.sizeBytes && file.sha256 === payloadFile.sha256)) {
    throw new Error('File pada job tidak cocok dengan manifest yang ditandatangani.');
  }
}

export function createDurableGradingProcessor(dependencies: DurableGradingProcessorDependencies = defaultDependencies) { return async function processDurableGradingJob(job: DurableQueueJob): Promise<Record<string, unknown>> {
  const payload = job.payload as Record<string, any>;
  const manifestId = requireString(payload.manifestId, 'Manifest ID');
  const assignmentId = requireString(payload.assignmentId, 'Assignment ID');
  const manifest = await dependencies.getManifest(job.uid, manifestId);
  if (!manifest) throw new Error('Manifest tugas tidak ditemukan.');
  verifyManifestHash(manifest);
  const assignment = await dependencies.getAssignment(job.uid, job.schoolId, assignmentId);
  verifyJobAssignment(job, assignment, manifest);
  verifyManifestFiles(job, manifest.files);

  const snapshotRefs = assignment.snapshots;
  const rosterRef = snapshotRefs.find(item => item.kind === 'roster');
  const deadlineRef = snapshotRefs.find(item => item.kind === 'deadline');
  const rubricRef = snapshotRefs.find(item => item.kind === 'rubric');
  const assignmentRef = snapshotRefs.find(item => item.kind === 'assignment');
  if (!rosterRef || !deadlineRef || !assignmentRef) throw new Error('Snapshot roster, deadline, atau assignment tidak lengkap.');
  const [rosterPayload, deadlinePayload, assignmentPayload] = await Promise.all([
    dependencies.readSnapshot(job.uid, rosterRef), dependencies.readSnapshot(job.uid, deadlineRef), dependencies.readSnapshot(job.uid, assignmentRef),
  ]);
  if (assignmentPayload?.uid !== assignment.uid || assignmentPayload?.schoolId !== assignment.schoolId ||
      assignmentPayload?.assignmentId !== assignment.assignmentId || assignmentPayload?.classId !== assignment.classId) {
    throw new Error('Snapshot assignment tidak cocok dengan definisi tugas kanonis.');
  }
  if (deadlinePayload?.timezone !== 'Asia/Jakarta') throw new Error('Snapshot kebijakan tenggat tidak valid.');
  const roster = validateRosterSnapshot(rosterPayload, assignment);

  const files = await Promise.all(manifest.files.map(async file => ({
    originalname: file.originalName,
    buffer: await dependencies.download({
      uid: job.uid, objectKey: file.objectKey, expectedSizeBytes: file.sizeBytes, expectedSha256: file.sha256,
    }),
    mimetype: file.contentType,
  })));

  let result: {
    assessments: Record<string, any>;
    fileReports: unknown[];
    unmatchedSubmissions: unknown[];
  };
  if (assignment.rubricId) {
    if (!rubricRef) throw new Error('Snapshot rubrik tugas tidak tersedia.');
    const rubricPayload = await dependencies.readSnapshot(job.uid, rubricRef);
    const currentRubric = await dependencies.loadRubric(job.uid, assignment.rubricId);
    if (stable(currentRubric) !== stable(rubricPayload)) {
      throw new Error('Rubrik master sudah berubah dari snapshot tugas; penilaian ditahan agar versi rubrik tidak tertukar.');
    }
    result = await dependencies.processCustom({
      actorUid: job.uid,
      rubricId: assignment.rubricId,
      files,
      rosters: [roster],
      templateMeta: roster.templateMeta ?? null,
      isSupplemental: assignment.isSupplemental,
      targetClassName: assignment.className,
    });
    const rubricAfter = await dependencies.loadRubric(job.uid, assignment.rubricId);
    if (stable(rubricAfter) !== stable(rubricPayload)) {
      throw new Error('Rubrik berubah ketika penilaian berlangsung; hasil ditahan untuk verifikasi.');
    }
  } else {
    result = await dependencies.processStandard({
      files,
      rosters: [roster],
      templateMeta: roster.templateMeta ?? null,
      isSupplemental: assignment.isSupplemental,
      targetClassName: assignment.className,
    });
  }

  const assessment = result.assessments?.[assignment.className];
  if (!assessment || assessment.className !== assignment.className || !Array.isArray(assessment.students)) {
    throw new Error('Mesin penilaian tidak menghasilkan asesmen untuk kelas yang ditugaskan.');
  }
  const safeResult = stripInlinePreviews({
    schemaVersion: 1,
    kind: 'durable_grading_result',
    uid: job.uid,
    schoolId: job.schoolId,
    assignmentId: assignment.assignmentId,
    requestId: job.requestId,
    manifestId,
    manifestHash: manifest.manifestHash,
    classId: assignment.classId,
    className: assignment.className,
    rubricId: assignment.rubricId,
    assessment,
    fileReports: result.fileReports,
    unmatchedSubmissions: result.unmatchedSubmissions,
    completedAtMs: Date.now(),
  }) as Record<string, unknown>;
  if (Buffer.byteLength(JSON.stringify(safeResult), 'utf8') > 700 * 1024) {
    throw new Error('Hasil penilaian terlalu besar untuk disimpan aman sebagai satu dokumen; perlu jalur penyimpanan hasil terpisah.');
  }
  return safeResult;
  };
}

export const processDurableGradingJob = createDurableGradingProcessor();
