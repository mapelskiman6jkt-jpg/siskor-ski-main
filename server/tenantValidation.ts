export type TenantRole = 'school_admin' | 'teacher' | 'student';

const SAFE_SCHOOL_ID = /^[A-Za-z0-9_-]{1,150}$/;
const VALID_ROLES = new Set<TenantRole>(['school_admin', 'teacher', 'student']);

export function isSafeSchoolId(value: unknown): value is string {
  return typeof value === 'string' && SAFE_SCHOOL_ID.test(value.trim());
}

export function isTenantRole(value: unknown): value is TenantRole {
  return typeof value === 'string' && VALID_ROLES.has(value as TenantRole);
}
