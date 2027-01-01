import assert from 'node:assert/strict';
import {
  legacyWorkspaceCollectionPath,
  legacyWorkspaceDocumentPath,
  schoolResourceCollectionPath,
  schoolResourceDocumentPath,
  userPrivateCollectionPath,
  userPrivateDocumentPath,
} from '../server/tenantStoragePaths.ts';

assert.equal(
  schoolResourceCollectionPath('school_01', 'classes'),
  'schools/school_01/classes',
);
assert.equal(
  schoolResourceDocumentPath('school_01', 'rubrics', 'rubric_a'),
  'schools/school_01/rubrics/rubric_a',
);
assert.equal(
  userPrivateCollectionPath('firebase_uid_1', 'integrations'),
  'users/firebase_uid_1/integrations',
);
assert.equal(
  userPrivateDocumentPath('firebase_uid_1', 'drafts', 'draft_1'),
  'users/firebase_uid_1/drafts/draft_1',
);
assert.equal(
  legacyWorkspaceCollectionPath('firebase_uid_1', 'rosters'),
  'workspaces/firebase_uid_1/rosters',
);
assert.equal(
  legacyWorkspaceDocumentPath('firebase_uid_1', 'rosters', 'class_1'),
  'workspaces/firebase_uid_1/rosters/class_1',
);

for (const invalid of ['', 'school/other', '../school', 'x'.repeat(151)]) {
  assert.throws(() => schoolResourceCollectionPath(invalid, 'classes'));
  assert.throws(() => userPrivateCollectionPath(invalid, 'drafts'));
  assert.throws(() => legacyWorkspaceCollectionPath(invalid, 'rosters'));
}
assert.throws(() => schoolResourceDocumentPath('school_1', 'classes', 'class/other'));
assert.throws(() => userPrivateDocumentPath('uid_1', 'drafts', '../secret'));
assert.throws(() => legacyWorkspaceDocumentPath('uid_1', 'rosters', 'a/b'));

console.log('Tenant storage path tests passed.');
