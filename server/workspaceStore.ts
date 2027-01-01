import type {
  ClassAssessment,
  ClassRoster,
  GradingJobSummary,
  ManualSubmissionTimestampPatch,
  StudentGradeRow,
  SubmissionItem,
  TemplateSchema,
  TimestampCandidate,
  UploadedFileReport,
} from '../shared/types.ts';
import { getAdminFirestore } from './firebaseAdmin.ts';
import type { Firestore, CollectionReference, DocumentSnapshot, QueryDocumentSnapshot } from 'firebase-admin/firestore';
import {
  computeAtsFromInfographics,
  computeMainRaportAverage,
  evaluateStudentDeadlineRules,
  formatNowWIB,
  formatTimestampWIB,
  parseTimestampDetailed,
} from './deadlineEngine.ts';
import { canonicalClassKey, isStudentNameMatch } from './parsers.ts';

const classWriteQueues = new Map<string, Promise<unknown>>();

export async function withClassWriteLock<T>(
  uid: string,
  className: string,
  fn: () => Promise<T>
): Promise<T> {
  const lockKey = `${uid}::${canonicalClassKey(className) || sanitizeDocId(className)}`;
  const prev = classWriteQueues.get(lockKey) ?? Promise.resolve();
  let resolveNext!: () => void;
  const gate = new Promise<void>((res) => {
    resolveNext = res;
  });
  const queued = prev.then(() => gate);
  classWriteQueues.set(lockKey, queued);

  try {
    await prev;
    return await fn();
  } finally {
    resolveNext();
    if (classWriteQueues.get(lockKey) === queued) {
      classWriteQueues.delete(lockKey);
    }
  }
}

export interface WorkspaceBootstrapData {
  uid: string;
  rosters: ClassRoster[];
  templateMeta: TemplateSchema | null;
  assessments: Record<string, ClassAssessment>;
  uploadReports: UploadedFileReport[];
  unmatchedSubmissions: SubmissionItem[];
}

export class VersionConflictError extends Error {
  public readonly statusCode = 409;
  public readonly currentVersion: number;
  constructor(message: string, currentVersion: number) {
    super(message);
    this.name = 'VersionConflictError';
    this.currentVersion = currentVersion;
  }
}

