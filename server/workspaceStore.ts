import crypto from 'node:crypto';
import { getAdminFirestore } from './firebaseAdmin.ts';
import {
  ClassAssessment,
  ClassRoster,
  ManualSubmissionTimestampPatch,
  StudentGradeRow,
  SubmissionItem,
  TemplateSchema,
  TimestampCandidate,
  UploadedFileReport,
} from '../shared/types.ts';
import {
  evaluateStudentDeadlineRules,
  formatNowWIB,
  formatTimestampWIB,
  parseTimestampDetailed,
} from './deadlineEngine.ts';

export class BadRequestError extends Error {
  statusCode = 400;
  constructor(message: string) {
    super(message);
    this.name = 'BadRequestError';
  }
}

export class ConflictError extends Error {
  statusCode = 409;
  constructor(message: string) {
    super(message);
    this.name = 'ConflictError';
  }
}

export class NotFoundError extends Error {
  statusCode = 404;
  constructor(message: string) {
    super(message);
    this.name = 'NotFoundError';
  }
}

export function sanitizeDocId(val: string): string {
  const cleaned = val.trim().replace(/[\/\s#\?\[\]]+/g, '_').slice(0, 100);
  return cleaned || 'default';
}

export function makeStudentKey(name: string, no: number): string {
  const normName = name.trim().toLowerCase().replace(/[^a-z0-9]+/g, '_').slice(0, 80);
  return `${String(no || 0).padStart(3, '0')}_${normName}`;
}

function sanitizeSubmissionForStorage(sub: SubmissionItem): SubmissionItem {
  const copy: any = { ...sub };
  delete copy.visualPreviewDataUrl;
  return JSON.parse(JSON.stringify(copy)) as SubmissionItem;
}

function cleanDoc<T extends Record<string, any>>(obj: T): T {
  const result: any = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v !== undefined) {
      result[k] = v;
    }
  }
  return result;
}

// ---------------------------------------------------------------------------
// 1. Workspace Metadata
// ---------------------------------------------------------------------------

export async function touchWorkspace(actorUid: string): Promise<void> {
  const db = getAdminFirestore();
  const wsRef = db.collection('workspaces').doc(actorUid);
  const snap = await wsRef.get();
  const now = formatNowWIB();
  if (!snap.exists) {
    await wsRef.set({
      uid: actorUid,
      createdAtWIB: now,
      updatedAtWIB: now,
      active: true,
      lastAccessedAtWIB: now,
    });
  } else {
    await wsRef.update({
      updatedAtWIB: now,
      lastAccessedAtWIB: now,
    });
  }
}

// ---------------------------------------------------------------------------
// 2. Rosters & Template Schema
// ---------------------------------------------------------------------------

export async function saveRosters(
  actorUid: string,
  rosters: ClassRoster[],
  templateMeta: TemplateSchema | null
): Promise<void> {
  const db = getAdminFirestore();
  await touchWorkspace(actorUid);

  const batch = db.batch();
  const now = formatNowWIB();

  for (const r of rosters) {
    const classId = sanitizeDocId(r.className);
    const rosterRef = db.collection(`workspaces/${actorUid}/rosters`).doc(classId);

    batch.set(
      rosterRef,
      {
        classId,
        className: r.className,
        homeroomTeacher: r.homeroomTeacher || '',
        templateMetaJson: JSON.stringify(templateMeta || r.templateMeta || null),
        studentCount: r.students.length,
        updatedAtWIB: now,
        updatedByUid: actorUid,
      },
      { merge: true }
    );

    for (const st of r.students) {
      const studentKey = makeStudentKey(st.name, st.no);
      const studentRef = rosterRef.collection('students').doc(studentKey);
      batch.set(
        studentRef,
        {
          studentKey,
          no: st.no,
          name: st.name,
          nis: st.nis || '',
          initialAsasScore: st.initialAsasScore ?? null,
        },
        { merge: true }
      );
    }
  }

  await batch.commit();
}

export async function loadRosters(actorUid: string): Promise<{
  rosters: ClassRoster[];
  templateMeta: TemplateSchema | null;
}> {
  const db = getAdminFirestore();
  const snap = await db.collection(`workspaces/${actorUid}/rosters`).get();
  if (snap.empty) {
    return { rosters: [], templateMeta: null };
  }

  const rosters: ClassRoster[] = [];
  let foundTemplate: TemplateSchema | null = null;

  for (const d of snap.docs) {
    const data = d.data();
    const studentsSnap = await d.ref.collection('students').orderBy('no', 'asc').get();
    const students = studentsSnap.docs.map((sDoc) => {
      const sData = sDoc.data();
      return {
        no: Number(sData.no || 0),
        name: String(sData.name || ''),
        nis: sData.nis ? String(sData.nis) : undefined,
        initialAsasScore: sData.initialAsasScore !== undefined ? sData.initialAsasScore : null,
      };
    });

    let tMeta: TemplateSchema | null = null;
    if (data.templateMetaJson) {
      try {
        tMeta = JSON.parse(data.templateMetaJson);
        if (tMeta && !foundTemplate) {
          foundTemplate = tMeta;
        }
      } catch (_e) {
        // ignore JSON parse error
      }
    }

    rosters.push({
      className: String(data.className || d.id),
      homeroomTeacher: data.homeroomTeacher ? String(data.homeroomTeacher) : undefined,
      students,
      templateMeta: tMeta || undefined,
    });
  }

  return { rosters, templateMeta: foundTemplate };
}

// ---------------------------------------------------------------------------
// 3. Class Assessments (Multi-Class, Student Rows, and Submissions)
// ---------------------------------------------------------------------------

