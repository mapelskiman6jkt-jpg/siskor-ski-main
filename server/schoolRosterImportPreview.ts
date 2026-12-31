export interface SchoolRosterPreviewStudent {
  rowIndex: number;
  no: number;
  name: string;
  nis: string | null;
  normalizedNis: string | null;
  status: 'candidate' | 'needs_review' | 'invalid';
  issues: string[];
}

export interface SchoolRosterPreviewClass {
  sourceIndex: number;
  className: string;
  normalizedClassKey: string;
  status: 'ready_for_admin_review' | 'needs_review' | 'invalid';
  students: SchoolRosterPreviewStudent[];
  issues: string[];
}

export interface SchoolRosterPreviewResult {
  ok: boolean;
  mode: 'read_only_preview';
  canWriteFirestore: false;
  canIssueActivationCodes: false;
  requiresSchoolAdminApproval: true;
  classes: SchoolRosterPreviewClass[];
  errors: string[];
  summary: {
    classCount: number;
    studentCount: number;
    invalidClassCount: number;
    invalidStudentCount: number;
    duplicateNisCount: number;
    duplicateStudentNumberCount: number;
  };
}

function cleanText(value: unknown): string {
  return typeof value === 'string' ? value.normalize('NFKC').trim() : '';
}

function normalizeClassKey(value: string): string {
  return value.normalize('NFKC').trim().replace(/\s+/g, ' ').toLocaleLowerCase('id-ID');
}

function normalizeNis(value: unknown): string | null {
  if (typeof value !== 'string' && typeof value !== 'number') return null;
  const normalized = String(value).normalize('NFKC').trim().replace(/\s+/g, '').toUpperCase();
  return normalized || null;
}

/**
 * Read-only structural preview for legacy ClassRoster payloads.
 * This function never writes Firestore and never proves student identity,
 * school ownership, or permission to issue an activation code.
 */
