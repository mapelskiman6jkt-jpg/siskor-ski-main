import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { Timestamp } from 'firebase-admin/firestore';
import { getAdminFirestore } from '../server/firebaseAdmin.ts';
import {
  issueStudentActivationCode,
  redeemStudentActivationCode,
  StudentActivationError,
} from '../server/studentActivationService.ts';

if (!process.env.FIRESTORE_EMULATOR_HOST) {
  throw new Error('Test ini hanya boleh dijalankan dengan FIRESTORE_EMULATOR_HOST.');
}
const db = getAdminFirestore();
const suffix = crypto.randomBytes(8).toString('hex');
const schoolId = `activation-test-${suffix}`;
const schoolRef = db.collection('schools').doc(schoolId);
const studentId = (n: number) => crypto.createHash('sha1').update(`${suffix}-student-${n}`).digest('hex');
const studentRef = (id: string) => schoolRef.collection('students').doc(id);
const uid = (n: number) => `activation-test-uid-${suffix}-${n}`;
const hash = (code: string) => crypto.createHash('sha256').update(code).digest('hex');
const assertRejected = async (promise: Promise<unknown>, status: number) => {
  await assert.rejects(promise, (error: unknown) =>
    error instanceof StudentActivationError && error.statusCode === status
  );
};

await schoolRef.set({ name: 'Activation Emulator Test', status: 'active' });
try {
  // Re-issuing a code revokes the superseded credential; only the newest works.
  const s1 = studentId(1);
  await studentRef(s1).set({ displayName: 'Student One', status: 'active', activationStatus: 'not_activated' });
  const first = await issueStudentActivationCode({ schoolId, actorUid: 'test-admin', studentId: s1, confirmRosterIdentity: true });
  const second = await issueStudentActivationCode({ schoolId, actorUid: 'test-admin', studentId: s1, confirmRosterIdentity: true });
  assert.equal((await db.collection('studentActivationCodes').doc(hash(first.code)).get()).get('status'), 'revoked');
  await assertRejected(redeemStudentActivationCode({ uid: uid(1), code: first.code }), 410);
  const redeemed = await redeemStudentActivationCode({ uid: uid(1), code: second.code });
  assert.equal(redeemed.schoolId, schoolId);
  assert.equal((await db.collection('studentActivationCodes').doc(hash(second.code)).get()).get('status'), 'redeemed');
  await assertRejected(redeemStudentActivationCode({ uid: uid(1), code: second.code }), 410);

  // A student deactivated after issuance must not redeem.
  const s2 = studentId(2);
  await studentRef(s2).set({ displayName: 'Student Two', status: 'active', activationStatus: 'not_activated' });
  const inactiveCode = await issueStudentActivationCode({ schoolId, actorUid: 'test-admin', studentId: s2, confirmRosterIdentity: true });
  await studentRef(s2).update({ status: 'inactive' });
  await assertRejected(redeemStudentActivationCode({ uid: uid(2), code: inactiveCode.code }), 409);

  // Expired code must not redeem.
  const s3 = studentId(3);
  await studentRef(s3).set({ displayName: 'Student Three', status: 'active', activationStatus: 'not_activated' });
  const expired = await issueStudentActivationCode({ schoolId, actorUid: 'test-admin', studentId: s3, confirmRosterIdentity: true });
  const past = Timestamp.fromMillis(Date.now() - 60_000);
  await db.collection('studentActivationCodes').doc(hash(expired.code)).update({ expiresAt: past });
  await studentRef(s3).update({ activationCodeExpiresAt: past });
  await assertRejected(redeemStudentActivationCode({ uid: uid(3), code: expired.code }), 410);

  // Two simultaneous attempts must create exactly one membership.
  const s4 = studentId(4);
  await studentRef(s4).set({ displayName: 'Student Four', status: 'active', activationStatus: 'not_activated' });
  const concurrent = await issueStudentActivationCode({ schoolId, actorUid: 'test-admin', studentId: s4, confirmRosterIdentity: true });
  const outcomes = await Promise.allSettled([
    redeemStudentActivationCode({ uid: uid(4), code: concurrent.code }),
    redeemStudentActivationCode({ uid: uid(5), code: concurrent.code }),
  ]);
  assert.equal(outcomes.filter(x => x.status === 'fulfilled').length, 1);
  assert.equal(outcomes.filter(x => x.status === 'rejected').length, 1);
  const memberships = await db.collection('schoolMemberships').where('schoolId', '==', schoolId).get();
  assert.equal(memberships.size, 2, 'Only the two distinct successful activations in this test should create memberships.');

  // An account already attached to a membership cannot claim another student.
  const s5 = studentId(5);
  await studentRef(s5).set({ displayName: 'Student Five', status: 'active', activationStatus: 'not_activated' });
  const alreadyMemberCode = await issueStudentActivationCode({ schoolId, actorUid: 'test-admin', studentId: s5, confirmRosterIdentity: true });
  await assertRejected(redeemStudentActivationCode({ uid: uid(1), code: alreadyMemberCode.code }), 409);

  console.log('PASS: superseded-code revocation, replay rejection, deactivated student, expiry, concurrent redemption, and existing membership guards.');
} finally {
  const students = await schoolRef.collection('students').get();
  const logs = await schoolRef.collection('auditLogs').get();
  const codes = await db.collection('studentActivationCodes').where('schoolId', '==', schoolId).get();
  const memberships = await db.collection('schoolMemberships').where('schoolId', '==', schoolId).get();
  const batch = db.batch();
  for (const snap of [...students.docs, ...logs.docs, ...codes.docs, ...memberships.docs]) batch.delete(snap.ref);
  batch.delete(schoolRef);
  await batch.commit();
}
