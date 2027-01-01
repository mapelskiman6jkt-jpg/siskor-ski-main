import crypto from 'node:crypto';
import fs from 'node:fs';
import express from 'express';
import multer from 'multer';
import JSZip from 'jszip';
import path from 'path';
import { fileURLToPath } from 'url';
import dotenv from 'dotenv';
import type {
  ClassAssessment,
  ClassRoster,
  ExportFormat,
  ExportVersion,
  ManualSubmissionTimestampPatch,
  TemplateSchema,
  UploadedFileReport,
} from './shared/types.ts';
import {
  requireAuth,
  acquireGradingLock,
  releaseGradingLock,
} from './server/authMiddleware.ts';
import { parseRosterAndTemplateFiles } from './server/parsers.ts';
import {
  processAndGradeAssignments,
  processAsasFiles,
} from './server/assessmentEngine.ts';
import { preprocessFilesForPptx } from './server/pptxParser.ts';
import { processAssignmentsWithCustomRubric } from './server/customRubricAssignmentRouter.ts';
import { auditAssessmentDesignSimilarity } from './server/designSimilarityEngine.ts';
import { buildEnhancedExportPayload } from './server/customRubricExportEnhancer.ts';
import { formatNowWIB } from './server/deadlineEngine.ts';
import { processTeacherAiCommand } from './server/aiCommandEngine.ts';
import { AllKeysExhaustedError } from './server/geminiKeyManager.ts';
import {
  BadRequestError as RubricBadRequestError,
  ConflictError,
  ForbiddenError as RubricForbiddenError,
  NotFoundError,
  deleteSchoolRubric,
  loadRubricsForTenant,
  loadSingleRubricForTenant,
  saveSchoolRubricWithVersionCheck,
} from './server/rubricStore.ts';
import {
  BadRequestError,
  VersionConflictError,
  assignUnmatchedSubmissionInWorkspace,
  bootstrapWorkspace,
  clearSubmissionsForClasses,
  deleteClassFromWorkspace,
  deleteSingleSubmissionFromStudent,
  deleteUploadReportAndReset,
  loadAllAssessments,
  loadAllRosters,
  loadSingleClassAssessment,
  loadSingleStudentDetail,
  recalculateStudentWithAudit,
  saveAssessments,
  saveRosters,
  saveTemplateMeta,
  saveUnmatchedSubmissions,
  saveUploadReports,
} from './server/workspaceStore.ts';
import {
  cancelWorkspaceJob,
  clearCompletedWorkspaceJobs,
  enqueueAssignmentJobs,
  getWorkspaceJobsSnapshot,
  runSingleSubmissionReplacement,
} from './server/jobQueueManager.ts';
import {
  createSchoolBankQuestion,
  deleteSchoolBankQuestion,
  getSchoolBankQuestion,
  listSchoolBankQuestions,
  SchoolQuestionBankBadRequestError,
  SchoolQuestionBankConflictError,
  SchoolQuestionBankForbiddenError,
  SchoolQuestionBankNotFoundError,
  updateSchoolBankQuestion,
} from './server/schoolQuestionBankStore.ts';
import { parseQuestionBankImport } from './server/questionBankImport.ts';
import {
  beginGoogleOAuth,
  completeGoogleOAuth,
  disconnectGoogle,
  getGoogleIntegrationStatus,
} from './server/googleIntegrationStore.ts';
import { getGoogleAccessToken } from './server/googleIntegrationStore.ts';
import { registerSchoolTenantRoutes } from './server/schoolTenantService.ts';
import { requireTenantContext, requireTenantRole } from './server/tenantContext.ts';
import { previewSchoolRosterImport } from './server/schoolRosterImportPreview.ts';
import { createPrivateUploadIntentRecord, finalizePrivateUploadIntent, PrivateUploadIntentError } from './server/privateUploadIntentStore.ts';
import { enqueueFinalizedUploadForIntake, UploadIntakeQueueError } from './server/uploadIntakeQueue.ts';
import { getDurableJob, recoverExpiredDurableJobs } from './server/durableQueueStore.ts';
import { runDurableWorkerCycle } from './server/durableGradingWorker.ts';
import { dispatchDueDurableWork } from './server/durableWorkerDispatcher.ts';
import { createGradingAssignment, GradingAssignmentError } from './server/gradingAssignmentStore.ts';
import { publishApprovedRosterImport, RosterPublishError } from './server/schoolRosterPublish.ts';
import { issueStudentActivationCode, redeemStudentActivationCode, StudentActivationError } from './server/studentActivationService.ts';
import { getAdminFirestore } from './server/firebaseAdmin.ts';
import { loadTenantStudentDetail, StudentAssessmentAccessError } from './server/studentAssessmentAccess.ts';
import { createPendingRosterImport, listPendingRosterImports, getRosterImportDetail, correctPendingRosterImport, decideRosterImport, RosterImportRequestError } from './server/schoolRosterImportStore.ts';

dotenv.config();
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const app = express();
const PORT = Number(process.env.PORT) || 3000;

// Netlify rewrites /api/* to /.netlify/functions/api/:splat.
// Normalize that internal function path back to the Express /api route prefix.
app.use((req, _res, next) => {
  const functionPrefix = '/.netlify/functions/api';
  if (req.url === functionPrefix || req.url.startsWith(functionPrefix + '/')) {
    req.url = '/api' + req.url.slice(functionPrefix.length);
  }
  next();
});

// Universal CORS & Preflight handling
app.use((req, res, next) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Origin, X-Requested-With, Content-Type, Accept, Authorization');
  if (req.method === 'OPTIONS') {
    res.sendStatus(204);
    return;
  }
  next();
});

app.use(express.json({ limit: '100mb' }));
app.use(express.urlencoded({ extended: true, limit: '100mb' }));

// Legacy multipart uploads remain available for the existing teacher UI, but are
// bounded per file, per request, and by file count. Large/mass submissions must
// use the private-upload intent -> signed object PUT -> /api/uploads/submit flow.
const LEGACY_UPLOAD_MAX_FILE_BYTES = 25 * 1024 * 1024;
const LEGACY_UPLOAD_MAX_TOTAL_BYTES = 100 * 1024 * 1024;
const LEGACY_UPLOAD_MAX_FILES = 10;
const legacyUploadBytes = Symbol('siskorLegacyUploadBytes');

type LegacyUploadRequest = Express.Request & { [legacyUploadBytes]?: number };

const boundedMemoryStorage: multer.StorageEngine = {
  _handleFile(req, file, callback) {
    const uploadReq = req as LegacyUploadRequest;
    const chunks: Buffer[] = [];
    let fileBytes = 0;
    let finished = false;
    const finish = (error?: Error | null, info?: Partial<Express.Multer.File>) => {
      if (finished) return;
      finished = true;
      callback(error || null, info);
    };

    file.stream.on('data', (chunk: Buffer | string) => {
      const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      fileBytes += bytes.length;
      const totalBytes = (uploadReq[legacyUploadBytes] || 0) + bytes.length;
      if (fileBytes > LEGACY_UPLOAD_MAX_FILE_BYTES || totalBytes > LEGACY_UPLOAD_MAX_TOTAL_BYTES) {
        const error = Object.assign(
          new Error(
            totalBytes > LEGACY_UPLOAD_MAX_TOTAL_BYTES
              ? 'Total ukuran unggahan lama maksimal 100 MB per permintaan. Gunakan unggah privat untuk berkas yang lebih besar.'
              : 'Ukuran setiap berkas unggahan lama maksimal 25 MB. Gunakan unggah privat untuk berkas yang lebih besar.'
          ),
          { code: 'LIMIT_FILE_SIZE' }
        );
        file.stream.destroy(error);
        finish(error);
        return;
      }
      uploadReq[legacyUploadBytes] = totalBytes;
      chunks.push(bytes);
    });
    file.stream.on('error', (error) => finish(error));
    file.stream.on('end', () => {
      if (finished) return;
      finish(null, { buffer: Buffer.concat(chunks, fileBytes), size: fileBytes });
    });
  },
  _removeFile(req, file, callback) {
    const uploadReq = req as LegacyUploadRequest;
    const size = Number(file.size || 0);
    uploadReq[legacyUploadBytes] = Math.max(0, (uploadReq[legacyUploadBytes] || 0) - size);
    file.buffer = Buffer.alloc(0);
    callback(null);
  },
};

const upload = multer({
  storage: boundedMemoryStorage,
  limits: {
    fileSize: LEGACY_UPLOAD_MAX_FILE_BYTES,
    files: LEGACY_UPLOAD_MAX_FILES,
    fields: 100,
    parts: LEGACY_UPLOAD_MAX_FILES + 100,
    fieldSize: 2 * 1024 * 1024,
  },
});

