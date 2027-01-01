import assert from 'node:assert/strict';
import { setAuthTokenVerifierForTests } from '../server/authMiddleware.ts';

process.env.NODE_ENV = 'test';
process.env.NETLIFY = 'true';

const A1 = 'student_detail_teacher_a1';
const A2 = 'student_detail_teacher_a2';
const ADMIN_A = 'student_detail_admin_a';
const B1 = 'student_detail_teacher_b1';
const ADMIN_B = 'student_detail_admin_b';
const SCHOOL_A = 'student_detail_school_a';
const SCHOOL_B = 'student_detail_school_b';
const CLASS_A = 'student_detail_class_a';
const CLASS_LEGACY = 'student_detail_class_legacy';
const CLASS_UNASSIGNED = 'student_detail_class_unassigned';

const tokenMap: Record<string, { uid: string; aud: string; email: string }> = {
  a1: { uid: A1, aud: 'siskor-ski', email: 'a1@example.test' },
  a2: { uid: A2, aud: 'siskor-ski', email: 'a2@example.test' },
  adminA: { uid: ADMIN_A, aud: 'siskor-ski', email: 'admin-a@example.test' },
  b1: { uid: B1, aud: 'siskor-ski', email: 'b1@example.test' },
  adminB: { uid: ADMIN_B, aud: 'siskor-ski', email: 'admin-b@example.test' },
};
setAuthTokenVerifierForTests(async token => tokenMap[token] || Promise.reject(new Error('invalid test token')));

const [{ app }, { getAdminFirestore }] = await Promise.all([
  import('../server.ts'),
  import('../server/firebaseAdmin.ts'),
]);
const db = getAdminFirestore();
const server = app.listen(0, '127.0.0.1');
await new Promise<void>(resolve => server.once('listening', resolve));
const address = server.address();
if (!address || typeof address === 'string') throw new Error('Student detail E2E server did not bind.');
const baseUrl = 'http://127.0.0.1:' + address.port;

async function request(classId: string, studentKey: string, token: string) {
  const response = await fetch(
    baseUrl + '/api/workspace/assessments/' + encodeURIComponent(classId) + '/students/' + encodeURIComponent(studentKey),
    { headers: { Authorization: 'Bearer ' + token } },
  );
  const raw = await response.text();
  let body: any = null;
  try { body = raw ? JSON.parse(raw) : null; } catch { body = raw; }
  return { status: response.status, body };
}

async function seedAssessment(uid: string, classId: string, className: string) {
  const classRef = db.doc('workspaces/' + uid + '/assessments/' + classId);
  await classRef.set({ className, version: 7, updatedAtWIB: '2026-12-01T08:00:00+07:00', sourceDocs: [] });
  await classRef.collection('students').doc('001_student_one').set({
    no: 1, name: 'Student One', inf1Score: 91, asasScore: 88,
  });
}

