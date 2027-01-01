const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const source = fs.readFileSync('gas/SISKOR_GAS_Stage4Modules.gs', 'utf8');
const docs = new Map();
const audits = [];
let principal = { uid: 'teacher-a', schoolId: 'school-a', role: 'teacher', studentId: '' };
let transactionSequence = 0;

function clone(value) { return JSON.parse(JSON.stringify(value)); }
function doc(path) {
  const value = docs.get(path);
  return value ? clone(value) : null;
}
const context = {
  Date, Math, String, Number, Object, Array, Error, isFinite,
  requireFirebasePrincipal_(input) {
    if (!input || input.idToken !== 'valid-token') throw new Error('UNAUTHENTICATED: invalid token');
    return { uid: principal.uid, email: 'teacher@example.test' };
  },
  sksFirestoreResolveTenantPrincipal_(verified, requestedSchoolId) {
    assert.equal(verified.uid, principal.uid);
    assert.equal(requestedSchoolId, '');
    return clone(principal);
  },
  sksFirestoreQueryCollection_(path, filters = [], limit = 500) {
    return [...docs.entries()].filter(([key, value]) => key.startsWith(path + '/') &&
      filters.every(filter => String(value.fields?.[filter.field] ?? '') === String(filter.value)))
      .slice(0, limit)
      .map(([key, value]) => ({ id: key.slice(path.length + 1), fields: clone(value.fields) }));
  },
  sksFirestoreGetDocument_(path) { return doc(path); },
  sksFirestoreBeginTransaction_() { return { token: 'tx-' + (++transactionSequence), state: 'ACTIVE' }; },
  sksFirestoreGetDocumentInTransaction_(tx, path) {
    assert.equal(tx.state, 'ACTIVE');
    return doc(path);
  },
  sksFirestoreCommitTransaction_(tx, writes) {
    assert.equal(tx.state, 'ACTIVE');
    for (const write of writes) {
      const existing = docs.has(write.path);
      if (write.type === 'create' && existing) throw new Error('CONFLICT: exists');
      if (write.type === 'patch' && !existing) throw new Error('NOT_FOUND: missing');
    }
    for (const write of writes) {
      if (write.type === 'create') docs.set(write.path, { id: write.path.split('/').pop(), fields: clone(write.data) });
      if (write.type === 'patch') {
        const current = doc(write.path);
        docs.set(write.path, { id: current.id, fields: { ...current.fields, ...clone(write.data) } });
      }
      if (write.type === 'delete') docs.delete(write.path);
      if (write.path.includes('/auditLogs/')) audits.push(write.path);
    }
    tx.state = 'COMMITTED';
    return {};
  },
  sksFirestoreRollbackTransaction_(tx) {
    if (tx.state === 'ACTIVE') tx.state = 'ROLLED_BACK';
    return true;
  },
  sksFirestoreRequireClassAccess_(p, classId) {
    if (p.schoolId !== 'school-a' || classId !== 'class-a') throw new Error('FORBIDDEN: no class access');
    return true;
  }
};
vm.runInNewContext(source, context, { filename: 'SISKOR_GAS_Stage4Modules.gs' });

const rubric = {
  title: 'Rubrik Uji',
  description: 'uji',
  criteria: [{ id: 'c1', name: 'Materi', description: '', weight: 100, scaleMin: 0, scaleMax: 100, levels: [] }]
};
const input = (extra = {}) => ({ idToken: 'valid-token', schoolId: 'school-b', ...extra });
function test(name, fn) {
  try { fn(); process.stdout.write('PASS ' + name + '\n'); }
  catch (error) { process.stderr.write('FAIL ' + name + ': ' + (error.stack || error) + '\n'); process.exitCode = 1; }
}

test('requires a verified Firebase token and derives tenant from membership, not browser schoolId', () => {
  assert.throws(() => context.requireVerifiedMember_({ idToken: 'bad', schoolId: 'school-b' }, ['teacher']), /UNAUTHENTICATED/);
  const resolved = context.requireVerifiedMember_(input(), ['teacher']);
  assert.equal(resolved.schoolId, 'school-a');
  assert.throws(() => context.requireVerifiedMember_(input(), ['school_admin']), /FORBIDDEN/);
});

let createdRubricId = '';
test('rubric_create validates weights and atomically writes rubric plus audit log', () => {
  const result = context.sksRubricCreate_(input({ requestId: 'req-create-1', rubric }));
  createdRubricId = result.data.rubricId;
  assert.equal(result.ok, true);
  assert.equal(result.data.version, 1);
  assert.equal(doc('schools/school-a/rubrics/' + createdRubricId).fields.ownerUid, 'teacher-a');
  assert.equal(doc('schools/school-a/rubrics/' + createdRubricId).fields.visibility, 'private');
  assert.ok(docs.has('schools/school-a/rubrics/' + createdRubricId));
  assert.equal(audits.length, 1);
  assert.throws(() => context.sksRubricCreate_(input({ requestId: 'req-bad', rubric: { ...rubric, criteria: [{ ...rubric.criteria[0], weight: 80 }] } })), /BAD_REQUEST/);
});