// ---------------------------------------------------------------------------
// Health & Public Status Endpoint
// ---------------------------------------------------------------------------
app.get('/api/health', (_req, res) => {
  // Public health response intentionally excludes provider-key configuration,
  // quota/rotation counters, and claims about tenant authorization.
  res.json({
    ok: true,
    timezone: 'Asia/Jakarta (WIB / UTC+7)',
    serverTimeWIB: formatNowWIB(),
  });
});

// Google OAuth callback is intentionally public: Google redirects here without
// the Firebase bearer token. A one-time, short-lived state binds it to one UID.
app.get('/api/integrations/google/callback', async (req, res) => {
  const appUrl = process.env.APP_PUBLIC_URL?.trim();
  if (!appUrl) {
    res.status(503).send('APP_PUBLIC_URL belum dikonfigurasi pada server.');
    return;
  }
  try {
    if (req.query.error) {
      const target = new URL(appUrl);
      target.searchParams.set('google_connection', 'error');
      target.searchParams.set('reason', String(req.query.error).slice(0, 80));
      res.redirect(target.toString());
      return;
    }
    await completeGoogleOAuth(String(req.query.state || ''), String(req.query.code || ''));
    const target = new URL(appUrl);
    target.searchParams.set('google_connection', 'success');
    // The UID is intentionally not exposed in the browser redirect URL.
    res.redirect(target.toString());
  } catch (err: any) {
    const target = new URL(appUrl);
    target.searchParams.set('google_connection', 'error');
    target.searchParams.set('reason', String(err?.message || 'oauth_failed').slice(0, 160));
    res.redirect(target.toString());
  }
});


// Independent scheduler entry point. It is intentionally registered before Firebase
// user authentication: only a high-entropy server-to-server bearer secret can call it.
app.post('/api/internal/durable-worker', async (req, res) => {
  const configuredSecret = process.env.DURABLE_WORKER_SECRET?.trim() || '';
  if (configuredSecret.length < 32) {
    res.status(503).json({ ok: false, error: 'Durable worker scheduler belum dikonfigurasi.' });
    return;
  }
  const authorization = req.headers.authorization || '';
  const supplied = authorization.startsWith('Bearer ') ? authorization.slice(7).trim() : '';
  const expectedBytes = Buffer.from(configuredSecret, 'utf8');
  const suppliedBytes = Buffer.from(supplied, 'utf8');
  const valid = suppliedBytes.length === expectedBytes.length &&
    crypto.timingSafeEqual(suppliedBytes, expectedBytes);
  if (!valid) {
    res.status(401).json({ ok: false, error: 'Kredensial worker tidak sah.' });
    return;
  }
  try {
    const result = await dispatchDueDurableWork({ maxWorkspaces: 25, maxJobsPerWorkspace: 5 });
    res.status(200).json({ ok: true, data: result });
  } catch (err: any) {
    console.error('Durable worker scheduled dispatch failed:', err);
    res.status(500).json({ ok: false, error: 'Dispatcher worker gagal; antrean tetap tersimpan dan dapat dicoba kembali.' });
  }
});

// ---------------------------------------------------------------------------
// Workspace Authentication & Isolation Middleware for all /api/* routes
// ---------------------------------------------------------------------------
app.use('/api', requireAuth);

// This route exists only in automated tests and exercises the exact production
// Multer guardrail middleware without invoking grading, Drive, or persistence.
if (process.env.NODE_ENV === 'test') {
  app.post('/api/__test/legacy-upload-guardrails', upload.array('files'), (req, res) => {
    const files = (req.files as Express.Multer.File[] | undefined) || [];
    res.status(200).json({ ok: true, fileCount: files.length, totalBytes: files.reduce((sum, file) => sum + file.size, 0) });
  });
}
registerSchoolTenantRoutes(app);

// School roster import preview is deliberately read-only. It accepts roster
// rows supplied by an authenticated School Admin, but never writes or migrates
// data and never issues student activation codes.
app.post(
  '/api/school-roster/preview',
  requireTenantContext,
  requireTenantRole('school_admin'),
  (req, res) => {
    const preview = previewSchoolRosterImport(req.body?.rosters);
    res.status(200).json(preview);
  }
);

// Persist a bounded, immutable review snapshot. This does not approve or
// publish roster rows and cannot modify legacy teacher workspaces.
app.post(
  '/api/school-roster/imports',
  requireTenantContext,
  requireTenantRole('school_admin'),
  async (req, res) => {
    try {
      const preview = previewSchoolRosterImport(req.body?.rosters);
      if (!preview.classes.length || preview.errors.length) {
        res.status(400).json({ ok: false, error: 'Roster kosong atau struktur berkas tidak dapat diproses.', preview });
        return;
      }
      const result = await createPendingRosterImport({
        schoolId: req.tenantContext!.schoolId,
        actorUid: req.tenantContext!.uid,
        idempotencyKey: String(req.body?.idempotencyKey || ''),
        preview,
      });
      res.status(result.alreadyCreated ? 200 : 201).json({ ok: true, data: result });
    } catch (err: any) {
      const status = err instanceof RosterImportRequestError ? err.statusCode : 500;
      res.status(status).json({ ok: false, error: err?.message || 'Gagal menyimpan paket pemeriksaan roster.' });
    }
  }
);

app.get(
  '/api/school-roster/imports',
  requireTenantContext,
  requireTenantRole('school_admin'),
  async (req, res) => {
    try {
      const data = await listPendingRosterImports(req.tenantContext!.schoolId);
      res.json({ ok: true, data });
    } catch (err: any) {
      res.status(500).json({ ok: false, error: err?.message || 'Gagal memuat daftar pemeriksaan roster.' });
    }
  }
);

app.get(
  '/api/school-roster/imports/:importId',
  requireTenantContext,
  requireTenantRole('school_admin'),
  async (req, res) => {
    try {
      const data = await getRosterImportDetail(req.tenantContext!.schoolId, req.params.importId);
      res.json({ ok: true, data });
    } catch (err: any) {
      const status = err instanceof RosterImportRequestError ? err.statusCode : 500;
      res.status(status).json({ ok: false, error: err?.message || 'Gagal memuat detail impor roster.' });
    }
  }
);

app.post(
  '/api/school-roster/imports/:importId/corrections',
  requireTenantContext,
  requireTenantRole('school_admin'),
  async (req, res) => {
    try {
      const data = await correctPendingRosterImport({
        schoolId: req.tenantContext!.schoolId,
        actorUid: req.tenantContext!.uid,
        importId: req.params.importId,
        expectedRevision: Number.isSafeInteger(req.body?.expectedRevision) ? req.body.expectedRevision : -1,
        rosters: req.body?.rosters,
      });
      res.json({ ok: true, data });
    } catch (err: any) {
      const status = err instanceof RosterImportRequestError ? err.statusCode : 500;
      res.status(status).json({ ok: false, error: err?.message || 'Gagal menyimpan koreksi roster.' });
    }
  }
);



// Publish the first approved roster into canonical school-scoped records.
// This is deliberately separate from approval and never creates student accounts.
app.post(
  '/api/school-roster/imports/:importId/publish',
  requireTenantContext,
  requireTenantRole('school_admin'),
  async (req, res) => {
    try {
      const result = await publishApprovedRosterImport({
        schoolId: req.tenantContext!.schoolId,
        actorUid: req.tenantContext!.uid,
        importId: req.params.importId,
      });
      res.status(result.alreadyPublished ? 200 : 201).json({ ok: true, data: result });
    } catch (err: any) {
      const status = err instanceof RosterPublishError ? err.statusCode : 500;
      res.status(status).json({ ok: false, error: err?.message || 'Gagal menerbitkan roster sekolah.' });
    }
  }
);

app.get('/api/school-roster/students/activation-candidates', requireTenantContext, requireTenantRole('school_admin'), async (req, res) => {
  try {
    const db = getAdminFirestore();
    const snapshot = await db.collection('schools').doc(req.tenantContext!.schoolId)
      .collection('students').where('status', '==', 'active').limit(500).get();
    const data = snapshot.docs
      .map((doc) => {
        const row = doc.data();
        return {
          studentId: doc.id,
          displayName: String(row.displayName || ''),
          className: String(row.className || ''),
          activationStatus: String(row.activationStatus || 'not_activated'),
          identityStatus: String(row.identityStatus || 'manual_identity_verification_required'),
        };
      })
      .filter((row) => row.activationStatus !== 'activated')
      .sort((a, b) => a.className.localeCompare(b.className, 'id') || a.displayName.localeCompare(b.displayName, 'id'));
    res.json({ ok: true, data });
  } catch (err: any) {
    res.status(500).json({ ok: false, error: err?.message || 'Gagal memuat daftar siswa untuk aktivasi.' });
  }
});