export async function saveAssessments(
  actorUid: string,
  assessmentsMap: Record<string, ClassAssessment>
): Promise<Record<string, number>> {
  const db = getAdminFirestore();
  await touchWorkspace(actorUid);

  const now = formatNowWIB();
  const savedVersions: Record<string, number> = {};

  for (const [clsName, a] of Object.entries(assessmentsMap)) {
    const classId = sanitizeDocId(clsName);
    const assessmentRef = db.collection(`workspaces/${actorUid}/assessments`).doc(classId);

    // Read current version if exists to increment
    const existingSnap = await assessmentRef.get();
    const currentVersion = existingSnap.exists ? Number(existingSnap.data()?.version || 1) : 0;
    const nextVersion = currentVersion + 1;

    const batch = db.batch();

    batch.set(
      assessmentRef,
      {
        classId,
        className: a.className,
        homeroomTeacher: a.homeroomTeacher || '',
        templateMetaJson: JSON.stringify(a.templateMeta || null),
        updatedAtWIB: now,
        lastUpdatedByUid: actorUid,
        version: nextVersion,
      },
      { merge: true }
    );

    for (const st of a.students) {
      const studentKey = makeStudentKey(st.name, st.no);
      const studentDocRef = assessmentRef.collection('students').doc(studentKey);

      batch.set(
        studentDocRef,
        {
          studentKey,
          no: st.no,
          name: st.name,
          nis: st.nis || '',
          inf1Orig: st.inf1Orig ?? null,
          inf1Theme: st.inf1Theme ?? null,
          inf2Orig: st.inf2Orig ?? null,
          inf2Theme: st.inf2Theme ?? null,
          inf3Orig: st.inf3Orig ?? null,
          inf3Theme: st.inf3Theme ?? null,
          inf1Score: st.inf1Score ?? null,
          inf2Score: st.inf2Score ?? null,
          inf3Score: st.inf3Score ?? null,
          atsScore: st.atsScore ?? null,
          asasScore: st.asasScore ?? null,
          asasSourceFile: st.asasSourceFile || '',
          raportAverage: st.raportAverage ?? null,
          infographicDescription: st.infographicDescription || '',
          deadlineSummary: st.deadlineSummary || '',
          primaryLink: st.primaryLink || '',
          workTypeSummary: st.workTypeSummary || 'Tidak Ada',
          latestUploadDateWIB: st.latestUploadDateWIB || '',
          zeroReasonSummary: st.zeroReasonSummary || '',
          verificationNoteSummary: st.verificationNoteSummary || '',
          version: nextVersion,
          updatedAtWIB: now,
        },
        { merge: true }
      );

      // Save submissions for this student (stripping base64 previews)
      for (const sub of st.submissions || []) {
        const subId = sanitizeDocId(sub.id || crypto.randomUUID());
        const subDocRef = studentDocRef.collection('submissions').doc(subId);
        const cleanSub = sanitizeSubmissionForStorage(sub);

        batch.set(subDocRef, {
          ...cleanSub,
          id: subId,
          version: nextVersion,
        }, { merge: true });

        // Save candidate history if present
        if (Array.isArray(sub.timestampCandidates)) {
          for (const cand of sub.timestampCandidates) {
            const candId = sanitizeDocId(cand.rawValue ? `${cand.source}_${cand.rawValue}` : crypto.randomUUID());
            const candRef = subDocRef.collection('timestampCandidates').doc(candId);
            batch.set(candRef, {
              ...cand,
              candidateId: candId,
              createdAtWIB: now,
            }, { merge: true });
          }
        }
      }
    }

    await batch.commit();
    savedVersions[clsName] = nextVersion;
  }

  return savedVersions;
}

export async function loadAssessments(
  actorUid: string
): Promise<Record<string, ClassAssessment>> {
  const db = getAdminFirestore();
  const assessCollection = db.collection(`workspaces/${actorUid}/assessments`);
  const snap = await assessCollection.get();
  if (snap.empty) {
    return {};
  }

  const result: Record<string, ClassAssessment> = {};

  for (const docSnap of snap.docs) {
    const data = docSnap.data();
    const className = String(data.className || docSnap.id);

    let templateMeta: TemplateSchema | undefined;
    if (data.templateMetaJson) {
      try {
        templateMeta = JSON.parse(data.templateMetaJson);
      } catch (_e) {
        // ignore
      }
    }

    const studentsSnap = await docSnap.ref.collection('students').orderBy('no', 'asc').get();
    const students: StudentGradeRow[] = [];

    for (const sDoc of studentsSnap.docs) {
      const sData = sDoc.data();

      // Load submissions for this student
      const subSnap = await sDoc.ref.collection('submissions').get();
      const submissions: SubmissionItem[] = subSnap.docs.map((subDoc) => {
        const subData = subDoc.data() as SubmissionItem;
        return {
          ...subData,
          id: subDoc.id,
        };
      });

      students.push({
        no: Number(sData.no || 0),
        name: String(sData.name || ''),
        nis: sData.nis ? String(sData.nis) : undefined,
        inf1Orig: sData.inf1Orig ?? null,
        inf1Theme: sData.inf1Theme ?? null,
        inf2Orig: sData.inf2Orig ?? null,
        inf2Theme: sData.inf2Theme ?? null,
        inf3Orig: sData.inf3Orig ?? null,
        inf3Theme: sData.inf3Theme ?? null,
        inf1Score: sData.inf1Score ?? null,
        inf2Score: sData.inf2Score ?? null,
        inf3Score: sData.inf3Score ?? null,
        atsScore: sData.atsScore ?? null,
        asasScore: sData.asasScore ?? null,
        asasSourceFile: sData.asasSourceFile ? String(sData.asasSourceFile) : undefined,
        raportAverage: sData.raportAverage ?? null,
        infographicDescription: sData.infographicDescription ? String(sData.infographicDescription) : undefined,
        submissions,
        deadlineSummary: String(sData.deadlineSummary || 'Belum ada pengumpulan.'),
        primaryLink: sData.primaryLink ? String(sData.primaryLink) : undefined,
        workTypeSummary: sData.workTypeSummary || 'Tidak Ada',
        latestUploadDateWIB: sData.latestUploadDateWIB ? String(sData.latestUploadDateWIB) : undefined,
        zeroReasonSummary: sData.zeroReasonSummary ? String(sData.zeroReasonSummary) : undefined,
        verificationNoteSummary: sData.verificationNoteSummary ? String(sData.verificationNoteSummary) : undefined,
      });
    }

    result[className] = {
      className,
      homeroomTeacher: data.homeroomTeacher ? String(data.homeroomTeacher) : undefined,
      students,
      templateMeta,
      updatedAtWIB: String(data.updatedAtWIB || ''),
      sourceDocs: [],
      version: Number(data.version || 1),
    };
  }

  return result;
}