test('rubric_list and rubric_get are tenant-scoped', () => {
  assert.equal(context.sksRubricList_(input()).data.length, 1);
  assert.equal(context.sksRubricGet_(input({ rubricId: createdRubricId })).data.rubricId, createdRubricId);
  principal = { uid: 'teacher-b', schoolId: 'school-b', role: 'teacher', studentId: '' };
  assert.throws(() => context.sksRubricGet_(input({ rubricId: createdRubricId })), /NOT_FOUND/);
  principal = { uid: 'teacher-a', schoolId: 'school-a', role: 'teacher', studentId: '' };
});

test('private/shared visibility and owner-only teacher mutations are enforced', () => {
  const privatePath = 'schools/school-a/rubrics/' + createdRubricId;
  principal = { uid: 'teacher-b', schoolId: 'school-a', role: 'teacher', studentId: '' };
  assert.equal(context.sksRubricList_(input()).data.length, 0);
  assert.throws(() => context.sksRubricGet_(input({ rubricId: createdRubricId })), /NOT_FOUND/);
  assert.throws(() => context.sksRubricUpdate_(input({ rubricId: createdRubricId, expectedVersion: 1, requestId: 'foreign-private-update', rubric })), /FORBIDDEN/);
  assert.throws(() => context.sksRubricDelete_(input({ rubricId: createdRubricId, requestId: 'foreign-private-delete' })), /FORBIDDEN/);
  principal = { uid: 'teacher-a', schoolId: 'school-a', role: 'teacher', studentId: '' };
  const shared = context.sksRubricCreate_(input({ requestId: 'req-shared', rubric: { ...rubric, rubricId: 'rubric-shared', visibility: 'shared' } }));
  assert.equal(shared.data.rubricId, 'rubric-shared');
  principal = { uid: 'teacher-b', schoolId: 'school-a', role: 'teacher', studentId: '' };
  assert.equal(context.sksRubricGet_(input({ rubricId: 'rubric-shared' })).data.rubricId, 'rubric-shared');
  assert.throws(() => context.sksRubricUpdate_(input({ rubricId: 'rubric-shared', expectedVersion: 1, requestId: 'foreign-shared-update', rubric })), /FORBIDDEN/);
  assert.throws(() => context.sksRubricDelete_(input({ rubricId: 'rubric-shared', requestId: 'foreign-shared-delete' })), /FORBIDDEN/);
  principal = { uid: 'admin-a', schoolId: 'school-a', role: 'school_admin', studentId: '' };
  assert.equal(context.sksRubricGet_(input({ rubricId: 'rubric-shared' })).data.rubricId, 'rubric-shared');
  principal = { uid: 'teacher-a', schoolId: 'school-a', role: 'teacher', studentId: '' };
});

test('rubric_update enforces optimistic locking and writes audit log', () => {
  const updated = context.sksRubricUpdate_(input({ rubricId: createdRubricId, expectedVersion: 1, requestId: 'req-update-1', rubric: { ...rubric, title: 'Versi 2' } }));
  assert.equal(updated.data.version, 2);
  assert.equal(updated.data.title, 'Versi 2');
  assert.throws(() => context.sksRubricUpdate_(input({ rubricId: createdRubricId, expectedVersion: 1, requestId: 'req-stale', rubric })), /VERSION_CONFLICT/);
  assert.equal(audits.length, 3);
});

test('rubric_delete soft-deletes master and retains its record for historical references', () => {
  const deleted = context.sksRubricDelete_(input({ rubricId: createdRubricId, requestId: 'req-delete-1' }));
  assert.equal(deleted.data.deleted, true);
  const retained = doc('schools/school-a/rubrics/' + createdRubricId);
  assert.equal(retained.fields.status, 'deleted');
  assert.equal(retained.fields.version, 3);
  assert.equal(audits.length, 4);
});

test('student_detail_get is limited to authorized teachers/admins and resolves class within tenant', () => {
  docs.set('schools/school-a/classes/class-a', {
    id: 'class-a', fields: { schoolId: 'school-a', classId: 'class-a', className: 'X-A', status: 'active' }
  });
  docs.set('schools/school-a/assessments/class-a', {
    id: 'class-a', fields: { schoolId: 'school-a', students: [
      { no: 1, name: 'Siswa A', score: 90 }
    ] }
  });
  principal = { uid: 'student-a', schoolId: 'school-a', role: 'student', studentId: 'student-id-a' };
  assert.throws(() => context.sksStudentDetailGet_(input({ classId: 'class-a', studentKey: '1_Siswa A' })), /FORBIDDEN/);
  principal = { uid: 'teacher-a', schoolId: 'school-a', role: 'teacher', studentId: '' };
  assert.equal(context.sksStudentDetailGet_(input({ className: 'X-A', studentKey: '1_Siswa A' })).data.student.score, 90);
  assert.throws(() => context.sksStudentDetailGet_(input({ classId: 'class-b', studentKey: '1_Siswa A' })), /NOT_FOUND|FORBIDDEN/);
});

if (process.exitCode) process.exit(process.exitCode);
