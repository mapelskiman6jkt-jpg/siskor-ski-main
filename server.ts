import 'dotenv/config';
import express from 'express';
import multer from 'multer';
import path from 'node:path';
import fs from 'node:fs';
import crypto from 'node:crypto';
import JSZip from 'jszip';
import {
  ClassAssessment,
  ClassRoster,
  ExportFormat,
  ExportVersion,
  ManualSubmissionTimestampPatch,
  TemplateSchema,
  UploadedFileReport,
} from './shared/types.ts';
import {
  formatNowWIB,
  parseTimestampDetailed,
} from './server/deadlineEngine.ts';
import { parseRosterAndTemplateFiles } from './server/parsers.ts';
import { processAndGradeAssignments, processAsasFiles } from './server/assessmentEngine.ts';
import { processAssignmentsWithCustomRubric } from './server/customRubricAssignmentRouter.ts';
import { auditAssessmentDesignSimilarity } from './server/designSimilarityEngine.ts';
import { runWithConcurrency } from './server/geminiGrader.ts';
import { generateClassAssessmentDocx } from './server/docxGenerator.ts';
import { generateClassAssessmentExcel } from './server/excelGenerator.ts';
import { generateClassAssessmentPdf } from './server/pdfGenerator.ts';
import { buildEnhancedExportPayload } from './server/customRubricExportEnhancer.ts';
import { preprocessFilesForPptx } from './server/pptxParser.ts';
import {
  acquireGradingLock,
  releaseGradingLock,
  requireAuth,
} from './server/authMiddleware.ts';
import {
  assignUnmatchedSubmissionToStudent,
  BadRequestError,
  bootstrapWorkspace,
  ConflictError,
  loadAssessments,
  loadRosters,
  loadSingleClassAssessment,
  makeStudentKey,
  NotFoundError,
  recalculateStudentInWorkspace,
  saveAssessments,
  saveRosters,
  saveUnmatchedSubmissions,
  saveUploadReports,
  validateAsasScoreInput,
} from './server/workspaceStore.ts';
import {
  loadRubrics,
  loadSingleRubric,
  saveRubricWithVersionCheck,
  deleteRubricMaster,
  BadRequestError as RubricBadRequest,
  NotFoundError as RubricNotFound,
  ConflictError as RubricConflict,
} from './server/rubricStore.ts';

function isQuotaExhaustedError(err: unknown): boolean {
  const anyErr = err as any;
  const status = anyErr?.status || anyErr?.statusCode;
  const msg = String(anyErr?.message ?? '').toLowerCase();
  if (status === 429 || status === 503) return true;
  return (
    msg.includes('quota') ||
    msg.includes('rate limit') ||
    msg.includes('rate_limit') ||
    msg.includes('resource_exhausted') ||
    msg.includes('resource exhausted') ||
    msg.includes('429') ||
    msg.includes('too many requests')
  );
}

const PORT = 3000;
const app = express();

app.use(express.json({ limit: '100mb' }));

// Enforce strict Firebase ID Token authentication on ALL /api routes
app.use('/api', requireAuth);

const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 50 * 1024 * 1024,
    fieldSize: 100 * 1024 * 1024,
    files: 300,
  },
});

// ---------------------------------------------------------------------------
// 1. Workspace State & Bootstrap Endpoints
// ---------------------------------------------------------------------------

app.get('/api/workspace/bootstrap', async (req, res) => {
  try {
    const data = await bootstrapWorkspace(req.actorUid!);
    res.json(data);
  } catch (err) {
    res.status(500).json({
      error: err instanceof Error ? err.message : 'Gagal memuat ruang kerja pengguna.',
    });
  }
});

app.get('/api/workspace/assessments/:classId/students/:studentKey', async (req, res) => {
  try {
    const classAssessment = await loadSingleClassAssessment(req.actorUid!, req.params.classId);
    const student = classAssessment.students.find(
      (s) =>
        makeStudentKey(s.name, s.no) === req.params.studentKey ||
        s.name === req.params.studentKey
    );
    if (!student) {
      res.status(404).json({ error: 'Data siswa tidak ditemukan.' });
      return;
    }
    res.json({ student, className: classAssessment.className });
  } catch (err: any) {
    const status = err?.statusCode || (err instanceof NotFoundError ? 404 : 500);
    res.status(status).json({ error: err.message || 'Gagal memuat detail siswa.' });
  }
});