export async function loadSingleClassAssessment(
  actorUid: string,
  classIdentifier: string
): Promise<ClassAssessment> {
  const db = getAdminFirestore();
  const trimmed = (classIdentifier || '').trim();
  if (!trimmed) {
    throw new NotFoundError(`Kelas '${classIdentifier}' tidak ditemukan pada workspace Anda.`);
  }
  const classId = sanitizeDocId(trimmed);
  const docRef = db.collection(`workspaces/${actorUid}/assessments`).doc(classId);
  const snap = await docRef.get();

  if (!snap.exists) {
    // Also try matching by className field query if classId sanitization differs
    const querySnap = await db
      .collection(`workspaces/${actorUid}/assessments`)
      .where('className', '==', trimmed)
      .limit(1)
      .get();
    if (querySnap.empty) {
      throw new NotFoundError(`Kelas '${classIdentifier}' tidak ditemukan pada workspace Anda.`);
    }
  }

  const all = await loadAssessments(actorUid);
  const found = Object.values(all).find(
    (a) =>
      a.className === trimmed ||
      sanitizeDocId(a.className) === classId ||
      a.className.toLowerCase() === trimmed.toLowerCase()
  );
  if (!found) {
    throw new NotFoundError(`Kelas '${classIdentifier}' tidak ditemukan pada workspace Anda.`);
  }
  return found;
}

// ---------------------------------------------------------------------------
// 4. Student Recalculation with Optimistic Concurrency & Audit Trail
// ---------------------------------------------------------------------------

export type RecalculateChangeSource =
  | 'server_authoritative_recalculate'
  | 'legacy_recalculate_adapter'
  | 'unmatched_assignment';

export interface RecalculateStudentParams {
  actorUid: string;
  className: string;
  studentName: string;
  submissionUpdates?: ManualSubmissionTimestampPatch[];
  /**
   * Deprecated legacy client array: only timestamp diffs vs authoritative Firestore submissions
   * are inspected; all client scores, rubric fields, snapshots, and AI metadata are discarded.
   */
  updatedSubmissions?: unknown;
  updatedAsasScore: unknown;
  expectedVersion?: unknown;
  idempotencyKey?: string;
  verificationReason?: string;
  changeSource?: RecalculateChangeSource;
  /**
   * Internal server-only field used by assignUnmatchedSubmissionToStudent after reading
   * the authoritative unmatched submission directly from Firestore.
   */
  internalAuthoritativeNewSubmission?: SubmissionItem;
}

const TAMPER_SENSITIVE_SUB_FIELDS = [
  'rawAiOriginalityScore',
  'rawAiThemeRelevanceScore',
  'originalityScore',
  'themeRelevanceScore',
  'criterionScores',
  'rubricSnapshot',
  'rubricId',
  'rubricVersion',
  'weightedTotal',
  'finalScore',
  'aiStatus',
  'eligibilityStatus',
  'accessibilityStatus',
  'isDuplicateLink',
  'reasoning',
  'evidence',
  'aiFeedback',
] as const;

export function validateAsasScoreInput(val: unknown): number | null {
  if (val === null || val === undefined || val === '') {
    return null;
  }
  if (typeof val !== 'number' && typeof val !== 'string') {
    throw new BadRequestError('Nilai ASAS harus kosong (null) atau angka antara 0 hingga 100.');
  }
  const num = typeof val === 'string' ? Number(val.trim()) : val;
  if (!Number.isFinite(num) || num < 0 || num > 100) {
    throw new BadRequestError('Nilai ASAS harus kosong (null) atau angka antara 0 hingga 100.');
  }
  return Math.round(num * 100) / 100;
}

function validateManualTimestampInput(rawTs: unknown): {
  normalizedWib: string;
  originalRaw: string;
  originalTimezone: string | null;
} {
  if (typeof rawTs !== 'string' || !rawTs.trim()) {
    throw new BadRequestError('Waktu pengumpulan manual harus berupa tanggal dan jam yang valid.');
  }
  const parsed = parseTimestampDetailed(rawTs.trim());
  if (!parsed.hasTime || !parsed.normalizedWib) {
    throw new BadRequestError(`Format waktu pengumpulan tidak valid atau tanpa jam: '${rawTs}'.`);
  }
  const year = Number(parsed.normalizedWib.slice(0, 4));
  if (!Number.isInteger(year) || year < 2020 || year > 2100) {
    throw new BadRequestError(`Tahun waktu pengumpulan di luar rentang wajar (2020-2100): '${rawTs}'.`);
  }
  return {
    normalizedWib: parsed.normalizedWib,
    originalRaw: parsed.originalRaw ?? rawTs.trim(),
    originalTimezone: parsed.originalTimezone,
  };
}

function deriveAuthoritativeCustomWeightedTotal(sub: SubmissionItem): number | undefined {
  if (!sub.rubricId) return undefined;
  if (Array.isArray(sub.criterionScores) && sub.criterionScores.length > 0) {
    const sum = sub.criterionScores.reduce(
      (acc, c) => acc + (c && c.gradable && typeof c.weightedScore === 'number' ? c.weightedScore : 0),
      0
    );
    return Math.round(sum * 100) / 100;
  }
  if (typeof sub.rawAiOriginalityScore === 'number' && Number.isFinite(sub.rawAiOriginalityScore)) {
    return sub.rawAiOriginalityScore;
  }
  if (
    sub.eligibilityStatus === 'graded' &&
    typeof sub.weightedTotal === 'number' &&
    Number.isFinite(sub.weightedTotal)
  ) {
    return sub.weightedTotal;
  }
  return undefined;
}

function appendPriorCandidateIfNeeded(sub: SubmissionItem): TimestampCandidate[] {
  const existing = Array.isArray(sub.timestampCandidates) ? [...sub.timestampCandidates] : [];
  if (
    sub.submissionTimestampWIB &&
    sub.timestampSource !== 'manual' &&
    !existing.some(
      (c) =>
        c.normalizedWib === sub.submissionTimestampWIB ||
        (sub.timestampOriginalRaw && c.rawValue === sub.timestampOriginalRaw)
    )
  ) {
    existing.push({
      source: sub.timestampSource,
      classification: sub.timestampClassification ?? 'UNKNOWN_OR_AMBIGUOUS_TIME',
      rawValue: sub.timestampOriginalRaw ?? sub.submissionTimestampWIB,
      normalizedWib: sub.submissionTimestampWIB,
      timezone: sub.timestampOriginalTimezone ?? null,
      hasTime: true,
    });
  }
  return existing;
}

