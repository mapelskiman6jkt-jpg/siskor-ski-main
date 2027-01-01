import crypto from 'node:crypto';
import { getAdminFirestore } from './firebaseAdmin.ts';
import { loadAllRosters } from './workspaceStore.ts';
import { loadSingleRubric } from './rubricStore.ts';
import { INF1_DEADLINE_MS, INF23_DEADLINE_MS } from './deadlineEngine.ts';
import type { GradingSnapshotRef } from './gradingWorkManifestStore.ts';

export interface GradingAssignmentRecord {
  schemaVersion: 1;
  assignmentId: string;
  uid: string;
  schoolId: string;
  classId?: string;
  className: string;
  isSupplemental: boolean;
  replaceExisting: boolean;
  rubricId: string | null;
  snapshots: GradingSnapshotRef[];
  createdAtMs: number;
}
export class GradingAssignmentError extends Error {
  constructor(message: string, readonly statusCode: number) {
    super(message);
    this.name = 'GradingAssignmentError';
  }
}
const SAFE_ID = /^[A-Za-z0-9_-]{8,128}$/;
function stable(value: unknown): string {
  if (Array.isArray(value)) return '[' + value.map(stable).join(',') + ']';
  if (value && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b));
    return '{' + entries.map(([k, v]) => JSON.stringify(k) + ':' + stable(v)).join(',') + '}';
  }
  return JSON.stringify(value) ?? 'null';
}
function makeSnapshot(kind: GradingSnapshotRef['kind'], payload: unknown) {
  const serialized = stable(payload);
  const sha256 = crypto.createHash('sha256').update(serialized).digest('hex');
  const snapshotId = kind + '_' + sha256.slice(0, 40);
  return { ref: { kind, snapshotId, sha256 } as GradingSnapshotRef, document: { schemaVersion: 1, kind, sha256, payload } };
}
function normalizeClassName(value: string) {
  return value.trim().toLocaleLowerCase('id-ID').replace(/\s+/g, ' ');
}

/**
 * Creates an immutable, server-authored assignment definition and the roster,
 * rubric (when selected), and deadline snapshots it will use for later grading.
 * Client-provided roster/rubric/deadline snapshots are never accepted.
 */