app.post('/api/assessments/unmatched/assign', async (req, res) => {
  try {
    const { submissionId, targetClass, targetStudentName } = req.body;
    if (!submissionId || !targetClass || !targetStudentName) {
      res.status(400).json({ error: 'Parameter penugasan karya tugas tidak lengkap.' });
      return;
    }
    const updated = await assignUnmatchedSubmissionToStudent(
      req.actorUid!,
      String(submissionId),
      String(targetClass),
      String(targetStudentName)
    );
    res.json(updated);
  } catch (err: any) {
    const status = err?.statusCode || 500;
    res.status(status).json({ error: err.message || 'Gagal menugaskan karya tugas ke siswa.' });
  }
});

// ---------------------------------------------------------------------------
// Custom Rubrics Endpoints (Protected by requireAuth, isolated by verified req.actorUid)
// ---------------------------------------------------------------------------

app.get('/api/rubrics', async (req, res) => {
  try {
    const rubrics = await loadRubrics(req.actorUid!);
    res.json(rubrics);
  } catch (err: any) {
    res.status(500).json({ error: err?.message || 'Gagal memuat daftar rubrik.' });
  }
});

app.get('/api/rubrics/:rubricId', async (req, res) => {
  try {
    const rubric = await loadSingleRubric(req.actorUid!, req.params.rubricId);
    res.json(rubric);
  } catch (err: any) {
    const status = err instanceof RubricNotFound ? 404 : 500;
    res.status(status).json({ error: err?.message || 'Gagal memuat detail rubrik.' });
  }
});

app.post('/api/rubrics', async (req, res) => {
  try {
    const saved = await saveRubricWithVersionCheck(req.actorUid!, req.body);
    res.json(saved);
  } catch (err: any) {
    const status = err instanceof RubricBadRequest ? 400 : 500;
    res.status(status).json({ error: err?.message || 'Gagal membuat rubrik baru.' });
  }
});

app.put('/api/rubrics/:rubricId', async (req, res) => {
  try {
    const body = req.body || {};
    body.rubricId = req.params.rubricId;
    const expectedVersion = body.expectedVersion !== undefined ? Number(body.expectedVersion) : undefined;

    const updated = await saveRubricWithVersionCheck(req.actorUid!, body, expectedVersion);
    res.json(updated);
  } catch (err: any) {
    const status = err instanceof RubricConflict ? 409 : err instanceof RubricBadRequest ? 400 : err instanceof RubricNotFound ? 404 : 500;
    res.status(status).json({ error: err?.message || 'Gagal memperbarui rubrik.' });
  }
});

app.delete('/api/rubrics/:rubricId', async (req, res) => {
  try {
    await deleteRubricMaster(req.actorUid!, req.params.rubricId);
    res.json({ success: true, message: 'Rubrik berhasil dihapus.' });
  } catch (err: any) {
    const status = err instanceof RubricNotFound ? 404 : 500;
    res.status(status).json({ error: err?.message || 'Gagal menghapus rubrik.' });
  }
});

app.post('/api/rosters/upload', upload.array('files', 100), async (req, res) => {
  try {
    const files = (req.files as Express.Multer.File[]) ?? [];
    if (!files.length) {
      res.status(400).json({ error: 'Pilih minimal satu file Excel, CSV, atau Word.' });
      return;
    }

    const parsed = await parseRosterAndTemplateFiles(files);
    const nowWib = formatNowWIB();

    const reports: UploadedFileReport[] = parsed.reports.map((r, i) => ({
      id: crypto.randomUUID(),
      fileName: r.fileName,
      fileSize: files[i]?.buffer.length ?? 0,
      fileType: r.fileName.includes('.')
        ? r.fileName.split('.').pop()?.toUpperCase() || 'FILE'
        : 'CSV/TABEL',
      role: 'roster_template',
      status: r.status,
      summary: r.summary,
      details: r.details,
      classesDetected: r.classesDetected,
      studentsDetected: r.studentsDetected,
      uploadedAtWIB: nowWib,
    }));

    // Persist parsed rosters & template to authoritative user workspace in Firestore
    await saveRosters(req.actorUid!, parsed.rosters, parsed.templateMeta);
    await saveUploadReports(req.actorUid!, reports);

    res.json({
      rosters: parsed.rosters,
      templateMeta: parsed.templateMeta,
      reports,
    });
  } catch (err) {
    res.status(500).json({
      error: err instanceof Error ? err.message : 'Gagal membaca file daftar nama & tabel.',
    });
  }
});