export class BadRequestError extends Error {
  public readonly statusCode = 400;
  constructor(message: string) {
    super(message);
    this.name = 'BadRequestError';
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
  db: Firestore,
  collectionRef: CollectionReference,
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

export async function getUploadReportById(
  actorUid: string,
  reportId: string
): Promise<UploadedFileReport | null> {
  const db = getAdminFirestore();
  const snap = await db
    .collection(`workspaces/${actorUid}/uploadReports`)
    .doc(sanitizeDocId(reportId))
    .get();
  if (snap.exists) {
    return snap.data() as UploadedFileReport;
  }
  const exactSnap = await db
    .collection(`workspaces/${actorUid}/uploadReports`)
    .doc(reportId)
    .get();
  return exactSnap.exists ? (exactSnap.data() as UploadedFileReport) : null;
}

export async function deleteUploadReportAndReset(
  actorUid: string,
  reportId: string,
  resetMode?: 'roster_template' | 'assignment' | 'asas'
): Promise<void> {
  const db = getAdminFirestore();
  const safeId = sanitizeDocId(reportId);
  const reportsCol = db.collection(`workspaces/${actorUid}/uploadReports`);
  const reportDoc = await getUploadReportById(actorUid, reportId);

  await reportsCol.doc(safeId).delete().catch(() => {});
  if (safeId !== reportId) {
    await reportsCol.doc(reportId).delete().catch(() => {});
  }

  if (!resetMode) {
    await touchWorkspace(actorUid);
    return;
  }

  if (resetMode === 'roster_template') {
    const remainingReports = (await loadUploadReports(actorUid)).filter(
      (r) => r.role === 'roster_template'
    );
    const remainingClasses = new Set<string>();
    for (const r of remainingReports) {
      for (const c of r.classesDetected ?? []) {
        remainingClasses.add(canonicalClassKey(c));
      }
    }

    if (
      reportDoc?.classesDetected &&
      reportDoc.classesDetected.length > 0 &&
      remainingReports.length > 0
    ) {
      for (const clsName of reportDoc.classesDetected) {
        if (!remainingClasses.has(canonicalClassKey(clsName))) {
          await deleteClassFromWorkspace(actorUid, clsName);
        }
      }
      await touchWorkspace(actorUid);
      return;
    }

    await deleteCollectionRecursive(db, db.collection(`workspaces/${actorUid}/rosters`));
    await deleteCollectionRecursive(db, db.collection(`workspaces/${actorUid}/assessments`));
    await touchWorkspace(actorUid);
    return;
  }

  const now = formatNowWIB();
  const assessSnap = await db.collection(`workspaces/${actorUid}/assessments`).get();

  if (resetMode === 'assignment') {
    const targetFileName = reportDoc?.fileName;

    for (const classDoc of assessSnap.docs) {
      const clsName = String(classDoc.data().className || classDoc.id);
      await withClassWriteLock(actorUid, clsName, async () => {
        const freshClassSnap = await classDoc.ref.get();
        if (!freshClassSnap.exists) return;
        const classData = freshClassSnap.data() || {};
        const studentsSnap = await classDoc.ref.collection('students').get();

        for (const stDoc of studentsSnap.docs) {
          const stData = stDoc.data() as StudentGradeRow;
          const subsSnap = await stDoc.ref.collection('submissions').get();
          const remainingSubs: SubmissionItem[] = [];
          let deletedCount = 0;

          for (const subDoc of subsSnap.docs) {
            const sub = subDoc.data() as SubmissionItem;
            const matchesReport = targetFileName
              ? sub.sourceReportId === reportId ||
                sub.sourceReportId === safeId ||
                (!sub.sourceReportId &&
                  (sub.sourceFileName === targetFileName ||
                    sub.sourceFileName.startsWith(`${targetFileName} → `) ||
                    sub.sourceFileName.startsWith(`${targetFileName} [`)))
              : true;

            if (matchesReport) {
              deletedCount += 1;
              await deleteCollectionRecursive(db, subDoc.ref.collection('timestampCandidates'));
              await subDoc.ref.delete().catch(() => {});
            } else {
              remainingSubs.push({
                ...sub,
                id: String(sub.id || subDoc.id),
              });
            }
          }

          if (deletedCount > 0) {
            const asasVal = typeof stData.asasScore === 'number' ? stData.asasScore : null;
            const evalResult = evaluateStudentDeadlineRules(remainingSubs, asasVal);
            const updatedStudent = applyEvaluatedFieldsToStudent(
              { ...stData, submissions: remainingSubs },
              evalResult,
              asasVal
            );
            const { submissions: _omit, ...summaryFields } = updatedStudent;
            await stDoc.ref.set(
              stripUndefined({
                ...summaryFields,
                updatedAtWIB: now,
              }),
              { merge: true }
            );
          }
        }

        const existingSourceDocs = Array.isArray(classData.sourceDocs)
          ? (classData.sourceDocs as UploadedFileReport[])
          : [];
        const filteredSourceDocs = targetFileName
          ? existingSourceDocs.filter(
              (d) =>
                d.id !== reportId && d.id !== safeId && d.fileName !== targetFileName
            )
          : [];
        const prevVersion = Number(classData.version ?? 1);
        await classDoc.ref.set(
          {
            sourceDocs: filteredSourceDocs,
            version: prevVersion + 1,
            updatedAtWIB: now,
          },
          { merge: true }
        );
      });
    }

    const unmatchedCol = db.collection(`workspaces/${actorUid}/unmatchedSubmissions`);
    if (targetFileName) {
      const unmatchedSnap = await unmatchedCol.get();
      for (const uDoc of unmatchedSnap.docs) {
        const uData = uDoc.data() as SubmissionItem;
        if (
          uData.sourceReportId === reportId ||
          uData.sourceReportId === safeId ||
          (!uData.sourceReportId &&
            (uData.sourceFileName === targetFileName ||
              uData.sourceFileName.startsWith(`${targetFileName} → `)))
        ) {
          await uDoc.ref.delete().catch(() => {});
        }
      }
    } else {
      await deleteCollectionRecursive(db, unmatchedCol);
    }

    await touchWorkspace(actorUid);
    return;
  }

  if (resetMode === 'asas') {
    const targetFileName = reportDoc?.fileName;
    const remainingAsasReports = (await loadUploadReports(actorUid)).filter(
      (r) => r.role === 'asas'
    );

    for (const classDoc of assessSnap.docs) {
      const clsName = String(classDoc.data().className || classDoc.id);
      await withClassWriteLock(actorUid, clsName, async () => {
        const studentsSnap = await classDoc.ref.collection('students').get();
        for (const stDoc of studentsSnap.docs) {
          const stData = stDoc.data();
          const src = String(stData.asasSourceFile || '');
          const shouldClear =
            !targetFileName ||
            src === targetFileName ||
            src.startsWith(`${targetFileName} → `) ||
            (remainingAsasReports.length === 0 && !src);

          if (!shouldClear) continue;
          const inf1 = typeof stData.inf1Score === 'number' ? stData.inf1Score : null;
          const inf2 = typeof stData.inf2Score === 'number' ? stData.inf2Score : null;
          const inf3 = typeof stData.inf3Score === 'number' ? stData.inf3Score : null;
          const nextAts =
            typeof stData.atsScore === 'number'
              ? stData.atsScore
              : computeAtsFromInfographics(inf1, inf2, inf3);
          const nextRaport = computeMainRaportAverage({
            atsScore: nextAts,
            asasScore: null,
          });
          await stDoc.ref.update({
            asasScore: null,
            asasSourceFile: '',
            raportAverage: nextRaport,
            updatedAtWIB: now,
          });
        }
      });
    }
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
        sourceFileName: (roster as any).sourceFileName ?? roster.templateMeta?.sourceFileName ?? '',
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
    const students = studentsSnap.docs.map((s: QueryDocumentSnapshot) => {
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
      (d: QueryDocumentSnapshot) =>
        d.id === classNameOrId ||
        String(d.data().className || '').toLowerCase() === classNameOrId.toLowerCase()
    );
    if (!matchedDoc) return null;
    return hydrateClassDoc(matchedDoc);
  }

  return hydrateClassDoc(classSnap);
}

export async function loadSingleStudentDetail(
  uid: string,
  classNameOrId: string,
  studentKey: string
): Promise<StudentGradeRow | null> {
  const assessment = await loadSingleClassAssessment(uid, classNameOrId);
  if (!assessment) return null;

  const sanitizedKey = sanitizeDocId(studentKey);
  const matched = assessment.students.find((st) => {
    const docKey = sanitizeDocId(`${st.no}_${st.name}`);
    const normName = st.name
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')
      .slice(0, 80);
    const paddedKey = `${String(st.no || 0).padStart(3, '0')}_${normName}`;
    return (
      docKey === studentKey ||
      docKey === sanitizedKey ||
      paddedKey === studentKey ||
      st.name.toLowerCase() === studentKey.toLowerCase()
    );
  });

  return matched ?? null;
}

async function hydrateClassDoc(
  classSnap: DocumentSnapshot
): Promise<ClassAssessment> {
  const d = classSnap.data() || {};
  const studentsSnap = await classSnap.ref.collection('students').orderBy('no', 'asc').get();

  const students: StudentGradeRow[] = [];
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

      const timestampCandidates: TimestampCandidate[] = candSnap.docs.map((c: QueryDocumentSnapshot) => {
        const cd = c.data();
        return {
          source: String(cd.source || 'document_text'),
          classification: cd.classification || 'UNKNOWN_OR_AMBIGUOUS_TIME',
          rawValue: String(cd.rawValue ?? cd.rawText ?? ''),
          normalizedWib: cd.normalizedWib ?? cd.normalizedWIB ?? null,
          timezone: cd.timezone ?? null,
          hasTime: Boolean(cd.hasTime ?? (cd.normalizedWib || cd.normalizedWIB)),
          ...(cd.note ? { note: String(cd.note) } : {}),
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
      ...(sd as unknown as StudentGradeRow),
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

export const loadAssessments = loadAllAssessments;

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
  return snap.docs.map((d: QueryDocumentSnapshot) => d.data() as UploadedFileReport);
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
  return snap.docs.map((d: QueryDocumentSnapshot) => d.data() as SubmissionItem);
}

function applyEvaluatedFieldsToStudent(
  targetStudent: StudentGradeRow,
  evalResult: ReturnType<typeof evaluateStudentDeadlineRules>,
  updatedAsasScore: number | null
): StudentGradeRow {
  const syncedSubs = evalResult.updatedSubmissions.map((s) => {
    if (!s.rubricId) return s;
    if (
      s.eligibilityStatus === 'zero_deadline_late' ||
      s.eligibilityStatus === 'zero_no_link_or_timestamp'
    ) {
      return { ...s, finalScore: 0, weightedTotal: 0 };
    }
    if (s.eligibilityStatus === 'empty_not_verified') {
      return { ...s, finalScore: null };
    }
    if (s.eligibilityStatus === 'graded' && typeof s.weightedTotal === 'number') {
      return { ...s, finalScore: s.weightedTotal };
    }
    return s;
  });

  return {
    ...targetStudent,
    asasScore: updatedAsasScore,
    inf1Orig: evalResult.inf1Orig,
    inf1Theme: evalResult.inf1Theme,
    inf2Orig: evalResult.inf2Orig,
    inf2Theme: evalResult.inf2Theme,
    inf3Orig: evalResult.inf3Orig,
    inf3Theme: evalResult.inf3Theme,
    inf1Score: evalResult.inf1Score,
    inf2Score: evalResult.inf2Score,
    inf3Score: evalResult.inf3Score,
    atsScore: evalResult.atsScore,
    raportAverage: evalResult.raportAverage,
    infographicDescription: evalResult.infographicDescription,
    submissions: syncedSubs,
    deadlineSummary: evalResult.deadlineSummary,
    primaryLink: evalResult.primaryLink,
    workTypeSummary: evalResult.workTypeSummary,
    latestUploadDateWIB: evalResult.latestUploadDateWIB,
    zeroReasonSummary: evalResult.zeroReasonSummary,
    verificationNoteSummary: evalResult.verificationNoteSummary,
  };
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
  const updatedSubmissions: SubmissionItem[] = [
    ...targetStudent.submissions,
    {
      ...subItem,
      matchedStudentName: targetStudent.name,
      className: targetClass,
    },
  ];

  const evalResult = evaluateStudentDeadlineRules(
    updatedSubmissions,
    targetStudent.asasScore
  );
  classAssessment.students[stIndex] = applyEvaluatedFieldsToStudent(
    targetStudent,
    evalResult,
    targetStudent.asasScore
  );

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

    const existingCandidates = Array.isArray(sub.timestampCandidates)
      ? [...sub.timestampCandidates]
      : [];
    if (
      sub.submissionTimestampWIB &&
      sub.timestampSource !== 'manual' &&
      !existingCandidates.some(
        (c) =>
          c.normalizedWib === sub.submissionTimestampWIB ||
          (sub.timestampOriginalRaw && c.rawValue === sub.timestampOriginalRaw)
      )
    ) {
      existingCandidates.push({
        source: sub.timestampSource,
        classification: sub.timestampClassification ?? 'UNKNOWN_OR_AMBIGUOUS_TIME',
        rawValue: sub.timestampOriginalRaw ?? sub.submissionTimestampWIB,
        normalizedWib: sub.submissionTimestampWIB,
        timezone: sub.timestampOriginalTimezone ?? null,
        hasTime: true,
      });
    }

    if (patch.action === 'clear_timestamp') {
      return {
        ...sub,
        submissionTimestampWIB: null,
        timestampDisplayWIB: 'Tidak tercantum',
        timestampSource: 'missing',
        timestampClassification: 'UNKNOWN_OR_AMBIGUOUS_TIME',
        timestampConfidence: 'missing',
        timestampStatusReason:
          verificationReason || 'Timestamp dihapus oleh guru untuk peninjauan ulang.',
        timestampCandidates: existingCandidates,
      };
    }

    const rawInput =
      patch.action === 'confirm_existing'
        ? patch.submissionTimestampWIB ?? sub.submissionTimestampWIB ?? ''
        : patch.submissionTimestampWIB ?? '';
    const parsed = parseTimestampDetailed(rawInput);

    if (parsed.hasTime && parsed.normalizedWib) {
      return {
        ...sub,
        submissionTimestampWIB: parsed.normalizedWib,
        timestampDisplayWIB: formatTimestampWIB(parsed.normalizedWib),
        timestampSource: 'manual',
        timestampClassification: 'VERIFIED_SUBMISSION_TIME',
        timestampConfidence: 'high',
        timestampOriginalRaw: parsed.originalRaw ?? rawInput,
        timestampOriginalTimezone: parsed.originalTimezone ?? 'WIB (+07:00)',
        timestampEvidence: `Verifikasi manual guru (${formatNowWIB()})`,
        timestampStatusReason:
          verificationReason || 'Waktu pengumpulan diverifikasi secara manual oleh guru.',
        timestampCandidates: existingCandidates,
      };
    }

    return {
      ...sub,
      submissionTimestampWIB: null,
      timestampDisplayWIB: 'Perlu Verifikasi',
      timestampSource: 'missing',
      timestampClassification: 'UNKNOWN_OR_AMBIGUOUS_TIME',
      timestampConfidence: 'low',
      timestampStatusReason:
        verificationReason || 'Input waktu manual tidak lengkap atau tidak valid.',
      timestampCandidates: existingCandidates,
    };
  });

  const evalResult = evaluateStudentDeadlineRules(updatedSubmissions, updatedAsasScore);
  const recalculatedStudent = applyEvaluatedFieldsToStudent(
    targetStudent,
    evalResult,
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

// ---------------------------------------------------------------------------
// 6. Real-Time Single-Student Submission Persistence & Single-Slot Mutation
// ---------------------------------------------------------------------------

export async function saveSingleStudentSubmissionRealtime(params: {
  uid: string;
  className: string;
  roster?: ClassRoster;
  templateMeta?: TemplateSchema | null;
  targetStudentName: string;
  submission: SubmissionItem;
  replaceSubmissionId?: string;
  isSupplemental?: boolean;
}): Promise<{ assessment: ClassAssessment; student: StudentGradeRow }> {
  const {
    uid,
    className,
    roster,
    templateMeta,
    targetStudentName,
    submission,
    replaceSubmissionId,
    isSupplemental,
  } = params;

  return withClassWriteLock(uid, className, async () => {
    const db = getAdminFirestore();
    const now = formatNowWIB();
    let clsAssessment = await loadSingleClassAssessment(uid, className);

    if (!clsAssessment) {
      clsAssessment = {
        className,
        homeroomTeacher: roster?.homeroomTeacher ?? templateMeta?.homeroomTeacher,
        students: (roster?.students ?? []).map((st) => ({
          no: st.no,
          name: st.name,
          nis: st.nis,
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
          asasScore: st.initialAsasScore ?? null,
          raportAverage: st.initialAsasScore ?? null,
          submissions: [],
          deadlineSummary: 'Belum ada pengumpulan.',
        })),
        templateMeta: templateMeta ?? roster?.templateMeta,
        updatedAtWIB: now,
        sourceDocs: [],
        version: 0,
      };
    }

    const effectiveClassName = clsAssessment.className || className;
    const classId = sanitizeDocId(effectiveClassName);
    const classDocRef = db.collection(`workspaces/${uid}/assessments`).doc(classId);
    const nextVersion = Number(clsAssessment.version ?? 0) + 1;

    // Ensure class doc exists (or ensure roster students exist if newly created)
    const isBrandNewClassDoc = !(await classDocRef.get()).exists;
    await classDocRef.set(
      stripUndefined({
        className: effectiveClassName,
        homeroomTeacher: clsAssessment.homeroomTeacher ?? null,
        templateMeta: templateMeta ?? clsAssessment.templateMeta ?? null,
        sourceDocs: clsAssessment.sourceDocs ?? [],
        version: nextVersion,
        updatedAtWIB: now,
      }),
      { merge: true }
    );

    const studentsCol = classDocRef.collection('students');
    if (isBrandNewClassDoc && clsAssessment.students.length > 0) {
      const batch = db.batch();
      for (const st of clsAssessment.students) {
        const stId = sanitizeDocId(`${st.no}_${st.name}`);
        const { submissions: _s, ...summary } = st;
        batch.set(
          studentsCol.doc(stId),
          stripUndefined({ ...summary, updatedAtWIB: now }),
          { merge: true }
        );
      }
      await batch.commit();
    }

    let stIndex = clsAssessment.students.findIndex((s) =>
      isStudentNameMatch(s.name, targetStudentName)
    );
    let targetStudent: StudentGradeRow;

    if (stIndex === -1) {
      targetStudent = {
        no: clsAssessment.students.length + 1,
        name: targetStudentName,
        nis: undefined,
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
        asasScore: null,
        raportAverage: null,
        infographicDescription: '',
        submissions: [],
        deadlineSummary: '',
      };
      clsAssessment.students.push(targetStudent);
      stIndex = clsAssessment.students.length - 1;
    } else {
      targetStudent = clsAssessment.students[stIndex];
    }

    const normalizedSubmission: SubmissionItem = {
      ...submission,
      className: effectiveClassName,
      matchedStudentName: targetStudent.name,
    };

    const existingSubs = replaceSubmissionId
      ? targetStudent.submissions.filter((s) => s.id !== replaceSubmissionId)
      : [...targetStudent.submissions];

    const updatedSubmissions = [...existingSubs, normalizedSubmission];
    const evalResult = evaluateStudentDeadlineRules(
      updatedSubmissions,
      targetStudent.asasScore
    );
    const updatedStudent: StudentGradeRow = {
      ...applyEvaluatedFieldsToStudent(targetStudent, evalResult, targetStudent.asasScore),
      isSupplementalUpdated: Boolean(isSupplemental),
    };

    clsAssessment.students[stIndex] = updatedStudent;
    clsAssessment.version = nextVersion;
    clsAssessment.updatedAtWIB = now;

    // Write only the affected student doc and the affected submission doc
    const studentId = sanitizeDocId(`${updatedStudent.no}_${updatedStudent.name}`);
    const stDocRef = studentsCol.doc(studentId);
    const { submissions: _subsOmit, ...studentSummaryFields } = updatedStudent;
    await stDocRef.set(
      stripUndefined({
        ...studentSummaryFields,
        updatedAtWIB: now,
      }),
      { merge: true }
    );

    if (replaceSubmissionId && replaceSubmissionId !== normalizedSubmission.id) {
      const oldSubRef = stDocRef
        .collection('submissions')
        .doc(sanitizeDocId(replaceSubmissionId));
      await deleteCollectionRecursive(db, oldSubRef.collection('timestampCandidates'));
      await oldSubRef.delete().catch(() => {});
    }

    const finalSub =
      updatedStudent.submissions.find((s) => s.id === normalizedSubmission.id) ??
      normalizedSubmission;
    const subId = sanitizeDocId(finalSub.id);
    const subDocRef = stDocRef.collection('submissions').doc(subId);
    const { timestampCandidates, visualPreviewDataUrl, ...subCoreFields } = finalSub;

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

    await touchWorkspace(uid);
    return { assessment: clsAssessment, student: updatedStudent };
  });
}

export async function deleteSingleSubmissionFromStudent(params: {
  uid: string;
  className: string;
  studentKey: string;
  submissionId: string;
}): Promise<ClassAssessment> {
  const { uid, className, studentKey, submissionId } = params;

  return withClassWriteLock(uid, className, async () => {
    const db = getAdminFirestore();
    const now = formatNowWIB();
    const clsAssessment = await loadSingleClassAssessment(uid, className);
    if (!clsAssessment) {
      throw new Error(`Kelas "${className}" tidak ditemukan di ruang kerja.`);
    }

    const sanitizedKey = sanitizeDocId(studentKey);
    const stIndex = clsAssessment.students.findIndex((st) => {
      const docKey = sanitizeDocId(`${st.no}_${st.name}`);
      const normName = st.name
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '_')
        .slice(0, 80);
      const paddedKey = `${String(st.no || 0).padStart(3, '0')}_${normName}`;
      return (
        docKey === studentKey ||
        docKey === sanitizedKey ||
        paddedKey === studentKey ||
        st.name.toLowerCase() === studentKey.toLowerCase()
      );
    });

    if (stIndex === -1) {
      throw new Error(`Siswa "${studentKey}" tidak ditemukan di kelas ${className}.`);
    }

    const targetStudent = clsAssessment.students[stIndex];
    const remainingSubs = targetStudent.submissions.filter((s) => s.id !== submissionId);
    if (remainingSubs.length === targetStudent.submissions.length) {
      throw new Error('Dokumen tugas yang ingin dihapus tidak ditemukan pada siswa ini.');
    }

    const evalResult = evaluateStudentDeadlineRules(
      remainingSubs,
      targetStudent.asasScore
    );
    const updatedStudent = applyEvaluatedFieldsToStudent(
      targetStudent,
      evalResult,
      targetStudent.asasScore
    );
    clsAssessment.students[stIndex] = updatedStudent;

    const classId = sanitizeDocId(clsAssessment.className);
    const classDocRef = db.collection(`workspaces/${uid}/assessments`).doc(classId);
    const studentId = sanitizeDocId(`${updatedStudent.no}_${updatedStudent.name}`);
    const stDocRef = classDocRef.collection('students').doc(studentId);
    const subDocRef = stDocRef.collection('submissions').doc(sanitizeDocId(submissionId));

    await deleteCollectionRecursive(db, subDocRef.collection('timestampCandidates'));
    await subDocRef.delete().catch(() => {});

    const { submissions: _omit, ...summaryFields } = updatedStudent;
    await stDocRef.set(
      stripUndefined({
        ...summaryFields,
        updatedAtWIB: now,
      }),
      { merge: true }
    );

    const nextVersion = Number(clsAssessment.version ?? 1) + 1;
    clsAssessment.version = nextVersion;
    clsAssessment.updatedAtWIB = now;
    await classDocRef.set(
      {
        version: nextVersion,
        updatedAtWIB: now,
      },
      { merge: true }
    );

    await touchWorkspace(uid);
    return clsAssessment;
  });
}

// ---------------------------------------------------------------------------
// 7. Background Grading Job Metadata Persistence
// ---------------------------------------------------------------------------

export async function saveGradingJobSnapshot(
  uid: string,
  job: GradingJobSummary
): Promise<void> {
  const db = getAdminFirestore();
  await db
    .collection(`workspaces/${uid}/gradingJobs`)
    .doc(sanitizeDocId(job.jobId))
    .set(stripUndefined(job), { merge: true });
}

export async function loadGradingJobsForWorkspace(
  uid: string
): Promise<GradingJobSummary[]> {
  const db = getAdminFirestore();
  const snap = await db
    .collection(`workspaces/${uid}/gradingJobs`)
    .orderBy('createdAtMs', 'desc')
    .limit(50)
    .get()
    .catch(() => null);
  if (!snap) return [];
  return snap.docs.map((d: QueryDocumentSnapshot) => d.data() as GradingJobSummary);
}

export async function deleteGradingJobDoc(uid: string, jobId: string): Promise<void> {
  const db = getAdminFirestore();
  await db
    .collection(`workspaces/${uid}/gradingJobs`)
    .doc(sanitizeDocId(jobId))
    .delete()
    .catch(() => {});
}

