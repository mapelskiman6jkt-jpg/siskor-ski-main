import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { createServer, type ServerResponse } from 'node:http';
import {
  enqueueDurableJob, claimDurableJob, getDurableJob, saveIdempotentGradingResult,
  sha256QueuePayload,
} from '../server/durableQueueStore.ts';
import {
  createGradingWorkManifest, getGradingWorkManifest,
} from '../server/gradingWorkManifestStore.ts';
import { getGradingAssignment } from '../server/gradingAssignmentStore.ts';
import { createPrivateObjectDownloadUrl, createObjectUploadIntent, downloadVerifiedPrivateObject, ObjectStorageError } from '../server/objectStorage.ts';
import { createPrivateUploadIntentRecord, finalizePrivateUploadIntent, PrivateUploadIntentError } from '../server/privateUploadIntentStore.ts';
import { loadSingleRubric, NotFoundError } from '../server/rubricStore.ts';
import { getBankQuestion, QuestionBankNotFoundError } from '../server/questionBankStore.ts';
import { getAdminFirestore } from '../server/firebaseAdmin.ts';

const UID_A = 'uid_alpha_01';
const UID_B = 'uid_beta_02';
const SCHOOL_A = 'school_alpha_01';
const SCHOOL_B = 'school_beta_02';
const id = (prefix: string) => prefix + '_' + crypto.randomUUID().replace(/-/g, '');
const hash = (value: string | Buffer) => crypto.createHash('sha256').update(value).digest('hex');

