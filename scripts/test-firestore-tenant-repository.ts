import test from 'node:test';
import assert from 'node:assert/strict';
import type { Firestore } from 'firebase-admin/firestore';
import { createFirestoreTenantRepository } from '../server/firestoreTenantRepository.ts';

type Doc = Record<string, unknown>;
function fakeFirestore(input: {
  schools?: Record<string, Doc>;
  classes?: Record<string, Doc>;
  members?: Record<string, Doc>;
  assignments?: Doc[];
}) {
  const schools = input.schools ?? {};
  const classes = input.classes ?? {};
  const members = input.members ?? {};
  const assignments = input.assignments ?? [];
  const snapshot = (id: string, data: Doc | undefined) => ({
    id, exists: !!data, data: () => data,
  });
  const query = {
    filters: [] as Array<[string, unknown]>,
    where(field: string, _op: string, value: unknown) {
      this.filters.push([field, value]);
      return this;
    },
    async get() {
      const docs = assignments
        .filter((row) => this.filters.every(([field, value]) => row[field] === value))
        .map((row, index) => ({ id: `assignment-${index}`, data: () => row }));
      return { docs };
    },
  };
  const db = {
    collection(name: string) {
      assert.equal(name, 'schools');
      return {
        doc(id: string) {
          return {
            async get() { return snapshot(id, schools[id]); },
            collection(child: string) {
              assert.ok(child === 'classes' || child === 'members' || child === 'classAssignments');
              return {
                doc(uid: string) {
                  return { async get() { return snapshot(uid, child === 'classes' ? classes[uid] : members[uid]); } };
                },
                where(field: string, op: string, value: unknown) {
                  assert.equal(child, 'classAssignments');
                  return query.where(field, op, value);
                },
              };
            },
          };
        },
      };
    },
  };
  return db as unknown as Firestore;
}

test('reads only a valid active school record', async () => {
  const repo = createFirestoreTenantRepository(fakeFirestore({
    schools: { alpha: { name: '  MAN Contoh ', status: 'active' } },
  }));
  assert.deepEqual(await repo.getSchool('alpha'), {
    schoolId: 'alpha', name: 'MAN Contoh', status: 'active',
  });
  assert.equal(await repo.getSchool('missing'), null);
});

test('reads only valid active school classes and rejects mismatched or archived records', async () => {
  const repo = createFirestoreTenantRepository(fakeFirestore({
    classes: {
      'X-A': { schoolId: 'alpha', classId: 'X-A', name: ' X IPA 1 ', status: 'active' },
      'FOREIGN': { schoolId: 'beta', classId: 'FOREIGN', name: 'Foreign', status: 'active' },
      'ARCHIVED': { schoolId: 'alpha', classId: 'ARCHIVED', name: 'Old class', status: 'archived' },
    },
  }));
  assert.deepEqual(await repo.getSchoolClass('alpha', 'X-A'), {
    schoolId: 'alpha', classId: 'X-A', name: 'X IPA 1', status: 'active',
  });
  assert.equal(await repo.getSchoolClass('alpha', 'FOREIGN'), null);
  assert.equal(await repo.getSchoolClass('alpha', 'ARCHIVED')?.then((x) => x?.status), 'archived');
});

test('fails closed for malformed school and membership documents', async () => {
  const repo = createFirestoreTenantRepository(fakeFirestore({
    schools: { bad: { name: ' ', status: 'active' } },
    members: {
      user1: { schoolId: 'other', uid: 'user1', role: 'teacher', status: 'active' },
      user2: { schoolId: 'alpha', uid: 'user2', role: 'owner', status: 'active' },
    },
  }));
  assert.equal(await repo.getSchool('bad'), null);
  assert.equal(await repo.getMembership('alpha', 'user1'), null);
  assert.equal(await repo.getMembership('alpha', 'user2'), null);
});

test('returns a membership only when school, UID, role and status match', async () => {
  const repo = createFirestoreTenantRepository(fakeFirestore({
    members: {
      user1: { schoolId: 'alpha', uid: 'user1', role: 'teacher', status: 'active', joinedAt: '2026-01-01' },
      user2: { schoolId: 'alpha', uid: 'user2', role: 'student', status: 'suspended' },
    },
  }));
  assert.deepEqual(await repo.getMembership('alpha', 'user1'), {
    schoolId: 'alpha', uid: 'user1', role: 'teacher', status: 'active', joinedAt: '2026-01-01',
  });
  assert.equal((await repo.getMembership('alpha', 'user2'))?.status, 'suspended');
});

test('filters active class assignments by UID and rejects malformed or cross-school rows', async () => {
  const repo = createFirestoreTenantRepository(fakeFirestore({
    assignments: [
      { schoolId: 'alpha', uid: 'user1', role: 'teacher', status: 'active', classId: 'X-A' },
      { schoolId: 'beta', uid: 'user1', role: 'teacher', status: 'active', classId: 'FOREIGN' },
      { schoolId: 'alpha', uid: 'user2', role: 'teacher', status: 'active', classId: 'OTHER-USER' },
      { schoolId: 'alpha', uid: 'user1', role: 'teacher', status: 'ended', classId: 'OLD' },
      { schoolId: 'alpha', uid: 'user1', role: 'platform_super_admin', status: 'active', classId: 'BAD-ROLE' },
      { schoolId: 'alpha', uid: 'user1', role: 'teacher', status: 'active', classId: '   ' },
    ],
  }));
  assert.deepEqual(await repo.listActiveClassAssignments('alpha', 'user1'), [{
    schoolId: 'alpha', uid: 'user1', classId: 'X-A', role: 'teacher', status: 'active',
  }]);
});