function buildAuditSubmissionSummary(sub: SubmissionItem) {
  return {
    id: sub.id,
    infographicIndex: sub.infographicIndex,
    submissionTimestampWIB: sub.submissionTimestampWIB ?? null,
    timestampSource: sub.timestampSource,
    timestampClassification: sub.timestampClassification ?? null,
    originalityScore: sub.originalityScore ?? null,
    themeRelevanceScore: sub.themeRelevanceScore ?? null,
    rawAiOriginalityScore: sub.rawAiOriginalityScore ?? null,
    rubricId: sub.rubricId ?? null,
    rubricVersion: sub.rubricVersion ?? null,
    weightedTotal: sub.weightedTotal ?? null,
    finalScore: sub.finalScore ?? null,
    eligibilityStatus: sub.eligibilityStatus,
  };
}

function normalizeExplicitPatches(submissionUpdates: unknown): {
  patches: ManualSubmissionTimestampPatch[];
  ignoredFields: string[];
} {
  if (submissionUpdates === undefined) {
    return { patches: [], ignoredFields: [] };
  }
  if (!Array.isArray(submissionUpdates)) {
    throw new BadRequestError('Daftar perubahan waktu (submissionUpdates) harus berupa array.');
  }
  const patches: ManualSubmissionTimestampPatch[] = [];
  const ignoredSet = new Set<string>();
  const allowedKeys = new Set(['submissionId', 'action', 'submissionTimestampWIB']);

  for (const item of submissionUpdates) {
    if (!item || typeof item !== 'object') {
      throw new BadRequestError('Item submissionUpdates tidak valid.');
    }
    const raw = item as Record<string, unknown>;
    const submissionId = typeof raw.submissionId === 'string' ? raw.submissionId.trim() : '';
    const action = raw.action;
    if (!submissionId) {
      throw new BadRequestError('Setiap item submissionUpdates wajib memiliki submissionId.');
    }
    if (action !== 'set_manual' && action !== 'confirm_existing' && action !== 'clear_timestamp') {
      throw new BadRequestError(`Aksi verifikasi waktu tidak valid untuk '${submissionId}'.`);
    }
    for (const k of Object.keys(raw)) {
      if (!allowedKeys.has(k)) {
        ignoredSet.add(k);
      }
    }
    patches.push({
      submissionId,
      action,
      submissionTimestampWIB:
        raw.submissionTimestampWIB === undefined
          ? undefined
          : raw.submissionTimestampWIB === null
          ? null
          : String(raw.submissionTimestampWIB),
    });
  }
  return { patches, ignoredFields: Array.from(ignoredSet) };
}

function stableEquals(a: unknown, b: unknown): boolean {
  try {
    return JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
  } catch {
    return false;
  }
}