// ---------------------------------------------------------------------------
// 3. Assignments Grading (Scoped strictly to User Workspace)
// ---------------------------------------------------------------------------

app.post('/api/assignments/grade', upload.array('files', 300), async (req, res) => {
  const isStream = String(req.query.stream ?? '') === '1';
  if (isStream) {
    res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('X-Accel-Buffering', 'no');
  }
  const sendLine = (payload: unknown) => {
    if (isStream && !res.writableEnded) {
      res.write(`${JSON.stringify(payload)}\n`);
    }
  };

  // Enforce concurrency limit per UID
  if (!acquireGradingLock(req.actorUid!)) {
    const lockMsg =
      'Proses penilaian tugas sedang berjalan untuk workspace Anda. Mohon tunggu proses selesai.';
    if (isStream) {
      sendLine({ type: 'error', status: 429, deferred: true, error: lockMsg });
      res.end();
    } else {
      res.status(429).json({ deferred: true, error: lockMsg });
    }
    return;
  }

  try {
    const rawFiles = (req.files as Express.Multer.File[]) ?? [];
    if (!rawFiles.length) {
      if (isStream) {
        sendLine({ type: 'error', error: 'Pilih minimal satu dokumen tugas atau nilai ASAS.' });
        res.end();
      } else {
        res.status(400).json({ error: 'Pilih minimal satu dokumen tugas atau nilai ASAS.' });
      }
      return;
    }

    const files = await preprocessFilesForPptx(rawFiles);

    // Load authoritative rosters & assessments from user's Firestore workspace
    const [storedRostersData, storedAssessments] = await Promise.all([
      loadRosters(req.actorUid!),
      loadAssessments(req.actorUid!),
    ]);

    // Fallback/merge if client provided body rosters on fresh upload
    let rosters: ClassRoster[] = storedRostersData.rosters;
    if (rosters.length === 0 && req.body.rostersJson) {
      try {
        rosters = JSON.parse(String(req.body.rostersJson));
      } catch (_e) {
        // ignore
      }
    }

    let templateMeta: TemplateSchema | null = storedRostersData.templateMeta;
    if (!templateMeta && req.body.templateMetaJson) {
      try {
        templateMeta = JSON.parse(String(req.body.templateMetaJson));
      } catch (_e) {
        // ignore
      }
    }

    const existingAssessments: Record<string, ClassAssessment> = { ...storedAssessments };
    const isSupplemental = String(req.body.isSupplemental) === 'true';
    const targetClassName = req.body.targetClassName
      ? String(req.body.targetClassName).trim()
      : undefined;
    const rubricId = req.body?.rubricId ? String(req.body.rubricId).trim() : '';

    const result = rubricId
      ? await processAssignmentsWithCustomRubric({
          actorUid: req.actorUid!,
          rubricId,
          files,
          rosters,
          templateMeta,
          existingAssessments,
          isSupplemental,
          targetClassName,
          onProgress: isStream ? (info) => sendLine({ type: 'progress', ...info }) : undefined,
        })
      : await processAndGradeAssignments({
          files,
          rosters,
          templateMeta,
          existingAssessments,
          isSupplemental,
          targetClassName,
          onProgress: isStream ? (info) => sendLine({ type: 'progress', ...info }) : undefined,
        });

    // Apply design similarity audit & plagiarism enforcement (P1-D)
    for (const [cls, assessment] of Object.entries(result.assessments)) {
      result.assessments[cls] = auditAssessmentDesignSimilarity(assessment);
    }

    // Persist graded assessments & reports to user's Firestore workspace
    const [savedVersions] = await Promise.all([
      saveAssessments(req.actorUid!, result.assessments),
      saveUploadReports(req.actorUid!, result.fileReports),
      saveUnmatchedSubmissions(req.actorUid!, result.unmatchedSubmissions),
    ]);
    for (const [cls, a] of Object.entries(result.assessments)) {
      if (savedVersions[cls] !== undefined) {
        a.version = savedVersions[cls];
      }
    }

    if (isStream) {
      sendLine({ type: 'result', data: result });
      res.end();
    } else {
      res.json(result);
    }
  } catch (err: any) {
    const msg = String(err?.message ?? 'Terjadi kesalahan saat menilai dokumen.');
    const isQuotaOrLimit = isQuotaExhaustedError(err);
    const status = isQuotaOrLimit
      ? 429
      : err instanceof RubricNotFound
      ? 404
      : err instanceof RubricBadRequest
      ? 400
      : msg.includes('GEMINI_API_KEY')
      ? 503
      : 500;
    if (isStream) {
      sendLine({
        type: 'error',
        status,
        deferred: isQuotaOrLimit,
        error: isQuotaOrLimit
          ? `Tertunda (Quota API habis sementara): ${msg}`
          : msg,
      });
      res.end();
    } else {
      res.status(status).json({
        deferred: isQuotaOrLimit,
        error: isQuotaOrLimit ? `Tertunda (Quota API habis sementara): ${msg}` : msg,
      });
    }
  } finally {
    releaseGradingLock(req.actorUid!);
  }
});

