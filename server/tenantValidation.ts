export type TenantRole = 'school_admin' | 'teacher' | 'student';

const SAFE_SCHOOL_ID = /^[A-Za-z0-9_-]{1,150}$/;
const VALID_ROLES = new Set<TenantRole>(['school_admin', 'teacher', 'student']);

export function isSafeSchoolId(value: unknown): value is string {
  return typeof value === 'string' && SAFE_SCHOOL_ID.test(value);
}

export function isInviteRole(value: unknown): value is 'teacher' | 'student' {
  return value === 'teacher' || value === 'student';
}

export function isInviteId(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9a-f-]{36}$/i.test(value);
}

export function isTenantRole(value: unknown): value is TenantRole {
  return typeof value === 'string' && VALID_ROLES.has(value as TenantRole);
}

/** Generic invite links are teacher-only; students require roster-bound activation. */
export function isGenericInviteRole(value: unknown): value is 'teacher' {
  return value === 'teacher';
}
