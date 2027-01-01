import assert from 'node:assert/strict';
import { setAuthTokenVerifierForTests } from '../server/authMiddleware.ts';

process.env.NODE_ENV = 'test';
process.env.NETLIFY = 'true';

const UID_A = 'uid_alpha_01';
const UID_B = 'uid_beta_02';
const SCHOOL_A = 'school_alpha_01';
const SCHOOL_B = 'school_beta_02';
const JOB_A = 'job_alpha_01';
const JOB_B = 'job_beta_02';

const tokenMap: Record<string, { uid: string; aud: string; email: string }> = {
  teacher_a_test_token: { uid: UID_A, aud: 'siskor-ski', email: 'teacher-a@example.test' },
  teacher_b_test_token: { uid: UID_B, aud: 'siskor-ski', email: 'teacher-b@example.test' },
};
setAuthTokenVerifierForTests(async token => tokenMap[token] || Promise.reject(new Error('invalid test token')));

const [{ app }, { getAdminFirestore }] = await Promise.all([
  import('../server.ts'),
  import('../server/firebaseAdmin.ts'),
]);
const db = getAdminFirestore();
const server = app.listen(0, '127.0.0.1');
await new Promise<void>(resolve => server.once('listening', resolve));
const address = server.address();
if (!address || typeof address === 'string') throw new Error('Express test server did not bind.');
const baseUrl = 'http://127.0.0.1:' + address.port;

async function request(path: string, token?: string, init: RequestInit = {}) {
  const headers = new Headers(init.headers);
  if (token) headers.set('Authorization', 'Bearer ' + token);
  if (init.body && !headers.has('Content-Type')) headers.set('Content-Type', 'application/json');
  const response = await fetch(baseUrl + path, { ...init, headers });
  const text = await response.text();
  let body: any = null;
  try { body = text ? JSON.parse(text) : null; } catch { body = text; }
  return { status: response.status, body };
}

async function main() {
  if (!process.env.FIRESTORE_EMULATOR_HOST) {
    throw new Error('Express API tenant E2E must run against Firestore Emulator.');
  }
  const refs = [
    db.doc('schools/' + SCHOOL_A),
    db.doc('schools/' + SCHOOL_B),
    db.doc('schoolMemberships/' + UID_A),
    db.doc('schoolMemberships/' + UID_B),
    db.doc('workspaces/' + UID_A + '/durableGradingQueue/' + JOB_A),
    db.doc('workspaces/' + UID_B + '/durableGradingQueue/' + JOB_B),
  ];
  try {
    await Promise.all([
      refs[0].set({ name: 'School Alpha E2E', status: 'active' }),
      refs[1].set({ name: 'School Beta E2E', status: 'active' }),
      refs[2].set({ uid: UID_A, schoolId: SCHOOL_A, role: 'teacher', status: 'active' }),
      refs[3].set({ uid: UID_B, schoolId: SCHOOL_B, role: 'teacher', status: 'active' }),
      refs[4].set({ schemaVersion: 2, jobId: JOB_A, uid: UID_A, schoolId: SCHOOL_A, status: 'queued', payload: { marker: 'A_ONLY' } }),
      refs[5].set({ schemaVersion: 2, jobId: JOB_B, uid: UID_B, schoolId: SCHOOL_B, status: 'queued', payload: { marker: 'B_PRIVATE_MARKER' } }),
    ]);

    const noToken = await request('/api/school-tenant/me');
    assert.equal(noToken.status, 401, 'API routes must reject missing bearer tokens.');

    const aMe = await request('/api/school-tenant/me', 'teacher_a_test_token');
    const bMe = await request('/api/school-tenant/me', 'teacher_b_test_token');
    assert.equal(aMe.status, 200);
    assert.equal(aMe.body.data.schoolId, SCHOOL_A);
    assert.equal(bMe.status, 200);
    assert.equal(bMe.body.data.schoolId, SCHOOL_B);

    const aOwnJob = await request('/api/durable-queue/jobs/' + JOB_A, 'teacher_a_test_token');
    const bOwnJob = await request('/api/durable-queue/jobs/' + JOB_B, 'teacher_b_test_token');
    assert.equal(aOwnJob.status, 200, 'Teacher A can read own queue job.');
    assert.equal(bOwnJob.status, 200, 'Teacher B can read own queue job.');

    const aReadsB = await request('/api/durable-queue/jobs/' + JOB_B, 'teacher_a_test_token');
    assert.equal(aReadsB.status, 404, 'Teacher A must not discover Teacher B job through Express.');
    assert.equal(JSON.stringify(aReadsB.body).includes('B_PRIVATE_MARKER'), false,
      'Cross-tenant denial must not leak B job payload.');

    const aFinalizesB = await request('/api/uploads/finalize', 'teacher_a_test_token', {
      method: 'POST',
      body: JSON.stringify({ objectKey: 'workspaces/' + UID_B + '/incoming/11111111-2222-4333-8444-555555555555' }),
    });
    assert.equal(aFinalizesB.status, 403, 'Teacher A must not finalize B private upload intent.');

    const aSubmitsB = await request('/api/uploads/submit', 'teacher_a_test_token', {
      method: 'POST',
      body: JSON.stringify({
        schoolId: SCHOOL_B,
        uid: UID_B,
        assignmentId: 'assignment_beta_02',
        requestId: 'request_alpha_01',
        objectKey: 'workspaces/' + UID_B + '/incoming/11111111-2222-4333-8444-555555555555',
      }),
    });
    assert.equal(aSubmitsB.status, 403, 'Teacher A must not submit B-owned object even with forged schoolId/uid fields.');

    const bAfter = await refs[5].get();
    assert.equal(bAfter.get('status'), 'queued', 'Denied A requests must not mutate B job.');
    assert.equal(bAfter.get('schoolId'), SCHOOL_B);
    assert.equal(bAfter.get('payload.marker'), 'B_PRIVATE_MARKER');

    console.log('PASS Express API E2E: bearer authentication, server-resolved school membership, own-job positive controls, cross-school job denial, upload finalize/submit denial, no payload leak, and no B mutation.');
  } finally {
    await Promise.all(refs.map(ref => ref.delete().catch(() => {})));
    await new Promise<void>(resolve => server.close(() => resolve()));
    setAuthTokenVerifierForTests(null);
  }
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
  server.close();
});
