import test from 'node:test';
import assert from 'node:assert/strict';
import {
  requireClassAccess,
  requireExistingSchoolClass,
  requireGradeEditAccess,
  requireSchoolRole,
  requireStudentSelfOrAssignedTeacher,
  resolveSchoolPrincipal,
  TenantAuthorizationError,
} from '../server/tenantAuthorization.ts';
import type {
  ClassAssignmentRecord,
  SchoolMembershipRecord,
  SchoolRecord,
  TenantRepository,
} from '../shared/tenantTypes.ts';

const schoolA: SchoolRecord = { schoolId: 'school-a', name: 'School A', status: 'active' };
const activeMembership = (uid: string, role: SchoolMembershipRecord['role']): SchoolMembershipRecord => ({
  schoolId: 'school-a', uid, role, status: 'active',
});
const assignments: ClassAssignmentRecord[] = [
  { schoolId: 'school-a', classId: 'class-1', uid: 'teacher-a', role: 'teacher', status: 'active' },
  { schoolId: 'school-a', classId: 'class-2', uid: 'teacher-b', role: 'teacher', status: 'active' },
  { schoolId: 'school-a', classId: 'class-1', uid: 'student-a', role: 'student', status: 'active' },
  { schoolId: 'school-a', classId: 'class-1', uid: 'student-b', role: 'student', status: 'active' },
];

function repository(membership: SchoolMembershipRecord | null, rows = assignments): TenantRepository {
  return {
    async getSchool(id) { return id === schoolA.schoolId ? schoolA : null; },
    async getSchoolClass(schoolId, classId) { return schoolId === 'school-a' && ['class-1', 'class-2'].includes(classId) ? { schoolId, classId, name: classId, status: 'active' } : null; },
    async getMembership(_schoolId, _uid) { return membership; },
    async listActiveClassAssignments() { return rows; },
  };
}

async function expectStatus(run: () => unknown | Promise<unknown>, statusCode: number) {
  await assert.rejects(async () => run(), (error: any) =>
    error instanceof TenantAuthorizationError && error.statusCode === statusCode
  );
}

test('resolves role from server membership, not caller input', async () => {
  const principal = await resolveSchoolPrincipal('teacher-a', 'school-a', repository(activeMembership('teacher-a', 'teacher')));
  assert.equal(principal.role, 'teacher');
  assert.deepEqual(principal.classIds, ['class-1']);
});

test('rejects missing authentication and unknown school', async () => {
  await expectStatus(() => resolveSchoolPrincipal(undefined, 'school-a', repository(null)), 401);
  await expectStatus(() => resolveSchoolPrincipal('user-a', 'school-b', repository(null)), 404);
});

test('rejects membership for a different UID and inactive memberships', async () => {
  await expectStatus(() => resolveSchoolPrincipal('user-a', 'school-a', repository(activeMembership('user-b', 'teacher'))), 404);
  for (const status of ['invited', 'suspended', 'removed'] as const) {
    await expectStatus(() => resolveSchoolPrincipal('teacher-a', 'school-a', repository({ ...activeMembership('teacher-a', 'teacher'), status })), 403);
  }
});

test('teacher can access only assigned class', async () => {
  const principal = await resolveSchoolPrincipal('teacher-a', 'school-a', repository(activeMembership('teacher-a', 'teacher')));
  requireClassAccess(principal, 'class-1', assignments);
  await expectStatus(() => requireClassAccess(principal, 'class-2', assignments), 404);
});

test('student can access own record but not another student', async () => {
  const principal = await resolveSchoolPrincipal('student-a', 'school-a', repository(activeMembership('student-a', 'student')));
  requireStudentSelfOrAssignedTeacher(principal, 'student-a', 'class-1', assignments);
  await expectStatus(() => requireStudentSelfOrAssignedTeacher(principal, 'student-b', 'class-1', assignments), 404);
});

test('teacher can access enrolled students in assigned class only', async () => {
  const principal = await resolveSchoolPrincipal('teacher-a', 'school-a', repository(activeMembership('teacher-a', 'teacher')));
  requireStudentSelfOrAssignedTeacher(principal, 'student-a', 'class-1', assignments);
  await expectStatus(() => requireStudentSelfOrAssignedTeacher(principal, 'student-a', 'class-2', assignments), 404);
  await expectStatus(() => requireStudentSelfOrAssignedTeacher(principal, 'student-unknown', 'class-1', assignments), 404);
});

test('only assigned teacher can edit grades under restrictive default', async () => {
  const teacher = await resolveSchoolPrincipal('teacher-a', 'school-a', repository(activeMembership('teacher-a', 'teacher')));
  requireGradeEditAccess(teacher, 'class-1', assignments);
  const admin = await resolveSchoolPrincipal('admin-a', 'school-a', repository(activeMembership('admin-a', 'school_admin')));
  await expectStatus(() => requireGradeEditAccess(admin, 'class-1', assignments), 403);
  const student = await resolveSchoolPrincipal('student-a', 'school-a', repository(activeMembership('student-a', 'student')));
  await expectStatus(() => requireGradeEditAccess(student, 'class-1', assignments), 403);
});

test('role gate rejects roles outside allowed list', async () => {
  const student = await resolveSchoolPrincipal('student-a', 'school-a', repository(activeMembership('student-a', 'student')));
  await expectStatus(() => requireSchoolRole(student, ['school_admin', 'teacher']), 403);
});

test('rejects class assignments whose role conflicts with membership role', async () => {
  const mismatched: ClassAssignmentRecord[] = [
    { schoolId: 'school-a', classId: 'class-secret', uid: 'teacher-a', role: 'student', status: 'active' },
  ];
  const principal = await resolveSchoolPrincipal(
    'teacher-a',
    'school-a',
    repository(activeMembership('teacher-a', 'teacher'), mismatched)
  );
  assert.deepEqual(principal.classIds, []);
  await expectStatus(() => requireClassAccess(principal, 'class-secret', mismatched), 404);
});

test('does not allow class assignment from another school', async () => {
  const crossSchool: ClassAssignmentRecord[] = [
    { schoolId: 'school-b', classId: 'class-foreign', uid: 'teacher-a', role: 'teacher', status: 'active' },
  ];
  const principal = await resolveSchoolPrincipal(
    'teacher-a',
    'school-a',
    repository(activeMembership('teacher-a', 'teacher'), crossSchool)
  );
  assert.deepEqual(principal.classIds, []);
  await expectStatus(() => requireClassAccess(principal, 'class-foreign', crossSchool), 404);
});

test('school admin must not access a class that does not exist or is inactive', async () => {
  const admin = await resolveSchoolPrincipal('admin-a', 'school-a', repository(activeMembership('admin-a', 'school_admin')));
  const repo = repository(activeMembership('admin-a', 'school_admin'));
  const valid = await requireExistingSchoolClass(admin, 'class-1', repo);
  assert.equal(valid.classId, 'class-1');
  await expectStatus(() => requireExistingSchoolClass(admin, 'missing-class', repo), 404);
  const archivedRepo: TenantRepository = {
    ...repo,
    async getSchoolClass(schoolId, classId) {
      return { schoolId, classId, name: 'Archived', status: 'archived' };
    },
  };
  await expectStatus(() => requireExistingSchoolClass(admin, 'class-old', archivedRepo), 404);
});