app.post('/api/school-roster/students/:studentId/activation-code', requireTenantContext, requireTenantRole('school_admin'), async (req, res) => {
  try {
    const result = await issueStudentActivationCode({
      schoolId: req.tenantContext!.schoolId, actorUid: req.tenantContext!.uid,
      studentId: req.params.studentId, confirmRosterIdentity: req.body?.confirmRosterIdentity === true,
    });
    res.status(201).json({ ok: true, data: result });
  } catch (err: any) {
    const status = err instanceof StudentActivationError ? err.statusCode : 500;
    res.status(status).json({ ok: false, error: err?.message || 'Gagal menerbitkan kode aktivasi siswa.' });
  }
});
app.post('/api/student-activation/redeem', async (req, res) => {
  try {
    if (req.actorIsVerifiedHuman !== true) {
      res.status(403).json({ ok: false, error: 'Hubungkan akun Google dengan email terverifikasi sebelum aktivasi.' }); return;
    }
    const result = await redeemStudentActivationCode({ uid: req.actorUid!, code: String(req.body?.code || '') });
    res.json({ ok: true, data: result });
  } catch (err: any) {
    const status = err instanceof StudentActivationError ? err.statusCode : 500;
    res.status(status).json({ ok: false, error: err?.message || 'Gagal mengaktifkan akun siswa.' });
  }
});

app.post(
  '/api/school-roster/imports/:importId/decision',
  requireTenantContext,
  requireTenantRole('school_admin'),
  async (req, res) => {
    try {
      const decision = req.body?.decision;
      if (decision !== 'approved' && decision !== 'rejected') {
        res.status(400).json({ ok: false, error: 'Keputusan harus approved atau rejected.' });
        return;
      }
      const data = await decideRosterImport({
        schoolId: req.tenantContext!.schoolId,
        actorUid: req.tenantContext!.uid,
        importId: req.params.importId,
        decision,
        reason: typeof req.body?.reason === 'string' ? req.body.reason : '',
      });
      res.json({ ok: true, data });
    } catch (err: any) {
      const status = err instanceof RosterImportRequestError ? err.statusCode : 500;
      res.status(status).json({ ok: false, error: err?.message || 'Gagal menyimpan keputusan pemeriksaan.' });
    }
  }
);

// Per-user Google OAuth connection management. Tokens are encrypted at rest
// and scoped to the verified Firebase UID by googleIntegrationStore.
app.get('/api/integrations/google/connect', async (req, res) => {
  try {
    const authorizationUrl = await beginGoogleOAuth(req.actorUid!, req.actorEmail);
    res.json({ authorizationUrl });
  } catch (err: any) {
    res.status(503).json({ error: err?.message || 'Konfigurasi OAuth Google belum siap.' });
  }
});

app.get('/api/integrations/google/status', async (req, res) => {
  try {
    res.json(await getGoogleIntegrationStatus(req.actorUid!));
  } catch (err: any) {
    res.status(500).json({ error: err?.message || 'Gagal memeriksa koneksi Google.' });
  }
});

app.delete('/api/integrations/google', async (req, res) => {
  try {
    await disconnectGoogle(req.actorUid!);
    res.json({ ok: true });
  } catch (err: any) {
    res.status(500).json({ error: err?.message || 'Gagal memutus koneksi Google.' });
  }
});


// ---------------------------------------------------------------------------
// Workspace State & Bootstrap Endpoints
// ---------------------------------------------------------------------------
app.get('/api/workspace/bootstrap', async (req, res) => {
  try {
    const uid = req.actorUid!;
    const data = await bootstrapWorkspace(uid);
    res.json(data);
  } catch (err: any) {
    res.status(500).json({ error: err?.message || 'Gagal memuat ruang kerja.' });
  }
});

app.get(
  '/api/workspace/assessments/:className/students/:studentKey',
  requireTenantContext,
  requireTenantRole('teacher', 'school_admin'),
  async (req, res) => {
    try {
      const student = await loadTenantStudentDetail(
        req.tenantContext!,
        req.params.className,
        req.params.studentKey,
      );
      if (!student) {
        res.status(404).json({ error: 'Data siswa tidak ditemukan pada kelas sekolah ini.' });
        return;
      }
      res.json({ student });
    } catch (err: any) {
      const status = err instanceof StudentAssessmentAccessError
        ? err.statusCode
        : Number(err?.statusCode) || 500;
      res.status(status).json({
        error: err?.message || 'Gagal memuat rincian siswa.',
      });
    }
  },
);

app.delete('/api/workspace/classes/:classId', async (req, res) => {
  try {
    const uid = req.actorUid!;
    await deleteClassFromWorkspace(uid, req.params.classId);
    const fresh = await bootstrapWorkspace(uid);
    res.json(fresh);
  } catch (err: any) {
    res.status(500).json({ error: err?.message || 'Gagal menghapus kelas.' });
  }
});

app.delete('/api/workspace/reports/:reportId', async (req, res) => {
  try {
    const uid = req.actorUid!;
    const resetMode = req.query.resetMode as
      | 'roster_template'
      | 'assignment'
      | 'asas'
      | undefined;
    await deleteUploadReportAndReset(uid, req.params.reportId, resetMode);
    const fresh = await bootstrapWorkspace(uid);
    res.json(fresh);
  } catch (err: any) {
    res
      .status(500)
      .json({ error: err?.message || 'Gagal menghapus dokumen laporan.' });
  }
});

// ---------------------------------------------------------------------------
// Background Job Queue & 10-Key Rotation Monitoring Endpoints
// ---------------------------------------------------------------------------
app.get('/api/jobs', async (req, res) => {
  try {
    const uid = req.actorUid!;
    const snapshot = await getWorkspaceJobsSnapshot(uid);
    res.json(snapshot);
  } catch (err: any) {
    res.status(500).json({ error: err?.message || 'Gagal memuat status antrean penilaian.' });
  }
});

// Private object upload is a separate staged path. It does not yet enqueue grading.
app.post('/api/uploads/intents', requireTenantContext, requireTenantRole('teacher'), async (req, res) => {
  try {
    const uid = req.actorUid!;
    const intent = await createPrivateUploadIntentRecord({
      uid,
      originalName: req.body?.originalName,
      contentType: req.body?.contentType,
      sizeBytes: req.body?.sizeBytes,
      sha256: req.body?.sha256,
    });
    res.status(201).json(intent);
  } catch (err: any) {
    const status = err instanceof PrivateUploadIntentError ? err.statusCode : 500;
    res.status(status).json({ error: err?.message || 'Gagal membuat izin unggah privat.' });
  }
});

app.post('/api/uploads/finalize', requireTenantContext, requireTenantRole('teacher'), async (req, res) => {
  try {
    const uid = req.actorUid!;
    if (typeof req.body?.objectKey !== 'string') {
      res.status(400).json({ error: 'Object key wajib diisi.' });
      return;
    }
    const result = await finalizePrivateUploadIntent({ uid, objectKey: req.body.objectKey });
    res.status(200).json({
      status: 'finalized',
      duplicate: result.duplicate,
      file: {
        objectKey: result.file.objectKey,
        originalName: result.file.originalName,
        contentType: result.file.contentType,
        sizeBytes: result.file.sizeBytes,
        sha256: result.file.sha256,
        finalizedAtMs: result.file.finalizedAtMs,
      },
    });
  } catch (err: any) {
    const status = err instanceof PrivateUploadIntentError ? err.statusCode : 500;
    res.status(status).json({ error: err?.message || 'Gagal memfinalisasi unggahan privat.' });
  }
});

// Creates a server-owned assignment definition and immutable grading input snapshots.
app.post('/api/grading/assignments', requireTenantContext, requireTenantRole('teacher'), async (req, res) => {
  try {
    const record = await createGradingAssignment({
      uid: req.tenantContext!.uid,
      schoolId: req.tenantContext!.schoolId,
      className: req.body?.className,
      rubricId: req.body?.rubricId,
      isSupplemental: req.body?.isSupplemental,
      replaceExisting: req.body?.replaceExisting,
    });
    res.status(201).json({ ok: true, data: record });
  } catch (err: any) {
    const status = err instanceof GradingAssignmentError ? err.statusCode : Number(err?.statusCode) || 500;
    res.status(status).json({ ok: false, error: err?.message || 'Gagal membuat definisi tugas kanonis.' });
  }
});

// Durable intake receipt for an already-finalized private file. This does not start AI grading.
app.post('/api/uploads/submit', requireTenantContext, requireTenantRole('teacher'), async (req, res) => {
  try {
    const result = await enqueueFinalizedUploadForIntake({
      uid: req.tenantContext!.uid,
      schoolId: req.tenantContext!.schoolId,
      assignmentId: req.body?.assignmentId,
      requestId: req.body?.requestId,
      objectKey: req.body?.objectKey,
    });
    void runDurableWorkerCycle({ uid: req.tenantContext!.uid, maxJobs: 3 }).catch((err) => {
      console.error('Durable worker cycle error:', err);
    });
    res.status(result.duplicate ? 200 : 202).json({ ok: true, data: result });
  } catch (err: any) {
    const status = err instanceof UploadIntakeQueueError
      ? err.statusCode
      : Number(err?.statusCode) || 500;
    res.status(status).json({ ok: false, error: err?.message || 'Gagal memasukkan berkas ke antrean penerimaan permanen.' });
  }
});