export async function createGradingAssignment(input: {
  uid: string;
  schoolId: string;
  className: unknown;
  rubricId?: unknown;
  isSupplemental?: unknown;
  replaceExisting?: unknown;
  nowMs?: number;
}): Promise<GradingAssignmentRecord> {
  if (!SAFE_ID.test(input.uid) || !SAFE_ID.test(input.schoolId)) {
    throw new GradingAssignmentError('Identitas workspace atau sekolah tidak valid.', 400);
  }
  if (typeof input.className !== 'string' || !input.className.trim() || input.className.trim().length > 120) {
    throw new GradingAssignmentError('Nama kelas wajib diisi.', 400);
  }
  if (input.isSupplemental !== undefined && typeof input.isSupplemental !== 'boolean') {
    throw new GradingAssignmentError('Status tugas tambahan tidak valid.', 400);
  }
  if (input.replaceExisting !== undefined && typeof input.replaceExisting !== 'boolean') {
    throw new GradingAssignmentError('Opsi penggantian tugas tidak valid.', 400);
  }
  const isSupplemental = input.isSupplemental === true;
  const replaceExisting = input.replaceExisting === true;
  if (replaceExisting && !isSupplemental) {
    throw new GradingAssignmentError('Penggantian tugas utama belum didukung demi melindungi nilai yang sudah ada.', 409);
  }
  const className = input.className.trim();
  const rosters = await loadAllRosters(input.uid);
  const workspaceRoster = rosters.find(item => normalizeClassName(item.className) === normalizeClassName(className));
  if (!workspaceRoster || workspaceRoster.students.length === 0) {
    throw new GradingAssignmentError('Roster kelas tidak ditemukan atau belum memiliki siswa pada workspace guru.', 409);
  }

  // The school-published roster is the tenant-level identity source. The
  // teacher workspace roster must match it before it can seed a grading job.
  const db = getAdminFirestore();
  const publishedClassSnap = await db.collection(`schools/${input.schoolId}/classes`)
    .where('normalizedClassKey', '==', normalizeClassName(className))
    .limit(2)
    .get();
  if (publishedClassSnap.size !== 1) {
    throw new GradingAssignmentError('Kelas belum diterbitkan pada roster kanonis sekolah atau nama kelasnya tidak unik.', 409);
  }
  const publishedClass = publishedClassSnap.docs[0];
  if (publishedClass.get('status') !== 'active' || publishedClass.get('schoolId') !== input.schoolId) {
    throw new GradingAssignmentError('Kelas pada roster kanonis sekolah tidak aktif atau tidak cocok dengan sekolah.', 403);
  }
  const publishedStudentsSnap = await db.collection(`schools/${input.schoolId}/students`)
    .where('classId', '==', publishedClass.id)
    .get();
  const publishedStudents = publishedStudentsSnap.docs
    .filter(student => student.get('status') === 'active')
    .map(student => ({
      no: Number(student.get('rosterNumber') ?? 0),
      name: String(student.get('displayName') ?? '').trim(),
    }))
    .filter(student => Number.isSafeInteger(student.no) && student.no > 0 && student.name.length > 0)
    .sort((a, b) => a.no - b.no);
  const workspaceStudents = workspaceRoster.students
    .map(student => ({ no: Number(student.no), name: String(student.name).trim() }))
    .sort((a, b) => a.no - b.no);
  const normalizePersonName = (value: string) => value.normalize('NFKC').trim().replace(/\s+/g, ' ').toLocaleLowerCase('id-ID');
  const rosterMatches = publishedStudents.length > 0 &&
    publishedStudents.length === workspaceStudents.length &&
    publishedStudents.every((student, index) =>
      student.no === workspaceStudents[index].no &&
      normalizePersonName(student.name) === normalizePersonName(workspaceStudents[index].name)
    );
  if (!rosterMatches) {
    throw new GradingAssignmentError('Roster workspace guru belum sama dengan roster kanonis sekolah. Sinkronkan dan verifikasi roster sebelum membuat tugas.', 409);
  }
  const roster = {
    className: String(publishedClass.get('className') || workspaceRoster.className),
    homeroomTeacher: workspaceRoster.homeroomTeacher,
    students: publishedStudents,
    templateMeta: workspaceRoster.templateMeta,
  };

  let rubric: unknown = null;
  let rubricId: string | null = null;
  if (input.rubricId !== undefined && input.rubricId !== null && input.rubricId !== '') {
    if (typeof input.rubricId !== 'string' || !SAFE_ID.test(input.rubricId)) {
      throw new GradingAssignmentError('ID rubrik tidak valid.', 400);
    }
    try {
      rubric = await loadSingleRubric(input.uid, input.rubricId);
    } catch {
      throw new GradingAssignmentError('Rubrik yang dipilih tidak ditemukan pada workspace guru.', 404);
    }
    rubricId = input.rubricId;
  }

  const nowMs = input.nowMs ?? Date.now();
  const assignmentId = crypto.randomUUID();
  const rosterSnapshot = makeSnapshot('roster', {
    classId: publishedClass.id,
    className: roster.className,
    homeroomTeacher: roster.homeroomTeacher ?? null,
    students: roster.students.map(student => ({ no: student.no, name: student.name })),
    templateMeta: roster.templateMeta ?? null,
  });
  const deadlineSnapshot = makeSnapshot('deadline', {
    timezone: 'Asia/Jakarta',
    infographic1Deadline: new Date(INF1_DEADLINE_MS).toISOString(),
    infographic2And3Deadline: new Date(INF23_DEADLINE_MS).toISOString(),
    verifiedLateSubmissionScore: 0,
    ambiguousOrDateOnlyTimestamp: 'PERLU_VERIFIKASI_NULL',
    fileCreatedOrModifiedTimeIsNotSubmissionTime: true,
    policyVersion: 1,
  });
  const snapshots = [rosterSnapshot, deadlineSnapshot];
  if (rubric !== null) snapshots.push(makeSnapshot('rubric', rubric));
  const assignmentPayload = {
    schemaVersion: 1 as const,
    assignmentId,
    uid: input.uid,
    schoolId: input.schoolId,
    classId: publishedClass.id,
    className: roster.className,
    isSupplemental,
    replaceExisting,
    rubricId,
    createdAtMs: nowMs,
  };
  const assignmentSnapshot = makeSnapshot('assignment', assignmentPayload);
  snapshots.push(assignmentSnapshot);
  const record: GradingAssignmentRecord = { ...assignmentPayload, snapshots: snapshots.map(item => item.ref) };
  const assignmentDb = getAdminFirestore();
  const assignmentRef = assignmentDb.doc(`workspaces/${input.uid}/gradingAssignments/${assignmentId}`);
  const snapshotRefs = snapshots.map(item => ({
    ref: assignmentDb.doc(`workspaces/${input.uid}/gradingSnapshots/${item.ref.snapshotId}`),
    item,
  }));
  await assignmentDb.runTransaction(async tx => {
    const assignmentExisting = await tx.get(assignmentRef);
    if (assignmentExisting.exists) throw new GradingAssignmentError('ID tugas sudah digunakan.', 409);
    const existingSnapshots = await Promise.all(snapshotRefs.map(item => tx.get(item.ref)));
    for (let index = 0; index < existingSnapshots.length; index++) {
      const existing = existingSnapshots[index];
      const item = snapshotRefs[index].item;
      if (existing.exists && existing.get('sha256') !== item.ref.sha256) {
        throw new GradingAssignmentError('Terjadi konflik hash snapshot. Pembuatan tugas dibatalkan.', 409);
      }
    }
    snapshotRefs.forEach((item, index) => {
      if (!existingSnapshots[index].exists) tx.create(item.ref, item.item.document);
    });
    tx.create(assignmentRef, record);
  });
  return record;
}