export function previewSchoolRosterImport(input: unknown): SchoolRosterPreviewResult {
  const errors: string[] = [];
  if (!Array.isArray(input)) {
    return {
      ok: false,
      mode: 'read_only_preview',
      canWriteFirestore: false,
      canIssueActivationCodes: false,
      requiresSchoolAdminApproval: true,
      classes: [],
      errors: ['Data roster harus berupa daftar kelas.'],
      summary: {
        classCount: 0,
        studentCount: 0,
        invalidClassCount: 0,
        invalidStudentCount: 0,
        duplicateNisCount: 0,
        duplicateStudentNumberCount: 0,
      },
    };
  }

  const seenClasses = new Map<string, number>();
  let studentCount = 0;
  let invalidClassCount = 0;
  let invalidStudentCount = 0;
  let duplicateNisCount = 0;
  let duplicateStudentNumberCount = 0;

  const classes: SchoolRosterPreviewClass[] = input.map((rawClass, sourceIndex) => {
    const classIssues: string[] = [];
    if (!rawClass || typeof rawClass !== 'object' || Array.isArray(rawClass)) {
      invalidClassCount += 1;
      return {
        sourceIndex,
        className: '',
        normalizedClassKey: '',
        status: 'invalid',
        students: [],
        issues: ['Struktur data kelas tidak valid.'],
      };
    }

    const record = rawClass as Record<string, unknown>;
    const className = cleanText(record.className);
    const normalizedClassKeyValue = normalizeClassKey(className);
    if (!className) classIssues.push('Nama kelas wajib diisi.');
    if (!Array.isArray(record.students)) classIssues.push('Daftar siswa tidak valid.');

    if (normalizedClassKeyValue) {
      const firstIndex = seenClasses.get(normalizedClassKeyValue);
      if (firstIndex !== undefined) {
        classIssues.push(`Nama kelas duplikat dengan entri kelas ke-${firstIndex + 1}.`);
      } else {
        seenClasses.set(normalizedClassKeyValue, sourceIndex);
      }
    }

    const rawStudents = Array.isArray(record.students) ? record.students : [];
    const normalizedRows: SchoolRosterPreviewStudent[] = rawStudents.map((rawStudent, rowIndex) => {
      const issues: string[] = [];
      if (!rawStudent || typeof rawStudent !== 'object' || Array.isArray(rawStudent)) {
        return {
          rowIndex,
          no: 0,
          name: '',
          nis: null,
          normalizedNis: null,
          status: 'invalid' as const,
          issues: ['Struktur baris siswa tidak valid.'],
        };
      }

      const student = rawStudent as Record<string, unknown>;
      const no = student.no;
      const name = cleanText(student.name);
      const nis = typeof student.nis === 'string' ? student.nis : null;
      const normalizedNis = normalizeNis(student.nis);

      if (typeof no !== 'number' || !Number.isSafeInteger(no) || no <= 0) {
        issues.push('Nomor urut siswa harus berupa bilangan bulat positif.');
      }
      if (!name) issues.push('Nama siswa wajib diisi.');
      if (student.nis !== undefined && student.nis !== null && typeof student.nis !== 'string' && typeof student.nis !== 'number') {
        issues.push('Format NIS tidak valid.');
      }

      return {
        rowIndex,
        no: typeof no === 'number' && Number.isSafeInteger(no) && no > 0 ? no : 0,
        name,
        nis,
        normalizedNis,
        status: issues.length ? 'invalid' as const : 'candidate' as const,
        issues,
      };
    });

    const numberIndexes = new Map<number, number[]>();
    const nisIndexes = new Map<string, number[]>();
    for (const row of normalizedRows) {
      if (row.no > 0) numberIndexes.set(row.no, [...(numberIndexes.get(row.no) ?? []), row.rowIndex]);
      if (row.normalizedNis) nisIndexes.set(row.normalizedNis, [...(nisIndexes.get(row.normalizedNis) ?? []), row.rowIndex]);
    }

    for (const indexes of numberIndexes.values()) {
      if (indexes.length > 1) {
        duplicateStudentNumberCount += 1;
        for (const index of indexes) {
          normalizedRows[index].issues.push('Nomor urut siswa duplikat dalam kelas.');
          if (normalizedRows[index].status !== 'invalid') normalizedRows[index].status = 'needs_review';
        }
      }
    }
    for (const indexes of nisIndexes.values()) {
      if (indexes.length > 1) {
        duplicateNisCount += 1;
        for (const index of indexes) {
          normalizedRows[index].issues.push('NIS duplikat dalam kelas; identitas wajib diverifikasi manual.');
          if (normalizedRows[index].status !== 'invalid') normalizedRows[index].status = 'needs_review';
        }
      }
    }

    studentCount += normalizedRows.length;
    invalidStudentCount += normalizedRows.filter((row) => row.status === 'invalid').length;

    const hasStudentReview = normalizedRows.some((row) => row.status !== 'candidate');
    const hasInvalidStudent = normalizedRows.some((row) => row.status === 'invalid');
    const status = classIssues.length || hasInvalidStudent
      ? 'invalid'
      : hasStudentReview
        ? 'needs_review'
        : 'ready_for_admin_review';
    if (status === 'invalid') invalidClassCount += 1;

    return {
      sourceIndex,
      className,
      normalizedClassKey: normalizedClassKeyValue,
      status,
      students: normalizedRows,
      issues: classIssues,
    };
  });

  // NIS duplicates must also be detected across different class sheets,
  // not only within an individual class.
  const crossClassNis = new Map<string, Array<{ classIndex: number; rowIndex: number }>>();
  classes.forEach((cls, classIndex) => {
    cls.students.forEach((student) => {
      if (!student.normalizedNis) return;
      const entries = crossClassNis.get(student.normalizedNis) ?? [];
      entries.push({ classIndex, rowIndex: student.rowIndex });
      crossClassNis.set(student.normalizedNis, entries);
    });
  });
  for (const entries of crossClassNis.values()) {
    const classIndexes = new Set(entries.map((entry) => entry.classIndex));
    if (entries.length > 1 && classIndexes.size > 1) {
      duplicateNisCount += 1;
      for (const entry of entries) {
        const cls = classes[entry.classIndex];
        const student = cls.students[entry.rowIndex];
        if (!student.issues.includes('NIS duplikat lintas kelas; identitas wajib diverifikasi manual.')) {
          student.issues.push('NIS duplikat lintas kelas; identitas wajib diverifikasi manual.');
        }
        if (student.status === 'candidate') student.status = 'needs_review';
        if (cls.status === 'ready_for_admin_review') cls.status = 'needs_review';
      }
    }
  }

  if (input.length === 0) errors.push('Roster tidak berisi kelas.');
  return {
    ok: errors.length === 0 && invalidClassCount === 0 && invalidStudentCount === 0,
    mode: 'read_only_preview',
    canWriteFirestore: false,
    canIssueActivationCodes: false,
    requiresSchoolAdminApproval: true,
    classes,
    errors,
    summary: {
      classCount: classes.length,
      studentCount,
      invalidClassCount,
      invalidStudentCount,
      duplicateNisCount,
      duplicateStudentNumberCount,
    },
  };
}