async function testFirestoreIsolation() {
  const db = getAdminFirestore();
  const jobA = id('job_alpha');
  const jobB = id('job_beta');
  const requestA = id('request_alpha');
  const requestB = id('request_beta');
  const manifestB = id('manifest_beta');
  const assignmentB = id('assignment_beta');
  const rubricB = id('rubric_beta');
  const questionB = id('question_beta');
  const workerB = id('worker_beta');
  const idempotencyA = id('idem_alpha');
  const idempotencyB = id('idem_beta');
  const payload = { kind: 'tenant_isolation_test' };
  const payloadHash = sha256QueuePayload(payload);
  const refs = [
    db.doc(`workspaces/${UID_A}/durableGradingQueue/${jobA}`),
    db.doc(`workspaces/${UID_B}/durableGradingQueue/${jobB}`),
    db.doc(`workspaces/${UID_B}/gradingWorkManifests/${manifestB}`),
    db.doc(`workspaces/${UID_B}/gradingAssignments/${assignmentB}`),
    db.doc(`workspaces/${UID_B}/rubrics/${rubricB}`),
    db.doc(`workspaces/${UID_B}/questionBank/${questionB}`),
  ];
  try {
    await enqueueDurableJob({
      uid: UID_A, requestId: jobA, idempotencyKey: idempotencyA,
      identity: { schoolId: SCHOOL_A, teacherWorkspaceId: UID_A, classId: 'class_alpha_01', studentId: null },
      payloadHash, payload,
    });
    await enqueueDurableJob({
      uid: UID_B, requestId: jobB, idempotencyKey: idempotencyB,
      identity: { schoolId: SCHOOL_B, teacherWorkspaceId: UID_B, classId: 'class_beta_02', studentId: null },
      payloadHash, payload,
    });

    // A workspace-scoped read cannot discover B's job.
    assert.equal(await getDurableJob(UID_A, jobB), null, 'Workspace A must not read a job stored under workspace B.');
    const claimB = await claimDurableJob({ uid: UID_B, jobId: jobB, workerId: workerB, leaseMs: 60_000 });
    assert.ok(claimB, 'B job must be claimable by B worker.');

    await assert.rejects(
      () => saveIdempotentGradingResult({
        uid: UID_A, jobId: jobA, schoolId: SCHOOL_B, workerId: 'worker_alpha_01',
        fencingToken: 1, result: { score: 99 },
      }),
      (error: any) => error?.statusCode === 403,
      'A job must reject a result tagged with school B.',
    );
    await assert.rejects(
      () => saveIdempotentGradingResult({
        uid: UID_A, jobId: jobB, schoolId: SCHOOL_B, workerId: workerB,
        fencingToken: claimB!.fencingToken, result: { score: 99 },
      }),
      (error: any) => error?.statusCode === 404,
      'Workspace A must not write a result against B job ID.',
    );
    await assert.rejects(
      () => saveIdempotentGradingResult({
        uid: UID_B, jobId: jobB, schoolId: SCHOOL_A, workerId: workerB,
        fencingToken: claimB!.fencingToken, result: { score: 99 },
      }),
      (error: any) => error?.statusCode === 403,
      'B job must reject a result tagged with school A.',
    );

    const objectIdB = crypto.randomUUID();
    const objectKeyB = `workspaces/${UID_B}/incoming/${objectIdB}`;
    const snapshotRefs = [
      { kind: 'roster' as const, snapshotId: id('roster_beta'), sha256: 'a'.repeat(64) },
      { kind: 'deadline' as const, snapshotId: id('deadline_beta'), sha256: 'b'.repeat(64) },
      { kind: 'assignment' as const, snapshotId: id('assignment_snapshot_beta'), sha256: 'c'.repeat(64) },
    ];
    await createGradingWorkManifest({
      uid: UID_B, schoolId: SCHOOL_B, manifestId: manifestB, requestId: id('request_manifest_beta'),
      assignmentId: assignmentB,
      files: [{ objectKey: objectKeyB, originalName: 'b.pdf', contentType: 'application/pdf', sizeBytes: 12, sha256: 'd'.repeat(64) }],
      snapshots: snapshotRefs,
    });
    assert.equal(await getGradingWorkManifest(UID_A, manifestB), null, 'A must not read B manifest.');
    await assert.rejects(
      () => createGradingWorkManifest({
        uid: UID_A, schoolId: SCHOOL_A, manifestId: id('manifest_cross'),
        requestId: id('request_cross'), assignmentId: id('assignment_cross'),
        files: [{ objectKey: objectKeyB, originalName: 'b.pdf', contentType: 'application/pdf', sizeBytes: 12, sha256: 'd'.repeat(64) }],
        snapshots: snapshotRefs,
      }),
      (error: any) => error?.statusCode === 403,
      'A manifest must reject B-owned objectKey.',
    );

    await refs[3].set({
      schemaVersion: 1, assignmentId: assignmentB, uid: UID_B, schoolId: SCHOOL_B,
      className: 'XI-B', isSupplemental: false, replaceExisting: false, rubricId: null,
      snapshots: snapshotRefs, createdAtMs: Date.now(),
    });
    await assert.rejects(
      () => getGradingAssignment(UID_B, SCHOOL_A, assignmentB),
      (error: any) => error?.statusCode === 403,
      'Assignment B must reject School A context.',
    );
    await refs[4].set({ rubricId: rubricB, title: 'Rubrik B', criteria: [] });
    await assert.rejects(
      () => loadSingleRubric(UID_A, rubricB),
      (error: any) => error instanceof NotFoundError,
      'A must not load B rubric through A workspace path.',
    );
    await refs[5].set({ questionId: questionB, question: 'Private B question' });
    await assert.rejects(
      () => getBankQuestion(UID_A, questionB),
      (error: any) => error instanceof QuestionBankNotFoundError,
      'A must not load B question through A workspace path.',
    );

    const unchangedB = await refs[1].get();
    assert.equal(unchangedB.get('status'), 'running');
    assert.equal((await db.doc(`workspaces/${UID_B}/durableGradingResults/${jobB}`).get()).exists, false,
      'Cross-tenant attempts must not create or mutate B result document.');
    console.log('PASS Firestore: cross-workspace queue, result, manifest, assignment, rubric, and question-bank isolation.');
  } finally {
    await Promise.all(refs.map(ref => ref.delete().catch(() => {})));
    await db.doc(`workspaces/${UID_B}/durableGradingResults/${jobB}`).delete().catch(() => {});
    await db.doc(`workspaces/${UID_A}/durableGradingResults/${jobA}`).delete().catch(() => {});
    const receiptA = db.doc(`workspaces/${UID_A}/durableQueueRequests/${hash(idempotencyA)}`);
    const receiptB = db.doc(`workspaces/${UID_B}/durableQueueRequests/${hash(idempotencyB)}`);
    await Promise.all([receiptA.delete().catch(() => {}), receiptB.delete().catch(() => {})]);
    const snapshots = await db.collection(`workspaces/${UID_B}/gradingSnapshots`).get();
    await Promise.all(snapshots.docs.filter(doc => doc.id.startsWith('roster_beta_') || doc.id.startsWith('deadline_beta_') || doc.id.startsWith('assignment_snapshot_beta_')).map(doc => doc.ref.delete().catch(() => {})));
  }
}

