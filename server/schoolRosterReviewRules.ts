import type { SchoolRosterPreviewResult } from './schoolRosterImportPreview.ts';

/** Only a fully clean preview can pass the approval gate. */
export function isRosterPreviewApprovable(preview: SchoolRosterPreviewResult | null | undefined): boolean {
  if (!preview || preview.mode !== 'read_only_preview' || preview.ok !== true || preview.errors.length > 0) return false;
  if (preview.summary.invalidClassCount !== 0 || preview.summary.invalidStudentCount !== 0 ||
      preview.summary.duplicateNisCount !== 0 || preview.summary.duplicateStudentNumberCount !== 0) return false;
  return preview.classes.every((cls) =>
    cls.status === 'ready_for_admin_review' &&
    cls.students.every((student) => student.status === 'candidate' && student.issues.length === 0) &&
    cls.issues.length === 0
  );
}
