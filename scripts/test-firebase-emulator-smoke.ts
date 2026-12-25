import assert from 'node:assert/strict';
import express from 'express';
import type { AddressInfo } from 'node:net';
import { getAdminAuth, getAdminFirestore, getFirebaseTargetInfo } from '../server/firebaseAdmin.ts';
import { createFirestoreTenantRepository } from '../server/firestoreTenantRepository.ts';
import { requireAuth } from '../server/authMiddleware.ts';
import { createSchoolContextRouter } from '../server/schoolContextRouter.ts';
import { deleteRubricMaster, loadRubrics, loadSingleRubric, saveRubricWithVersionCheck } from '../server/rubricStore.ts';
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
  assert.deepEqual(getFirebaseTargetInfo(), {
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
    ]);

    const repository = createFirestoreTenantRepository(db);

    // Verify actual per-UID workspace storage isolation using the same Firestore emulator.
    const isolationRubricId = `${suffix}-private-rubric`;
    const rubricPayload = {
      rubricId: isolationRubricId,
      title: 'Rubrik pribadi guru uji',
      description: 'Data uji isolasi workspace.',
      criteria: [{
        id: 'content',
        name: 'Kesesuaian isi',
        description: 'Kriteria uji.',
        weight: 100,
        scaleMin: 0,
        scaleMax: 100,
        levels: [{ score: 100, label: 'Sangat baik', description: 'Memenuhi kriteria.' }],
      }],
      version: 1,
    };
    try {
      await saveRubricWithVersionCheck(teacherUid, rubricPayload);
      const teacherRubrics = await loadRubrics(teacherUid);
      const adminRubrics = await loadRubrics(adminUid);
      assert.ok(teacherRubrics.some((item) => item.rubricId === isolationRubricId));
      assert.ok(!adminRubrics.some((item) => item.rubricId === isolationRubricId));
      await assert.rejects(
        () => loadSingleRubric(adminUid, isolationRubricId),
        (error: unknown) => error instanceof Error && error.name === 'NotFoundError'
      );
      await deleteRubricMaster(teacherUid, isolationRubricId);
    } catch (error) {
      await deleteRubricMaster(teacherUid, isolationRubricId).catch(() => undefined);
      throw error;
    }


    // Exercise the real Express authentication middleware and school context route.
    const api = express();
    api.use(express.json());
    api.use('/api', requireAuth);
    api.use('/api/schools', createSchoolContextRouter(repository));
    const httpServer = api.listen(0, '127.0.0.1');
    await new Promise<void>((resolve, reject) => {
      httpServer.once('listening', resolve);
      httpServer.once('error', reject);
    });
    try {
      const address = httpServer.address() as AddressInfo;
      const baseUrl = `http://127.0.0.1:${address.port}`;
      const teacherContextResponse = await fetch(
        `${baseUrl}/api/schools/${schoolId}/context?uid=${adminUid}`,
        { headers: { authorization: `Bearer ${teacherToken}` } }
      );
      assert.equal(teacherContextResponse.status, 200);
      assert.deepEqual(await teacherContextResponse.json(), {
        schoolId,
        role: 'teacher',
        classIds: [classId],
      });

      const adminContextResponse = await fetch(
        `${baseUrl}/api/schools/${schoolId}/context`,
        { headers: { authorization: `Bearer ${adminToken}` } }
      );
      assert.equal(adminContextResponse.status, 200);
      assert.deepEqual(await adminContextResponse.json(), {
        schoolId,
        role: 'school_admin',
        classIds: [],
      });

      const anonymousResponse = await fetch(`${baseUrl}/api/schools/${schoolId}/context`);
      assert.equal(anonymousResponse.status, 401);

      const foreignContextResponse = await fetch(
        `${baseUrl}/api/schools/${foreignSchoolId}/context`,
        { headers: { authorization: `Bearer ${teacherToken}` } }
      );
      assert.equal(foreignContextResponse.status, 404);
    } finally {
      await new Promise<void>((resolve, reject) => {
        httpServer.close((error) => error ? reject(error) : resolve());
      });
    }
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

    console.log('Firebase emulator smoke test passed: Auth token verification, separate account identities, school boundary, membership status, class lookup, and grade-edit role policy.');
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