export async function recalculateStudentInWorkspace(
  params: RecalculateStudentParams
): Promise<ClassAssessment> {
  const {
    actorUid,
    className,
    studentName,
    submissionUpdates,
    updatedSubmissions,
    updatedAsasScore,
    expectedVersion,
    idempotencyKey,
    verificationReason,
    changeSource = 'server_authoritative_recalculate',
    internalAuthoritativeNewSubmission,
  } = params;

  const trimmedClass = String(className || '').trim();
  const trimmedStudent = String(studentName || '').trim();
  if (!trimmedClass || !trimmedStudent) {
    throw new BadRequestError('Parameter className dan studentName wajib diisi.');
  }

  let parsedExpectedVersion: number | undefined;
  if (expectedVersion !== undefined && expectedVersion !== null && expectedVersion !== '') {
    const v = Number(expectedVersion);
    if (!Number.isInteger(v) || v < 1) {
      throw new BadRequestError('Parameter expectedVersion harus berupa bilangan bulat positif.');
    }
    parsedExpectedVersion = v;
  }

  const validatedAsasScore = validateAsasScoreInput(updatedAsasScore);
  const { patches: explicitPatches, ignoredFields: patchIgnoredFields } =
    normalizeExplicitPatches(submissionUpdates);

  if (verificationReason !== undefined && typeof verificationReason !== 'string') {
    throw new BadRequestError('Alasan verifikasi harus berupa teks.');
  }
  const cleanReason =
    typeof verificationReason === 'string' && verificationReason.trim().length > 0
      ? verificationReason.trim().slice(0, 500)
      : undefined;

  const db = getAdminFirestore();
  const classId = sanitizeDocId(trimmedClass);
  const classRef = db.collection(`workspaces/${actorUid}/assessments`).doc(classId);

  const payloadHash = crypto
    .createHash('sha256')
    .update(
      JSON.stringify({
        studentName: trimmedStudent,
        updatedAsasScore: validatedAsasScore,
        explicitPatches,
        internalNewId: internalAuthoritativeNewSubmission?.id ?? null,
      })
    )
    .digest('hex');

  // Check idempotency if key provided
  if (idempotencyKey) {
    const keyHash = crypto.createHash('sha256').update(idempotencyKey).digest('hex');
    const keyRef = classRef.collection('idempotencyKeys').doc(keyHash);
    const keySnap = await keyRef.get();
    if (keySnap.exists && keySnap.data()?.status === 'completed') {
      const storedHash = keySnap.data()?.payloadHash;
      if (storedHash && storedHash !== payloadHash) {
        throw new ConflictError('Idempotency key sudah digunakan dengan payload yang berbeda.');
      }
      const cachedJson = keySnap.data()?.responseSnapshotJson;
      if (cachedJson) {
        return JSON.parse(cachedJson) as ClassAssessment;
      }
      return await loadSingleClassAssessment(actorUid, trimmedClass);
    }
  }

  const now = formatNowWIB();

  const txResult = await db.runTransaction(async (tx) => {
    const classSnap = await tx.get(classRef);
    if (!classSnap.exists) {
      throw new NotFoundError(`Kelas '${trimmedClass}' tidak ditemukan pada workspace.`);
    }

    const currentVersion = Number(classSnap.data()?.version || 1);
    if (parsedExpectedVersion !== undefined && currentVersion !== parsedExpectedVersion) {
      throw new ConflictError(
        `Konflik versi data: Data kelas telah diubah di sesi lain (versi server: ${currentVersion}, versi diminta: ${parsedExpectedVersion}). Silakan muat ulang.`
      );
    }

    const nextVersion = currentVersion + 1;

    // Load target student from students subcollection
    const studentsSnap = await tx.get(classRef.collection('students'));
    const matchedDoc = studentsSnap.docs.find((d) => d.data().name === trimmedStudent);
    if (!matchedDoc) {
      throw new NotFoundError(`Siswa '${trimmedStudent}' tidak ditemukan di kelas '${trimmedClass}'.`);
    }

    const oldData = matchedDoc.data();
    const studentKey = matchedDoc.id;

    // Authoritative read: load all stored submissions for this student directly from Firestore
    const storedSubsSnap = await tx.get(matchedDoc.ref.collection('submissions'));
    const storedSubs: SubmissionItem[] = storedSubsSnap.docs.map((subDoc) => {
      const subData = subDoc.data() as SubmissionItem;
      return {
        ...subData,
        id: subDoc.id,
      };
    });

    if (
      internalAuthoritativeNewSubmission &&
      !storedSubs.some((s) => s.id === internalAuthoritativeNewSubmission.id)
    ) {
      storedSubs.push(sanitizeSubmissionForStorage(internalAuthoritativeNewSubmission));
    }

    const storedById = new Map<string, SubmissionItem>();
    for (const s of storedSubs) {
      storedById.set(s.id, s);
    }

    // Build authoritative patch map ONLY from validated explicit patches or timestamp-only diffs
    const effectivePatchById = new Map<string, ManualSubmissionTimestampPatch>();
    const detectedIgnoredFields = new Set<string>(patchIgnoredFields);

    if (explicitPatches.length > 0) {
      for (const patch of explicitPatches) {
        if (!storedById.has(patch.submissionId)) {
          throw new BadRequestError(
            `Submission ID '${patch.submissionId}' tidak ditemukan pada data otoritatif siswa.`
          );
        }
        effectivePatchById.set(patch.submissionId, patch);
      }
    }

    if (Array.isArray(updatedSubmissions)) {
      for (const rawItem of updatedSubmissions) {
        if (!rawItem || typeof rawItem !== 'object') continue;
        const item = rawItem as Record<string, unknown>;
        const rawId =
          typeof item.id === 'string'
            ? item.id.trim()
            : typeof item.submissionId === 'string'
            ? item.submissionId.trim()
            : '';
        if (!rawId) continue;

        const stored = storedById.get(rawId);
        if (!stored) continue;

        for (const sensitiveKey of TAMPER_SENSITIVE_SUB_FIELDS) {
          if (
            sensitiveKey in item &&
            item[sensitiveKey] !== undefined &&
            !stableEquals(item[sensitiveKey], (stored as any)[sensitiveKey])
          ) {
            detectedIgnoredFields.add(`submissions.${rawId}.${sensitiveKey}`);
          }
        }

        if (effectivePatchById.has(rawId)) continue;

        const clientSource = item.timestampSource;
        const clientTs = item.submissionTimestampWIB;
        if (clientSource === 'manual' && typeof clientTs === 'string' && clientTs.trim()) {
          const parsedClient = validateManualTimestampInput(clientTs);
          if (
            stored.timestampSource !== 'manual' ||
            stored.submissionTimestampWIB !== parsedClient.normalizedWib
          ) {
            effectivePatchById.set(rawId, {
              submissionId: rawId,
              action:
                stored.submissionTimestampWIB === parsedClient.normalizedWib &&
                stored.timestampSource !== 'manual'
                  ? 'confirm_existing'
                  : 'set_manual',
              submissionTimestampWIB: parsedClient.normalizedWib,
            });
          }
        } else if (
          (clientSource === 'missing' || clientTs === null) &&
          (stored.submissionTimestampWIB !== null || stored.timestampSource !== 'missing') &&
          stored.submissionTimestampWIB !== null
        ) {
          effectivePatchById.set(rawId, {
            submissionId: rawId,
            action: 'clear_timestamp',
            submissionTimestampWIB: null,
          });
        }
      }
    }

    const previousSubsSummary = storedSubs.map(buildAuditSubmissionSummary);
    const newlyAddedCandidatesBySubId = new Map<string, TimestampCandidate[]>();
    let timestampUpdatedCount = 0;

    // Apply ONLY allowed manual timestamp patches onto Firestore-authoritative submissions
    const mergedSubs: SubmissionItem[] = storedSubs.map((stored) => {
      const baseSub: SubmissionItem = sanitizeSubmissionForStorage(stored);
      // Ensure custom rubric authoritative AI baseline is anchored to Firestore criterionScores / rawAiOriginalityScore
      if (baseSub.rubricId) {
        const authWeighted = deriveAuthoritativeCustomWeightedTotal(baseSub);
        if (
          authWeighted !== undefined &&
          (baseSub.rawAiOriginalityScore === undefined || baseSub.rawAiOriginalityScore === null) &&
          baseSub.aiStatus === 'graded'
        ) {
          baseSub.rawAiOriginalityScore = authWeighted;
          baseSub.rawAiThemeRelevanceScore = authWeighted;
        }
      }

      const patch = effectivePatchById.get(baseSub.id);
      if (!patch) {
        return baseSub;
      }

      const priorCandidates = appendPriorCandidateIfNeeded(baseSub);
      const beforeCandCount = Array.isArray(baseSub.timestampCandidates)
        ? baseSub.timestampCandidates.length
        : 0;

      if (patch.action === 'clear_timestamp') {
        timestampUpdatedCount++;
        if (priorCandidates.length > beforeCandCount) {
          newlyAddedCandidatesBySubId.set(baseSub.id, priorCandidates.slice(beforeCandCount));
        }
        return {
          ...baseSub,
          submissionTimestampWIB: null,
          timestampDisplayWIB: 'Perlu Verifikasi',
          timestampSource: 'missing',
          timestampClassification: 'UNKNOWN_OR_AMBIGUOUS_TIME',
          timestampConfidence: 'missing',
          timestampOriginalRaw: null,
          timestampOriginalTimezone: null,
          timestampEvidence: 'Waktu pengumpulan dikosongkan oleh guru untuk verifikasi ulang.',
          timestampStatusReason: 'Waktu pengumpulan belum terverifikasi.',
          timestampCandidates: priorCandidates,
        };
      }

      const targetRawTs =
        patch.action === 'confirm_existing'
          ? patch.submissionTimestampWIB ?? baseSub.submissionTimestampWIB
          : patch.submissionTimestampWIB;

      const validatedTs = validateManualTimestampInput(targetRawTs);
      timestampUpdatedCount++;

      const manualCandidate: TimestampCandidate = {
        source: 'manual',
        classification: 'VERIFIED_SUBMISSION_TIME',
        rawValue: validatedTs.originalRaw,
        normalizedWib: validatedTs.normalizedWib,
        timezone: validatedTs.originalTimezone ?? 'WIB (+07:00)',
        hasTime: true,
        note:
          patch.action === 'confirm_existing'
            ? 'Waktu pengumpulan existing dikonfirmasi manual oleh guru.'
            : 'Waktu pengumpulan diubah manual oleh guru.',
      };

      const nextCandidates = [...priorCandidates];
      if (
        !nextCandidates.some(
          (c) => c.source === 'manual' && c.normalizedWib === manualCandidate.normalizedWib
        )
      ) {
        nextCandidates.push(manualCandidate);
      }

      if (nextCandidates.length > beforeCandCount) {
        newlyAddedCandidatesBySubId.set(baseSub.id, nextCandidates.slice(beforeCandCount));
      }

      return {
        ...baseSub,
        submissionTimestampWIB: validatedTs.normalizedWib,
        timestampDisplayWIB: formatTimestampWIB(validatedTs.normalizedWib),
        timestampSource: 'manual',
        timestampClassification: 'VERIFIED_SUBMISSION_TIME',
        timestampConfidence: 'high',
        timestampOriginalRaw: validatedTs.originalRaw,
        timestampOriginalTimezone: validatedTs.originalTimezone ?? 'WIB (+07:00)',
        timestampEvidence: `Verifikasi manual guru (${formatTimestampWIB(validatedTs.normalizedWib)})`,
        timestampStatusReason: 'Waktu pengumpulan diverifikasi secara manual oleh guru.',
        timestampCandidates: nextCandidates,
      };
    });

    // Recalculate student deadline rules strictly via server deadlineEngine on Firestore-authoritative data
    const evalRes = evaluateStudentDeadlineRules(mergedSubs, validatedAsasScore);

    // Sync custom rubric finalScore/weightedTotal strictly from authoritative criterionScores/rawAiOriginalityScore
    // while preserving historical criterionScores and rubricSnapshot immutably!
    const syncedSubs = evalRes.updatedSubmissions.map((s) => {
      if (!s.rubricId) return s;
      const authoritativeWeighted = deriveAuthoritativeCustomWeightedTotal(s);
      if (
        s.eligibilityStatus === 'zero_deadline_late' ||
        s.eligibilityStatus === 'zero_no_link_or_timestamp'
      ) {
        return { ...s, finalScore: 0, weightedTotal: 0 };
      }
      if (s.eligibilityStatus === 'empty_not_verified') {
        return {
          ...s,
          finalScore: null,
          ...(authoritativeWeighted !== undefined ? { weightedTotal: authoritativeWeighted } : {}),
        };
      }
      if (s.eligibilityStatus === 'graded' && authoritativeWeighted !== undefined) {
        return { ...s, finalScore: authoritativeWeighted, weightedTotal: authoritativeWeighted };
      }
      return s;
    });

    // Update student doc
    tx.update(matchedDoc.ref, cleanDoc({
      inf1Orig: evalRes.inf1Orig ?? null,
      inf1Theme: evalRes.inf1Theme ?? null,
      inf2Orig: evalRes.inf2Orig ?? null,
      inf2Theme: evalRes.inf2Theme ?? null,
      inf3Orig: evalRes.inf3Orig ?? null,
      inf3Theme: evalRes.inf3Theme ?? null,
      inf1Score: evalRes.inf1Score ?? null,
      inf2Score: evalRes.inf2Score ?? null,
      inf3Score: evalRes.inf3Score ?? null,
      atsScore: evalRes.atsScore ?? null,
      asasScore: validatedAsasScore ?? null,
      raportAverage: evalRes.raportAverage ?? null,
      infographicDescription: evalRes.infographicDescription || '',
      deadlineSummary: evalRes.deadlineSummary || 'Belum ada pengumpulan.',
      primaryLink: evalRes.primaryLink || null,
      workTypeSummary: evalRes.workTypeSummary || 'Tidak Ada',
      latestUploadDateWIB: evalRes.latestUploadDateWIB || null,
      zeroReasonSummary: evalRes.zeroReasonSummary || null,
      verificationNoteSummary: evalRes.verificationNoteSummary || null,
      version: nextVersion,
      updatedAtWIB: now,
    }));

    // Update submissions under this student (preserving rubricSnapshot, criterionScores, rawAi* from Firestore)
    for (const sub of syncedSubs) {
      const subId = sanitizeDocId(sub.id || crypto.randomUUID());
      const subRef = matchedDoc.ref.collection('submissions').doc(subId);
      tx.set(
        subRef,
        cleanDoc({
          ...sanitizeSubmissionForStorage(sub),
          id: subId,
          version: nextVersion,
        }),
        { merge: true }
      );

      const newCandidates = newlyAddedCandidatesBySubId.get(sub.id) || [];
      for (const cand of newCandidates) {
        const candId = sanitizeDocId(
          cand.rawValue ? `${cand.source}_${cand.rawValue}` : crypto.randomUUID()
        );
        const candRef = subRef.collection('timestampCandidates').doc(candId);
        tx.set(
          candRef,
          {
            ...cand,
            candidateId: candId,
            createdAtWIB: now,
          },
          { merge: true }
        );
      }
    }

    const oldAsas = oldData.asasScore ?? null;
    const asasChanged = oldAsas !== validatedAsasScore;
    const actionType =
      changeSource === 'unmatched_assignment'
        ? 'unmatched_assignment'
        : timestampUpdatedCount > 0 && asasChanged
        ? 'timestamp_and_asas_verification'
        : timestampUpdatedCount > 0
        ? 'timestamp_verification'
        : asasChanged
        ? 'asas_score_update'
        : 'recalculate';

    const defaultReason =
      actionType === 'asas_score_update'
        ? 'Pembaruan Nilai ASAS oleh guru.'
        : actionType === 'recalculate'
        ? 'Hitung ulang otoritatif server.'
        : 'Verifikasi manual waktu pengumpulan/nilai oleh guru.';

    // Append-only audit log
    const logId = crypto.randomUUID();
    const logRef = classRef.collection('verificationAuditLogs').doc(logId);
    tx.set(logRef, {
      logId,
      actorUid,
      verifiedByUid: actorUid,
      classId,
      studentKey,
      studentName: trimmedStudent,
      actionType,
      changeSource,
      idempotencyKey: idempotencyKey || logId,
      previousVersion: currentVersion,
      newVersion: nextVersion,
      previousValueJson: JSON.stringify({
        asasScore: oldAsas,
        inf1Score: oldData.inf1Score ?? null,
        inf2Score: oldData.inf2Score ?? null,
        inf3Score: oldData.inf3Score ?? null,
        atsScore: oldData.atsScore ?? null,
        raportAverage: oldData.raportAverage ?? null,
        deadlineSummary: oldData.deadlineSummary ?? '',
        submissions: previousSubsSummary,
      }),
      newValueJson: JSON.stringify({
        asasScore: validatedAsasScore,
        inf1Score: evalRes.inf1Score ?? null,
        inf2Score: evalRes.inf2Score ?? null,
        inf3Score: evalRes.inf3Score ?? null,
        atsScore: evalRes.atsScore ?? null,
        raportAverage: evalRes.raportAverage ?? null,
        deadlineSummary: evalRes.deadlineSummary,
        submissions: syncedSubs.map(buildAuditSubmissionSummary),
        ignoredClientFields: Array.from(detectedIgnoredFields),
      }),
      verifiedAtWIB: now,
      reason: cleanReason || defaultReason,
    });

    // Update class header version
    tx.update(classRef, {
      version: nextVersion,
      updatedAtWIB: now,
      lastUpdatedByUid: actorUid,
    });

    // Save idempotency key if provided
    if (idempotencyKey) {
      const keyHash = crypto.createHash('sha256').update(idempotencyKey).digest('hex');
      const keyRef = classRef.collection('idempotencyKeys').doc(keyHash);
      tx.set(keyRef, {
        keyHash,
        actorUid,
        payloadHash,
        status: 'completed',
        createdAtWIB: now,
        expiresAtMs: Date.now() + 24 * 60 * 60 * 1000,
      });
    }

    return nextVersion;
  });

  // Reload the authoritative full class assessment to return to client
  const fresh = await loadSingleClassAssessment(actorUid, trimmedClass);
  fresh.version = txResult;

  if (idempotencyKey) {
    const keyHash = crypto.createHash('sha256').update(idempotencyKey).digest('hex');
    const keyRef = classRef.collection('idempotencyKeys').doc(keyHash);
    await keyRef.update({
      responseSnapshotJson: JSON.stringify(fresh),
    }).catch(() => {});
  }

  return fresh;
}