export async function getGradingAssignment(uid: string, schoolId: string, assignmentId: string): Promise<GradingAssignmentRecord> {
  if (!SAFE_ID.test(uid) || !SAFE_ID.test(schoolId) || !SAFE_ID.test(assignmentId)) {
    throw new GradingAssignmentError('Identitas tugas tidak valid.', 400);
  }
  const snap = await getAdminFirestore().doc(`workspaces/${uid}/gradingAssignments/${assignmentId}`).get();
  if (!snap.exists) throw new GradingAssignmentError('Tugas kanonis tidak ditemukan. Buat definisi tugas terlebih dahulu.', 404);
  const record = snap.data() as GradingAssignmentRecord;
  if (record.uid !== uid || record.schoolId !== schoolId || record.assignmentId !== assignmentId) {
    throw new GradingAssignmentError('Tugas tidak dimiliki workspace dan sekolah aktif.', 403);
  }
  if (!Array.isArray(record.snapshots) || record.snapshots.length < 3 || record.snapshots.length > 4) {
    throw new GradingAssignmentError('Snapshot tugas belum lengkap. Pengiriman ditahan.', 409);
  }
  const db = getAdminFirestore();
  const snapshotDocs = await Promise.all(record.snapshots.map(snapshot => {
    if (!snapshot || !SAFE_ID.test(snapshot.snapshotId) || !/^[a-f0-9]{64}$/i.test(snapshot.sha256)) {
      throw new GradingAssignmentError('Referensi snapshot tugas tidak valid.', 409);
    }
    return db.doc(`workspaces/${uid}/gradingSnapshots/${snapshot.snapshotId}`).get();
  }));
  for (let index = 0; index < snapshotDocs.length; index++) {
    const snapshotDoc = snapshotDocs[index];
    const expected = record.snapshots[index];
    if (!snapshotDoc.exists || snapshotDoc.get('kind') !== expected.kind || snapshotDoc.get('sha256') !== expected.sha256) {
      throw new GradingAssignmentError('Snapshot tugas hilang atau integritas hash tidak cocok. Pengiriman ditahan.', 409);
    }
    const payloadHash = crypto.createHash('sha256').update(stable(snapshotDoc.get('payload'))).digest('hex');
    const expectedSnapshotId = expected.kind + '_' + payloadHash.slice(0, 40);
    if (payloadHash !== expected.sha256 || expectedSnapshotId !== expected.snapshotId) {
      throw new GradingAssignmentError('Isi snapshot tugas berubah atau tidak sesuai hash kanonis. Pengiriman ditahan.', 409);
    }
  }
  return record;
}
