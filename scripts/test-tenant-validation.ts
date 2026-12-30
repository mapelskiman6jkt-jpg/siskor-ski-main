import assert from 'node:assert/strict';
import { isSafeSchoolId, isTenantRole } from '../server/tenantValidation.ts';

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

console.log('Tenant identity validation tests passed.');