app.get('/api/durable-queue/jobs/:jobId', requireTenantContext, requireTenantRole('teacher'), async (req, res) => {
  try {
    const job = await getDurableJob(req.tenantContext!.uid, req.params.jobId);
    if (!job || job.schoolId !== req.tenantContext!.schoolId) {
      res.status(404).json({ ok: false, error: 'Job antrean tidak ditemukan.' });
      return;
    }
    res.json({ ok: true, data: job });
  } catch (err: any) {
    res.status(Number(err?.statusCode) || 500).json({ ok: false, error: err?.message || 'Gagal memuat job antrean.' });
  }
});

app.post('/api/durable-queue/recover', requireTenantContext, requireTenantRole('teacher'), async (req, res) => {
  try {
    const recovered = await recoverExpiredDurableJobs({ uid: req.tenantContext!.uid });
    const cycle = await runDurableWorkerCycle({ uid: req.tenantContext!.uid, maxJobs: 5 });
    res.json({ ok: true, recovered: recovered + cycle.recovered, processed: cycle.processed });
  } catch (err: any) {
    res.status(Number(err?.statusCode) || 500).json({ ok: false, error: err?.message || 'Gagal memulihkan antrean.' });
  }
});

app.post('/api/jobs/assignments', upload.array('files'), async (req, res) => {
  try {
    const uid = req.actorUid!;
    const rawFiles = (req.files as Express.Multer.File[]) || [];
    if (rawFiles.length === 0) {
      res.status(400).json({ error: 'Tidak ada file tugas yang diunggah ke antrean.' });
      return;
    }
    const isSupplemental = String(req.body.isSupplemental || 'false') === 'true';
    const targetClassName = req.body.targetClassName
      ? String(req.body.targetClassName).trim()
      : undefined;
    const replaceExisting = String(req.body.replaceExisting || '').toLowerCase() === 'true';
    const requestedRubricId = req.body.rubricId ? String(req.body.rubricId).trim() : undefined;
    let rosters: ClassRoster[] | undefined;
    if (req.body.rostersJson) {
      try {
        rosters = JSON.parse(String(req.body.rostersJson));
      } catch {
        rosters = undefined;
      }
    }
    let templateMeta: TemplateSchema | null = null;
    if (req.body.templateMetaJson) {
      try {
        templateMeta = JSON.parse(String(req.body.templateMetaJson));
      } catch {
        templateMeta = null;
      }
    }
    const enqueued = await enqueueAssignmentJobs({
      uid,
      files: rawFiles.map((f) => ({
        originalname: f.originalname,
        buffer: f.buffer,
        mimetype: f.mimetype,
      })),
      rosters,
      templateMeta,
      targetClassName,
      isSupplemental,
      replaceExisting,
      rubricId: requestedRubricId,
    });
    res.status(202).json(enqueued);
  } catch (err: any) {
    const status =
      err instanceof BadRequestError || err instanceof RubricBadRequestError
        ? 400
        : err instanceof NotFoundError
        ? 404
        : 500;
    res.status(status).json({ error: err?.message || 'Gagal memasukkan tugas ke antrean.' });
  }
});

app.post('/api/jobs/:jobId/cancel', async (req, res) => {
  try {
    const uid = req.actorUid!;
    const result = await cancelWorkspaceJob(uid, req.params.jobId);
    res.json(result);
  } catch (err: any) {
    res.status(500).json({ error: err?.message || 'Gagal membatalkan antrean.' });
  }
});

app.delete('/api/jobs/completed', async (req, res) => {
  try {
    const uid = req.actorUid!;
    const result = await clearCompletedWorkspaceJobs(uid);
    res.json(result);
  } catch (err: any) {
    res.status(500).json({ error: err?.message || 'Gagal membersihkan riwayat antrean.' });
  }
});

// ---------------------------------------------------------------------------
// Rubric Management Endpoints (School-Scoped; legacy UID fallback is read-only
// until an owner edits a legacy rubric, at which point it is migrated safely).
// ---------------------------------------------------------------------------
app.get('/api/rubrics', requireTenantContext, requireTenantRole('teacher', 'school_admin'), async (req, res) => {
  try {
    res.json(await loadRubricsForTenant(req.tenantContext!));
  } catch (err: any) {
    res.status(500).json({ error: err?.message || 'Gagal memuat daftar rubrik.' });
  }
});

app.get('/api/rubrics/:rubricId', requireTenantContext, requireTenantRole('teacher', 'school_admin'), async (req, res) => {
  try {
    res.json(await loadSingleRubricForTenant(req.tenantContext!, req.params.rubricId));
  } catch (err: any) {
    const status = err instanceof RubricForbiddenError ? 403 : err instanceof NotFoundError ? 404 : 500;
    res.status(status).json({ error: err?.message || 'Gagal memuat rubrik.' });
  }
});

app.post('/api/rubrics', requireTenantContext, requireTenantRole('teacher', 'school_admin'), async (req, res) => {
  try {
    const created = await saveSchoolRubricWithVersionCheck(req.tenantContext!, req.body || {});
    res.status(201).json(created);
  } catch (err: any) {
    const status = err instanceof RubricForbiddenError ? 403 : err instanceof ConflictError ? 409 : err instanceof RubricBadRequestError ? 400 : 500;
    res.status(status).json({ error: err?.message || 'Gagal menyimpan rubrik baru.' });
  }
});

app.put('/api/rubrics/:rubricId', requireTenantContext, requireTenantRole('teacher', 'school_admin'), async (req, res) => {
  try {
    const expectedVersion = typeof req.body?.expectedVersion === 'number' ? req.body.expectedVersion : undefined;
    const updated = await saveSchoolRubricWithVersionCheck(
      req.tenantContext!,
      { ...(req.body || {}), rubricId: req.params.rubricId },
      expectedVersion
    );
    res.json(updated);
  } catch (err: any) {
    const status = err instanceof RubricForbiddenError ? 403 : err instanceof ConflictError ? 409 : err instanceof NotFoundError ? 404 : err instanceof RubricBadRequestError ? 400 : 500;
    res.status(status).json({ error: err?.message || 'Gagal memperbarui rubrik.' });
  }
});

app.delete('/api/rubrics/:rubricId', requireTenantContext, requireTenantRole('teacher', 'school_admin'), async (req, res) => {
  try {
    await deleteSchoolRubric(req.tenantContext!, req.params.rubricId);
    res.json({ ok: true, deletedId: req.params.rubricId });
  } catch (err: any) {
    const status = err instanceof RubricForbiddenError ? 403 : err instanceof NotFoundError ? 404 : 500;
    res.status(status).json({ error: err?.message || 'Gagal menghapus rubrik.' });
  }
});

// ---------------------------------------------------------------------------
// Central Question Bank (School-Scoped; legacy UID fallback preserved).
// ---------------------------------------------------------------------------
app.get('/api/question-bank', requireTenantContext, requireTenantRole('teacher', 'school_admin'), async (req, res) => {
  try {
    const filters: Record<string,string> = {};
    for (const key of ['className','chapter','topic','semester','questionType','difficulty','year','creator','status']) {
      const value = req.query[key];
      if (typeof value === 'string' && value.trim()) filters[key] = value.trim();
    }
    res.json(await listSchoolBankQuestions(req.tenantContext!, filters));
  } catch (err: any) {
    res.status(500).json({ error: err?.message || 'Gagal memuat Bank Soal.' });
  }
});
app.get('/api/question-bank/:questionId', requireTenantContext, requireTenantRole('teacher', 'school_admin'), async (req, res) => {
  try { res.json(await getSchoolBankQuestion(req.tenantContext!, req.params.questionId)); }
  catch (err: any) {
    const status = err instanceof SchoolQuestionBankForbiddenError ? 403 : err instanceof SchoolQuestionBankNotFoundError ? 404 : 500;
    res.status(status).json({ error: err?.message || 'Gagal memuat soal.' });
  }
});
app.post('/api/question-bank', requireTenantContext, requireTenantRole('teacher', 'school_admin'), async (req, res) => {
  try {
    const created = await createSchoolBankQuestion(req.tenantContext!, req.body || {});
    res.status(201).json(created);
  } catch (err: any) {
    const status = err instanceof SchoolQuestionBankBadRequestError ? 400 : 500;
    res.status(status).json({ error: err?.message || 'Gagal menyimpan soal.' });
  }
});
app.put('/api/question-bank/:questionId', requireTenantContext, requireTenantRole('teacher', 'school_admin'), async (req, res) => {
  try { res.json(await updateSchoolBankQuestion(req.tenantContext!, req.params.questionId, req.body || {})); }
  catch (err: any) {
    const status = err instanceof SchoolQuestionBankForbiddenError ? 403 : err instanceof SchoolQuestionBankConflictError ? 409 : err instanceof SchoolQuestionBankBadRequestError ? 400 : 500;
    res.status(status).json({ error: err?.message || 'Gagal memperbarui soal.' });
  }
});
app.delete('/api/question-bank/:questionId', requireTenantContext, requireTenantRole('teacher', 'school_admin'), async (req, res) => {
  try {
    await deleteSchoolBankQuestion(req.tenantContext!, req.params.questionId);
    res.json({ ok: true, deletedId: req.params.questionId });
  } catch (err: any) {
    const status = err instanceof SchoolQuestionBankForbiddenError ? 403 : err instanceof SchoolQuestionBankNotFoundError ? 404 : 500;
    res.status(status).json({ error: err?.message || 'Gagal menghapus soal.' });
  }
});

