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

test('read-only tenant context returns only classes visible to the verified role', () => {
  const rows = {
    Schools: [
      { schoolId: 'S1', name: 'Sekolah Satu', ...active },
      { schoolId: 'S2', name: 'Sekolah Dua', ...active }
    ],
    SchoolMembers: [{ schoolId: 'S1', uid: 'uid-a', role: 'teacher', ...active }],
    SchoolClasses: [
      { schoolId: 'S1', classId: 'X', name: 'X IPA', ...active },
      { schoolId: 'S1', classId: 'Y', name: 'XI IPS', ...active },
      { schoolId: 'S2', classId: 'Z', name: 'XII', ...active }
    ],
    ClassAssignments: [
      { schoolId: 'S1', classId: 'X', teacherUid: 'uid-a', ...active },
      { schoolId: 'S2', classId: 'Z', teacherUid: 'uid-a', ...active }
    ]
  };
  const c = harness(rows);
  c.requireFirebasePrincipal_ = () => ({ uid: 'uid-a', email: 'teacher@example.com' });
  const result = c.sksBuildTenantContext_({
    idToken: 'verified-token', schoolId: 'S1', uid: 'spoofed', role: 'school_admin'
  });
  assert.equal(result.ok, true);
  assert.equal(result.data.school.name, 'Sekolah Satu');
  assert.equal(result.data.principal.role, 'teacher');
  assert.deepEqual(JSON.parse(JSON.stringify(result.data.classes)), [
    { classId: 'X', name: 'X IPA' }
  ]);
  assert.equal(JSON.stringify(result).includes('XI IPS'), false);
  assert.equal(JSON.stringify(result).includes('XII'), false);
});

test('read-only tenant context scopes student and school admin class lists', () => {
  const rows = {
    Schools: [{ schoolId: 'S1', name: 'Sekolah Satu', ...active }],
    SchoolMembers: [
      { schoolId: 'S1', uid: 'student-a', role: 'student', ...active },
      { schoolId: 'S1', uid: 'admin-a', role: 'school_admin', ...active }
    ],
    SchoolClasses: [
      { schoolId: 'S1', classId: 'X', name: 'X IPA', ...active },
      { schoolId: 'S1', classId: 'Y', name: 'XI IPS', ...active }
    ],
    StudentEnrollments: [
      { schoolId: 'S1', classId: 'X', studentUid: 'student-a', ...active },
      { schoolId: 'S1', classId: 'Y', studentUid: 'student-b', ...active }
    ]
  };
  const student = harness(rows);
  student.requireFirebasePrincipal_ = () => ({ uid: 'student-a' });
  assert.deepEqual(JSON.parse(JSON.stringify(student.sksBuildTenantContext_({
    idToken: 'token', schoolId: 'S1'
  }).data.classes)), [{ classId: 'X', name: 'X IPA' }]);

  const admin = harness(rows);
  admin.requireFirebasePrincipal_ = () => ({ uid: 'admin-a' });
  assert.deepEqual(JSON.parse(JSON.stringify(admin.sksBuildTenantContext_({
    idToken: 'token', schoolId: 'S1'
  }).data.classes)), [
    { classId: 'X', name: 'X IPA' },
    { classId: 'Y', name: 'XI IPS' }
  ]);
});

test('secure GAS dispatcher allows only ping and migrated tenant context actions', () => {
  const c = harness({});
  const ping = c.sksHandleSecureAction_({ action: 'ping' });
  assert.equal(ping.ok, true);
  assert.equal(ping.data.service, 'siskor-gas-v2');
  for (const action of ['login', 'get_admin_data', 'get_teacher_data', 'get_student_data', 'upsert_user', 'save_settings', 'publish_grade', 'process_ai_queue']) {
    const result = c.sksHandleSecureAction_({ action, username: 'admin', role: 'school_admin' });
    assert.equal(result.ok, false, action);
    assert.equal(result.error.code, 'ACTION_NOT_MIGRATED', action);
  }
  c.sksBuildTenantContext_ = input => ({ ok: true, data: { schoolId: input.schoolId } });
  assert.deepEqual(JSON.parse(JSON.stringify(c.sksHandleSecureAction_({ action: 'tenant_context', schoolId: 'S1' }))), {
    ok: true, data: { schoolId: 'S1' }
  });
});

test('secure GAS event parser accepts bounded JSON POST and GET parameters only', () => {
  const c = harness({});
  assert.deepEqual(JSON.parse(JSON.stringify(c.sksParseSecureRequest_({
    httpMethod: 'GET', parameter: { action: 'ping' }
  }))), { action: 'ping' });
  assert.deepEqual(JSON.parse(JSON.stringify(c.sksParseSecureRequest_({
    httpMethod: 'POST', postData: { contents: '{"action":"ping"}' }
  }))), { action: 'ping' });
  assert.throws(() => c.sksParseSecureRequest_({ httpMethod: 'DELETE' }), /Metode/);
  assert.throws(() => c.sksParseSecureRequest_({ httpMethod: 'POST', postData: { contents: 'not-json' } }), /JSON/);
  assert.throws(() => c.sksParseSecureRequest_({ httpMethod: 'POST', postData: { contents: 'x'.repeat(50001) } }), /terlalu besar/);
  assert.equal(c.sksHandleSecureEvent_({
    httpMethod: 'POST', postData: { contents: '{"action":"login","username":"admin"}' }
  }).error.code, 'ACTION_NOT_MIGRATED');
});

test('secure GAS event rejects authenticated GET actions to keep ID tokens out of URLs', () => {
  const c = harness({});
  const result = c.sksHandleSecureEvent_({
    httpMethod: 'GET', parameter: { action: 'tenant_context', idToken: 'do-not-put-token-in-url', schoolId: 'S1' }
  });
  assert.equal(result.ok, false);
  assert.equal(result.error.code, 'METHOD_NOT_ALLOWED');
});
