import assert from 'node:assert/strict';
import { isSafeSchoolId, isTenantRole, isInviteRole, isGenericInviteRole, isInviteId } from '../server/tenantValidation.ts';

for (const valid of ['school_01', 'MAN6-JKT', 'tenant123', 'a']) {
  assert.equal(isSafeSchoolId(valid), true, `Expected safe school ID: ${valid}`);
}
for (const invalid of ['', ' school_01', 'school_01 ', 'school/other', '../school', 'school.other', 'sekolah-東京', 'x'.repeat(151), null, undefined, 123]) {
  assert.equal(isSafeSchoolId(invalid), false, `Expected rejected school ID: ${String(invalid)}`);
}

for (const role of ['school_admin', 'teacher', 'student']) {
  assert.equal(isTenantRole(role), true, `Expected valid role: ${role}`);
}
for (const role of ['', 'admin', 'super_admin', 'Teacher', null, undefined, 1]) {
  assert.equal(isTenantRole(role), false, `Expected rejected role: ${String(role)}`);
}

for (const role of ['teacher', 'student']) {
  assert.equal(isInviteRole(role), true);
}
assert.equal(isGenericInviteRole('teacher'), true);
assert.equal(isGenericInviteRole('student'), false);
assert.equal(isGenericInviteRole('school_admin'), false);
assert.equal(isGenericInviteRole(null), false);
for (const role of ['school_admin', 'admin', '', null, undefined]) {
  assert.equal(isInviteRole(role), false);
}
assert.equal(isInviteId('123e4567-e89b-12d3-a456-426614174000'), true);
for (const id of ['bad-id', '../school', '', null, undefined, 123]) {
  assert.equal(isInviteId(id), false);
}

console.log('Tenant identity and invitation validation tests passed.');