// ---------------------------------------------------------------------------
// Import Bank Soal from uploaded files or the authenticated user's Google Drive
// ---------------------------------------------------------------------------
async function fetchGoogleDriveFileForUser(uid: string, rawUrl: string): Promise<{ buffer: Buffer; fileName: string }> {
  let input: URL;
  try { input = new URL(rawUrl); } catch { throw new Error('Tautan Google Drive tidak valid.'); }
  const host = input.hostname.toLowerCase();
  if (!['drive.google.com','docs.google.com','sheets.google.com'].includes(host)) {
    throw new Error('Untuk impor tautan, gunakan tautan Google Drive, Google Docs, atau Google Sheets.');
  }
  const id = input.pathname.match(/\/(?:file|document|spreadsheets)\/d\/([a-zA-Z0-9_-]+)/)?.[1]
    || input.searchParams.get('id');
  if (!id || !/^[a-zA-Z0-9_-]{10,}$/.test(id)) throw new Error('ID file tidak ditemukan pada tautan Google.');
  
  // Uses the connected user's own Drive grant; private files are supported
  // when that Google account has permission to read the file.
  const accessToken = await getGoogleAccessToken(uid);
  const headers = { Authorization: `Bearer ${accessToken}` };
  const metadataResponse = await fetch(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(id)}?fields=name,mimeType`, { headers });
  const metadata = await metadataResponse.json() as { name?: string; mimeType?: string; error?: { message?: string } };
  if (!metadataResponse.ok || !metadata.mimeType) {
    throw new Error(metadata.error?.message || 'File tidak ditemukan atau akun Google yang terhubung tidak memiliki akses.');
  }

  let downloadUrl: string;
  let fileName = metadata.name || 'bank-soal';
  if (metadata.mimeType === 'application/vnd.google-apps.document') {
    downloadUrl = `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(id)}/export?mimeType=application/vnd.openxmlformats-officedocument.wordprocessingml.document`;
    fileName = fileName.replace(/\.[^.]+$/, '') + '.docx';
  } else if (metadata.mimeType === 'application/vnd.google-apps.spreadsheet') {
    downloadUrl = `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(id)}/export?mimeType=application/vnd.openxmlformats-officedocument.spreadsheetml.sheet`;
    fileName = fileName.replace(/\.[^.]+$/, '') + '.xlsx';
  } else {
    downloadUrl = `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(id)}?alt=media`;
  }

  const response = await fetch(downloadUrl, { headers });
  if (!response.ok) {
    const error = await response.json().catch(() => ({})) as { error?: { message?: string } };
    throw new Error(error.error?.message || 'Google Drive gagal mengunduh file. Periksa izin akun yang terhubung.');
  }
  const contentType = response.headers.get('content-type') || '';
  const buffer = Buffer.from(await response.arrayBuffer());
  if (!buffer.length || buffer.length > 20 * 1024 * 1024) {
    throw new Error('Ukuran file kosong atau melebihi batas 20 MB.');
  }
  if (!/\.(xlsx|xls|csv|docx)$/i.test(fileName)) {
    if (/spreadsheet|excel/i.test(contentType)) fileName += '.xlsx';
    else if (/wordprocessingml/i.test(contentType)) fileName += '.docx';
    else if (/text\/csv/i.test(contentType)) fileName += '.csv';
    else throw new Error('Jenis file tidak didukung. Gunakan Google Docs, Google Sheets, XLSX, XLS, CSV, atau DOCX.');
  }
  return { buffer, fileName };
}

app.post('/api/question-bank/import', requireTenantContext, requireTenantRole('teacher', 'school_admin'), upload.single('file'), async (req, res) => {
  try {
    const uid = req.tenantContext!.uid;
    let buffer: Buffer;
    let fileName: string;
    if (req.file) {
      if (req.file.size > 20*1024*1024) { res.status(413).json({ error: 'Ukuran file maksimal 20 MB.' }); return; }
      buffer = req.file.buffer;
      fileName = req.file.originalname || 'bank-soal.xlsx';
    } else if (typeof req.body?.sourceUrl === 'string' && req.body.sourceUrl.trim()) {
      ({ buffer, fileName } = await fetchGoogleDriveFileForUser(uid, req.body.sourceUrl.trim()));
    } else {
      res.status(400).json({ error: 'Unggah file atau masukkan tautan Google Drive/Docs/Sheets.' }); return;
    }
    const parsed = await parseQuestionBankImport(buffer, fileName);
    if (parsed.length > 1000) { res.status(400).json({ error: 'Maksimal 1.000 soal per proses impor.' }); return; }
    const imported: any[] = [];
    const rejected: any[] = [];
    for (const item of parsed) {
      const { sourceRow, ...payload } = item;
      try {
        const created = await createSchoolBankQuestion(req.tenantContext!, payload);
        imported.push({ sourceRow, questionId: created.questionId });
      } catch (err: any) {
        rejected.push({ sourceRow, reason: err?.message || 'Data soal tidak valid.' });
      }
    }
    res.status(200).json({
      ok: true, fileName, totalRows: parsed.length, importedCount: imported.length,
      rejectedCount: rejected.length, imported, rejected,
      message: `${imported.length} soal berhasil diimpor; ${rejected.length} baris perlu diperbaiki.`,
    });
  } catch (err: any) {
    res.status(400).json({ error: err?.message || 'Impor Bank Soal gagal.' });
  }
});

// ---------------------------------------------------------------------------
// 1. Parse Roster & Template Files (Persisted to Actor Workspace)
// ---------------------------------------------------------------------------
app.post('/api/rosters/upload', upload.array('files'), async (req, res) => {
  const uid = req.actorUid!;
  if (!acquireGradingLock(uid)) {
    res.status(429).json({
      error: 'Operasi pemrosesan file sedang berjalan pada sesi Anda. Harap tunggu hingga selesai.',
    });
    return;
  }
  try {
    const files = (req.files as Express.Multer.File[]) || [];
    if (files.length === 0) {
      res.status(400).json({ error: 'Tidak ada file daftar siswa yang diunggah.' });
      return;
    }
    const parsed = await parseRosterAndTemplateFiles(
      files.map((f) => ({
        originalname: f.originalname,
        buffer: f.buffer,
        mimetype: f.mimetype,
      }))
    );
    const now = formatNowWIB();
    const uploadReports: UploadedFileReport[] = parsed.reports.map((r, idx) => {
      const f = files[idx];
      return {
        id: crypto.randomUUID(),
        fileName: r.fileName,
        fileSize: f ? f.buffer.length : 0,
        fileType: r.fileName.includes('.')
          ? r.fileName.split('.').pop()?.toUpperCase() || 'FILE'
          : 'FILE',
        role: 'roster_template',
        status: r.status,
        summary: r.summary,
        details: r.details,
        classesDetected: r.classesDetected,
        studentsDetected: r.studentsDetected,
        uploadedAtWIB: now,
      };
    });
    await saveRosters(uid, parsed.rosters);
    await saveTemplateMeta(uid, parsed.templateMeta);
    await saveUploadReports(uid, uploadReports);
    if (parsed.rosters.length > 0) {
      const existingAssessments = await loadAllAssessments(uid);
      const toCreate: Record<string, ClassAssessment> = {};
      for (const r of parsed.rosters) {
        if (!existingAssessments[r.className]) {
          toCreate[r.className] = {
            className: r.className,
            homeroomTeacher: r.homeroomTeacher ?? parsed.templateMeta?.homeroomTeacher,
            students: r.students.map((st) => ({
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
              infographicDescription: '',
              submissions: [],
              deadlineSummary: 'Belum ada pengumpulan.',
            })),
            templateMeta: parsed.templateMeta ?? r.templateMeta,
            updatedAtWIB: now,
            sourceDocs: [],
          };
        }
      }
      if (Object.keys(toCreate).length > 0) {
        await saveAssessments(uid, toCreate);
      }
    }
    const allRosters = await loadAllRosters(uid);
    res.json({
      rosters: allRosters,
      templateMeta: parsed.templateMeta,
      reports: uploadReports,
    });
  } catch (err: any) {
    console.error('Error parsing rosters:', err);
    res.status(500).json({ error: err?.message || 'Gagal membaca file daftar siswa.' });
  } finally {
    releaseGradingLock(uid);
  }
});

app.post('/api/rosters/replace/:reportId', upload.array('files'), async (req, res) => {
  const uid = req.actorUid!;
  try {
    const files = (req.files as Express.Multer.File[]) || [];
    if (files.length === 0) {
      res.status(400).json({ error: 'Tidak ada file pengganti data siswa yang diunggah.' });
      return;
    }
    await deleteUploadReportAndReset(uid, req.params.reportId, 'roster_template');
    const parsed = await parseRosterAndTemplateFiles(
      files.map((f) => ({
        originalname: f.originalname,
        buffer: f.buffer,
        mimetype: f.mimetype,
      }))
    );
    const now = formatNowWIB();
    const uploadReports: UploadedFileReport[] = parsed.reports.map((r, idx) => {
      const f = files[idx];
      return {
        id: crypto.randomUUID(),
        fileName: r.fileName,
        fileSize: f ? f.buffer.length : 0,
        fileType: r.fileName.includes('.')
          ? r.fileName.split('.').pop()?.toUpperCase() || 'FILE'
          : 'FILE',
        role: 'roster_template',
        status: r.status,
        summary: r.summary,
        details: r.details,
        classesDetected: r.classesDetected,
        studentsDetected: r.studentsDetected,
        uploadedAtWIB: now,
      };
    });
    await saveRosters(uid, parsed.rosters);
    await saveTemplateMeta(uid, parsed.templateMeta);
    await saveUploadReports(uid, uploadReports);
    if (parsed.rosters.length > 0) {
      const existingAssessments = await loadAllAssessments(uid);
      const toCreate: Record<string, ClassAssessment> = {};
      for (const r of parsed.rosters) {
        if (!existingAssessments[r.className]) {
          toCreate[r.className] = {
            className: r.className,
            homeroomTeacher: r.homeroomTeacher ?? parsed.templateMeta?.homeroomTeacher,
            students: r.students.map((st) => ({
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
              infographicDescription: '',
              submissions: [],
              deadlineSummary: 'Belum ada pengumpulan.',
            })),
            templateMeta: parsed.templateMeta ?? r.templateMeta,
            updatedAtWIB: now,
            sourceDocs: [],
          };
        }
      }
      if (Object.keys(toCreate).length > 0) {
        await saveAssessments(uid, toCreate);
      }
    }
    const freshWorkspace = await bootstrapWorkspace(uid);
    res.json(freshWorkspace);
  } catch (err: any) {
    res.status(500).json({ error: err?.message || 'Gagal mengganti file data siswa.' });
  }
});

app.post('/api/assignments/report/:reportId/replace', upload.array('files'), async (req, res) => {
  const uid = req.actorUid!;
  try {
    const rawFiles = (req.files as Express.Multer.File[]) || [];
    if (rawFiles.length === 0) {
      res.status(400).json({ error: 'Tidak ada file pengganti tugas yang diunggah.' });
      return;
    }
    await deleteUploadReportAndReset(uid, req.params.reportId, 'assignment');
    const isSupplemental = String(req.body.isSupplemental || 'true') === 'true';
    const targetClassName = req.body.targetClassName
      ? String(req.body.targetClassName).trim()
      : undefined;
    const requestedRubricId = req.body.rubricId ? String(req.body.rubricId).trim() : undefined;
    const enqueued = await enqueueAssignmentJobs({
      uid,
      files: rawFiles.map((f) => ({
        originalname: f.originalname,
        buffer: f.buffer,
        mimetype: f.mimetype,
      })),
      targetClassName,
      isSupplemental,
      replaceExisting: false,
      rubricId: requestedRubricId,
    });
    const workspace = await bootstrapWorkspace(uid);
    res.status(202).json({
      ...enqueued,
      workspace,
    });
  } catch (err: any) {
    const status =
      err instanceof BadRequestError || err instanceof RubricBadRequestError
        ? 400
        : err instanceof NotFoundError
        ? 404
        : 500;
    res.status(status).json({ error: err?.message || 'Gagal mengganti dokumen tugas.' });
  }
});

// ---------------------------------------------------------------------------
// 2. Grade Infographic Assignment Documents (Initial & Supplemental)
// ---------------------------------------------------------------------------
app.post('/api/assignments/grade', upload.array('files'), async (req, res) => {
  const uid = req.actorUid!;
  const isStream = req.query.stream === '1';
  if (!acquireGradingLock(uid)) {
    res.status(429).json({
      error: 'Operasi penilaian sedang berjalan pada sesi Anda. Harap tunggu hingga selesai.',
    });
    return;
  }
  const sendEvent = (payload: Record<string, any>) => {
    if (isStream && !res.writableEnded) {
      res.write(JSON.stringify(payload) + '\n');
    }
  };
  if (isStream) {
    res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders();
  }
  const heartbeat = isStream
    ? setInterval(() => {
        sendEvent({
          type: 'progress',
          done: 0,
          total: 1,
          message: 'Sedang memproses & menilai infografis di server...',
        });
      }, 8000)
    : null;
  try {
    const rawFiles = (req.files as Express.Multer.File[]) || [];
    if (rawFiles.length === 0) {
      if (heartbeat) clearInterval(heartbeat);
      if (isStream) {
        sendEvent({ type: 'error', error: 'Tidak ada file tugas yang diunggah.' });
        res.end();
      } else {
        res.status(400).json({ error: 'Tidak ada file tugas yang diunggah.' });
      }
      return;
    }
    const isSupplemental = String(req.body.isSupplemental || 'false') === 'true';
    const targetClassName = req.body.targetClassName ? String(req.body.targetClassName) : undefined;
    const replaceExisting = String(req.body.replaceExisting || '').toLowerCase() === 'true';
    const requestedRubricId = req.body.rubricId ? String(req.body.rubricId).trim() : '';
    const preprocessedFiles = await preprocessFilesForPptx(
      rawFiles.map((f) => ({
        originalname: f.originalname,
        buffer: f.buffer,
        mimetype: f.mimetype,
      }))
    );
    if (replaceExisting) {
      await clearSubmissionsForClasses(
        uid,
        targetClassName ? [targetClassName] : undefined
      );
    }
    const storedRosters = await loadAllRosters(uid);
    const storedAssessments = replaceExisting ? {} : await loadAllAssessments(uid);
    let rosters: ClassRoster[] = storedRosters;
    if (rosters.length === 0 && req.body.rostersJson) {
      try {
        rosters = JSON.parse(String(req.body.rostersJson));
      } catch {
        rosters = [];
      }
    }
    let templateMeta: TemplateSchema | null = null;
    if (req.body.templateMetaJson) {
      try {
        templateMeta = JSON.parse(String(req.body.templateMetaJson));
      } catch {
        templateMeta = null;
      }
    }
    const result = requestedRubricId
      ? await processAssignmentsWithCustomRubric({
          actorUid: uid,
          rubricId: requestedRubricId,
          files: preprocessedFiles,
          rosters,
          templateMeta,
          existingAssessments: storedAssessments,
          isSupplemental,
          targetClassName,
          onProgress: (info) => {
            sendEvent({
              type: 'progress',
              done: info.done,
              total: info.total,
              message: info.message,
            });
          },
        })
      : await processAndGradeAssignments({
          files: preprocessedFiles,
          rosters,
          templateMeta,
          existingAssessments: storedAssessments,
          isSupplemental,
          targetClassName,
          onProgress: (info) => {
            sendEvent({
              type: 'progress',
              done: info.done,
              total: info.total,
              message: info.message,
            });
          },
        });
    for (const [clsKey, clsAssessment] of Object.entries(result.assessments)) {
      result.assessments[clsKey] = auditAssessmentDesignSimilarity(clsAssessment);
    }
    const savedAssessments = await saveAssessments(uid, result.assessments);
    await saveUploadReports(uid, result.fileReports);
    if (result.unmatchedSubmissions.length > 0) {
      await saveUnmatchedSubmissions(uid, result.unmatchedSubmissions);
    }
    const fullWorkspaceAssessments = await loadAllAssessments(uid);
    const finalPayload = {
      assessments:
        Object.keys(fullWorkspaceAssessments).length > 0
          ? fullWorkspaceAssessments
          : savedAssessments,
      fileReports: result.fileReports,
      unmatchedSubmissions: result.unmatchedSubmissions,
    };
    if (heartbeat) clearInterval(heartbeat);
    if (isStream) {
      sendEvent({ type: 'result', data: finalPayload });
      res.end();
    } else {
      res.json(finalPayload);
    }
  } catch (err: any) {
    if (heartbeat) clearInterval(heartbeat);
    console.error('Error grading assignments:', err);
    const status =
      err instanceof BadRequestError || err instanceof RubricBadRequestError
        ? 400
        : err instanceof NotFoundError
        ? 404
        : 500;
    const msg = err?.message || 'Gagal memproses dokumen tugas siswa.';
    if (isStream) {
      sendEvent({ type: 'error', error: msg });
      res.end();
    } else {
      res.status(status).json({ error: msg });
    }
  } finally {
    releaseGradingLock(uid);
  }
});

// ---------------------------------------------------------------------------
// 3. Upload & Match ASAS Scores (Persisted to Actor Workspace)
// ---------------------------------------------------------------------------
app.post('/api/asas/upload', upload.array('files'), async (req, res) => {
  const uid = req.actorUid!;
  const isStream = req.query.stream === '1';
  if (!acquireGradingLock(uid)) {
    res.status(429).json({
      error: 'Operasi pemrosesan file sedang berjalan pada sesi Anda. Harap tunggu hingga selesai.',
    });
    return;
  }
  const sendEvent = (payload: Record<string, any>) => {
    if (isStream && !res.writableEnded) {
      res.write(JSON.stringify(payload) + '\n');
    }
  };
  if (isStream) {
    res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders();
  }
  const heartbeat = isStream
    ? setInterval(() => {
        sendEvent({
          type: 'progress',
          done: 0,
          total: 1,
          message: 'Sedang membaca dan memasangkan Nilai ASAS...',
        });
      }, 6000)
    : null;
  try {
    const files = (req.files as Express.Multer.File[]) || [];
    if (files.length === 0) {
      if (heartbeat) clearInterval(heartbeat);
      if (isStream) {
        sendEvent({ type: 'error', error: 'Tidak ada file Nilai ASAS yang diunggah.' });
        res.end();
      } else {
        res.status(400).json({ error: 'Tidak ada file Nilai ASAS yang diunggah.' });
      }
      return;
    }
    const storedRosters = await loadAllRosters(uid);
    const storedAssessments = await loadAllAssessments(uid);
    let rosters: ClassRoster[] = storedRosters;
    if (rosters.length === 0 && req.body.rostersJson) {
      try {
        rosters = JSON.parse(String(req.body.rostersJson));
      } catch {
        rosters = [];
      }
    }
    let templateMeta: TemplateSchema | null = null;
    if (req.body.templateMetaJson) {
      try {
        templateMeta = JSON.parse(String(req.body.templateMetaJson));
      } catch {
        templateMeta = null;
      }
    }
    const result = await processAsasFiles({
      files: files.map((f) => ({
        originalname: f.originalname,
        buffer: f.buffer,
        mimetype: f.mimetype,
      })),
      rosters,
      templateMeta,
      existingAssessments: storedAssessments,
      onProgress: (info) => {
        sendEvent({
          type: 'progress',
          done: info.done,
          total: info.total,
          message: info.message,
        });
      },
    });
    await saveAssessments(uid, result.assessments);
    await saveUploadReports(uid, result.fileReports);
    const fullWorkspaceAssessments = await loadAllAssessments(uid);
    const finalPayload = {
      assessments:
        Object.keys(fullWorkspaceAssessments).length > 0
          ? fullWorkspaceAssessments
          : result.assessments,
      fileReports: result.fileReports,
    };
    if (heartbeat) clearInterval(heartbeat);
    if (isStream) {
      sendEvent({ type: 'result', data: finalPayload });
      res.end();
    } else {
      res.json(finalPayload);
    }
  } catch (err: any) {
    if (heartbeat) clearInterval(heartbeat);
    console.error('Error parsing ASAS files:', err);
    const msg = err?.message || 'Gagal membaca file Nilai ASAS.';
    if (isStream) {
      sendEvent({ type: 'error', error: msg });
      res.end();
    } else {
      res.status(500).json({ error: msg });
    }
  } finally {
    releaseGradingLock(uid);
  }
});

app.post('/api/asas/replace/:reportId', upload.array('files'), async (req, res) => {
  const uid = req.actorUid!;
  try {
    const files = (req.files as Express.Multer.File[]) || [];
    if (files.length === 0) {
      res.status(400).json({ error: 'Tidak ada file pengganti Nilai ASAS yang diunggah.' });
      return;
    }
    await deleteUploadReportAndReset(uid, req.params.reportId, 'asas');
    const rosters = await loadAllRosters(uid);
    const existingAssessments = await loadAllAssessments(uid);
    const result = await processAsasFiles({
      files: files.map((f) => ({
        originalname: f.originalname,
        buffer: f.buffer,
        mimetype: f.mimetype,
      })),
      rosters,
      templateMeta: null,
      existingAssessments,
    });
    await saveAssessments(uid, result.assessments);
    await saveUploadReports(uid, result.fileReports);
    const freshWorkspace = await bootstrapWorkspace(uid);
    res.json(freshWorkspace);
  } catch (err: any) {
    res.status(500).json({ error: err?.message || 'Gagal mengganti file Nilai ASAS.' });
  }
});

// ---------------------------------------------------------------------------
// 3b. Granular Single Student Submission Replace & Delete Endpoints
// ---------------------------------------------------------------------------
app.post(
  '/api/assessments/:className/students/:studentKey/submissions/:submissionId/replace',
  upload.single('file'),
  async (req, res) => {
    const uid = req.actorUid!;
    try {
      const file = req.file as Express.Multer.File | undefined;
      const rawUrl = typeof req.body?.sourceUrl === 'string' ? req.body.sourceUrl.trim() : '';
      const rubricId =
        typeof req.body?.rubricId === 'string' && req.body.rubricId.trim()
          ? req.body.rubricId.trim()
          : undefined;
      const rawInf = req.body?.infographicIndex ? Number(req.body.infographicIndex) : undefined;
      const infographicIndex: 1 | 2 | 3 | undefined =
        rawInf === 1 || rawInf === 2 || rawInf === 3 ? rawInf : undefined;
      if (!file && !rawUrl) {
        res
          .status(400)
          .json({ error: 'Lampirkan file pengganti atau masukkan tautan Drive/Canva baru.' });
        return;
      }
      if (rawUrl) {
        let parsedUrl: URL;
        try {
          parsedUrl = new URL(rawUrl);
        } catch {
          res.status(400).json({ error: 'Format tautan URL tidak valid.' });
          return;
        }
        if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
          res
            .status(400)
            .json({ error: 'Tautan wajib menggunakan protokol http:// atau https://.' });
          return;
        }
      }
      const result = await runSingleSubmissionReplacement({
        uid,
        className: req.params.className,
        studentKey: req.params.studentKey,
        submissionId: req.params.submissionId,
        file: file
          ? {
              originalname: file.originalname,
              buffer: file.buffer,
              mimetype: file.mimetype,
            }
          : undefined,
        sourceUrl: rawUrl || undefined,
        infographicIndex,
        rubricId,
      });
      res.json(result);
    } catch (err: any) {
      res.status(500).json({ error: err?.message || 'Gagal memperbarui dokumen tugas siswa.' });
    }
  }
);

app.delete(
  '/api/assessments/:className/students/:studentKey/submissions/:submissionId',
  async (req, res) => {
    const uid = req.actorUid!;
    try {
      const assessment = await deleteSingleSubmissionFromStudent({
        uid,
        className: req.params.className,
        studentKey: req.params.studentKey,
        submissionId: req.params.submissionId,
      });
      res.json({ assessment });
    } catch (err: any) {
      const status = String(err?.message || '').includes('tidak ditemukan') ? 404 : 500;
      res.status(status).json({ error: err?.message || 'Gagal menghapus dokumen tugas siswa.' });
    }
  }
);

// ---------------------------------------------------------------------------
// 4. Recalculate Single Student with Optimistic Concurrency & Audit Trail
// ---------------------------------------------------------------------------
app.post('/api/assessments/recalculate', async (req, res) => {
  const uid = req.actorUid!;
  try {
    const className = String(req.body.className || req.body.classAssessment?.className || '');
    const studentName = String(req.body.studentName || '');
    const submissionUpdates = (req.body.submissionUpdates || []) as ManualSubmissionTimestampPatch[];
    const updatedAsasScore =
      req.body.updatedAsasScore === null || req.body.updatedAsasScore === undefined
        ? null
        : Number(req.body.updatedAsasScore);
    const verificationReason = req.body.verificationReason
      ? String(req.body.verificationReason)
      : undefined;
    const expectedVersion =
      typeof req.body.expectedVersion === 'number' ? req.body.expectedVersion : undefined;
    const idempotencyKey = req.body.idempotencyKey
      ? String(req.body.idempotencyKey)
      : undefined;
    if (!className || !studentName) {
      res.status(400).json({ error: 'Parameter className dan studentName wajib disertakan.' });
      return;
    }
    const updatedClass = await recalculateStudentWithAudit({
      uid,
      className,
      studentName,
      submissionUpdates,
      updatedAsasScore,
      verificationReason,
      expectedVersion,
      idempotencyKey,
    });
    res.json(updatedClass);
  } catch (err: any) {
    if (err instanceof VersionConflictError) {
      res.status(409).json({
        error: err.message,
        currentVersion: err.currentVersion,
      });
      return;
    }
    res.status(500).json({ error: err?.message || 'Gagal menghitung ulang nilai siswa.' });
  }
});

// ---------------------------------------------------------------------------
// Dynamic AI Command Box Endpoint
// ---------------------------------------------------------------------------
app.post('/api/ai-command', async (req, res) => {
  const uid = req.actorUid!;
  try {
    const commandText = String(req.body.commandText || '').trim();
    const classAssessment = req.body.classAssessment as ClassAssessment | undefined;
    if (!commandText) {
      res.status(400).json({ error: 'Instruksi perintah AI wajib diisi.' });
      return;
    }
    if (!classAssessment || !classAssessment.className) {
      res.status(400).json({ error: 'Data penilaian kelas tidak valid.' });
      return;
    }
    const result = await processTeacherAiCommand({
      commandText,
      classAssessment,
    });
    const maps = await loadAllAssessments(uid);
    maps[result.updatedAssessment.className] = result.updatedAssessment;
    await saveAssessments(uid, maps);
    res.json(result);
  } catch (err: any) {
    const status = err instanceof AllKeysExhaustedError ? 429 : 500;
    res.status(status).json({
      error: err?.message || 'Gagal memproses perintah AI.',
    });
  }
});

app.post('/api/assessments/unmatched/assign', async (req, res) => {
  const uid = req.actorUid!;
  try {
    const submissionId = String(req.body.submissionId || '');
    const targetClass = String(req.body.targetClass || '');
    const targetStudentName = String(req.body.targetStudentName || '');
    if (!submissionId || !targetClass || !targetStudentName) {
      res.status(400).json({
        error: 'Parameter submissionId, targetClass, dan targetStudentName wajib diisi.',
      });
      return;
    }
    const updatedClassAssessment = await assignUnmatchedSubmissionInWorkspace(
      uid,
      submissionId,
      targetClass,
      targetStudentName
    );
    res.json(updatedClassAssessment);
  } catch (err: any) {
    res.status(400).json({ error: err?.message || 'Gagal memasangkan kiriman tugas.' });
  }
});

// ---------------------------------------------------------------------------
// 6. Export Single Class File (DOCX / XLSX / PDF - Versi Siswa / Versi Guru)
// ---------------------------------------------------------------------------
async function handleSingleExport(
  req: express.Request,
  res: express.Response,
  forcedFormat?: ExportFormat
) {
  const uid = req.actorUid!;
  try {
    const classId = String(
      req.body.classId || req.body.className || req.body.assessment?.className || ''
    );
    const version = (req.body.version || 'guru') as ExportVersion;
    const format = (forcedFormat || req.body.format || 'docx') as ExportFormat;
    if (!classId) {
      res.status(400).json({ error: 'Identitas kelas (classId) tidak valid.' });
      return;
    }
    const assessment = await loadSingleClassAssessment(uid, classId);
    if (!assessment) {
      res.status(404).json({
        error: `Data penilaian untuk kelas "${classId}" tidak ditemukan di ruang kerja Anda.`,
      });
      return;
    }
    const { buffer, mimeType, filename } = await buildEnhancedExportPayload(
      assessment,
      version,
      format
    );
    res.setHeader('Content-Type', mimeType);
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.send(buffer);
  } catch (err: any) {
    console.error('Error generating single export file:', err);
    res.status(500).json({ error: err?.message || 'Gagal membuat file ekspor.' });
  }
}

app.post('/api/export/file', (req, res) => handleSingleExport(req, res));
app.post('/api/export/docx', (req, res) => handleSingleExport(req, res, 'docx'));

// ---------------------------------------------------------------------------
// 7. Export Multi-Class / Single-Class All-Format ZIP Archive
// ---------------------------------------------------------------------------
app.post('/api/export/all-zip', async (req, res) => {
  const uid = req.actorUid!;
  try {
    const requestedClassId = req.body.classId || req.body.className;
    const requestedList: Array<{ className?: string }> = Array.isArray(req.body.assessments)
      ? req.body.assessments
      : [];
    const version = (req.body.version || 'both') as ExportVersion | 'both';
    const format = (req.body.format || 'all') as ExportFormat | 'all';
    let assessments: ClassAssessment[] = [];
    if (requestedClassId) {
      const single = await loadSingleClassAssessment(uid, String(requestedClassId));
      if (single) assessments = [single];
    } else if (requestedList.length > 0) {
      for (const item of requestedList) {
        if (item?.className) {
          const loaded = await loadSingleClassAssessment(uid, String(item.className));
          if (loaded) assessments.push(loaded);
        }
      }
    } else {
      const allMap = await loadAllAssessments(uid);
      assessments = Object.values(allMap);
    }
    if (assessments.length === 0) {
      res.status(404).json({ error: 'Tidak ada data penilaian kelas untuk diunduh.' });
      return;
    }
    const versionsToExport: ExportVersion[] =
      version === 'both' ? ['guru', 'siswa'] : [version];
    const formatsToExport: ExportFormat[] =
      format === 'all' ? ['docx', 'xlsx', 'pdf'] : [format];
    const zip = new JSZip();
    for (const assessment of assessments) {
      const safeCls = assessment.className.replace(/[^a-zA-Z0-9_-]+/g, '_');
      for (const v of versionsToExport) {
        for (const f of formatsToExport) {
          const payload = await buildEnhancedExportPayload(assessment, v, f);
          const folder = assessments.length > 1 ? `Kelas_${safeCls}/` : '';
          zip.file(`${folder}${payload.filename}`, payload.buffer);
        }
      }
    }
    const zipBuffer = await zip.generateAsync({ type: 'nodebuffer' });
    const zipName =
      assessments.length === 1
        ? `Penilaian_SKI_Kelas_${assessments[0].className.replace(/[^a-zA-Z0-9_-]+/g, '_')}.zip`
        : 'Penilaian_SKI_Semua_Kelas.zip';
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', `attachment; filename="${zipName}"`);
    res.send(zipBuffer);
  } catch (err: any) {
    console.error('Error generating ZIP archive:', err);
    res.status(500).json({ error: err?.message || 'Gagal membuat arsip ZIP.' });
  }
});

// ---------------------------------------------------------------------------
// Global /api JSON Error Handler (Prevents default Express HTML error pages)
// ---------------------------------------------------------------------------
app.use('/api', (err: any, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  console.error('Unhandled /api route error:', err);
  const status =
    typeof err?.code === 'string' && err.code.startsWith('LIMIT_')
      ? 413
      : typeof err?.status === 'number' && err.status >= 400 && err.status < 600
        ? err.status
        : 500;
  res.status(status).json({
    error: err?.message || 'Terjadi kesalahan pemrosesan pada server.',
  });
});

// ---------------------------------------------------------------------------
// Static Production Serving & Dev Vite Middleware (Immediate Port Binding)
// ---------------------------------------------------------------------------
const isProduction = process.env.NODE_ENV === 'production';
if (!process.env.NETLIFY) {
  if (isProduction) {
    const distPath = path.resolve(__dirname, 'dist');
    const indexHtmlPath = path.join(distPath, 'index.html');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      if (fs.existsSync(indexHtmlPath)) {
        res.sendFile(indexHtmlPath);
      } else {
        res.status(503).type('text/plain').send('Application build not found.');
      }
    });
  } else {
    let viteMiddlewares: express.RequestHandler | null = null;
    let viteInitError: unknown = null;
    const viteInitPromise: Promise<express.RequestHandler | null> = import('vite')
      .then(({ createServer: createViteServer }) =>
        createViteServer({
          server: { middlewareMode: true },
          appType: 'spa',
        })
      )
      .then((vite) => {
        viteMiddlewares = vite.middlewares;
        return vite.middlewares;
      })
      .catch((err) => {
        viteInitError = err;
        console.error('Failed to initialize Vite dev middleware:', err);
        return null;
      });
    app.use(async (req, res, next) => {
      const mw = viteMiddlewares || (await viteInitPromise);
      if (mw) {
        return mw(req, res, next);
      }
      next(viteInitError || new Error('Vite dev middleware unavailable.'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(
      `Siskor SKI server (${isProduction ? 'production' : 'development'}) listening on http://0.0.0.0:${PORT}`
    );
  });
}

export { app };