// ---------------------------------------------------------------------------
// 5. Upload Reports & Unmatched Submissions
// ---------------------------------------------------------------------------

export async function saveUploadReports(
  actorUid: string,
  reports: UploadedFileReport[]
): Promise<void> {
  const db = getAdminFirestore();
  const batch = db.batch();
  for (const r of reports) {
    const reportRef = db.collection(`workspaces/${actorUid}/uploadReports`).doc(r.id);
    batch.set(reportRef, {
      ...r,
      detailsJson: JSON.stringify(r.details || []),
      classesDetectedJson: JSON.stringify(r.classesDetected || []),
    });
  }
  await batch.commit();
}

export async function loadUploadReports(actorUid: string): Promise<UploadedFileReport[]> {
  const db = getAdminFirestore();
  const snap = await db.collection(`workspaces/${actorUid}/uploadReports`).get();
  return snap.docs.map((d) => {
    const data = d.data();
    return {
      id: d.id,
      fileName: String(data.fileName || ''),
      fileSize: Number(data.fileSize || 0),
      fileType: String(data.fileType || 'FILE'),
      role: data.role || 'assignment',
      status: data.status || 'success',
      summary: String(data.summary || ''),
      details: data.detailsJson ? JSON.parse(data.detailsJson) : undefined,
      classesDetected: data.classesDetectedJson ? JSON.parse(data.classesDetectedJson) : undefined,
      studentsDetected: data.studentsDetected ? Number(data.studentsDetected) : undefined,
      submissionsDetected: data.submissionsDetected ? Number(data.submissionsDetected) : undefined,
      uploadedAtWIB: String(data.uploadedAtWIB || ''),
    };
  });
}