// ---------------------------------------------------------------------------
// 4. ASAS Upload (Scoped strictly to User Workspace)
// ---------------------------------------------------------------------------

app.post('/api/asas/upload', upload.array('files', 100), async (req, res) => {
  const isStream = String(req.query.stream ?? '') === '1';
  if (isStream) {
    res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('X-Accel-Buffering', 'no');
  }
  const sendLine = (payload: unknown) => {
    if (isStream && !res.writableEnded) {
      res.write(`${JSON.stringify(payload)}\n`);
    }
  };

  if (!acquireGradingLock(req.actorUid!)) {
    const lockMsg =
      'Operasi pemrosesan file sedang berjalan untuk workspace Anda. Mohon tunggu proses selesai.';
    if (isStream) {
      sendLine({ type: 'error', status: 429, deferred: true, error: lockMsg });
      res.end();
    } else {
      res.status(429).json({ deferred: true, error: lockMsg });
    }
    return;
  }

  try {
    const files = (req.files as Express.Multer.File[]) ?? [];
    if (!files.length) {
      if (isStream) {
        sendLine({
          type: 'error',
          error: 'Pilih minimal satu file Nilai ASAS (Excel, CSV, Word, PDF, atau ZIP).',
        });
        res.end();
      } else {
        res.status(400).json({
          error: 'Pilih minimal satu file Nilai ASAS (Excel, CSV, Word, PDF, atau ZIP).',
        });
      }
      return;
    }

    // Load authoritative data from user's Firestore workspace
    const [storedRostersData, storedAssessments] = await Promise.all([
      loadRosters(req.actorUid!),
      loadAssessments(req.actorUid!),
    ]);

    let rosters: ClassRoster[] = storedRostersData.rosters;
    if (rosters.length === 0 && req.body.rostersJson) {
      try {
        rosters = JSON.parse(String(req.body.rostersJson));
      } catch (_e) {
        // ignore
      }
    }

    let templateMeta: TemplateSchema | null = storedRostersData.templateMeta;
    if (!templateMeta && req.body.templateMetaJson) {
      try {
        templateMeta = JSON.parse(String(req.body.templateMetaJson));
      } catch (_e) {
        // ignore
      }
    }

    const result = await processAsasFiles({
      files,
      rosters,
      templateMeta,
      existingAssessments: storedAssessments,
      onProgress: isStream ? (info) => sendLine({ type: 'progress', ...info }) : undefined,
    });

    // Persist updated assessments and upload reports
    const [savedVersions] = await Promise.all([
      saveAssessments(req.actorUid!, result.assessments),
      saveUploadReports(req.actorUid!, result.fileReports),
    ]);
    for (const [cls, a] of Object.entries(result.assessments)) {
      if (savedVersions[cls] !== undefined) {
        a.version = savedVersions[cls];
      }
    }

    if (isStream) {
      sendLine({ type: 'result', data: result });
      res.end();
    } else {
      res.json(result);
    }
  } catch (err: any) {
    const msg = String(err?.message ?? 'Terjadi kesalahan saat membaca file Nilai ASAS.');
    const isQuotaOrLimit = isQuotaExhaustedError(err);
    const status = isQuotaOrLimit ? 429 : msg.includes('GEMINI_API_KEY') ? 503 : 500;
    if (isStream) {
      sendLine({
        type: 'error',
        status,
        deferred: isQuotaOrLimit,
        error: isQuotaOrLimit ? `Tertunda (Quota API habis sementara): ${msg}` : msg,
      });
      res.end();
    } else {
      res.status(status).json({
        deferred: isQuotaOrLimit,
        error: isQuotaOrLimit ? `Tertunda (Quota API habis sementara): ${msg}` : msg,
      });
    }
  } finally {
    releaseGradingLock(req.actorUid!);
  }
});