async function main() {
  if (!process.env.FIRESTORE_EMULATOR_HOST) throw new Error('Student detail tenant E2E requires Firestore Emulator.');
  const schools = [SCHOOL_A, SCHOOL_B].map(id => db.doc('schools/' + id));
  const members = [
    [A1, SCHOOL_A, 'teacher'], [A2, SCHOOL_A, 'teacher'], [ADMIN_A, SCHOOL_A, 'school_admin'],
    [B1, SCHOOL_B, 'teacher'], [ADMIN_B, SCHOOL_B, 'school_admin'],
  ] as const;
  const memberRefs = members.map(([uid]) => db.doc('schoolMemberships/' + uid));
  const classes = db.collection('schools').doc(SCHOOL_A).collection('classes');
  const assignments = db.collection('schools').doc(SCHOOL_A).collection('classAssignments');
  const assignmentId = CLASS_A + '_' + A1;
  const createdAssignmentIds = [assignmentId];
  try {
    await Promise.all([
      schools[0].set({ name: 'Student Detail School A', status: 'active' }),
      schools[1].set({ name: 'Student Detail School B', status: 'active' }),
      ...members.map(([uid, schoolId, role]) => db.doc('schoolMemberships/' + uid).set({ uid, schoolId, role, status: 'active' })),
      classes.doc(CLASS_A).set({ schoolId: SCHOOL_A, classId: CLASS_A, className: 'X-A', status: 'active' }),
      classes.doc(CLASS_LEGACY).set({ schoolId: SCHOOL_A, classId: CLASS_LEGACY, className: 'X-Legacy', status: 'active' }),
      classes.doc(CLASS_UNASSIGNED).set({ schoolId: SCHOOL_A, classId: CLASS_UNASSIGNED, className: 'X-Unassigned', status: 'active' }),
      assignments.doc(assignmentId).set({
        schoolId: SCHOOL_A, classId: CLASS_A, teacherUid: A1, role: 'teacher',
        status: 'active', assignedByUid: ADMIN_A, assignedAt: '2026-12-01T08:00:00+07:00',
        updatedAt: '2026-12-01T08:00:00+07:00',
      }),
      seedAssessment(A1, CLASS_A, 'X-A'),
      seedAssessment(A1, CLASS_LEGACY, 'X-Legacy'),
    ]);

    // Assigned teacher and same-school School Admin can read the detail.
    assert.equal((await request(CLASS_A, 'Student One', 'a1')).status, 200);
    assert.equal((await request(CLASS_A, 'Student One', 'adminA')).status, 200);

    // Same-school teacher without this class assignment is denied.
    assert.equal((await request(CLASS_A, 'Student One', 'a2')).status, 403);
    assert.equal((await request(CLASS_UNASSIGNED, 'Student One', 'adminA')).status, 403);

    // Cross-school teacher and admin cannot infer or read School A classes.
    assert.equal((await request(CLASS_A, 'Student One', 'b1')).status, 403);
    assert.equal((await request(CLASS_A, 'Student One', 'adminB')).status, 403);

    // Transition fallback is limited to the teacher's own legacy workspace.
    assert.equal((await request(CLASS_LEGACY, 'Student One', 'a1')).status, 200);
    assert.equal((await request(CLASS_LEGACY, 'Student One', 'a2')).status, 403);

    // Inactive assignment must not fall through to legacy fallback.
    await assignments.doc(CLASS_A + '_' + A2).set({
      schoolId: SCHOOL_A, classId: CLASS_A, teacherUid: A2, role: 'teacher', status: 'revoked',
      assignedByUid: ADMIN_A, assignedAt: '2026-12-01T08:00:00+07:00', updatedAt: '2026-12-02T08:00:00+07:00',
    });
    createdAssignmentIds.push(CLASS_A + '_' + A2);
    await seedAssessment(A2, CLASS_A, 'X-A');
    assert.equal((await request(CLASS_A, 'Student One', 'a2')).status, 403);

    // A validly assigned user requesting an absent student gets 404, not an authorization leak.
    assert.equal((await request(CLASS_A, 'No Such Student', 'a1')).status, 404);
    console.log('PASS student detail tenant E2E: assigned teacher, same-school admin, unassigned teacher 403, unassigned class 403, cross-school teacher/admin 403, owner-only legacy fallback, inactive assignment deny, and missing student 404.');
  } finally {
    await Promise.all([
      ...memberRefs.map(ref => ref.delete().catch(() => {})),
      ...schools.map(ref => ref.delete().catch(() => {})),
      ...[CLASS_A, CLASS_LEGACY, CLASS_UNASSIGNED].map(id => classes.doc(id).delete().catch(() => {})),
      ...createdAssignmentIds.map(id => assignments.doc(id).delete().catch(() => {})),
      ...[A1, A2].flatMap(uid => [CLASS_A, CLASS_LEGACY].map(id => {
        const classRef = db.doc('workspaces/' + uid + '/assessments/' + id);
        return Promise.all([
          classRef.collection('students').doc('001_student_one').delete().catch(() => {}),
          classRef.delete().catch(() => {}),
        ]);
      })),
    ]);
    await new Promise<void>(resolve => server.close(() => resolve()));
    setAuthTokenVerifierForTests(null);
  }
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
  server.close();
});
