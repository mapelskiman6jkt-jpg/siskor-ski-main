import assert from 'node:assert/strict';
import { setAuthTokenVerifierForTests } from '../server/authMiddleware.ts';

process.env.NODE_ENV = 'test';
process.env.NETLIFY = 'true';

const UID_A1 = 'rubric_teacher_a1';
const UID_A2 = 'rubric_teacher_a2';
const UID_ADMIN_A = 'rubric_admin_a';
const UID_B1 = 'rubric_teacher_b1';
const UID_ADMIN_B = 'rubric_admin_b';
const SCHOOL_A = 'rubric_school_alpha';
const SCHOOL_B = 'rubric_school_beta';

const tokenMap: Record<string, { uid: string; aud: string; email: string }> = {
  rubric_a1_token: { uid: UID_A1, aud: 'siskor-ski', email: 'a1@example.test' },
  rubric_a2_token: { uid: UID_A2, aud: 'siskor-ski', email: 'a2@example.test' },
  rubric_admin_a_token: { uid: UID_ADMIN_A, aud: 'siskor-ski', email: 'admin-a@example.test' },
  rubric_b1_token: { uid: UID_B1, aud: 'siskor-ski', email: 'b1@example.test' },
  rubric_admin_b_token: { uid: UID_ADMIN_B, aud: 'siskor-ski', email: 'admin-b@example.test' },
};
setAuthTokenVerifierForTests(async token => tokenMap[token] || Promise.reject(new Error('invalid test token')));

const [{ app }, { getAdminFirestore }, { loadRubricForGrading }] = await Promise.all([
  import('../server.ts'),
  import('../server/firebaseAdmin.ts'),
  import('../server/rubricStore.ts'),
]);
const db = getAdminFirestore();
const server = app.listen(0, '127.0.0.1');
await new Promise<void>(resolve => server.once('listening', resolve));
const address = server.address();
if (!address || typeof address === 'string') throw new Error('Rubric tenant E2E server did not bind.');
const baseUrl = 'http://127.0.0.1:' + address.port;

async function request(path: string, token: string, init: RequestInit = {}) {
  const headers = new Headers(init.headers);
  headers.set('Authorization', 'Bearer ' + token);
  if (init.body && !headers.has('Content-Type')) headers.set('Content-Type', 'application/json');
  const response = await fetch(baseUrl + path, { ...init, headers });
  const raw = await response.text();
  let body: any = null;
  try { body = raw ? JSON.parse(raw) : null; } catch { body = raw; }
  return { status: response.status, body };
}
const payload = (title: string) => ({
  title, description: 'E2E tenant rubric', version: 1,
  criteria: [{ id: 'criterion_1', name: 'Ketepatan Materi', description: '', weight: 100, scaleMin: 0, scaleMax: 100, levels: [] }],
});

