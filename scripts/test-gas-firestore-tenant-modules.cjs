const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

const sourcePath = path.resolve(__dirname, '../gas/SISKOR_GAS_FirestoreTenantModules.gs');
const source = fs.readFileSync(sourcePath, 'utf8');
const docs = new Map();
const queryRowsByPath = new Map();
let verifiedPrincipal = { uid: 'teacher-a', email: 'a@example.test' };

const context = {
  requireFirebasePrincipal_: () => verifiedPrincipal,
  sksFirestoreGetDocument_(documentPath) {
    const value = docs.get(documentPath);
    return value ? JSON.parse(JSON.stringify(value)) : null;
  },
  sksFirestoreQueryCollection_(collectionPath) {
    return JSON.parse(JSON.stringify(queryRowsByPath.get(collectionPath) || []));
  },
};
vm.runInNewContext(source, context, { filename: sourcePath });

function put(path, id, fields) {
  docs.set(path, { id, fields });
}
function test(name, fn) {
  try {
    fn();
    process.stdout.write('PASS ' + name + '\n');
  } catch (error) {
    process.stderr.write('FAIL ' + name + ': ' + (error.stack || error) + '\n');
    process.exitCode = 1;
  }
}

put('schoolMemberships/teacher-a', 'teacher-a', {
  schoolId: 'school-a', role: 'teacher', status: 'active',
});
put('schools/school-a', 'school-a', { name: 'Sekolah A', status: 'active' });
put('schools/school-a/classes/class-a', 'class-a', {
  schoolId: 'school-a', classId: 'class-a', className: 'X-1', status: 'active',
});
put('schools/school-a/classAssignments/class-a_teacher-a', 'class-a_teacher-a', {
  schoolId: 'school-a', classId: 'class-a', teacherUid: 'teacher-a',
  role: 'teacher', status: 'active',
});

test('resolves school and role from server-owned membership', () => {
  const principal = context.sksFirestoreResolveTenantPrincipal_(verifiedPrincipal, 'school-a');
  assert.equal(principal.uid, 'teacher-a');
  assert.equal(principal.schoolId, 'school-a');
  assert.equal(principal.role, 'teacher');
});

test('rejects a browser-requested school that differs from membership', () => {
  assert.throws(
    () => context.sksFirestoreResolveTenantPrincipal_(verifiedPrincipal, 'school-b'),
    /FORBIDDEN/,
  );
});

test('rejects inactive or missing school membership', () => {
  put('schoolMemberships/inactive-user', 'inactive-user', {
    schoolId: 'school-a', role: 'teacher', status: 'disabled',
  });
  assert.throws(
    () => context.sksFirestoreResolveTenantPrincipal_({ uid: 'inactive-user' }, ''),
    /FORBIDDEN/,
  );
});

test('allows teacher only for a matching active class assignment', () => {
  const principal = context.sksFirestoreResolveTenantPrincipal_(verifiedPrincipal, 'school-a');
  assert.equal(context.sksFirestoreRequireClassAccess_(principal, 'class-a'), true);
  assert.throws(
    () => context.sksFirestoreRequireClassAccess_({ ...principal, uid: 'teacher-b' }, 'class-a'),
    /FORBIDDEN/,
  );
});

test('allows school admin only within the active school class', () => {
  const admin = { uid: 'admin-a', schoolId: 'school-a', role: 'school_admin' };
  assert.equal(context.sksFirestoreRequireClassAccess_(admin, 'class-a'), true);
  assert.throws(
    () => context.sksFirestoreRequireClassAccess_(admin, 'class-missing'),
    /NOT_FOUND/,
  );
});

test('allows student only for the class bound to their activated roster identity', () => {
  put('schools/school-a/students/student-1234567890123456789012345678901234567890',
    'student-1234567890123456789012345678901234567890', {
      uid: 'student-a', classId: 'class-a', status: 'active', activationStatus: 'activated',
    });
  const student = {
    uid: 'student-a', schoolId: 'school-a', role: 'student',
    studentId: 'student-1234567890123456789012345678901234567890',
  };
  assert.equal(context.sksFirestoreRequireClassAccess_(student, 'class-a'), true);
  assert.throws(
    () => context.sksFirestoreRequireClassAccess_(student, 'class-b'),
    /NOT_FOUND|FORBIDDEN/,
  );
});

test('builds a read-only tenant context containing only assigned classes', () => {
  queryRowsByPath.set('schools/school-a/classes', [
    { id: 'class-a', fields: { schoolId: 'school-a', className: 'X-1', status: 'active' } },
    { id: 'class-b', fields: { schoolId: 'school-a', className: 'X-2', status: 'active' } },
  ]);
  queryRowsByPath.set('schools/school-a/classAssignments', [
    { id: 'class-a_teacher-a', fields: { schoolId: 'school-a', classId: 'class-a', teacherUid: 'teacher-a', role: 'teacher', status: 'active' } },
  ]);
  verifiedPrincipal = { uid: 'teacher-a', email: 'a@example.test' };
  const result = context.sksFirestoreBuildTenantContext_({ schoolId: 'school-a', idToken: 'mock' });
  assert.equal(result.ok, true);
  assert.equal(result.data.school.name, 'Sekolah A');
  assert.deepEqual(JSON.parse(JSON.stringify(result.data.classes)), [{ classId: 'class-a', name: 'X-1' }]);
});

if (process.exitCode) process.exit(process.exitCode);