// ---------------------------------------------------------------------------
// 5. Recalculation (Transactional, Optimistic Concurrency 409, and Audit Log)
// ---------------------------------------------------------------------------

app.post('/api/assessments/recalculate', async (req, res) => {
  try {
    const body = req.body || {};

    // Primary server-authoritative student recalculate route
    if (body.className && body.studentName) {
      const updated = await recalculateStudentInWorkspace({
        actorUid: req.actorUid!,
        className: String(body.className),
        studentName: String(body.studentName),
        submissionUpdates: body.submissionUpdates,
        updatedSubmissions: body.updatedSubmissions,
        updatedAsasScore: body.updatedAsasScore ?? null,
        expectedVersion: body.expectedVersion,
        idempotencyKey: body.idempotencyKey ? String(body.idempotencyKey) : undefined,
        verificationReason:
          typeof body.verificationReason === 'string' ? body.verificationReason : undefined,
        changeSource: 'server_authoritative_recalculate',
      });
      res.json(updated);
      return;
    }

    // Legacy client payload adapter: { assessment: ClassAssessment }
    // Routes strictly through recalculateStudentInWorkspace using Firestore as authoritative source
    const assessment = body.assessment as ClassAssessment | undefined;
    if (!assessment || !assessment.className || !Array.isArray(assessment.students)) {
      res.status(400).json({ error: 'Data penilaian kelas tidak valid.' });
      return;
    }

    const existing = await loadSingleClassAssessment(req.actorUid!, String(assessment.className));

    let runningExpectedVersion: number | undefined;
    if (body.expectedVersion !== undefined && body.expectedVersion !== null && body.expectedVersion !== '') {
      const parsedVer = Number(body.expectedVersion);
      if (!Number.isInteger(parsedVer) || parsedVer < 1) {
        throw new BadRequestError('Parameter expectedVersion harus berupa bilangan bulat positif.');
      }
      if ((existing.version ?? 1) !== parsedVer) {
        throw new ConflictError(
          `Konflik versi data: Data kelas telah diubah di sesi lain (versi server: ${existing.version ?? 1}, versi diminta: ${parsedVer}). Silakan muat ulang.`
        );
      }
      runningExpectedVersion = parsedVer;
    }

    let latestAssessment: ClassAssessment = existing;
    const storedByStudentName = new Map(existing.students.map((st) => [st.name, st]));

    for (const clientSt of assessment.students) {
      if (!clientSt || typeof clientSt.name !== 'string') continue;
      const storedSt = storedByStudentName.get(clientSt.name);
      if (!storedSt) continue;

      const validatedAsas = validateAsasScoreInput(clientSt.asasScore);
      const asasChanged = validatedAsas !== (storedSt.asasScore ?? null);

      const patches: ManualSubmissionTimestampPatch[] = [];
      const storedSubById = new Map((storedSt.submissions || []).map((s) => [s.id, s]));

      if (Array.isArray(clientSt.submissions)) {
        for (const clientSub of clientSt.submissions) {
          if (!clientSub || typeof clientSub !== 'object') continue;
          const subId = typeof clientSub.id === 'string' ? clientSub.id.trim() : '';
          if (!subId) continue;
          const storedSub = storedSubById.get(subId);
          if (!storedSub) continue;

          if (clientSub.timestampSource === 'manual' && clientSub.submissionTimestampWIB) {
            const parsed = parseTimestampDetailed(String(clientSub.submissionTimestampWIB));
            if (!parsed.hasTime || !parsed.normalizedWib) {
              throw new BadRequestError(
                `Format waktu pengumpulan tidak valid atau tanpa jam untuk '${subId}'.`
              );
            }
            if (
              storedSub.timestampSource !== 'manual' ||
              storedSub.submissionTimestampWIB !== parsed.normalizedWib
            ) {
              patches.push({
                submissionId: subId,
                action:
                  storedSub.submissionTimestampWIB === parsed.normalizedWib &&
                  storedSub.timestampSource !== 'manual'
                    ? 'confirm_existing'
                    : 'set_manual',
                submissionTimestampWIB: parsed.normalizedWib,
              });
            }
          } else if (
            (clientSub.timestampSource === 'missing' || clientSub.submissionTimestampWIB === null) &&
            storedSub.submissionTimestampWIB !== null
          ) {
            patches.push({
              submissionId: subId,
              action: 'clear_timestamp',
              submissionTimestampWIB: null,
            });
          }
        }
      }

      if (asasChanged || patches.length > 0) {
        latestAssessment = await recalculateStudentInWorkspace({
          actorUid: req.actorUid!,
          className: existing.className,
          studentName: storedSt.name,
          submissionUpdates: patches,
          updatedSubmissions: clientSt.submissions,
          updatedAsasScore: validatedAsas,
          expectedVersion: runningExpectedVersion,
          verificationReason:
            typeof body.verificationReason === 'string' ? body.verificationReason : undefined,
          changeSource: 'legacy_recalculate_adapter',
        });
        runningExpectedVersion = latestAssessment.version;
      }
    }

    res.json(latestAssessment);
  } catch (err: any) {
    const status =
      err?.statusCode ||
      (err instanceof BadRequestError
        ? 400
        : err instanceof NotFoundError
        ? 404
        : err instanceof ConflictError
        ? 409
        : 500);
    res.status(status).json({
      error: err instanceof Error ? err.message : 'Gagal menghitung ulang nilai.',
    });
  }
});

