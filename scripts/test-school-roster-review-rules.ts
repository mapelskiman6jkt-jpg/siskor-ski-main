import { previewSchoolRosterImport } from '../server/schoolRosterImportPreview.ts';
import { isRosterPreviewApprovable } from '../server/schoolRosterReviewRules.ts';

const clean = previewSchoolRosterImport([{
  className: 'X IPA 1',
  students: [{ no: 1, name: 'Siswa Contoh', nis: '00123' }],
}]);
if (!isRosterPreviewApprovable(clean)) throw new Error('Clean roster must be approvable.');

const duplicateNis = previewSchoolRosterImport([{
  className: 'X IPA 1',
  students: [
    { no: 1, name: 'Siswa Satu', nis: '00123' },
    { no: 2, name: 'Siswa Dua', nis: '00123' },
  ],
}]);
if (isRosterPreviewApprovable(duplicateNis)) throw new Error('Duplicate NIS must block approval.');

const duplicateNumber = previewSchoolRosterImport([{
  className: 'X IPA 1',
  students: [
    { no: 1, name: 'Siswa Satu', nis: '00123' },
    { no: 1, name: 'Siswa Dua', nis: '00456' },
  ],
}]);
if (isRosterPreviewApprovable(duplicateNumber)) throw new Error('Duplicate student numbers must block approval.');

const invalid = previewSchoolRosterImport([{
  className: 'X IPA 1',
  students: [{ no: 0, name: '', nis: '' }],
}]);
if (isRosterPreviewApprovable(invalid)) throw new Error('Invalid student rows must block approval.');

if (isRosterPreviewApprovable(undefined)) throw new Error('Missing preview must never be approvable.');
console.log('School roster review rule tests passed.');

const needsCorrection = previewSchoolRosterImport([{
  className: 'X IPA 1',
  students: [
    { no: 1, name: 'Siswa Satu', nis: '00123' },
    { no: 2, name: 'Siswa Dua', nis: '00123' },
  ],
}]);
if (isRosterPreviewApprovable(needsCorrection)) throw new Error('The original duplicate-NIS preview must not be approvable.');
const corrected = previewSchoolRosterImport([{
  className: 'X IPA 1',
  students: [
    { no: 1, name: 'Siswa Satu', nis: '00123' },
    { no: 2, name: 'Siswa Dua', nis: '00456' },
  ],
}]);
if (!isRosterPreviewApprovable(corrected)) throw new Error('A corrected clean roster should pass the approval gate.');
if (corrected.classes[0]?.students[1]?.nis !== '00456') throw new Error('Corrected NIS value must be reflected in the revalidated preview.');
