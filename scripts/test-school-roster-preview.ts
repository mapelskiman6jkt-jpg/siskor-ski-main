import assert from 'node:assert/strict';
import { previewSchoolRosterImport } from '../server/schoolRosterImportPreview.ts';

const clean = previewSchoolRosterImport([
  {
    className: 'X-A',
    students: [
      { no: 1, name: 'Siswa Satu', nis: '00123' },
      { no: 2, name: 'Siswa Dua', nis: '00456' },
    ],
  },
]);
assert.equal(clean.ok, true);
assert.equal(clean.mode, 'read_only_preview');
assert.equal(clean.canWriteFirestore, false);
assert.equal(clean.canIssueActivationCodes, false);
assert.equal(clean.classes[0].status, 'ready_for_admin_review');
assert.equal(clean.summary.studentCount, 2);

const duplicate = previewSchoolRosterImport([
  {
    className: 'XI-A',
    students: [
      { no: 1, name: 'Siswa Satu', nis: '00123' },
      { no: 1, name: 'Siswa Dua', nis: ' 00123 ' },
    ],
  },
]);
assert.equal(duplicate.summary.duplicateNisCount, 1);
assert.equal(duplicate.summary.duplicateStudentNumberCount, 1);
assert.equal(duplicate.classes[0].status, 'needs_review');
assert.ok(duplicate.classes[0].students.every((row) => row.status === 'needs_review'));

const crossClassDuplicate = previewSchoolRosterImport([
  { className: 'X-A', students: [{ no: 1, name: 'Siswa A', nis: '00888' }] },
  { className: 'X-B', students: [{ no: 1, name: 'Siswa B', nis: '00888' }] },
]);
assert.equal(crossClassDuplicate.summary.duplicateNisCount, 1);
assert.equal(crossClassDuplicate.classes[0].status, 'needs_review');
assert.equal(crossClassDuplicate.classes[1].status, 'needs_review');
assert.ok(crossClassDuplicate.classes.every((cls) => cls.students[0].status === 'needs_review'));

const invalid = previewSchoolRosterImport([
  { className: ' ', students: [{ no: 0, name: '', nis: null }] },
]);
assert.equal(invalid.ok, false);
assert.equal(invalid.classes[0].status, 'invalid');
assert.equal(invalid.summary.invalidStudentCount, 1);

const malformedStudent = previewSchoolRosterImport([
  { className: 'X-B', students: [{ no: 0, name: 'Nama Tidak Valid' }] },
]);
assert.equal(malformedStudent.ok, false);
assert.equal(malformedStudent.classes[0].status, 'invalid');

const repeatedClass = previewSchoolRosterImport([
  { className: 'X A', students: [{ no: 1, name: 'A' }] },
  { className: ' x   a ', students: [{ no: 1, name: 'B' }] },
]);
assert.equal(repeatedClass.classes[1].status, 'invalid');
assert.match(repeatedClass.classes[1].issues[0], /duplikat/);

assert.equal(previewSchoolRosterImport(null).ok, false);
assert.equal(previewSchoolRosterImport([]).errors.length, 1);

console.log('School roster read-only preview checks passed.');
