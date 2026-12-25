import type { Firestore } from 'firebase-admin/firestore';
import { getAdminFirestore } from './firebaseAdmin.ts';
import type {
  ClassAssignmentRecord,
  MembershipStatus,
  SchoolClassRecord,
  SchoolMembershipRecord,
  SchoolRecord,
  SchoolRole,
  TenantRepository,
} from '../shared/tenantTypes.ts';

const SCHOOL_ROLES = new Set<SchoolRole>(['school_admin', 'teacher', 'student']);
const MEMBERSHIP_STATUSES = new Set<MembershipStatus>([
  'invited',
  'active',
  'suspended',
  'removed',
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Firestore-backed, read-only tenant repository.
 *
 * Additive path contract:
 *   schools/{schoolId}
 *   schools/{schoolId}/classes/{classId}
 *   schools/{schoolId}/members/{uid}
 *   schools/{schoolId}/classAssignments/{assignmentId}
 *
 * This adapter performs reads only. It does not provision schools, memberships,
 * class assignments, or migrate any existing /workspaces/{uid} data.
 */
export function createFirestoreTenantRepository(
  db: Firestore = getAdminFirestore()
): TenantRepository {
  return {
    async getSchool(schoolId: string): Promise<SchoolRecord | null> {
      const snapshot = await db.collection('schools').doc(schoolId).get();
      if (!snapshot.exists) return null;
      const data: unknown = snapshot.data();
      if (!isRecord(data)) return null;
      const status = data.status;
      const name = data.name;
      if (
        typeof name !== 'string' ||
        !name.trim() ||
        !['active', 'suspended', 'closed'].includes(String(status))
      ) return null;
      return { schoolId: snapshot.id, name: name.trim(), status: status as SchoolRecord['status'] };
    },

    async getSchoolClass(schoolId: string, classId: string): Promise<SchoolClassRecord | null> {
      const snapshot = await db
        .collection('schools')
        .doc(schoolId)
        .collection('classes')
        .doc(classId)
        .get();
      if (!snapshot.exists) return null;
      const data: unknown = snapshot.data();
      if (!isRecord(data)) return null;
      if (
        data.schoolId !== schoolId ||
        data.classId !== classId ||
        typeof data.name !== 'string' ||
        !data.name.trim() ||
        !['active', 'archived'].includes(String(data.status))
      ) return null;
      return {
        schoolId,
        classId,
        name: data.name.trim(),
        status: data.status as SchoolClassRecord['status'],
      };
    },

    async getMembership(
      schoolId: string,
      uid: string
    ): Promise<SchoolMembershipRecord | null> {
      const snapshot = await db
        .collection('schools')
        .doc(schoolId)
        .collection('members')
        .doc(uid)
        .get();
      if (!snapshot.exists) return null;
      const data: unknown = snapshot.data();
      if (!isRecord(data)) return null;
      if (
        data.schoolId !== schoolId ||
        data.uid !== uid ||
        !SCHOOL_ROLES.has(data.role as SchoolRole) ||
        !MEMBERSHIP_STATUSES.has(data.status as MembershipStatus)
      ) return null;
      return {
        schoolId,
        uid,
        role: data.role as SchoolRole,
        status: data.status as MembershipStatus,
        ...(typeof data.joinedAt === 'string' ? { joinedAt: data.joinedAt } : {}),
        ...(typeof data.invitedBy === 'string' ? { invitedBy: data.invitedBy } : {}),
      };
    },

    async listActiveClassAssignments(
      schoolId: string,
      uid: string
    ): Promise<ClassAssignmentRecord[]> {
      const snapshot = await db
        .collection('schools')
        .doc(schoolId)
        .collection('classAssignments')
        .where('uid', '==', uid)
        .where('status', '==', 'active')
        .get();

      return snapshot.docs.flatMap((document) => {
        const data: unknown = document.data();
        if (!isRecord(data)) return [];
        if (
          data.schoolId !== schoolId ||
          data.uid !== uid ||
          data.status !== 'active' ||
          !['teacher', 'student'].includes(String(data.role)) ||
          typeof data.classId !== 'string' ||
          !data.classId.trim()
        ) return [];
        return [{
          schoolId,
          uid,
          classId: data.classId.trim(),
          role: data.role as ClassAssignmentRecord['role'],
          status: 'active' as const,
          ...(typeof data.effectiveFrom === 'string' ? { effectiveFrom: data.effectiveFrom } : {}),
          ...(typeof data.effectiveUntil === 'string' || data.effectiveUntil === null
            ? { effectiveUntil: data.effectiveUntil as string | null }
            : {}),
        }];
      });
    },
  };
}