// ---------------------------------------------------------------------------
// 6. Exports (Authoritative data read exclusively from User Workspace)
// ---------------------------------------------------------------------------

async function buildExportPayload(
  assessment: ClassAssessment,
  version: ExportVersion,
  format: ExportFormat
): Promise<{ buffer: Buffer; mimeType: string; filename: string }> {
  return await buildEnhancedExportPayload(assessment, version, format);
}

function extractValidatedZipExportTargets(body: any): {
  targetClasses: string[] | null;
  versionMode: 'guru' | 'siswa' | 'both';
  formatMode: ExportFormat | 'all';
} {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new BadRequestError('Body permintaan ekspor tidak valid.');
  }

  // 1. Validate version
  let versionMode: 'guru' | 'siswa' | 'both' = 'both';
  if (body.version !== undefined && body.version !== null && body.version !== '') {
    if (typeof body.version !== 'string' || !['guru', 'siswa', 'both'].includes(body.version)) {
      throw new BadRequestError('Parameter version tidak valid. Pilih "guru", "siswa", atau "both".');
    }
    versionMode = body.version as 'guru' | 'siswa' | 'both';
  }

  // 2. Validate format
  let formatMode: ExportFormat | 'all' = 'all';
  if (body.format !== undefined && body.format !== null && body.format !== '') {
    if (
      typeof body.format !== 'string' ||
      !['docx', 'xlsx', 'pdf', 'all'].includes(String(body.format).toLowerCase())
    ) {
      throw new BadRequestError('Parameter format tidak valid. Pilih "docx", "xlsx", "pdf", atau "all".');
    }
    formatMode = String(body.format).toLowerCase() as ExportFormat | 'all';
  }

  const validateClassIdentifierString = (val: unknown, paramName: string): string => {
    if (typeof val !== 'string') {
      throw new BadRequestError(`Parameter ${paramName} harus berupa teks.`);
    }
    const trimmed = val.trim();
    if (!trimmed || trimmed.length > 100 || /[\0\r\n]/.test(trimmed)) {
      throw new BadRequestError(`Parameter ${paramName} tidak valid.`);
    }
    return trimmed;
  };

  const targetSet = new Set<string>();

  if (body.classId !== undefined && body.classId !== null) {
    targetSet.add(validateClassIdentifierString(body.classId, 'classId'));
  }

  if (body.className !== undefined && body.className !== null) {
    targetSet.add(validateClassIdentifierString(body.className, 'className'));
  }

  if (body.classNames !== undefined && body.classNames !== null) {
    if (!Array.isArray(body.classNames) || body.classNames.length === 0) {
      throw new BadRequestError('Parameter classNames harus berupa array tidak kosong.');
    }
    for (let i = 0; i < body.classNames.length; i++) {
      targetSet.add(validateClassIdentifierString(body.classNames[i], `classNames[${i}]`));
    }
  }

  if (body.classIds !== undefined && body.classIds !== null) {
    if (!Array.isArray(body.classIds) || body.classIds.length === 0) {
      throw new BadRequestError('Parameter classIds harus berupa array tidak kosong.');
    }
    for (let i = 0; i < body.classIds.length; i++) {
      targetSet.add(validateClassIdentifierString(body.classIds[i], `classIds[${i}]`));
    }
  }

  if (body.assessments !== undefined && body.assessments !== null) {
    if (!Array.isArray(body.assessments) || body.assessments.length === 0) {
      throw new BadRequestError('Parameter assessments harus berupa array tidak kosong.');
    }
    for (let i = 0; i < body.assessments.length; i++) {
      const item = body.assessments[i];
      if (!item || typeof item !== 'object' || Array.isArray(item)) {
        throw new BadRequestError(`Item assessments[${i}] tidak valid.`);
      }
      const rawName =
        item.className !== undefined && item.className !== null
          ? item.className
          : item.classId !== undefined && item.classId !== null
          ? item.classId
          : undefined;
      if (rawName === undefined) {
        throw new BadRequestError(
          `Item assessments[${i}] wajib memiliki field className atau classId.`
        );
      }
      targetSet.add(validateClassIdentifierString(rawName, `assessments[${i}].className`));
    }
  }

  return {
    targetClasses: targetSet.size > 0 ? Array.from(targetSet) : null,
    versionMode,
    formatMode,
  };
}

