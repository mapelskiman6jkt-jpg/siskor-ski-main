import type { NextFunction, Request, Response } from 'express';
import { getAdminFirestore } from './firebaseAdmin.ts';

export type TenantRole = 'school_admin' | 'teacher' | 'student';

export interface TenantContext {
  uid: string;
  schoolId: string;
  schoolName: string;
  role: TenantRole;
  membershipStatus: 'active';
}

declare global {
  namespace Express {
    interface Request {
      tenantContext?: TenantContext;
    }
  }
}

const VALID_ROLES = new Set<TenantRole>(['school_admin', 'teacher', 'student']);
const SAFE_SCHOOL_ID = /^[A-Za-z0-9_-]{1,150}$/;

/**
 * Resolves school and role exclusively from server-owned Firestore membership.
 * Never accepts schoolId or role from request parameters/body/headers.
 */
export async function resolveTenantContext(uid: string): Promise<TenantContext | null> {
  if (!uid) return null;
  const db = getAdminFirestore();
  const membershipSnap = await db.collection('schoolMemberships').doc(uid).get();
  if (!membershipSnap.exists) return null;

  const membership = membershipSnap.data() || {};
  const schoolId = typeof membership.schoolId === 'string' ? membership.schoolId.trim() : '';
  const role = membership.role as TenantRole;
  if (
    membership.status !== 'active' ||
    !SAFE_SCHOOL_ID.test(schoolId) ||
    !VALID_ROLES.has(role)
  ) return null;

  const schoolSnap = await db.collection('schools').doc(schoolId).get();
  if (!schoolSnap.exists || schoolSnap.get('status') !== 'active') return null;

  return {
    uid,
    schoolId,
    schoolName: String(schoolSnap.get('name') || ''),
    role,
    membershipStatus: 'active',
  };
}

function deny(res: Response, status: number, error: string): void {
  res.status(status).json({ ok: false, error });
}

/**
 * Middleware for routes that are explicitly migrated to school tenancy.
 * Keep legacy UID-workspace routes on their existing behavior until their
 * storage compatibility/migration plan is implemented and tested.
 */
export function requireTenantContext(
  req: Request,
  res: Response,
  next: NextFunction,
): void {
  const uid = req.actorUid;
  if (!uid) {
    deny(res, 401, 'Sesi tidak terautentikasi.');
    return;
  }

  void resolveTenantContext(uid).then((context) => {
    if (!context) {
      deny(res, 403, 'Keanggotaan sekolah aktif tidak ditemukan atau sekolah tidak aktif.');
      return;
    }
    req.tenantContext = context;
    next();
  }).catch((error: unknown) => {
    console.error('Failed to resolve school tenant context:', error);
    deny(res, 503, 'Konteks sekolah sementara tidak dapat diverifikasi. Silakan coba lagi.');
  });
}

export function requireTenantRole(...allowedRoles: TenantRole[]) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const context = req.tenantContext;
    if (!context) {
      deny(res, 403, 'Konteks sekolah belum diverifikasi.');
      return;
    }
    if (!allowedRoles.includes(context.role)) {
      deny(res, 403, 'Peran akun tidak memiliki izin untuk tindakan ini.');
      return;
    }
    next();
  };
}
