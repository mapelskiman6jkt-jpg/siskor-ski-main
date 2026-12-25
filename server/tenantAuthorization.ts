import type {
  ClassAssignmentRecord,
  SchoolClassRecord,
  SchoolPrincipal,
  SchoolRole,
  TenantRepository,
} from '../shared/tenantTypes.ts';

export class TenantAuthorizationError extends Error {
  readonly statusCode: 400 | 401 | 403 | 404;
  constructor(statusCode: 400 | 401 | 403 | 404, message: string) {
    super(message);
    this.name = 'TenantAuthorizationError';
    this.statusCode = statusCode;
  }
}

/**
 * Resolves a school principal using only the verified actor UID and
 * server-side school/membership/assignment records. Never pass client role claims here.
 */
export async function resolveSchoolPrincipal(
  actorUid: string | undefined,
  requestedSchoolId: string,
  repository: TenantRepository
): Promise<SchoolPrincipal> {
  if (!actorUid) throw new TenantAuthorizationError(401, 'Authentication required.');
  const schoolId = String(requestedSchoolId || '').trim();
  if (!schoolId) throw new TenantAuthorizationError(400, 'School context required.');

  const school = await repository.getSchool(schoolId);
  if (!school || school.status !== 'active') {
    throw new TenantAuthorizationError(404, 'School context not found.');
  }

  const membership = await repository.getMembership(schoolId, actorUid);
  if (!membership || membership.uid !== actorUid || membership.schoolId !== schoolId) {
    throw new TenantAuthorizationError(404, 'School context not found.');
  }
  if (membership.status !== 'active') {
    throw new TenantAuthorizationError(403, 'Active school membership required.');
  }

  const assignments = await repository.listActiveClassAssignments(schoolId, actorUid);
  const classIds = assignments
    .filter((item) =>
      item.schoolId === schoolId &&
      item.uid === actorUid &&
      item.status === 'active' &&
      item.role === membership.role
    )
    .map((item) => item.classId);

  return { uid: actorUid, schoolId, role: membership.role, classIds: [...new Set(classIds)] };
}

export function requireSchoolRole(
  principal: SchoolPrincipal,
  allowedRoles: readonly SchoolRole[]
): void {
  if (!allowedRoles.includes(principal.role)) {
    throw new TenantAuthorizationError(403, 'Insufficient school role.');
  }
}

export function requireClassAccess(
  principal: SchoolPrincipal,
  classId: string,
  assignments: readonly ClassAssignmentRecord[]
): void {
  if (principal.role === 'school_admin') return;
  const allowed = assignments.some((item) =>
    item.schoolId === principal.schoolId &&
    item.classId === classId &&
    item.uid === principal.uid &&
    item.status === 'active' &&
    item.role === principal.role
  );
  if (!allowed) throw new TenantAuthorizationError(404, 'Class not found.');
}

export function requireStudentSelfOrAssignedTeacher(
  principal: SchoolPrincipal,
  targetStudentUid: string,
  classId: string,
  assignments: readonly ClassAssignmentRecord[]
): void {
  if (principal.role === 'student') {
    if (principal.uid !== targetStudentUid) {
      throw new TenantAuthorizationError(404, 'Student record not found.');
    }
    requireClassAccess(principal, classId, assignments);
    return;
  }
  if (principal.role === 'teacher') {
    requireClassAccess(principal, classId, assignments);
    const studentEnrolled = assignments.some((item) =>
      item.schoolId === principal.schoolId &&
      item.classId === classId &&
      item.uid === targetStudentUid &&
      item.role === 'student' &&
      item.status === 'active'
    );
    if (!studentEnrolled) throw new TenantAuthorizationError(404, 'Student record not found.');
    return;
  }
  if (principal.role === 'school_admin') return;
  throw new TenantAuthorizationError(403, 'Insufficient school role.');
}

/** Default policy: only the teacher assigned to the class can change a grade. */
export function requireGradeEditAccess(
  principal: SchoolPrincipal,
  classId: string,
  assignments: readonly ClassAssignmentRecord[]
): void {
  if (principal.role !== 'teacher') {
    throw new TenantAuthorizationError(403, 'Only the assigned teacher can edit grades.');
  }
  requireClassAccess(principal, classId, assignments);
}

/** Confirms that the class exists and is active before any role-specific access check. */
export async function requireExistingSchoolClass(
  principal: SchoolPrincipal,
  classId: string,
  repository: TenantRepository
): Promise<SchoolClassRecord> {
  const normalizedClassId = String(classId || '').trim();
  if (!normalizedClassId) throw new TenantAuthorizationError(404, 'Class not found.');
  const schoolClass = await repository.getSchoolClass(principal.schoolId, normalizedClassId);
  if (
    !schoolClass ||
    schoolClass.schoolId !== principal.schoolId ||
    schoolClass.classId !== normalizedClassId ||
    schoolClass.status !== 'active'
  ) {
    throw new TenantAuthorizationError(404, 'Class not found.');
  }
  return schoolClass;
}