export async function saveUnmatchedSubmissions(
  actorUid: string,
  unmatched: SubmissionItem[]
): Promise<void> {
  if (unmatched.length === 0) return;
  const db = getAdminFirestore();
  const batch = db.batch();
  const now = formatNowWIB();
  for (const u of unmatched) {
    const cleanU = sanitizeSubmissionForStorage(u);
    const docRef = db.collection(`workspaces/${actorUid}/unmatchedSubmissions`).doc(u.id);
    batch.set(
      docRef,
      cleanDoc({
        ...cleanU,
        submissionId: u.id,
        sourceFileName: u.sourceFileName,
        studentNameRaw: u.studentNameRaw,
        className: u.className,
        infographicIndex: u.infographicIndex,
        originalityScore: u.originalityScore ?? null,
        themeRelevanceScore: u.themeRelevanceScore ?? null,
        sourceUrl: u.sourceUrl || '',
        contentType: u.contentType,
        workType: u.workType || 'infographic',
        status: 'pending',
        createdAtWIB: now,
      })
    );
  }
  await batch.commit();
}

export async function loadUnmatchedSubmissions(actorUid: string): Promise<SubmissionItem[]> {
  const db = getAdminFirestore();
  const snap = await db
    .collection(`workspaces/${actorUid}/unmatchedSubmissions`)
    .where('status', '==', 'pending')
    .get();
  return snap.docs.map((d) => {
    const data = d.data();
    return {
      id: d.id,
      submissionId: data.submissionId ? String(data.submissionId) : d.id,
      actorUid: data.actorUid ? String(data.actorUid) : undefined,
      sourceFileName: String(data.sourceFileName || ''),
      studentNameRaw: String(data.studentNameRaw || ''),
      matchedStudentName: null,
      className: String(data.className || ''),
      infographicIndex: Number(data.infographicIndex || 1) as 1 | 2 | 3,
      submissionTimestampWIB: data.submissionTimestampWIB ?? null,
      timestampDisplayWIB: data.timestampDisplayWIB || 'Perlu Verifikasi',
      timestampSource: data.timestampSource || 'missing',
      contentType: data.contentType || 'image',
      workType: data.workType || 'infographic',
      sourceUrl: data.sourceUrl || undefined,
      accessibilityStatus: data.accessibilityStatus || 'unverified',
      accessibilityNote: data.accessibilityNote || 'Karya belum dihubungkan ke siswa.',
      originalityScore: data.originalityScore ?? null,
      themeRelevanceScore: data.themeRelevanceScore ?? null,
      rawAiOriginalityScore: data.rawAiOriginalityScore ?? data.originalityScore ?? null,
      rawAiThemeRelevanceScore: data.rawAiThemeRelevanceScore ?? data.themeRelevanceScore ?? null,
      eligibilityStatus: data.eligibilityStatus || 'empty_not_verified',
      deadlineNote: data.deadlineNote || 'Menunggu penugasan ke daftar siswa.',
      aiFeedback: data.aiFeedback || 'Tugas belum dipetakan ke siswa.',
      rubricId: data.rubricId ? String(data.rubricId) : undefined,
      rubricVersion: data.rubricVersion !== undefined ? Number(data.rubricVersion) : undefined,
      rubricSnapshot: data.rubricSnapshot ?? undefined,
      criterionScores: Array.isArray(data.criterionScores) ? data.criterionScores : undefined,
      reasoning: data.reasoning ? String(data.reasoning) : undefined,
      evidence: data.evidence ? String(data.evidence) : undefined,
      weightedTotal: data.weightedTotal !== undefined ? Number(data.weightedTotal) : undefined,
      finalScore: data.finalScore !== undefined ? data.finalScore : undefined,
      gradedAt: data.gradedAt ? String(data.gradedAt) : undefined,
    };
  });
}

