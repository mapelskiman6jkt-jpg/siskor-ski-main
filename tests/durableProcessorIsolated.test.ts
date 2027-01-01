import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { getAdminFirestore } from '../server/firebaseAdmin.ts';
import {
  enqueueDurableJob, claimDurableJob, getDurableJob, saveIdempotentGradingResult,
  sha256QueuePayload,
} from '../server/durableQueueStore.ts';
import { runDurableWorkerCycle } from '../server/durableGradingWorker.ts';
import {
  createDurableGradingProcessor,
  type DurableGradingProcessorDependencies,
} from '../server/durableGradingProcessor.ts';
import { downloadVerifiedPrivateObject } from '../server/objectStorage.ts';

const ACCESS_KEY = 'isolated-test-access';
const SECRET_KEY = 'isolated-test-secret';
const REGION = 'auto';
const UID_PREFIX = 'processor-test-';

function hmac(key: Buffer | string, value: string): Buffer {
  return crypto.createHmac('sha256', key).update(value).digest();
}
function encode(value: string): string {
  return encodeURIComponent(value).replace(/[!'()*]/g, c => '%' + c.charCodeAt(0).toString(16).toUpperCase());
}
function canonicalQuery(url: URL): string {
  return [...url.searchParams.entries()]
    .filter(([key]) => key !== 'X-Amz-Signature')
    .map(([key, value]) => [encode(key), encode(value)] as const)
    .sort((a, b) => a[0].localeCompare(b[0]) || a[1].localeCompare(b[1]))
    .map(([key, value]) => key + '=' + value).join('&');
}
function verifyPresignedGet(req: IncomingMessage): boolean {
  try {
    const url = new URL(req.url || '/', 'http://' + req.headers.host);
    const signature = url.searchParams.get('X-Amz-Signature') || '';
    const credential = url.searchParams.get('X-Amz-Credential') || '';
    const date = url.searchParams.get('X-Amz-Date') || '';
    const expires = Number(url.searchParams.get('X-Amz-Expires'));
    if (req.method !== 'GET' || !/^[a-f0-9]{64}$/.test(signature) ||
        !credential.startsWith(ACCESS_KEY + '/') || !/^\d{8}T\d{6}Z$/.test(date) ||
        !Number.isInteger(expires) || expires < 1 || expires > 900 ||
        url.searchParams.get('X-Amz-SignedHeaders') !== 'host') return false;
    const scope = credential.slice(ACCESS_KEY.length + 1);
    const [day, region, service, terminal] = scope.split('/');
    if (region !== REGION || service !== 's3' || terminal !== 'aws4_request' || date.slice(0, 8) !== day) return false;
    const canonicalRequest = [
      'GET', url.pathname, canonicalQuery(url),
      'host:' + req.headers.host + '\\n', 'host', 'UNSIGNED-PAYLOAD',
    ].join('\\n');
    const hash = crypto.createHash('sha256').update(canonicalRequest).digest('hex');
    const stringToSign = ['AWS4-HMAC-SHA256', date, scope, hash].join('\\n');
    const dateKey = hmac('AWS4' + SECRET_KEY, day);
    const regionKey = hmac(dateKey, region);
    const serviceKey = hmac(regionKey, 's3');
    const signingKey = hmac(serviceKey, 'aws4_request');
    const expected = hmac(signingKey, stringToSign).toString('hex');
    return crypto.timingSafeEqual(Buffer.from(signature), Buffer.from(expected));
  } catch {
    return false;
  }
}
function send(res: ServerResponse, status: number, body = '') {
  res.writeHead(status, { 'content-type': 'application/octet-stream', 'content-length': Buffer.byteLength(body) });
  res.end(body);
}
function stable(value: unknown): string {
  if (Array.isArray(value)) return '[' + value.map(stable).join(',') + ']';
  if (value && typeof value === 'object') {
    return '{' + Object.entries(value as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b))
      .map(([key, item]) => JSON.stringify(key) + ':' + stable(item)).join(',') + '}';
  }
  return JSON.stringify(value) ?? 'null';
}
function digest(value: string | Buffer): string {
  return crypto.createHash('sha256').update(value).digest('hex');
}
function safeId(prefix: string): string {
  return prefix + crypto.randomUUID().replace(/-/g, '');
}

async function main() {
  if (!process.env.FIRESTORE_EMULATOR_HOST) throw new Error('Tes wajib memakai Firestore Emulator.');
  process.env.NODE_ENV = 'test';
  const db = getAdminFirestore();
  const uid = safeId(UID_PREFIX);
  const schoolId = safeId('school-');
  const objectStates = new Map<string, { status: number; bytes: Buffer }>();
  const server = createServer((req, res) => {
    if (!verifyPresignedGet(req)) return send(res, 403, 'invalid signature');
    const key = new URL(req.url || '/', 'http://' + req.headers.host).pathname;
    const state = objectStates.get(key);
    if (!state) return send(res, 404, 'missing object');
    return send(res, state.status, state.bytes.toString('utf8'));
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Mock HTTP server gagal memperoleh port.');
  process.env.OBJECT_STORAGE_ENDPOINT = 'http://127.0.0.1:' + address.port;
  process.env.OBJECT_STORAGE_BUCKET = 'isolated-test-bucket';
  process.env.OBJECT_STORAGE_ACCESS_KEY_ID = ACCESS_KEY;
  process.env.OBJECT_STORAGE_SECRET_ACCESS_KEY = SECRET_KEY;
  process.env.OBJECT_STORAGE_REGION = REGION;

  const manifests = new Map<string, any>();
  const assignments = new Map<string, any>();
  const snapshots = new Map<string, any>();
  const observedBuffers: Buffer[] = [];
  const dependencies = {
    getManifest: async (_uid: string, id: string) => manifests.get(id) ?? null,
    getAssignment: async (_uid: string, _school: string, id: string) => {
      const assignment = assignments.get(id);
      if (!assignment) throw new Error('assignment missing');
      return assignment;
    },
    readSnapshot: async (_uid: string, ref: any) => {
      const value = snapshots.get(ref.snapshotId);
      if (!value || digest(stable(value)) !== ref.sha256) throw new Error('snapshot integrity mismatch');
      return value;
    },
    download: downloadVerifiedPrivateObject,
    loadRubric: async () => { throw new Error('unexpected rubric load'); },
    processStandard: async (input: any) => {
      observedBuffers.push(input.files[0].buffer);
      return {
        assessments: { [input.targetClassName]: {
          className: input.targetClassName,
          students: [{ no: 1, name: 'Siswa Uji', score: 73 }],
        } },
        fileReports: [{ status: 'parsed' }],
        unmatchedSubmissions: [],
      };
    },
    processCustom: async () => { throw new Error('custom rubric was not expected in this test'); },
  } as unknown as DurableGradingProcessorDependencies;
  const processor = createDurableGradingProcessor(dependencies);
  const workerProcessor = async (job: Parameters<typeof processor>[0]) => ({ outcome: 'completed' as const, result: await processor(job) });

  async function createJob(label: string, bytes: Buffer, expectedBytes = bytes): Promise<{ jobId: string; objectKey: string; manifestId: string }> {
    const assignmentId = safeId('assignment-');
    const manifestId = safeId('manifest-');
    const requestId = safeId('request-');
    const objectId = crypto.randomUUID();
    const objectKey = `workspaces/${uid}/incoming/${objectId}`;
    const rosterPayload = { classId: 'class_alpha_01', className: 'X-A', students: [{ no: 1, name: 'Siswa Uji' }] };
    const deadlinePayload = { timezone: 'Asia/Jakarta', policyVersion: 1 };
    const assignmentPayload = { uid, schoolId, assignmentId, classId: 'class_alpha_01' };
    const snapshotRefs = ([
      ['roster', rosterPayload], ['deadline', deadlinePayload], ['assignment', assignmentPayload],
    ] as const).map(([kind, payload]) => {
      const hash = digest(stable(payload));
      const snapshotId = kind + '_' + hash.slice(0, 40);
      snapshots.set(snapshotId, payload);
      return { kind, snapshotId, sha256: hash };
    });
    const file = {
      objectKey, originalName: label + '.pdf', contentType: 'application/pdf',
      sizeBytes: expectedBytes.length, sha256: digest(expectedBytes),
    };
    const manifestBase = {
      manifestId, uid, schoolId, assignmentId, requestId,
      files: [file], snapshots: snapshotRefs,
    };
    manifests.set(manifestId, {
      ...manifestBase, createdAtMs: Date.now(), manifestHash: digest(JSON.stringify(manifestBase)),
    });
    assignments.set(assignmentId, {
      schemaVersion: 1, assignmentId, uid, schoolId, classId: 'class_alpha_01',
      className: 'X-A', isSupplemental: false, replaceExisting: false,
      rubricId: null, snapshots: snapshotRefs, createdAtMs: Date.now(),
    });
    objectStates.set('/isolated-test-bucket/' + objectKey, { status: 200, bytes });
    const payload = {
      manifestId, assignmentId, classId: 'class_alpha_01', className: 'X-A',
      rubricId: null, file,
    };
    const identity = {
      schoolId, teacherWorkspaceId: uid, classId: 'class_alpha_01', studentId: null,
    };
    await enqueueDurableJob({
      uid, requestId, idempotencyKey: safeId('idem-'), identity,
      payload, payloadHash: sha256QueuePayload(payload),
    });
    return { jobId: requestId, objectKey, manifestId };
  }

  const cleanupRefs: Array<{ path: string }> = [];
  try {
    const original = Buffer.from('SISKOR isolated processor payload');
    const good = await createJob('good', original);
    const goodRun = await runDurableWorkerCycle({ uid, maxJobs: 1, processor: workerProcessor });
    assert.equal(goodRun.processed, 1);
    const goodJobAfterRun = await getDurableJob(uid, good.jobId);
    assert.equal(goodJobAfterRun?.status, 'completed', `good job failed: ${goodJobAfterRun?.lastError ?? 'no lastError'}`);
    assert.equal(observedBuffers.at(-1)?.toString(), original.toString());
    const goodResult = await db.doc(`workspaces/${uid}/durableGradingResults/${good.jobId}`).get();
    assert.equal(goodResult.get('result').assessment.students[0].score, 73, 'nilai harus berasal dari engine stub, bukan fallback 80/85');

    const corruptExpected = Buffer.from('integrity-original');
    const corruptActual = Buffer.from('integrity-tampered');
    const corrupt = await createJob('corrupt', corruptActual, corruptExpected);
    const corruptRun = await runDurableWorkerCycle({ uid, maxJobs: 1, processor: workerProcessor });
    assert.equal(corruptRun.processed, 1);
    assert.equal((await getDurableJob(uid, corrupt.jobId))?.status, 'needs_review');
    assert.equal((await db.doc(`workspaces/${uid}/durableGradingResults/${corrupt.jobId}`).get()).exists, false);

    const transient = await createJob('transient', Buffer.from('retry-safe-content'));
    const transientPath = '/isolated-test-bucket/' + transient.objectKey;
    objectStates.set(transientPath, { status: 503, bytes: Buffer.from('temporarily unavailable') });
    const retryFirst = await runDurableWorkerCycle({ uid, maxJobs: 1, processor: workerProcessor });
    assert.equal(retryFirst.processed, 1);
    assert.equal((await getDurableJob(uid, transient.jobId))?.status, 'retry_wait');
    objectStates.set(transientPath, { status: 200, bytes: Buffer.from('retry-safe-content') });
    await db.doc(`workspaces/${uid}/durableGradingQueue/${transient.jobId}`).update({ availableAtMs: Date.now() - 1 });
    const retrySecond = await runDurableWorkerCycle({ uid, maxJobs: 1, processor: workerProcessor });
    assert.equal(retrySecond.processed, 1);
    assert.equal((await getDurableJob(uid, transient.jobId))?.status, 'completed');
    const retryResult = await db.doc(`workspaces/${uid}/durableGradingResults/${transient.jobId}`).get();
    assert.equal(retryResult.exists, true);
    assert.equal(retryResult.get('result').assessment.students.length, 1);

    const crossSchool = await createJob('cross-school', Buffer.from('cross-school-check'));
    const claimed = await claimDurableJob({ uid, jobId: crossSchool.jobId, workerId: safeId('worker-') });
    assert.ok(claimed);
    await assert.rejects(
      () => saveIdempotentGradingResult({
        uid, jobId: crossSchool.jobId, schoolId: safeId('wrong-school-'),
        workerId: claimed!.leaseOwner!, fencingToken: claimed!.fencingToken,
        result: { assessment: { students: [] } },
      }),
      (error: unknown) => typeof error === 'object' && error !== null &&
        'statusCode' in error && (error as { statusCode: number }).statusCode === 403,
    );
    console.log('PASS: presigned HTTP GET signature, actual SHA-256/size verification, worker completion, corrupt-file needs_review, transient retry recovery, no duplicate result, and cross-school result rejection.');
  } finally {
    server.close();
    const queue = await db.collection(`workspaces/${uid}/durableGradingQueue`).get();
    const results = await db.collection(`workspaces/${uid}/durableGradingResults`).get();
    const receipts = await db.collection(`workspaces/${uid}/durableQueueRequests`).get();
    await Promise.all([
      ...queue.docs.map(doc => doc.ref.delete()),
      ...results.docs.map(doc => doc.ref.delete()),
      ...receipts.docs.map(doc => doc.ref.delete()),
    ]);
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
