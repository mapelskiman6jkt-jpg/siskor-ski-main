import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const source = fs.readFileSync(new URL('../gas/Tenant.gs', import.meta.url), 'utf8');
function harness(rows) {
  const context = { console, JSON, Date, String, Array, Error, Utilities: { getUuid: () => 'uuid-test' }, PropertiesService: { getScriptProperties: () => ({ getProperty: () => '' }) }, SpreadsheetApp: { openById: () => ({}) } };
  vm.createContext(context);
  vm.runInContext(source, context);
  context.sksTenantRows_ = name => rows[name] || [];
  context.sksGetConfiguredTenantSpreadsheet_ = () => ({});
  return context;
}
const active = { status: 'ACTIVE' };

test('resolves only one active membership from verified UID', () => {
  const c = harness({
    Schools: [{ schoolId: 'S1', ...active }],
    SchoolMembers: [{ schoolId: 'S1', uid: 'uid-a', role: 'teacher', ...active }]
  });
  assert.equal(c.sksResolveSchoolPrincipal_({ uid: 'uid-a', email: 'a@example.com' }, 'S1').role, 'teacher');
  assert.throws(() => c.sksResolveSchoolPrincipal_({ uid: 'uid-b' }, 'S1'), /FORBIDDEN/);
  assert.throws(() => c.sksResolveSchoolPrincipal_({ uid: 'uid-a' }, 'S2'), /NOT_FOUND/);
});

test('fails closed on duplicate active memberships and invalid roles', () => {
  const duplicate = harness({
    Schools: [{ schoolId: 'S1', ...active }],
    SchoolMembers: [
      { schoolId: 'S1', uid: 'uid-a', role: 'teacher', ...active },
      { schoolId: 'S1', uid: 'uid-a', role: 'school_admin', ...active }
    ]
  });
  assert.throws(() => duplicate.sksResolveSchoolPrincipal_({ uid: 'uid-a' }, 'S1'), /ambigu/);
  const invalid = harness({
    Schools: [{ schoolId: 'S1', ...active }],
    SchoolMembers: [{ schoolId: 'S1', uid: 'uid-a', role: 'super_admin', ...active }]
  });
  assert.throws(() => invalid.sksResolveSchoolPrincipal_({ uid: 'uid-a' }, 'S1'), /peran sekolah tidak valid/i);
});

test('teacher access is limited to assigned class in same school', () => {
  const c = harness({
    SchoolClasses: [{ schoolId: 'S1', classId: 'X', ...active }, { schoolId: 'S1', classId: 'Y', ...active }],
    ClassAssignments: [{ schoolId: 'S1', classId: 'X', teacherUid: 'uid-a', ...active }]
  });
  const teacher = { uid: 'uid-a', schoolId: 'S1', role: 'teacher' };
  assert.equal(c.sksRequireClassAccess_(teacher, 'X'), true);
  assert.throws(() => c.sksRequireClassAccess_(teacher, 'Y'), /FORBIDDEN/);
});

test('student access is limited to own active enrollment', () => {
  const c = harness({
    SchoolClasses: [{ schoolId: 'S1', classId: 'X', ...active }],
    StudentEnrollments: [{ schoolId: 'S1', classId: 'X', studentUid: 'student-a', ...active }]
  });
  assert.equal(c.sksRequireClassAccess_({ uid: 'student-a', schoolId: 'S1', role: 'student' }, 'X'), true);
  assert.throws(() => c.sksRequireClassAccess_({ uid: 'student-b', schoolId: 'S1', role: 'student' }, 'X'), /FORBIDDEN/);
});

test('school admin cannot edit grades, but may access an active class', () => {
  const c = harness({ SchoolClasses: [{ schoolId: 'S1', classId: 'X', ...active }] });
  const admin = { uid: 'admin-a', schoolId: 'S1', role: 'school_admin' };
  assert.equal(c.sksRequireClassAccess_(admin, 'X'), true);
  assert.throws(() => c.sksRequireGradeEditAccess_(admin, 'X'), /Hanya guru pengampu/);
});

test('grade audit requires assigned teacher and records before/after values', () => {
  const calls = [];
  const c = harness({
    SchoolClasses: [{ schoolId: 'S1', classId: 'X', ...active }],
    ClassAssignments: [{ schoolId: 'S1', classId: 'X', teacherUid: 'teacher-a', ...active }],
    StudentEnrollments: [{ schoolId: 'S1', classId: 'X', studentUid: 'student-a', ...active }]
  });
  c.sksGetConfiguredTenantSpreadsheet_ = () => ({ getSheetByName: () => ({ appendRow: row => calls.push(row) }) });
  const teacher = { uid: 'teacher-a', schoolId: 'S1', role: 'teacher' };
  assert.equal(c.sksAppendGradeAudit_(teacher, {
    classId: 'X', studentUid: 'student-a', submissionId: 'sub-1',
    before: { score: 70 }, after: { score: 85 }
  }), true);
  assert.equal(calls.length, 1);
  assert.match(calls[0][7], /70/);
  assert.match(calls[0][8], /85/);
  assert.throws(() => c.sksAppendGradeAudit_(teacher, {
    classId: 'X', studentUid: 'student-b', submissionId: 'sub-2'
  }), /enrollment aktif/);
  assert.throws(() => c.sksAppendGradeAudit_({ uid: 'admin-a', schoolId: 'S1', role: 'school_admin' }, {
    classId: 'X', studentUid: 'student-a', submissionId: 'sub-1'
  }), /FORBIDDEN/);
});

test('tenant database helper fails closed instead of creating a new spreadsheet', () => {
  const c = harness({});
  assert.throws(() => c.sksGetConfiguredTenantSpreadsheet_(), /TENANT_DATABASE_NOT_CONFIGURED/);
});

test('tenant context derives UID and role from verified token and membership, not browser role', () => {
  const c = harness({
    Schools: [{ schoolId: 'S1', ...active }],
    SchoolMembers: [{ schoolId: 'S1', uid: 'verified-uid', role: 'student', ...active }]
  });
  c.requireFirebasePrincipal_ = params => {
    assert.equal(params.idToken, 'signed-token');
    return { uid: 'verified-uid', email: 'student@example.com' };
  };
  const principal = c.sksRequireTenantContext_({
    idToken: 'signed-token', schoolId: 'S1', uid: 'attacker-uid', role: 'school_admin'
  });
  assert.equal(principal.uid, 'verified-uid');
  assert.equal(principal.role, 'student');
  assert.notEqual(principal.uid, 'attacker-uid');
});