export async function assignUnmatchedSubmissionToStudent(
  actorUid: string,
  submissionId: string,
  targetClass: string,
  targetStudentName: string
): Promise<ClassAssessment> {
  const db = getAdminFirestore();
  const unmatchedRef = db.collection(`workspaces/${actorUid}/unmatchedSubmissions`).doc(submissionId);
  const snap = await unmatchedRef.get();
  if (!snap.exists) {
    throw new NotFoundError(`Karya tidak cocok ID '${submissionId}' tidak ditemukan.`);
  }

  const uData = snap.data()!;
  const newSub: SubmissionItem = {
    id: submissionId,
    submissionId: uData.submissionId ? String(uData.submissionId) : submissionId,
    actorUid: uData.actorUid ? String(uData.actorUid) : actorUid,
    sourceFileName: String(uData.sourceFileName || ''),
    studentNameRaw: String(uData.studentNameRaw || ''),
    matchedStudentName: targetStudentName,
    className: targetClass,
    infographicIndex: Number(uData.infographicIndex || 1) as 1 | 2 | 3,
    submissionTimestampWIB: uData.submissionTimestampWIB ?? null,
    timestampDisplayWIB: uData.timestampDisplayWIB || 'Perlu Verifikasi',
    timestampSource: uData.timestampSource || 'missing',
    contentType: uData.contentType || 'image',
    workType: uData.workType || 'infographic',
    sourceUrl: uData.sourceUrl || undefined,
    accessibilityStatus: uData.accessibilityStatus || 'unverified',
    accessibilityNote: uData.accessibilityNote || 'Ditugaskan manual dari daftar belum cocok.',
    originalityScore: uData.originalityScore ?? null,
    themeRelevanceScore: uData.themeRelevanceScore ?? null,
    rawAiOriginalityScore: uData.rawAiOriginalityScore ?? uData.originalityScore ?? null,
    rawAiThemeRelevanceScore: uData.rawAiThemeRelevanceScore ?? uData.themeRelevanceScore ?? null,
    eligibilityStatus: uData.eligibilityStatus || 'empty_not_verified',
    deadlineNote: uData.deadlineNote || 'Ditugaskan ke siswa. Harap periksa waktu pengumpulan.',
    aiFeedback: uData.aiFeedback || 'Karya ditugaskan manual oleh guru.',
    rubricId: uData.rubricId ? String(uData.rubricId) : undefined,
    rubricVersion: uData.rubricVersion !== undefined ? Number(uData.rubricVersion) : undefined,
    rubricSnapshot: uData.rubricSnapshot ?? undefined,
    criterionScores: Array.isArray(uData.criterionScores) ? uData.criterionScores : undefined,
    reasoning: uData.reasoning ? String(uData.reasoning) : undefined,
    evidence: uData.evidence ? String(uData.evidence) : undefined,
    weightedTotal: uData.weightedTotal !== undefined ? Number(uData.weightedTotal) : undefined,
    finalScore: uData.finalScore !== undefined ? uData.finalScore : undefined,
    gradedAt: uData.gradedAt ? String(uData.gradedAt) : undefined,
  };

  const classAssessment = await loadSingleClassAssessment(actorUid, targetClass);
  const targetStudent = classAssessment.students.find((s) => s.name === targetStudentName);
  if (!targetStudent) {
    throw new NotFoundError(`Siswa '${targetStudentName}' tidak ditemukan di kelas '${targetClass}'.`);
  }

  const freshAssessment = await recalculateStudentInWorkspace({
    actorUid,
    className: targetClass,
    studentName: targetStudentName,
    updatedAsasScore: targetStudent.asasScore ?? null,
    changeSource: 'unmatched_assignment',
    internalAuthoritativeNewSubmission: newSub,
    verificationReason: `Penugasan karya belum cocok (${uData.sourceFileName}) ke siswa ${targetStudentName}.`,
  });

  // Mark unmatched submission as assigned
  await unmatchedRef.update({
    status: 'assigned',
    assignedToClassId: sanitizeDocId(targetClass),
    assignedToStudentName: targetStudentName,
    assignedAtWIB: formatNowWIB(),
  });

  return freshAssessment;
}

// ---------------------------------------------------------------------------
// 6. Bootstrap Full Workspace State
// ---------------------------------------------------------------------------

export async function bootstrapWorkspace(actorUid: string) {
  await touchWorkspace(actorUid);
  const [rostersData, assessments, uploadReports, unmatchedSubmissions] = await Promise.all([
    loadRosters(actorUid),
    loadAssessments(actorUid),
    loadUploadReports(actorUid),
    loadUnmatchedSubmissions(actorUid),
  ]);

  return {
    actorUid,
    rosters: rostersData.rosters,
    templateMeta: rostersData.templateMeta,
    assessments,
    uploadReports,
    unmatchedSubmissions,
  };
}
