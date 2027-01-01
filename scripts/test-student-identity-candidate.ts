import assert from 'node:assert/strict';
import {
  analyzeRosterIdentityCandidate,
  normalizeNisForRosterCheck,
} from '../server/studentIdentityCandidate.ts';

const uniqueRoster = [
  { no: 1, name: 'Siswa A', nis: '00123' },
  { no: 2, name: 'Siswa B', nis: '00456' },
];

assert.equal(normalizeNisForRosterCheck(' ００１２３ '), '00123');
assert.equal(normalizeNisForRosterCheck('   '), null);

const unique = analyzeRosterIdentityCandidate(uniqueRoster, 0);
assert.equal(unique.status, 'unique_nis_candidate');
assert.deepEqual(unique.matchingIndexes, [0]);
assert.equal(unique.canIssueActivationCode, false);
assert.equal(unique.requiresSchoolReconciliation, true);

const missing = analyzeRosterIdentityCandidate(
  [{ no: 1, name: 'Tanpa NIS' }],
  0
);
assert.equal(missing.status, 'missing_nis');
assert.equal(missing.canIssueActivationCode, false);

const duplicate = analyzeRosterIdentityCandidate(
  [
    { no: 1, name: 'Siswa A', nis: '00123' },
    { no: 2, name: 'Siswa B', nis: ' 00123 ' },
  ],
  0
);
assert.equal(duplicate.status, 'duplicate_nis');
assert.deepEqual(duplicate.matchingIndexes, [0, 1]);

assert.equal(
  analyzeRosterIdentityCandidate(uniqueRoster, 4).status,
  'invalid_roster'
);
assert.equal(
  analyzeRosterIdentityCandidate([{ no: 1, name: '', nis: '00123' }], 0).status,
  'invalid_roster'
);

console.log('Student identity candidate checks passed.');