// Unified export route: Word (.docx), Excel (.xlsx), or PDF (.pdf) in F4 Landscape
app.post('/api/export/file', async (req, res) => {
  try {
    const rawTarget =
      req.body.classId !== undefined && req.body.classId !== null
        ? req.body.classId
        : req.body.className !== undefined && req.body.className !== null
        ? req.body.className
        : req.body.assessment?.className !== undefined && req.body.assessment?.className !== null
        ? req.body.assessment.className
        : req.body.assessment?.classId;

    if (
      typeof rawTarget !== 'string' ||
      !rawTarget.trim() ||
      rawTarget.trim().length > 100 ||
      /[\0\r\n]/.test(rawTarget)
    ) {
      res.status(400).json({ error: 'Parameter data kelas untuk ekspor tidak valid.' });
      return;
    }

    const targetClassName = rawTarget.trim();

    if (
      req.body.version !== undefined &&
      req.body.version !== null &&
      !['guru', 'siswa'].includes(req.body.version)
    ) {
      res.status(400).json({ error: 'Versi ekspor tidak valid. Pilih "guru" atau "siswa".' });
      return;
    }

    const rawFormat = String(req.body.format ?? 'docx').toLowerCase();
    if (!['docx', 'xlsx', 'pdf'].includes(rawFormat)) {
      res.status(400).json({ error: 'Format ekspor tidak valid. Pilih "docx", "xlsx", atau "pdf".' });
      return;
    }

    // Load authoritative class assessment from user's Firestore workspace
    const assessment = await loadSingleClassAssessment(req.actorUid!, targetClassName);

    const version: ExportVersion = req.body.version === 'siswa' ? 'siswa' : 'guru';
    const format: ExportFormat = rawFormat as ExportFormat;

    const { buffer, mimeType, filename } = await buildExportPayload(assessment, version, format);
    res.setHeader('Content-Type', mimeType);
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.send(buffer);
  } catch (err: any) {
    const status =
      err?.statusCode ||
      (err instanceof NotFoundError ? 404 : err instanceof BadRequestError ? 400 : 500);
    res.status(status).json({
      error: err instanceof Error ? err.message : 'Gagal membuat file penilaian.',
    });
  }
});

// Legacy endpoint preserved for direct .docx export
app.post('/api/export/docx', async (req, res) => {
  try {
    const rawTarget =
      req.body.classId !== undefined && req.body.classId !== null
        ? req.body.classId
        : req.body.className !== undefined && req.body.className !== null
        ? req.body.className
        : req.body.assessment?.className !== undefined && req.body.assessment?.className !== null
        ? req.body.assessment.className
        : req.body.assessment?.classId;

    if (
      typeof rawTarget !== 'string' ||
      !rawTarget.trim() ||
      rawTarget.trim().length > 100 ||
      /[\0\r\n]/.test(rawTarget)
    ) {
      res.status(400).json({ error: 'Parameter data kelas untuk ekspor Word tidak valid.' });
      return;
    }

    const targetClassName = rawTarget.trim();

    if (
      req.body.version !== undefined &&
      req.body.version !== null &&
      !['guru', 'siswa'].includes(req.body.version)
    ) {
      res.status(400).json({ error: 'Versi ekspor tidak valid. Pilih "guru" atau "siswa".' });
      return;
    }

    const assessment = await loadSingleClassAssessment(req.actorUid!, targetClassName);
    const version: ExportVersion = req.body.version === 'siswa' ? 'siswa' : 'guru';

    const { buffer, mimeType, filename } = await buildExportPayload(assessment, version, 'docx');
    res.setHeader('Content-Type', mimeType);
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.send(buffer);
  } catch (err: any) {
    const status =
      err?.statusCode ||
      (err instanceof NotFoundError ? 404 : err instanceof BadRequestError ? 400 : 500);
    res.status(status).json({
      error: err instanceof Error ? err.message : 'Gagal membuat dokumen Word.',
    });
  }
});

