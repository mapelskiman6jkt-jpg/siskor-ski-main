import assert from 'node:assert/strict';
import { getAdminAuth, getAdminFirestore, getFirebaseTargetInfo } from '../server/firebaseAdmin.ts';
import { createFirestoreTenantRepository } from '../server/firestoreTenantRepository.ts';
import {
  requireExistingSchoolClass,
  requireGradeEditAccess,
  resolveSchoolPrincipal,
  TenantAuthorizationError,
} from '../server/tenantAuthorization.ts';

const PROJECT_ID = 'siskor-ski-emulator';
const API_KEY = 'fake-api-key';

async function signInWithCustomToken(customToken: string): Promise<string> {
  const response = await fetch(
    `http://${process.env.FIREBASE_AUTH_EMULATOR_HOST}/identitytoolkit.googleapis.com/v1/accounts:signInWithCustomToken?key=${API_KEY}`,
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ token: customToken, returnSecureToken: true }),
    }
  );
  const body = await response.json() as { idToken?: string; error?: { message?: string } };
  assert.equal(response.ok, true, body.error?.message || 'Auth emulator sign-in failed');
  assert.ok(body.idToken, 'Auth emulator must return an ID token');
  return body.idToken;
}

async function expectStatus(action: () => Promise<unknown>, statusCode: number): Promise<void> {
  await assert.rejects(action, (error: unknown) =>
    error instanceof TenantAuthorizationError && error.statusCode === statusCode
  );
}

async function main(): Promise<void> {
  const target = getFirebaseTargetInfo();
  assert.deepEqual(target, {
    projectId: PROJECT_ID,
    databaseId: '(default)',
    emulator: true,
  });

  const auth = getAdminAuth();
  const db = getAdminFirestore();
  const suffix = `smoke-${Date.now()}`;
  const teacherUid = `${suffix}-teacher`;
  const adminUid = `${suffix}-admin`;
  const studentUid = `${suffix}-student`;
  const schoolId = `${suffix}-school`;
  const foreignSchoolId = `${suffix}-foreign`;
  const classId = 'X-A';

  const createdUsers: string[] = [];
  try {
    for (const uid of [teacherUid, adminUid, studentUid]) {
      await auth.createUser({ uid, email: `${uid}@example.test` });
      createdUsers.push(uid);
    }

    const teacherToken = await signInWithCustomToken(await auth.createCustomToken(teacherUid));
    const adminToken = await signInWithCustomToken(await auth.createCustomToken(adminUid));
    const studentToken = await signInWithCustomToken(await auth.createCustomToken(studentUid));
    assert.equal((await auth.verifyIdToken(teacherToken)).uid, teacherUid);
    assert.equal((await auth.verifyIdToken(adminToken)).uid, adminUid);
    assert.equal((await auth.verifyIdToken(studentToken)).uid, studentUid);

    const school = db.collection('schools').doc(schoolId);
    const foreignSchool = db.collection('schools').doc(foreignSchoolId);
    await Promise.all([
      school.set({ name: 'Sekolah Uji Terisolasi', status: 'active' }),
      foreignSchool.set({ name: 'Sekolah Asing', status: 'active' }),
      school.collection('classes').doc(classId).set({
        schoolId, classId, name: 'X-A', status: 'active',
      }),
      school.collection('members').doc(teacherUid).set({
        schoolId, uid: teacherUid, role: 'teacher', status: 'active',
      }),
      school.collection('members').doc(adminUid).set({
        schoolId, uid: adminUid, role: 'school_admin', status: 'active',
      }),
      school.collection('members').doc(studentUid).set({
        schoolId, uid: studentUid, role: 'student', status: 'active',
      }),
      school.collection('classAssignments').doc('teacher-xa').set({
        schoolId, uid: teacherUid, classId, role: 'teacher', status: 'active',
      }),
      school.collection('classAssignments').doc('student-xa').set({
        schoolId, uid: studentUid, classId, role: 'student', status: 'active',
      }),
      foreignSchool.collection('members').doc(teacherUid).set({
        schoolId: foreignSchoolId, uid: teacherUid, role: 'teacher', status: 'active',
      }),
    ]);

    const repository = createFirestoreTenantRepository(db);
    const teacher = await resolveSchoolPrincipal(teacherUid, schoolId, repository);
    const admin = await resolveSchoolPrincipal(adminUid, schoolId, repository);
    const student = await resolveSchoolPrincipal(studentUid, schoolId, repository);

    assert.deepEqual(teacher.classIds, [classId]);
    assert.equal(admin.role, 'school_admin');
    assert.equal(student.role, 'student');
    assert.equal((await requireExistingSchoolClass(teacher, classId, repository)).name, 'X-A');
    requireGradeEditAccess(teacher, classId, await repository.listActiveClassAssignments(schoolId, teacherUid));
    await expectStatus(
      () => resolveSchoolPrincipal(teacherUid, foreignSchoolId, repository),
      404
    );
    await expectStatus(
      async () => requireGradeEditAccess(
        admin,
        classId,
        await repository.listActiveClassAssignments(schoolId, adminUid)
      ),
      403
    );
    await expectStatus(
      async () => requireGradeEditAccess(
        student,
        classId,
        await repository.listActiveClassAssignments(schoolId, studentUid)
      ),
      403
    );

    await school.collection('members').doc(teacherUid).update({ status: 'suspended' });
    await expectStatus(
      () => resolveSchoolPrincipal(teacherUid, schoolId, repository),
      403
    );

    console.log('Firebase emulator smoke test passed: Auth token verification, two-account identity isolation, school boundary, membership status, class lookup, and grade-edit role policy.');
  } finally {
    await Promise.all([
      schoolRecursiveDelete(db, schoolId),
      schoolRecursiveDelete(db, foreignSchoolId),
      ...createdUsers.map((uid) => auth.deleteUser(uid).catch(() => undefined)),
    ]);
  }
}

async function schoolRecursiveDelete(
  db: ReturnType<typeof getAdminFirestore>,
  schoolId: string
): Promise<void> {
  await db.recursiveDelete(db.collection('schools').doc(schoolId));
}

main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