async function testObjectStorageIsolation() {
  const saved = {
    endpoint: process.env.OBJECT_STORAGE_ENDPOINT, bucket: process.env.OBJECT_STORAGE_BUCKET,
    access: process.env.OBJECT_STORAGE_ACCESS_KEY_ID, secret: process.env.OBJECT_STORAGE_SECRET_ACCESS_KEY,
    region: process.env.OBJECT_STORAGE_REGION, nodeEnv: process.env.NODE_ENV,
  };
  const objects = new Map<string, Buffer>();
  const server = createServer((req, res: ServerResponse) => {
    const objectPath = new URL(req.url || '/', 'http://' + req.headers.host).pathname;
    if (req.method === 'PUT') {
      const chunks: Buffer[] = [];
      req.on('data', chunk => chunks.push(Buffer.from(chunk)));
      req.on('end', () => {
        objects.set(objectPath, Buffer.concat(chunks));
        res.writeHead(200);
        res.end();
      });
      return;
    }
    if (req.method === 'GET') {
      const bytes = objects.get(objectPath);
      if (!bytes) { res.writeHead(404); res.end(); return; }
      res.writeHead(200, { 'content-length': String(bytes.length), 'content-type': 'application/octet-stream' });
      res.end(bytes);
      return;
    }
    res.writeHead(405);
    res.end();
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Local object storage mock failed to bind.');
  process.env.NODE_ENV = 'test';
  process.env.OBJECT_STORAGE_ENDPOINT = 'http://127.0.0.1:' + address.port;
  process.env.OBJECT_STORAGE_BUCKET = 'siskor-tenant-e2e';
  process.env.OBJECT_STORAGE_ACCESS_KEY_ID = 'tenant-e2e-access';
  process.env.OBJECT_STORAGE_SECRET_ACCESS_KEY = 'tenant-e2e-secret';
  process.env.OBJECT_STORAGE_REGION = 'auto';
  const bytesA = Buffer.from('private file belonging to school A');
  const bytesB = Buffer.from('private file belonging to school B');
  try {
    const intentA = createObjectUploadIntent({
      uid: UID_A, originalName: 'a.pdf', contentType: 'application/pdf',
      sizeBytes: bytesA.length, sha256: hash(bytesA),
    });
    const intentB = createObjectUploadIntent({
      uid: UID_B, originalName: 'b.pdf', contentType: 'application/pdf',
      sizeBytes: bytesB.length, sha256: hash(bytesB),
    });
    assert.ok(intentA.objectKey.startsWith('workspaces/' + UID_A + '/incoming/'));
    assert.ok(intentB.objectKey.startsWith('workspaces/' + UID_B + '/incoming/'));
    const putA = await fetch(intentA.uploadUrl, { method: 'PUT', headers: intentA.headers, body: bytesA });
    const putB = await fetch(intentB.uploadUrl, { method: 'PUT', headers: intentB.headers, body: bytesB });
    assert.equal(putA.status, 200);
    assert.equal(putB.status, 200);
    const keyPathB = '/' + process.env.OBJECT_STORAGE_BUCKET + '/' + intentB.objectKey;
    assert.equal(objects.get(keyPathB)?.toString(), bytesB.toString());
    assert.throws(
      () => createPrivateObjectDownloadUrl({ uid: UID_A, objectKey: intentB.objectKey }),
      (error: any) => error instanceof ObjectStorageError && error.statusCode === 403,
    );
    await assert.rejects(
      () => downloadVerifiedPrivateObject({
        uid: UID_A, objectKey: intentB.objectKey,
        expectedSizeBytes: bytesB.length, expectedSha256: hash(bytesB),
      }),
      (error: any) => error instanceof ObjectStorageError && error.statusCode === 403,
    );
    assert.throws(
      () => createPrivateObjectDownloadUrl({
        uid: UID_A, objectKey: 'workspaces/' + UID_A + '/incoming/../' + crypto.randomUUID(),
      }),
      (error: any) => error instanceof ObjectStorageError && error.statusCode === 403,
    );
    const verifiedA = await downloadVerifiedPrivateObject({
      uid: UID_A, objectKey: intentA.objectKey,
      expectedSizeBytes: bytesA.length, expectedSha256: hash(bytesA),
    });
    assert.equal(verifiedA.sizeBytes, bytesA.length);
    assert.equal(verifiedA.sha256, hash(bytesA));
    assert.equal(objects.get(keyPathB)?.toString(), bytesB.toString(), 'A attempts must not overwrite B object.');
    console.log('PASS Object storage: local HTTP mock, tenant-bound upload/download, cross-tenant denial, and path traversal rejection.');
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
    const restore = (key: string, value: string | undefined) => {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    };
    restore('OBJECT_STORAGE_ENDPOINT', saved.endpoint);
    restore('OBJECT_STORAGE_BUCKET', saved.bucket);
    restore('OBJECT_STORAGE_ACCESS_KEY_ID', saved.access);
    restore('OBJECT_STORAGE_SECRET_ACCESS_KEY', saved.secret);
    restore('OBJECT_STORAGE_REGION', saved.region);
    restore('NODE_ENV', saved.nodeEnv);
  }
}

async function testUploadIntentIsolation() {
  const db = getAdminFirestore();
  const saved = {
    endpoint: process.env.OBJECT_STORAGE_ENDPOINT,
    bucket: process.env.OBJECT_STORAGE_BUCKET,
    access: process.env.OBJECT_STORAGE_ACCESS_KEY_ID,
    secret: process.env.OBJECT_STORAGE_SECRET_ACCESS_KEY,
    region: process.env.OBJECT_STORAGE_REGION,
    nodeEnv: process.env.NODE_ENV,
  };
  process.env.NODE_ENV = 'test';
  process.env.OBJECT_STORAGE_ENDPOINT = 'http://127.0.0.1:8766';
  process.env.OBJECT_STORAGE_BUCKET = 'siskor-tenant-upload-e2e';
  process.env.OBJECT_STORAGE_ACCESS_KEY_ID = 'tenant-upload-access';
  process.env.OBJECT_STORAGE_SECRET_ACCESS_KEY = 'tenant-upload-secret';
  process.env.OBJECT_STORAGE_REGION = 'auto';
  let objectKeyB = '';
  try {
    const intentB = await createPrivateUploadIntentRecord({
      uid: UID_B, originalName: 'b-private.pdf', contentType: 'application/pdf',
      sizeBytes: 16, sha256: hash(Buffer.from('school B private')),
    });
    objectKeyB = intentB.objectKey;
    await assert.rejects(
      () => finalizePrivateUploadIntent({ uid: UID_A, objectKey: objectKeyB }),
      (error: any) => error instanceof PrivateUploadIntentError && error.statusCode === 403,
      'A must not finalize B upload intent.',
    );
    const objectId = objectKeyB.split('/').pop()!;
    const bIntentRef = db.doc(`workspaces/${UID_B}/uploadIntents/${objectId}`);
    assert.equal((await bIntentRef.get()).get('status'), 'issued',
      'Cross-tenant finalize attempt must leave B upload intent unchanged.');
    await bIntentRef.delete();
    console.log('PASS Upload intents: cross-tenant finalize denied and B record unchanged.');
  } finally {
    const restore = (key: string, value: string | undefined) => {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    };
    restore('OBJECT_STORAGE_ENDPOINT', saved.endpoint);
    restore('OBJECT_STORAGE_BUCKET', saved.bucket);
    restore('OBJECT_STORAGE_ACCESS_KEY_ID', saved.access);
    restore('OBJECT_STORAGE_SECRET_ACCESS_KEY', saved.secret);
    restore('OBJECT_STORAGE_REGION', saved.region);
    restore('NODE_ENV', saved.nodeEnv);
  }
}

async function main() {
  if (!process.env.FIRESTORE_EMULATOR_HOST) throw new Error('E2E tenant isolation must run against Firestore Emulator.');
  await testFirestoreIsolation();
  await testObjectStorageIsolation();
  await testUploadIntentIsolation();
  console.log('PASS tenant isolation E2E: Firestore + object storage + upload-intent layers.');
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
