import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { getAdminFirestore } from '../server/firebaseAdmin.ts';
import { enqueueFinalizedUploadForIntake, UploadIntakeQueueError } from '../server/uploadIntakeQueue.ts';
import { createGradingAssignment, GradingAssignmentError } from '../server/gradingAssignmentStore.ts';
import { getGradingWorkManifest } from '../server/gradingWorkManifestStore.ts';

async function main() {
  if (!process.env.FIRESTORE_EMULATOR_HOST) throw new Error('Tes wajib memakai Firestore Emulator.');
  const db = getAdminFirestore();
  const uid = 'intake-test-' + crypto.randomUUID().replace(/-/g, '');
  const schoolId = 'school-test-' + crypto.randomUUID().replace(/-/g, '');
  let assignmentId = '';
  const requestId = 'request-' + crypto.randomUUID().replace(/-/g, '');
  const objectId = crypto.randomUUID();
  const objectKey = `workspaces/${uid}/incoming/${objectId}`;
  const intentRef = db.doc(`workspaces/${uid}/uploadIntents/${objectId}`);
  const queueRef = db.doc(`workspaces/${uid}/durableGradingQueue/${requestId}`);
  const receiptId = crypto.createHash('sha256').update('idemp_' + crypto.createHash('sha256').update(`${uid}:${schoolId}:${assignmentId}:${requestId}`).digest('hex').slice(0, 24)).digest('hex');
  const requestRef = db.doc(`workspaces/${uid}/durableQueueRequests/${receiptId}`);
  const file = {
    uid, objectKey, originalName: 'tugas-infografis.pdf',
    contentType: 'application/pdf', sizeBytes: 4096, sha256: 'a'.repeat(64),
    status: 'finalized' as const, createdAtMs: 1000, expiresAtMs: 301000, finalizedAtMs: 2000,
  };
  const rosterId = 'KELAS_X';
  const rosterRef = db.doc(`workspaces/${uid}/rosters/${rosterId}`);
  const rosterStudentRef = rosterRef.collection('students').doc('001_andi');
  const assignmentCollection = db.collection(`workspaces/${uid}/gradingAssignments`);
  const rubricId = 'rubric_test_1234';
  const rubricRef = db.doc(`workspaces/${uid}/rubrics/${rubricId}`);
  const publishedClassRef = db.doc(`schools/${schoolId}/classes/class-test-123456`);
  const publishedStudentRef = db.doc(`schools/${schoolId}/students/student-test-123456`);
  try {
    await rosterRef.create({ className: 'X-A', studentCount: 1 });
    await rosterStudentRef.create({ no: 1, name: 'Andi' });
    await publishedClassRef.create({
      schoolId, classId: 'class-test-123456', className: 'X-A',
      normalizedClassKey: 'x-a', status: 'active',
    });
    await publishedStudentRef.create({
      schoolId, studentId: 'student-test-123456', classId: 'class-test-123456',
      className: 'X-A', rosterNumber: 1, displayName: 'Andi', status: 'active',
    });
    await rubricRef.create({
      rubricId, title: 'Rubrik Uji', description: 'Uji integritas snapshot',
      createdAtWIB: '2027-01-01 00:00:00 WIB', updatedAtWIB: '2027-01-01 00:00:00 WIB',
      version: 1, criteria: [{ id: 'originality', name: 'Orisinalitas', description: '', weight: 50, scaleMin: 0, scaleMax: 100 },
        { id: 'theme', name: 'Kesesuaian Tema', description: '', weight: 50, scaleMin: 0, scaleMax: 100 }],
    });
    const assignment = await createGradingAssignment({
      uid, schoolId, className: 'X-A', rubricId, nowMs: 1500,
    });
    assignmentId = assignment.assignmentId;
    assert.equal(assignment.snapshots.length, 4, 'roster, deadline, rubric and assignment snapshots are mandatory');
    assert.ok(assignment.snapshots.some(snapshot => snapshot.kind === 'rubric'));
    await intentRef.create(file);
    const first = await enqueueFinalizedUploadForIntake({
      uid, schoolId, assignmentId, requestId, objectKey, nowMs: 3000,
    });
    assert.equal(first.status, 'queued');
    assert.equal(first.duplicate, false);
    assert.equal(first.gradingScheduled, false);
    assert.equal(typeof first.manifestId, 'string');
    assert.equal(first.manifestHash.length, 64);
    const manifest = await getGradingWorkManifest(uid, first.manifestId);
    assert.ok(manifest);
    assert.equal(manifest.assignmentId, assignmentId);
    assert.equal(manifest.snapshots.length, 4);

    const replay = await enqueueFinalizedUploadForIntake({
      uid, schoolId, assignmentId, requestId, objectKey, nowMs: 4000,
    });
    assert.equal(replay.duplicate, true);
    assert.equal(replay.manifestDuplicate, true);
    assert.equal(replay.manifestId, first.manifestId);
    assert.equal(replay.jobId, requestId);

    await assert.rejects(
      () => enqueueFinalizedUploadForIntake({
        uid, schoolId: 'another-school-123456', assignmentId, requestId, objectKey, nowMs: 5000,
      }),
      (error: unknown) => error instanceof GradingAssignmentError && error.statusCode === 403
    );

    const unfinalizedId = crypto.randomUUID();
    const unfinalizedKey = `workspaces/${uid}/incoming/${unfinalizedId}`;
    await db.doc(`workspaces/${uid}/uploadIntents/${unfinalizedId}`).create({
      ...file, objectKey: unfinalizedKey, status: 'issued',
    });
    await assert.rejects(
      () => enqueueFinalizedUploadForIntake({
        uid, schoolId, assignmentId, requestId: 'request-unfinalized-123', objectKey: unfinalizedKey,
      }),
      (error: unknown) => error instanceof UploadIntakeQueueError && error.statusCode === 409
    );

    await assert.rejects(
      () => enqueueFinalizedUploadForIntake({
        uid: 'other-tenant-user-123456', schoolId, assignmentId,
        requestId: 'request-cross-tenant-123', objectKey,
      }),
      (error: unknown) => error instanceof UploadIntakeQueueError && error.statusCode === 403
    );

    console.log('PASS: finalized-only intake, tenant-scoped object ownership, durable queue receipt, idempotent retry, and payload conflict.');
  } finally {
    await Promise.all([intentRef.delete().catch(() => {}), queueRef.delete().catch(() => {}), requestRef.delete().catch(() => {}), rosterStudentRef.delete().catch(() => {}), rosterRef.delete().catch(() => {}), rubricRef.delete().catch(() => {}), publishedClassRef.delete().catch(() => {}), publishedStudentRef.delete().catch(() => {})]);
    const assignments = await assignmentCollection.get();
    await Promise.all(assignments.docs.map(doc => doc.ref.delete()));
    const manifests = await db.collection(`workspaces/${uid}/gradingWorkManifests`).get();
    await Promise.all(manifests.docs.map(doc => doc.ref.delete()));
    const snapshots = await db.collection(`workspaces/${uid}/gradingSnapshots`).get();
    await Promise.all(snapshots.docs.map(doc => doc.ref.delete()));
    const extra = await db.collection(`workspaces/${uid}/uploadIntents`).get();
    await Promise.all(extra.docs.map(doc => doc.ref.delete()));
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
