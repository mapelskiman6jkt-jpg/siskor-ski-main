import type { SchoolRosterPreviewResult } from './schoolRosterImportPreview.ts';

/** Only a structurally valid, fully clean preview can pass the approval gate. */
export function isRosterPreviewApprovable(preview: SchoolRosterPreviewResult | null | undefined): boolean {
  if (!preview || preview.mode !== 'read_only_preview' || preview.ok !== true ||
      !Array.isArray(preview.errors) || preview.errors.length > 0 ||
      !Array.isArray(preview.classes) || !preview.summary || typeof preview.summary !== 'object') return false;

  const counts = preview.summary;
  if (counts.invalidClassCount !== 0 || counts.invalidStudentCount !== 0 ||
      counts.duplicateNisCount !== 0 || counts.duplicateStudentNumberCount !== 0) return false;

  return preview.classes.every((cls) =>
    !!cls && cls.status === 'ready_for_admin_review' &&
    Array.isArray(cls.issues) && cls.issues.length === 0 &&
    Array.isArray(cls.students) &&
    cls.students.every((student) =>
      !!student && student.status === 'candidate' &&
      Array.isArray(student.issues) && student.issues.length === 0
    )
  );
}
