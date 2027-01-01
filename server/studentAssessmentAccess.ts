import type { TenantContext } from './tenantContext.ts';
import { getAdminFirestore } from './firebaseAdmin.ts';
import { loadSingleClassAssessment, loadSingleStudentDetail } from './workspaceStore.ts';

export class StudentAssessmentAccessError extends Error {
  constructor(message: string, public readonly statusCode: number) {
    super(message);
    this.name = 'StudentAssessmentAccessError';
  }
}

function assignmentDocumentId(classId: string, teacherUid: string): string {
  return classId + '_' + teacherUid;
}

async function resolveCanonicalClass(context: TenantContext, classNameOrId: string) {
  const db = getAdminFirestore();
  const classes = db.collection('schools').doc(context.schoolId).collection('classes');
  const direct = await classes.doc(classNameOrId).get();
  if (direct.exists) return direct;
  const matches = await classes.where('className', '==', classNameOrId).limit(2).get();
  if (matches.size > 1) {
    throw new StudentAssessmentAccessError('Nama kelas tidak unik dalam sekolah ini.', 409);
  }
  return matches.empty ? null : matches.docs[0];
}

/**
 * Reads a legacy UID-workspace assessment only after resolving the canonical
 * school class and its active teacher assignment. No request-supplied schoolId
 * or workspace owner is trusted.
 */
export async function loadTenantStudentDetail(
  context: TenantContext,
  classNameOrId: string,
  studentKey: string,
) {
  if (
    typeof classNameOrId !== 'string' ||
    !classNameOrId.trim() ||
    classNameOrId.length > 180 ||
    classNameOrId.includes('/') ||
    typeof studentKey !== 'string' ||
    !studentKey.trim() ||
    studentKey.length > 180
  ) {
    throw new StudentAssessmentAccessError('Parameter kelas atau identitas siswa tidak valid.', 400);
  }

  const db = getAdminFirestore();
  const classSnap = await resolveCanonicalClass(context, classNameOrId);
  if (!classSnap) {
    throw new StudentAssessmentAccessError('Kelas tidak terdaftar pada sekolah aktif akun ini.', 403);
  }

  const classId = classSnap.id;
  const canonicalClassName = String(classSnap.get('className') || classId);
  const assignments = db.collection('schools').doc(context.schoolId).collection('classAssignments');

  if (context.role === 'teacher') {
    const assignmentRef = assignments.doc(assignmentDocumentId(classId, context.uid));
    const assignment = await assignmentRef.get();
    if (assignment.exists) {
      const row = assignment.data() || {};
      if (
        row.schoolId !== context.schoolId ||
        row.classId !== classId ||
        row.teacherUid !== context.uid ||
        row.role !== 'teacher' ||
        row.status !== 'active'
      ) {
        throw new StudentAssessmentAccessError('Penugasan guru untuk kelas ini tidak aktif atau tidak valid.', 403);
      }
      return loadSingleStudentDetail(context.uid, canonicalClassName, studentKey)
        .then(result => result ?? loadSingleStudentDetail(context.uid, classId, studentKey));
    }

    // Transition-only fallback: a teacher may read their own legacy workspace,
    // never another UID's workspace, when no assignment record exists yet.
    const ownAssessment = await loadSingleClassAssessment(context.uid, classNameOrId)
      ?? await loadSingleClassAssessment(context.uid, canonicalClassName)
      ?? await loadSingleClassAssessment(context.uid, classId);
    if (!ownAssessment) {
      throw new StudentAssessmentAccessError('Guru belum ditugaskan pada kelas ini.', 403);
    }
    return await loadSingleStudentDetail(context.uid, classNameOrId, studentKey)
      ?? await loadSingleStudentDetail(context.uid, canonicalClassName, studentKey)
      ?? await loadSingleStudentDetail(context.uid, classId, studentKey);
  }

  if (context.role !== 'school_admin') {
    throw new StudentAssessmentAccessError('Peran akun tidak diizinkan membaca rincian penilaian.', 403);
  }

  const activeAssignments = await assignments
    .where('classId', '==', classId)
    .where('status', '==', 'active')
    .limit(500)
    .get();

  if (activeAssignments.empty) {
    throw new StudentAssessmentAccessError('Belum ada penugasan guru aktif untuk kelas ini.', 403);
  }

  const assignedTeacherUids = activeAssignments.docs
    .map(doc => doc.data())
    .filter(row =>
      row.schoolId === context.schoolId &&
      row.classId === classId &&
      row.role === 'teacher' &&
      typeof row.teacherUid === 'string' &&
      row.teacherUid.length > 0,
    )
    .map(row => String(row.teacherUid));

  if (assignedTeacherUids.length === 0) {
    throw new StudentAssessmentAccessError('Penugasan guru aktif untuk kelas ini tidak valid.', 403);
  }

  for (const teacherUid of assignedTeacherUids) {
    const detail = await loadSingleStudentDetail(teacherUid, canonicalClassName, studentKey)
      ?? await loadSingleStudentDetail(teacherUid, classId, studentKey);
    if (detail) return detail;
  }

  return null;
}