// Export one or multiple graded classes as ZIP containing Versi_Guru and/or Versi_Siswa
// Server-Authoritative: Loads assessments solely from Firestore, strictly enforces class isolation.
app.post('/api/export/all-zip', async (req, res) => {
  try {
    const { targetClasses, versionMode, formatMode } = extractValidatedZipExportTargets(req.body || {});

    let assessments: ClassAssessment[];

    if (targetClasses !== null) {
      // Specific class or classes requested:
      // Authoritatively load each requested class exclusively from the authenticated user's workspace in Firestore.
      // If any requested class is not found in req.actorUid's workspace, loadSingleClassAssessment throws NotFoundError (404),
      // preventing cross-workspace and cross-class leakage. Client-supplied students/submissions are ignored.
      assessments = [];
      for (const targetName of targetClasses) {
        const classAssessment = await loadSingleClassAssessment(req.actorUid!, targetName);
        assessments.push(classAssessment);
      }
    } else {
      // All classes in workspace requested:
      const storedAssessmentsMap = await loadAssessments(req.actorUid!);
      assessments = Object.values(storedAssessmentsMap);

      if (assessments.length === 0) {
        res.status(400).json({ error: 'Belum ada dokumen kelas untuk diunduh pada workspace Anda.' });
        return;
      }
    }

    const formatsToExport: ExportFormat[] =
      formatMode === 'all' ? ['docx', 'xlsx', 'pdf'] : [formatMode];

    const tasks: Array<{ assessment: ClassAssessment; version: ExportVersion; fmt: ExportFormat }> =
      [];
    for (const assessment of assessments) {
      for (const fmt of formatsToExport) {
        if (versionMode !== 'siswa') {
          tasks.push({ assessment, version: 'guru', fmt });
        }
        if (versionMode !== 'guru') {
          tasks.push({ assessment, version: 'siswa', fmt });
        }
      }
    }

    const generated = await runWithConcurrency(tasks, 6, async (t) => {
      const payload = await buildExportPayload(t.assessment, t.version, t.fmt);
      const folderVer = t.version === 'guru' ? 'Versi_Guru' : 'Versi_Siswa';
      return {
        zipPath: `${folderVer}/${t.fmt.toUpperCase()}/${payload.filename}`,
        buffer: payload.buffer,
      };
    });

    const zip = new JSZip();
    for (const item of generated) {
      zip.file(item.zipPath, item.buffer);
    }

    const downloadName =
      assessments.length === 1
        ? `Penilaian_SKI_Kelas_${assessments[0].className.replace(/[^a-zA-Z0-9_-]+/g, '_')}.zip`
        : 'Penilaian_SKI_Semua_Kelas.zip';

    const zipBuffer = await zip.generateAsync({ type: 'nodebuffer' });
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', `attachment; filename="${downloadName}"`);
    res.send(zipBuffer);
  } catch (err: any) {
    const status =
      err?.statusCode ||
      (err instanceof NotFoundError ? 404 : err instanceof BadRequestError ? 400 : 500);
    res.status(status).json({
      error: err instanceof Error ? err.message : 'Gagal membuat arsip ZIP dokumen penilaian.',
    });
  }
});

// ---------------------------------------------------------------------------
// 7. Server Initialization & Static Assets
// ---------------------------------------------------------------------------

async function startServer() {
  const isProd = process.env.NODE_ENV === 'production';

  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      const indexFile = path.join(distPath, 'index.html');
      if (fs.existsSync(indexFile)) {
        res.sendFile(indexFile);
      } else {
        res.status(404).send('Build output not found.');
      }
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Server running on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
