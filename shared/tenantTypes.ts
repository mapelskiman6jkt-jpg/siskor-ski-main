export type SchoolRole = 'school_admin' | 'teacher' | 'student';
export type PlatformRole = 'platform_super_admin';
export type MembershipStatus = 'invited' | 'active' | 'suspended' | 'removed';

export interface SchoolRecord {
  schoolId: string;
  name: string;
  status: 'active' | 'suspended' | 'closed';
}

export interface SchoolClassRecord {
  schoolId: string;
  classId: string;
  name: string;
  status: 'active' | 'archived';
}

export interface SchoolMembershipRecord {
  schoolId: string;
  uid: string;
  role: SchoolRole;
  status: MembershipStatus;
  joinedAt?: string;
  invitedBy?: string;
}

export interface ClassAssignmentRecord {
  schoolId: string;
  classId: string;
  uid: string;
  role: 'teacher' | 'student';
  status: 'active' | 'ended' | 'suspended';
  effectiveFrom?: string;
  effectiveUntil?: string | null;
}

export interface SchoolPrincipal {
  uid: string;
  schoolId: string;
  role: SchoolRole;
  classIds: readonly string[];
}

export interface SchoolAuditEvent {
  eventId: string;
  schoolId: string;
  actorUid: string;
  action: string;
  targetType: string;
  targetId: string;
  outcome: 'allowed' | 'denied';
  occurredAt: string;
  reason?: string;
}

export interface TenantRepository {
  getSchool(schoolId: string): Promise<SchoolRecord | null>;
  getSchoolClass(schoolId: string, classId: string): Promise<SchoolClassRecord | null>;
  getMembership(schoolId: string, uid: string): Promise<SchoolMembershipRecord | null>;
  listActiveClassAssignments(schoolId: string, uid: string): Promise<ClassAssignmentRecord[]>;
}
