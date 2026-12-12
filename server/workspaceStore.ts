import {
  ClassAssessment,
  ClassRoster,
  ManualSubmissionTimestampPatch,
  StudentAssessment,
  SubmissionItem,
  TemplateSchema,
  TimestampCandidate,
  UploadedFileReport,
} from '../shared/types.js';
import { getAdminFirestore } from './firebaseAdmin.js';
import {
  evaluateStudentDeadlineRules,
  formatNowWIB,
  normalizeDateToWIB,
} from './wibDeadlineEngine.js';

export interface WorkspaceBootstrapData {
  uid: string;
  rosters: ClassRoster[];
  templateMeta: TemplateSchema | null;
  assessments: Record<string, ClassAssessment>;
  uploadReports: UploadedFileReport[];
  unmatchedSubmissions: SubmissionItem[];
}

export class VersionConflictError extends Error {
  public readonly currentVersion: number;
  constructor(message: string, currentVersion: number) {
    super(message);
    this.name = 'VersionConflictError';
    this.currentVersion = currentVersion;
  }
}

export function sanitizeDocId(raw: string): string {
  const cleaned = String(raw || '')
    .trim()
    .replace(/[^a-zA-Z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '');
  return cleaned || 'default';
}

function stripUndefined<T>(obj: T): T {
  if (Array.isArray(obj)) {
    return obj.map((item) => stripUndefined(item)) as unknown as T;
  }
  if (obj && typeof obj === 'object') {
    const out: Record<string, any> = {};
    for (const [k, v] of Object.entries(obj)) {
      if (v !== undefined) {
        out[k] = stripUndefined(v);
      }
    }
    return out as T;
  }
  return obj;
}

function getWorkspaceDocRef(uid: string) {
  return getAdminFirestore().collection('workspaces').doc(uid);
}

async function touchWorkspace(uid: string): Promise<void> {
  const now = formatNowWIB();
  await getWorkspaceDocRef(uid).set(
    {
      uid,
      updatedAtWIB: now,
      lastActiveAt: Date.now(),
    },
    { merge: true }
  );
}

// ---------------------------------------------------------------------------
// 0. Recursive Deletion & Reset Helpers
// ---------------------------------------------------------------------------

async function deleteCollectionRecursive(
  db: FirebaseFirestore.Firestore,
  collectionRef: FirebaseFirestore.CollectionReference,
  batchSize = 200
): Promise<void> {
  const snap = await collectionRef.limit(batchSize).get();
  if (snap.empty) return;

  const batch = db.batch();
  for (const doc of snap.docs) {
    const subCols = await doc.ref.listCollections();
    for (const subCol of subCols) {
      await deleteCollectionRecursive(db, subCol, batchSize);
    }
    batch.delete(doc.ref);
  }
  await batch.commit();

  if (snap.size >= batchSize) {
    await deleteCollectionRecursive(db, collectionRef, batchSize);
  }
}

export async function deleteClassFromWorkspace(
  actorUid: string,
  className: string
): Promise<void> {
  const db = getAdminFirestore();
  const classId = sanitizeDocId(className);

  const rosterRef = db.collection(`workspaces/${actorUid}/rosters`).doc(classId);
  const assessmentRef = db.collection(`workspaces/${actorUid}/assessments`).doc(classId);

  await Promise.all([
    deleteCollectionRecursive(db, rosterRef.collection('students')),
    deleteCollectionRecursive(db, assessmentRef.collection('students')),
    deleteCollectionRecursive(db, assessmentRef.collection('verificationAuditLogs')),
    deleteCollectionRecursive(db, assessmentRef.collection('idempotencyKeys')),
  ]);

  await Promise.all([
    rosterRef.delete().catch(() => {}),
    assessmentRef.delete().catch(() => {}),
  ]);

  await touchWorkspace(actorUid);
}

export async function deleteUploadReportAndReset(
  actorUid: string,
  reportId: string,
  resetMode?: 'roster_template' | 'assignment' | 'asas'
): Promise<void> {
  const db = getAdminFirestore();
  await db
    .collection(`workspaces/${actorUid}/uploadReports`)
    .doc(reportId)
    .delete()
    .catch(() => {});

  if (!resetMode) {
    await touchWorkspace(actorUid);
    return;
  }

  if (resetMode === 'roster_template') {
    await deleteCollectionRecursive(db, db.collection(`workspaces/${actorUid}/rosters`));
    await deleteCollectionRecursive(db, db.collection(`workspaces/${actorUid}/assessments`));
    await touchWorkspace(actorUid);
    return;
  }

  const assessSnap = await db.collection(`workspaces/${actorUid}/assessments`).get();
  for (const classDoc of assessSnap.docs) {
    const studentsSnap = await classDoc.ref.collection('students').get();
    for (const stDoc of studentsSnap.docs) {
      if (resetMode === 'assignment') {
        await deleteCollectionRecursive(db, stDoc.ref.collection('submissions'));
        await stDoc.ref.update({
          inf1Orig: null,
          inf1Theme: null,
          inf2Orig: null,
          inf2Theme: null,
          inf3Orig: null,
          inf3Theme: null,
          inf1Score: null,
          inf2Score: null,
          inf3Score: null,
          atsScore: null,
          raportAverage: null,
          infographicDescription: '',
          deadlineSummary: 'Belum ada pengumpulan.',
          primaryLink: '',
          workTypeSummary: 'Tidak Ada',
          latestUploadDateWIB: '',
          zeroReasonSummary: '',
          verificationNoteSummary: '',
          updatedAtWIB: formatNowWIB(),
        });
      } else if (resetMode === 'asas') {
        const stData = stDoc.data();
        const ats = typeof stData.atsScore === 'number' ? stData.atsScore : null;
        await stDoc.ref.update({
          asasScore: null,
          asasSourceFile: '',
          raportAverage: ats,
          updatedAtWIB: formatNowWIB(),
        });
      }
    }
  }

  if (resetMode === 'assignment') {
    await deleteCollectionRecursive(
      db,
      db.collection(`workspaces/${actorUid}/unmatchedSubmissions`)
    );
  }

  await touchWorkspace(actorUid);
}

export async function clearSubmissionsForClasses(
  actorUid: string,
  targetClassNames?: string[]
): Promise<void> {
  const db = getAdminFirestore();
  const assessSnap = await db.collection(`workspaces/${actorUid}/assessments`).get();
  for (const classDoc of assessSnap.docs) {
    const clsName = String(classDoc.data().className || classDoc.id);
    if (
      targetClassNames &&
      targetClassNames.length > 0 &&
      !targetClassNames.includes(clsName)
    ) {
      continue;
    }
    const studentsSnap = await classDoc.ref.collection('students').get();
    for (const stDoc of studentsSnap.docs) {
      await deleteCollectionRecursive(db, stDoc.ref.collection('submissions'));
    }
  }
}

// ---------------------------------------------------------------------------
// 1. Bootstrap Workspace on Login
// ---------------------------------------------------------------------------

export async function bootstrapWorkspace(uid: string): Promise<WorkspaceBootstrapData> {
  const db = getAdminFirestore();
  const wsRef = getWorkspaceDocRef(uid);
  const wsSnap = await wsRef.get();

  let templateMeta: TemplateSchema | null = null;
  if (!wsSnap.exists) {
    await wsRef.set({
      uid,
      createdAtWIB: formatNowWIB(),
      updatedAtWIB: formatNowWIB(),
      lastActiveAt: Date.now(),
    });
  } else {
    const data = wsSnap.data() || {};
    templateMeta = (data.templateMeta as TemplateSchema) || null;
    await touchWorkspace(uid);
  }

  const [rosters, assessments, uploadReports, unmatchedSubmissions] = await Promise.all([
    loadAllRosters(uid),
    loadAllAssessments(uid),
    loadUploadReports(uid),
    loadUnmatchedSubmissions(uid),
  ]);

  return {
    uid,
    rosters,
    templateMeta,
    assessments,
    uploadReports,
    unmatchedSubmissions,
  };
}

// ---------------------------------------------------------------------------
// 2. Rosters & Template Schema
// ---------------------------------------------------------------------------

export async function saveTemplateMeta(
  uid: string,
  templateMeta: TemplateSchema | null
): Promise<void> {
  if (!templateMeta) return;
  await getWorkspaceDocRef(uid).set(
    stripUndefined({
      uid,
      templateMeta,
      updatedAtWIB: formatNowWIB(),
      lastActiveAt: Date.now(),
    }),
    { merge: true }
  );
}

export async function saveRosters(uid: string, rosters: ClassRoster[]): Promise<void> {
  if (!rosters || rosters.length === 0) return;
  const db = getAdminFirestore();
  const now = formatNowWIB();

  for (const roster of rosters) {
    const classId = sanitizeDocId(roster.className);
    const rosterDocRef = db.collection(`workspaces/${uid}/rosters`).doc(classId);

    await rosterDocRef.set(
      stripUndefined({
        className: roster.className,
        homeroomTeacher: roster.homeroomTeacher ?? null,
        sourceFileName: roster.sourceFileName,
        templateMeta: roster.templateMeta ?? null,
        studentCount: roster.students.length,
        updatedAtWIB: now,
      }),
      { merge: true }
    );

    const studentsCol = rosterDocRef.collection('students');
    const batch = db.batch();
    for (const st of roster.students) {
      const stId = sanitizeDocId(`${st.no}_${st.name}`);
      batch.set(
        studentsCol.doc(stId),
        stripUndefined({
          no: st.no,
          name: st.name,
          nis: st.nis ?? null,
          initialAsasScore: st.initialAsasScore ?? null,
          updatedAtWIB: now,
        }),
        { merge: true }
      );
    }
    await batch.commit();
  }

  await touchWorkspace(uid);
}

export async function loadAllRosters(uid: string): Promise<ClassRoster[]> {
  const db = getAdminFirestore();
  const rostersSnap = await db.collection(`workspaces/${uid}/rosters`).get();
  const result: ClassRoster[] = [];

  for (const doc of rostersSnap.docs) {
    const d = doc.data();
    const studentsSnap = await doc.ref.collection('students').orderBy('no', 'asc').get();
    const students = studentsSnap.docs.map((s) => {
      const sd = s.data();
      return {
        no: Number(sd.no ?? 0),
        name: String(sd.name ?? ''),
        ...(sd.nis ? { nis: String(sd.nis) } : {}),
        ...(sd.initialAsasScore !== undefined && sd.initialAsasScore !== null
          ? { initialAsasScore: Number(sd.initialAsasScore) }
          : {}),
      };
    });

    result.push({
      className: String(d.className || doc.id),
      ...(d.homeroomTeacher ? { homeroomTeacher: String(d.homeroomTeacher) } : {}),
      students,
      sourceFileName: String(d.sourceFileName || ''),
      ...(d.templateMeta ? { templateMeta: d.templateMeta as TemplateSchema } : {}),
    });
  }

  return result;
}

// ---------------------------------------------------------------------------
// 3. Assessments, Students, Submissions & Timestamp Candidates
// ---------------------------------------------------------------------------

export async function saveAssessments(
  uid: string,
  assessmentsMap: Record<string, ClassAssessment>
): Promise<Record<string, ClassAssessment>> {
  const db = getAdminFirestore();
  const now = formatNowWIB();
  const updatedMap: Record<string, ClassAssessment> = {};

  for (const [clsKey, assessment] of Object.entries(assessmentsMap)) {
    const className = assessment.className || clsKey;
    const classId = sanitizeDocId(className);
    const classDocRef = db.collection(`workspaces/${uid}/assessments`).doc(classId);

    const existingSnap = await classDocRef.get();
    const prevVersion = existingSnap.exists ? Number(existingSnap.data()?.version ?? 0) : 0;
    const nextVersion = prevVersion + 1;

    await classDocRef.set(
      stripUndefined({
        className,
        homeroomTeacher: assessment.homeroomTeacher ?? null,
        templateMeta: assessment.templateMeta ?? null,
        sourceDocs: assessment.sourceDocs ?? [],
        version: nextVersion,
        updatedAtWIB: now,
      }),
      { merge: true }
    );

    const studentsCol = classDocRef.collection('students');

    for (const st of assessment.students) {
      const studentId = sanitizeDocId(`${st.no}_${st.name}`);
      const stDocRef = studentsCol.doc(studentId);

      const { submissions, ...studentSummaryFields } = st;

      await stDocRef.set(
        stripUndefined({
          ...studentSummaryFields,
          updatedAtWIB: now,
        }),
        { merge: true }
      );

      if (Array.isArray(submissions) && submissions.length > 0) {
        const subsCol = stDocRef.collection('submissions');
        for (const sub of submissions) {
          const subId = sanitizeDocId(sub.id);
          const subDocRef = subsCol.doc(subId);
          const { timestampCandidates, visualPreviewDataUrl, ...subCoreFields } = sub;

          await subDocRef.set(
            stripUndefined({
              ...subCoreFields,
              ...(visualPreviewDataUrl && visualPreviewDataUrl.length < 400_000
                ? { visualPreviewDataUrl }
                : {}),
              updatedAtWIB: now,
            }),
            { merge: true }
          );

          if (Array.isArray(timestampCandidates) && timestampCandidates.length > 0) {
            const candCol = subDocRef.collection('timestampCandidates');
            const batch = db.batch();
            timestampCandidates.forEach((cand, idx) => {
              const candId = sanitizeDocId(`cand_${idx}_${cand.source}`);
              batch.set(
                candCol.doc(candId),
                stripUndefined({
                  ...cand,
                  orderIndex: idx,
                }),
                { merge: true }
              );
            });
            await batch.commit();
          }
        }
      }
    }

    updatedMap[className] = {
      ...assessment,
      className,
      version: nextVersion,
      updatedAtWIB: now,
    };
  }

  await touchWorkspace(uid);
  return updatedMap;
}

export async function loadSingleClassAssessment(
  uid: string,
  classNameOrId: string
): Promise<ClassAssessment | null> {
  const db = getAdminFirestore();
  const classId = sanitizeDocId(classNameOrId);
  const classDocRef = db.collection(`workspaces/${uid}/assessments`).doc(classId);
  const classSnap = await classDocRef.get();

  if (!classSnap.exists) {
    const allSnap = await db.collection(`workspaces/${uid}/assessments`).get();
    const matchedDoc = allSnap.docs.find(
      (d) =>
        d.id === classNameOrId ||
        String(d.data().className || '').toLowerCase() === classNameOrId.toLowerCase()
    );
    if (!matchedDoc) return null;
    return hydrateClassDoc(matchedDoc);
  }

  return hydrateClassDoc(classSnap);
}

async function hydrateClassDoc(
  classSnap: FirebaseFirestore.DocumentSnapshot
): Promise<ClassAssessment> {
  const d = classSnap.data() || {};
  const studentsSnap = await classSnap.ref.collection('students').orderBy('no', 'asc').get();

  const students: StudentAssessment[] = [];
  for (const stDoc of studentsSnap.docs) {
    const sd = stDoc.data();
    const subsSnap = await stDoc.ref.collection('submissions').get();

    const submissions: SubmissionItem[] = [];
    for (const subDoc of subsSnap.docs) {
      const subd = subDoc.data();
      const candSnap = await subDoc.ref
        .collection('timestampCandidates')
        .orderBy('orderIndex', 'asc')
        .get();

      const timestampCandidates: TimestampCandidate[] = candSnap.docs.map((c) => {
        const cd = c.data();
        return {
          source: cd.source,
          rawText: String(cd.rawText || ''),
          normalizedWIB: String(cd.normalizedWIB || ''),
          confidence: cd.confidence || 'low',
        };
      });

      submissions.push({
        ...(subd as unknown as SubmissionItem),
        id: String(subd.id || subDoc.id),
        timestampCandidates:
          timestampCandidates.length > 0 ? timestampCandidates : undefined,
      });
    }

    students.push({
      ...(sd as unknown as StudentAssessment),
      no: Number(sd.no ?? 0),
      name: String(sd.name ?? ''),
      submissions,
    });
  }

  return {
    className: String(d.className || classSnap.id),
    ...(d.homeroomTeacher ? { homeroomTeacher: String(d.homeroomTeacher) } : {}),
    students,
    ...(d.templateMeta ? { templateMeta: d.templateMeta as TemplateSchema } : {}),
    updatedAtWIB: String(d.updatedAtWIB || formatNowWIB()),
    sourceDocs: Array.isArray(d.sourceDocs) ? d.sourceDocs : [],
    version: Number(d.version ?? 1),
  };
}

export async function loadAllAssessments(
  uid: string
): Promise<Record<string, ClassAssessment>> {
  const db = getAdminFirestore();
  const snap = await db.collection(`workspaces/${uid}/assessments`).get();
  const map: Record<string, ClassAssessment> = {};

  for (const doc of snap.docs) {
    const hydrated = await hydrateClassDoc(doc);
    map[hydrated.className] = hydrated;
  }

  return map;
}

// ---------------------------------------------------------------------------
// 4. Upload Reports & Unmatched Submissions
// ---------------------------------------------------------------------------

export async function saveUploadReports(
  uid: string,
  reports: UploadedFileReport[]
): Promise<void> {
  if (!reports || reports.length === 0) return;
  const db = getAdminFirestore();
  const col = db.collection(`workspaces/${uid}/uploadReports`);
  const batch = db.batch();

  for (const r of reports) {
    const id = sanitizeDocId(r.id || `${Date.now()}_${r.fileName}`);
    batch.set(
      col.doc(id),
      stripUndefined({
        ...r,
        id,
      }),
      { merge: true }
    );
  }
  await batch.commit();
  await touchWorkspace(uid);
}

export async function loadUploadReports(uid: string): Promise<UploadedFileReport[]> {
  const db = getAdminFirestore();
  const snap = await db.collection(`workspaces/${uid}/uploadReports`).get();
  return snap.docs.map((d) => d.data() as UploadedFileReport);
}

export async function saveUnmatchedSubmissions(
  uid: string,
  items: SubmissionItem[]
): Promise<void> {
  if (!items || items.length === 0) return;
  const db = getAdminFirestore();
  const col = db.collection(`workspaces/${uid}/unmatchedSubmissions`);
  const batch = db.batch();

  for (const item of items) {
    const id = sanitizeDocId(item.id);
    const { visualPreviewDataUrl, ...rest } = item;
    batch.set(
      col.doc(id),
      stripUndefined({
        ...rest,
        id,
      }),
      { merge: true }
    );
  }
  await batch.commit();
  await touchWorkspace(uid);
}

export async function loadUnmatchedSubmissions(uid: string): Promise<SubmissionItem[]> {
  const db = getAdminFirestore();
  const snap = await db.collection(`workspaces/${uid}/unmatchedSubmissions`).get();
  return snap.docs.map((d) => d.data() as SubmissionItem);
}

export async function assignUnmatchedSubmissionInWorkspace(
  uid: string,
  submissionId: string,
  targetClass: string,
  targetStudentName: string
): Promise<ClassAssessment> {
  const db = getAdminFirestore();
  const subDocRef = db
    .collection(`workspaces/${uid}/unmatchedSubmissions`)
    .doc(sanitizeDocId(submissionId));
  const subSnap = await subDocRef.get();

  if (!subSnap.exists) {
    throw new Error('Kiriman tugas tidak ditemukan atau sudah dipasangkan sebelumnya.');
  }

  const subItem = subSnap.data() as SubmissionItem;
  const classAssessment = await loadSingleClassAssessment(uid, targetClass);
  if (!classAssessment) {
    throw new Error(`Kelas "${targetClass}" tidak ditemukan di ruang kerja.`);
  }

  const stIndex = classAssessment.students.findIndex(
    (s) => s.name.toLowerCase() === targetStudentName.toLowerCase()
  );
  if (stIndex === -1) {
    throw new Error(`Siswa "${targetStudentName}" tidak ditemukan di kelas ${targetClass}.`);
  }

  const targetStudent = classAssessment.students[stIndex];
  const updatedSubmissions = [
    ...targetStudent.submissions,
    {
      ...subItem,
      matchedStudentName: targetStudent.name,
      matchedClassName: targetClass,
    },
  ];

  const recalculated = evaluateStudentDeadlineRules(
    targetStudent,
    updatedSubmissions,
    targetStudent.asasScore
  );
  classAssessment.students[stIndex] = recalculated;

  const savedMap = await saveAssessments(uid, { [targetClass]: classAssessment });
  await subDocRef.delete();

  return savedMap[targetClass];
}

// ---------------------------------------------------------------------------
// 5. Optimistic Concurrency Recalculation + Verification Audit Trail
// ---------------------------------------------------------------------------

export async function recalculateStudentWithAudit(params: {
  uid: string;
  className: string;
  studentName: string;
  submissionUpdates: ManualSubmissionTimestampPatch[];
  updatedAsasScore: number | null;
  verificationReason?: string;
  expectedVersion?: number;
  idempotencyKey?: string;
}): Promise<ClassAssessment> {
  const {
    uid,
    className,
    studentName,
    submissionUpdates,
    updatedAsasScore,
    verificationReason,
    expectedVersion,
    idempotencyKey,
  } = params;

  const db = getAdminFirestore();
  const classId = sanitizeDocId(className);
  const classDocRef = db.collection(`workspaces/${uid}/assessments`).doc(classId);

  if (idempotencyKey) {
    const idemRef = classDocRef
      .collection('idempotencyKeys')
      .doc(sanitizeDocId(idempotencyKey));
    const idemSnap = await idemRef.get();
    if (idemSnap.exists) {
      const existing = await loadSingleClassAssessment(uid, className);
      if (existing) return existing;
    }
  }

  const currentClass = await loadSingleClassAssessment(uid, className);
  if (!currentClass) {
    throw new Error(`Data kelas "${className}" tidak ditemukan di ruang kerja.`);
  }

  const currentVersion = Number(currentClass.version ?? 1);
  if (
    typeof expectedVersion === 'number' &&
    !Number.isNaN(expectedVersion) &&
    expectedVersion !== currentVersion
  ) {
    throw new VersionConflictError(
      `Konflik versi data pada kelas ${className}. Versi saat ini adalah v${currentVersion}, silakan muat ulang data terbaru sebelum menyimpan.`,
      currentVersion
    );
  }

  const stIndex = currentClass.students.findIndex(
    (s) => s.name.toLowerCase() === studentName.toLowerCase()
  );
  if (stIndex === -1) {
    throw new Error(`Siswa "${studentName}" tidak ditemukan di kelas ${className}.`);
  }

  const targetStudent = currentClass.students[stIndex];
  const beforeSnapshot = {
    inf1Score: targetStudent.inf1Score,
    inf2Score: targetStudent.inf2Score,
    inf3Score: targetStudent.inf3Score,
    atsScore: targetStudent.atsScore,
    asasScore: targetStudent.asasScore,
    raportAverage: targetStudent.raportAverage,
    deadlineSummary: targetStudent.deadlineSummary,
  };

  const patchMap = new Map<string, ManualSubmissionTimestampPatch>();
  for (const p of submissionUpdates || []) {
    patchMap.set(p.submissionId, p);
  }

  const updatedSubmissions: SubmissionItem[] = targetStudent.submissions.map((sub) => {
    const patch = patchMap.get(sub.id);
    if (!patch) return sub;

    let normalizedWIB = sub.uploadDateWIB;
    let uploadEpochMs = sub.uploadEpochMs;
    let timestampConfidence = sub.timestampConfidence;

    if (patch.manualUploadDateWIB && patch.manualUploadDateWIB.trim()) {
      const parsed = normalizeDateToWIB(patch.manualUploadDateWIB.trim());
      if (parsed) {
        normalizedWIB = parsed.formattedWIB;
        uploadEpochMs = parsed.epochMs;
        timestampConfidence = 'high';
      } else {
        normalizedWIB = patch.manualUploadDateWIB.trim();
      }
    }

    return {
      ...sub,
      infographicNumber: patch.infographicNumber ?? sub.infographicNumber,
      uploadDateWIB: normalizedWIB,
      uploadEpochMs,
      timestampConfidence,
      timestampSource: patch.manualUploadDateWIB
        ? 'Verifikasi Manual Guru (WIB)'
        : sub.timestampSource,
      originalScore:
        typeof patch.manualOriginalScore === 'number'
          ? Math.max(0, Math.min(100, patch.manualOriginalScore))
          : sub.originalScore,
      manualOverrideNote: patch.manualOverrideNote ?? sub.manualOverrideNote,
      verificationStatus: 'manual_verified',
    };
  });

  const recalculatedStudent = evaluateStudentDeadlineRules(
    targetStudent,
    updatedSubmissions,
    updatedAsasScore
  );

  currentClass.students[stIndex] = recalculatedStudent;
  const savedMap = await saveAssessments(uid, { [className]: currentClass });
  const savedClass = savedMap[className];

  const auditCol = classDocRef.collection('verificationAuditLogs');
  const auditId = sanitizeDocId(`audit_${Date.now()}_${targetStudent.no}`);
  await auditCol.doc(auditId).set(
    stripUndefined({
      auditId,
      actorUid: uid,
      className,
      studentNo: targetStudent.no,
      studentName: targetStudent.name,
      verificationReason:
        verificationReason || 'Koreksi/Verifikasi Manual Guru melalui Panel Periksa',
      patchCount: (submissionUpdates || []).length,
      before: beforeSnapshot,
      after: {
        inf1Score: recalculatedStudent.inf1Score,
        inf2Score: recalculatedStudent.inf2Score,
        inf3Score: recalculatedStudent.inf3Score,
        atsScore: recalculatedStudent.atsScore,
        asasScore: recalculatedStudent.asasScore,
        raportAverage: recalculatedStudent.raportAverage,
        deadlineSummary: recalculatedStudent.deadlineSummary,
      },
      createdAtWIB: formatNowWIB(),
      createdAtEpochMs: Date.now(),
    })
  );

  if (idempotencyKey) {
    await classDocRef
      .collection('idempotencyKeys')
      .doc(sanitizeDocId(idempotencyKey))
      .set({
        key: idempotencyKey,
        createdAtEpochMs: Date.now(),
      });
  }

  return savedClass;
}
