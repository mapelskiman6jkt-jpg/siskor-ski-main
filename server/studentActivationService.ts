import crypto from 'node:crypto';
import { Timestamp } from 'firebase-admin/firestore';
import { getAdminFirestore } from './firebaseAdmin.ts';

export class StudentActivationError extends Error {
  constructor(message: string, public statusCode: number) { super(message); this.name = 'StudentActivationError'; }
}
const digest = (value: string) => crypto.createHash('sha256').update(value).digest('hex');
const token = () => crypto.randomBytes(24).toString('base64url');
const safeId = (v: unknown): v is string => typeof v === 'string' && /^[a-f0-9]{40}$/i.test(v);
export const isStudentActivationCodeFormat = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9_-]{32}$/.test(value);
export const isActivationExpiryValid = (value: unknown, nowMs: number): boolean => {
  if (!value || typeof (value as { toMillis?: unknown }).toMillis !== 'function') return false;
  return (value as { toMillis(): number }).toMillis() > nowMs;
};

export async function issueStudentActivationCode(input: {
  schoolId: string; actorUid: string; studentId: string; confirmRosterIdentity: boolean;
}) {
  if (!safeId(input.studentId)) throw new StudentActivationError('ID siswa tidak valid.', 400);
  if (input.confirmRosterIdentity !== true) throw new StudentActivationError('School Admin harus mengonfirmasi pencocokan identitas siswa secara manual.', 400);
  const db = getAdminFirestore();
  const schoolRef = db.collection('schools').doc(input.schoolId);
  const studentRef = schoolRef.collection('students').doc(input.studentId);
  const rawCode = token();
  const codeHash = digest(rawCode);
  const codeRef = db.collection('studentActivationCodes').doc(codeHash);
  const now = Timestamp.now();
  const expiresAt = Timestamp.fromMillis(now.toMillis() + 24 * 60 * 60 * 1000);
  await db.runTransaction(async tx => {
    const [school, student] = await Promise.all([tx.get(schoolRef), tx.get(studentRef)]);
    if (!school.exists || school.get('status') !== 'active') throw new StudentActivationError('Sekolah tidak aktif.', 403);
    if (!student.exists || student.get('status') !== 'active') throw new StudentActivationError('Data siswa aktif tidak ditemukan pada roster sekolah ini.', 404);
    if (student.get('activationStatus') === 'activated' || student.get('uid')) throw new StudentActivationError('Data siswa sudah terikat ke akun. Perlu proses pemulihan resmi.', 409);
    const previousCodeHash = String(student.get('activationCodeHash') || '');
    const previousCodeRef = /^[a-f0-9]{64}$/i.test(previousCodeHash)
      ? db.collection('studentActivationCodes').doc(previousCodeHash)
      : null;
    const previousCode = previousCodeRef ? await tx.get(previousCodeRef) : null;
    if (previousCode?.exists && previousCode.get('status') === 'active') {
      tx.update(previousCodeRef!, { status: 'revoked', revokedAt: now, revokedBy: input.actorUid, revokeReason: 'superseded_by_new_code' });
    }
    tx.create(codeRef, { schoolId: input.schoolId, studentId: input.studentId, status: 'active', createdByUid: input.actorUid, createdAt: now, expiresAt });
    tx.update(studentRef, { activationStatus: 'code_issued', identityStatus: 'manually_reconciled_by_school_admin', activationCodeHash: codeHash, activationCodeExpiresAt: expiresAt, activationCodeIssuedAt: now, activationCodeIssuedBy: input.actorUid });
    tx.create(schoolRef.collection('auditLogs').doc(), { eventType: 'student_activation_code_issued', actorUid: input.actorUid, studentId: input.studentId, codeHash, expiresAt, createdAt: now, identityConfirmation: 'school_admin_manual' });
  });
  return { studentId: input.studentId, code: rawCode, expiresAt: expiresAt.toDate().toISOString(), oneTimeDisplay: true };
}

export async function redeemStudentActivationCode(input: { uid: string; code: string }) {
  const normalized = input.code.trim();
  if (!isStudentActivationCodeFormat(normalized)) throw new StudentActivationError('Kode aktivasi tidak valid.', 400);
  const db = getAdminFirestore();
  const codeHash = digest(normalized);
  const codeRef = db.collection('studentActivationCodes').doc(codeHash);
  const now = Timestamp.now();
  return db.runTransaction(async tx => {
    const code = await tx.get(codeRef);
    if (!code.exists || code.get('status') !== 'active') throw new StudentActivationError('Kode tidak valid, sudah digunakan, atau telah dicabut.', 410);
    const schoolId = String(code.get('schoolId') || '');
    const studentId = String(code.get('studentId') || '');
    if (!schoolId || !safeId(studentId)) throw new StudentActivationError('Data aktivasi tidak valid.', 400);
    const schoolRef = db.collection('schools').doc(schoolId);
    const studentRef = schoolRef.collection('students').doc(studentId);
    const membershipRef = db.collection('schoolMemberships').doc(input.uid);
    const [school, student, membership] = await Promise.all([tx.get(schoolRef), tx.get(studentRef), tx.get(membershipRef)]);
    if (!school.exists || school.get('status') !== 'active') throw new StudentActivationError('Sekolah tidak aktif.', 403);
    if (!student.exists || student.get('status') !== 'active' || student.get('activationStatus') !== 'code_issued' || student.get('activationCodeHash') !== codeHash) throw new StudentActivationError('Kode tidak lagi terikat pada data siswa aktif.', 409);
    if (!isActivationExpiryValid(code.get('expiresAt'), now.toMillis()) || !isActivationExpiryValid(student.get('activationCodeExpiresAt'), now.toMillis())) throw new StudentActivationError('Kode aktivasi kedaluwarsa. Minta kode baru kepada sekolah.', 410);
    if (membership.exists) throw new StudentActivationError('Akun ini sudah memiliki catatan keanggotaan. Hubungi administrator untuk pemeriksaan resmi.', 409);
    if (student.get('uid')) throw new StudentActivationError('Data siswa sudah terikat pada akun lain.', 409);
    tx.update(codeRef, { status: 'redeemed', redeemedByUid: input.uid, redeemedAt: now });
    tx.update(studentRef, { uid: input.uid, activationStatus: 'activated', identityStatus: 'activated', activatedAt: now, activationCodeHash: '', activationCodeExpiresAt: null });
    tx.create(membershipRef, { uid: input.uid, schoolId, role: 'student', status: 'active', studentId, joinedAt: now, activationCodeHash: codeHash });
    tx.create(schoolRef.collection('auditLogs').doc(), { eventType: 'student_activation_code_redeemed', actorUid: input.uid, studentId, createdAt: now });
    return { schoolId, schoolName: String(school.get('name') || ''), studentId, role: 'student' as const };
  });
}