async function main() {
  if (!process.env.FIRESTORE_EMULATOR_HOST) throw new Error('Rubric tenant E2E must run against Firestore Emulator.');
  const legacyId = 'legacy_rubric_a1';
  const membershipRefs = [
    db.doc('schools/' + SCHOOL_A), db.doc('schools/' + SCHOOL_B),
    db.doc('schoolMemberships/' + UID_A1), db.doc('schoolMemberships/' + UID_A2),
    db.doc('schoolMemberships/' + UID_ADMIN_A), db.doc('schoolMemberships/' + UID_B1),
    db.doc('schoolMemberships/' + UID_ADMIN_B),
  ];
  const legacyRef = db.doc('workspaces/' + UID_A1 + '/rubrics/' + legacyId);
  const schoolARef = db.collection('schools').doc(SCHOOL_A).collection('rubrics');
  const schoolBRef = db.collection('schools').doc(SCHOOL_B).collection('rubrics');
  const createdIds: string[] = [];
  try {
    await Promise.all([
      membershipRefs[0].set({ name: 'Rubric School A', status: 'active' }),
      membershipRefs[1].set({ name: 'Rubric School B', status: 'active' }),
      membershipRefs[2].set({ uid: UID_A1, schoolId: SCHOOL_A, role: 'teacher', status: 'active' }),
      membershipRefs[3].set({ uid: UID_A2, schoolId: SCHOOL_A, role: 'teacher', status: 'active' }),
      membershipRefs[4].set({ uid: UID_ADMIN_A, schoolId: SCHOOL_A, role: 'school_admin', status: 'active' }),
      membershipRefs[5].set({ uid: UID_B1, schoolId: SCHOOL_B, role: 'teacher', status: 'active' }),
      membershipRefs[6].set({ uid: UID_ADMIN_B, schoolId: SCHOOL_B, role: 'school_admin', status: 'active' }),
      legacyRef.set({ rubricId: legacyId, title: 'Legacy Rubric A1', description: 'legacy', createdAtWIB: '2026-01-01', updatedAtWIB: '2026-01-01', version: 1, criteria: payload('legacy').criteria }),
    ]);

    // Legacy personal rubric remains readable and available to the grading resolver.
    const legacyRead = await request('/api/rubrics/' + legacyId, 'rubric_a1_token');
    assert.equal(legacyRead.status, 200, 'Original owner can still read UID-scoped legacy rubric.');
    const legacyForGrading = await loadRubricForGrading(UID_A1, legacyId);
    assert.equal(legacyForGrading.title, 'Legacy Rubric A1');

    // A1 creates a new private school-scoped rubric.
    const created = await request('/api/rubrics', 'rubric_a1_token', { method: 'POST', body: JSON.stringify(payload('Private A1 rubric')) });
    assert.equal(created.status, 201);
    const rubricId = created.body.rubricId;
    createdIds.push(rubricId);
    assert.equal(created.body.schoolId, SCHOOL_A);
    assert.equal(created.body.ownerUid, UID_A1);
    assert.equal(created.body.visibility, 'private');

    // Same-school teacher A2 cannot read, update, or delete A1's private rubric.
    assert.equal((await request('/api/rubrics/' + rubricId, 'rubric_a2_token')).status, 403);
    assert.equal((await request('/api/rubrics/' + rubricId, 'rubric_a2_token', { method: 'PUT', body: JSON.stringify({ ...payload('Tamper'), expectedVersion: 1 }) })).status, 403);
    assert.equal((await request('/api/rubrics/' + rubricId, 'rubric_a2_token', { method: 'DELETE' })).status, 403);

    // School Admin A can manage A1's rubric and publish it to the school.
    const adminPublish = await request('/api/rubrics/' + rubricId, 'rubric_admin_a_token', {
      method: 'PUT', body: JSON.stringify({ ...payload('Published by Admin A'), expectedVersion: 1, visibility: 'school' }),
    });
    assert.equal(adminPublish.status, 200);
    assert.equal(adminPublish.body.ownerUid, UID_A1, 'Admin management must not rewrite the original owner.');
    assert.equal(adminPublish.body.visibility, 'school');
    assert.equal((await request('/api/rubrics/' + rubricId, 'rubric_a2_token')).status, 200, 'A2 can read school-shared rubric.');
    const sharedForGrading = await loadRubricForGrading(UID_A2, rubricId);
    assert.equal(sharedForGrading.title, 'Published by Admin A');

    // A2 still cannot mutate A1's shared rubric; admin retains full control.
    assert.equal((await request('/api/rubrics/' + rubricId, 'rubric_a2_token', { method: 'PUT', body: JSON.stringify({ ...payload('A2 tamper'), expectedVersion: 2 }) })).status, 403);
    assert.equal((await request('/api/rubrics/' + rubricId, 'rubric_a2_token', { method: 'DELETE' })).status, 403);
    const adminUpdate = await request('/api/rubrics/' + rubricId, 'rubric_admin_a_token', {
      method: 'PUT', body: JSON.stringify({ ...payload('Admin updated A1'), expectedVersion: 2, visibility: 'school' }),
    });
    assert.equal(adminUpdate.status, 200);
    assert.equal(adminUpdate.body.version, 3);

    // A2 owns a separate rubric; School Admin A can manage it too.
    const a2Created = await request('/api/rubrics', 'rubric_a2_token', { method: 'POST', body: JSON.stringify(payload('Private A2 rubric')) });
    assert.equal(a2Created.status, 201);
    createdIds.push(a2Created.body.rubricId);
    const adminReadsA2 = await request('/api/rubrics/' + a2Created.body.rubricId, 'rubric_admin_a_token');
    assert.equal(adminReadsA2.status, 200);
    const adminDeletesA2 = await request('/api/rubrics/' + a2Created.body.rubricId, 'rubric_admin_a_token', { method: 'DELETE' });
    assert.equal(adminDeletesA2.status, 200);

    // Cross-school teacher and admin cannot read, mutate, or delete School A rubric.
    for (const token of ['rubric_b1_token', 'rubric_admin_b_token']) {
      assert.equal((await request('/api/rubrics/' + rubricId, token)).status, 403);
      assert.equal((await request('/api/rubrics/' + rubricId, token, { method: 'PUT', body: JSON.stringify({ ...payload('Cross-school tamper'), expectedVersion: 3 }) })).status, 403);
      assert.equal((await request('/api/rubrics/' + rubricId, token, { method: 'DELETE' })).status, 403);
    }
    const crossSchoolDoc = await schoolARef.doc(rubricId).get();
    assert.equal(crossSchoolDoc.get('schoolId'), SCHOOL_A);
    assert.equal(crossSchoolDoc.get('title'), 'Admin updated A1');

    // School Admin can see and migrate a legacy rubric owned by another active teacher in the same school.
    assert.equal((await request('/api/rubrics/' + legacyId, 'rubric_admin_a_token')).status, 200);
    const migrated = await request('/api/rubrics/' + legacyId, 'rubric_admin_a_token', {
      method: 'PUT', body: JSON.stringify({ ...payload('Admin migrated legacy rubric'), expectedVersion: 1 }),
    });
    assert.equal(migrated.status, 200);
    assert.equal(migrated.body.ownerUid, UID_A1, 'Admin must preserve the original teacher owner during migration.');
    assert.equal(migrated.body.schoolId, SCHOOL_A);
    assert.equal((await legacyRef.get()).exists, true, 'Migration must retain the legacy UID record during transition.');
    assert.equal((await request('/api/rubrics/' + legacyId, 'rubric_a1_token')).status, 200);
    assert.equal((await loadRubricForGrading(UID_A1, legacyId)).title, 'Admin migrated legacy rubric');
    const ownerUpdate = await request('/api/rubrics/' + legacyId, 'rubric_a1_token', {
      method: 'PUT', body: JSON.stringify({ ...payload('Owner updated migrated rubric'), expectedVersion: 2 }),
    });
    assert.equal(ownerUpdate.status, 200);
    assert.equal(ownerUpdate.body.version, 3);

    const adminDeletesA1 = await request('/api/rubrics/' + rubricId, 'rubric_admin_a_token', { method: 'DELETE' });
    assert.equal(adminDeletesA1.status, 200);
    console.log('PASS rubric tenant E2E: owner-only teacher mutations, same-school shared reads, School Admin full management, cross-school 403 for teacher/admin, legacy UID read/grading fallback, and safe legacy migration.');
  } finally {
    await Promise.all([
      ...membershipRefs.map(ref => ref.delete().catch(() => {})),
      legacyRef.delete().catch(() => {}),
      ...createdIds.map(id => schoolARef.doc(id).delete().catch(() => {})),
      schoolARef.doc(legacyId).delete().catch(() => {}),
      db.collection('schools').doc(SCHOOL_A).collection('rubricAuditLogs').get().then(s => Promise.all(s.docs.map(d => d.ref.delete()))).catch(() => {}),
    ]);
    await new Promise<void>(resolve => server.close(() => resolve()));
    setAuthTokenVerifierForTests(null);
  }
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
  server.close();
});
