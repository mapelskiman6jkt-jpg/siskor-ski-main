import express from 'express';
import cors from 'cors';
import multer from 'multer';
import { createServer as createViteServer } from 'vite';
import path from 'path';
import { fileURLToPath } from 'url';
import dotenv from 'dotenv';

import {
  ClassAssessment,
  ClassRoster,
  ExportFormat,
  ExportVersion,
  ManualSubmissionTimestampPatch,
  SubmissionItem,
  TemplateSchema,
  UploadedFileReport,
} from './shared/types.js';
import { parseRosterAndTemplateFiles } from './server/rosterTemplateParser.js';
import { extractAndGradeSubmissions } from './server/documentExtractor.js';
import { parseAsasFiles } from './server/asasParser.js';
import {
  evaluateStudentDeadlineRules,
  formatNowWIB,
} from './server/wibDeadlineEngine.js';
import {
  generateAllClassesZip,
  generateSingleExportBuffer,
} from './server/exportGenerator.js';
import { verifyWorkspaceActor } from './server/firebaseAdmin.js';
import {
  assignUnmatchedSubmissionInWorkspace,
  bootstrapWorkspace,
  clearSubmissionsForClasses,
  deleteClassFromWorkspace,
  deleteUploadReportAndReset,
  loadAllAssessments,
  loadAllRosters,
  loadSingleClassAssessment,
  recalculateStudentWithAudit,
  saveAssessments,
  saveRosters,
  saveTemplateMeta,
  saveUnmatchedSubmissions,
  saveUploadReports,
  VersionConflictError,
} from './server/workspaceStore.js';
import {
  createWorkspaceRubric,
  deleteWorkspaceRubric,
  getWorkspaceRubricById,
  listWorkspaceRubrics,
  seedDefaultRubricIfEmpty,
  updateWorkspaceRubric,
} from './server/rubricStore.js';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const PORT = Number(process.env.PORT) || 3000;

app.use(cors());
app.use(express.json({ limit: '50mb' }));
app.use(express.urlencoded({ extended: true, limit: '50mb' }));

const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 60 * 1024 * 1024,
    files: 60,
  },
});

const activeHeavyOperations = new Map<string, string>();

// ---------------------------------------------------------------------------
// Health & Public Status Endpoint
// ---------------------------------------------------------------------------
app.get('/api/health', (_req, res) => {
  res.json({
    ok: true,
    timezone: 'Asia/Jakarta (WIB / UTC+7)',
    serverTimeWIB: formatNowWIB(),
    hasGeminiKey: Boolean(process.env.GEMINI_API_KEY),
    isolatedWorkspaceAuth: true,
  });
});

// ---------------------------------------------------------------------------
// Workspace Authentication & Isolation Middleware for all /api/* routes
// ---------------------------------------------------------------------------
app.use('/api', verifyWorkspaceActor);

// ---------------------------------------------------------------------------
// Workspace State & Bootstrap Endpoints
// ---------------------------------------------------------------------------

app.get('/api/workspace/bootstrap', async (req, res) => {
  try {
    const uid = req.actorUid!;
    await seedDefaultRubricIfEmpty(uid);
    const data = await bootstrapWorkspace(uid);
    res.json(data);
  } catch (err: any) {
    res.status(500).json({ error: err?.message || 'Gagal memuat ruang kerja.' });
  }
});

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
// Rubric Management Endpoints (Workspace-Scoped)
// ---------------------------------------------------------------------------

app.get('/api/rubrics', async (req, res) => {
  try {
    const uid = req.actorUid!;
    await seedDefaultRubricIfEmpty(uid);
    const rubrics = await listWorkspaceRubrics(uid);
    res.json(rubrics);
  } catch (err: any) {
    res.status(500).json({ error: err?.message || 'Gagal memuat daftar rubrik.' });
  }
});

app.post('/api/rubrics', async (req, res) => {
  try {
    const uid = req.actorUid!;
    const created = await createWorkspaceRubric(uid, req.body || {});
    res.status(201).json(created);
  } catch (err: any) {
    res.status(400).json({ error: err?.message || 'Gagal menyimpan rubrik baru.' });
  }
});

app.put('/api/rubrics/:rubricId', async (req, res) => {
  try {
    const uid = req.actorUid!;
    const updated = await updateWorkspaceRubric(uid, req.params.rubricId, req.body || {});
    res.json(updated);
  } catch (err: any) {
    const status = String(err?.message || '').includes('tidak ditemukan') ? 404 : 400;
    res.status(status).json({ error: err?.message || 'Gagal memperbarui rubrik.' });
  }
});

app.delete('/api/rubrics/:rubricId', async (req, res) => {
  try {
    const uid = req.actorUid!;
    await deleteWorkspaceRubric(uid, req.params.rubricId);
    res.json({ ok: true, deletedId: req.params.rubricId });
  } catch (err: any) {
    res.status(400).json({ error: err?.message || 'Gagal menghapus rubrik.' });
  }
});

// ---------------------------------------------------------------------------
// 1. Parse Roster & Template Files (Persisted to Actor Workspace)
// ---------------------------------------------------------------------------
app.post('/api/rosters/upload', upload.array('files'), async (req, res) => {
  const uid = req.actorUid!;
  if (activeHeavyOperations.has(uid)) {
    res.status(429).json({
      error: `Operasi "${activeHeavyOperations.get(uid)}" sedang berjalan pada sesi Anda. Harap tunggu hingga selesai.`,
    });
    return;
  }

  activeHeavyOperations.set(uid, 'Baca Daftar Nama Siswa');
  try {
    const files = (req.files as Express.Multer.File[]) || [];
    if (files.length === 0) {
      res.status(400).json({ error: 'Tidak ada file daftar siswa yang diunggah.' });
      return;
    }

    const parsed = await parseRosterAndTemplateFiles(
      files.map((f) => ({ originalname: f.originalname, buffer: f.buffer }))
    );

    await saveRosters(uid, parsed.rosters);
    await saveTemplateMeta(uid, parsed.templateMeta);
    await saveUploadReports(uid, parsed.reports);

    if (parsed.rosters.length > 0) {
      const existingAssessments = await loadAllAssessments(uid);
      const toCreate: Record<string, ClassAssessment> = {};
      const now = formatNowWIB();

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
      reports: parsed.reports,
    });
  } catch (err: any) {
    console.error('Error parsing rosters:', err);
    res.status(500).json({ error: err?.message || 'Gagal membaca file daftar siswa.' });
  } finally {
    activeHeavyOperations.delete(uid);
  }
});

// ---------------------------------------------------------------------------
// 2. Grade Infographic Assignment Documents (Initial & Supplemental)
// ---------------------------------------------------------------------------
app.post('/api/assignments/grade', upload.array('files'), async (req, res) => {
  const uid = req.actorUid!;
  const isStream = req.query.stream === '1';

  if (activeHeavyOperations.has(uid)) {
    res.status(429).json({
      error: `Operasi "${activeHeavyOperations.get(uid)}" sedang berjalan pada sesi Anda. Harap tunggu hingga selesai.`,
    });
    return;
  }

  activeHeavyOperations.set(uid, 'Penilaian Tugas Infografis');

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
    const files = (req.files as Express.Multer.File[]) || [];
    if (files.length === 0) {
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

    const activeRubric = requestedRubricId
      ? await getWorkspaceRubricById(uid, requestedRubricId)
      : null;

    if (replaceExisting) {
      await clearSubmissionsForClasses(
        uid,
        targetClassName ? [targetClassName] : undefined
      );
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

    const result = await extractAndGradeSubmissions({
      files: files.map((f) => ({ originalname: f.originalname, buffer: f.buffer })),
      rosters,
      templateMeta,
      existingAssessments: storedAssessments,
      isSupplemental,
      targetClassName,
      rubric: activeRubric,
      onProgress: (done, total, message) => {
        sendEvent({ type: 'progress', done, total, message });
      },
    });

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
    const msg = err?.message || 'Gagal memproses dokumen tugas siswa.';
    if (isStream) {
      sendEvent({ type: 'error', error: msg });
      res.end();
    } else {
      res.status(500).json({ error: msg });
    }
  } finally {
    activeHeavyOperations.delete(uid);
  }
});

// ---------------------------------------------------------------------------
// 3. Upload & Match ASAS Scores (Persisted to Actor Workspace)
// ---------------------------------------------------------------------------
app.post('/api/asas/upload', upload.array('files'), async (req, res) => {
  const uid = req.actorUid!;
  const isStream = req.query.stream === '1';

  if (activeHeavyOperations.has(uid)) {
    res.status(429).json({
      error: `Operasi "${activeHeavyOperations.get(uid)}" sedang berjalan pada sesi Anda. Harap tunggu hingga selesai.`,
    });
    return;
  }

  activeHeavyOperations.set(uid, 'Unggah Nilai ASAS');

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

    const result = await parseAsasFiles({
      files: files.map((f) => ({ originalname: f.originalname, buffer: f.buffer })),
      rosters,
      templateMeta,
      existingAssessments: storedAssessments,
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
    activeHeavyOperations.delete(uid);
  }
});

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
// 5. Assign Unmatched Submission to Student in Workspace
// ---------------------------------------------------------------------------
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
app.post('/api/export/file', async (req, res) => {
  const uid = req.actorUid!;
  try {
    const classId = String(req.body.classId || req.body.assessment?.className || '');
    const version = (req.body.version || 'guru') as ExportVersion;
    const format = (req.body.format || 'docx') as ExportFormat;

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

    const { buffer, mimeType, fileName } = await generateSingleExportBuffer(
      assessment,
      version,
      format
    );

    res.setHeader('Content-Type', mimeType);
    res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
    res.send(buffer);
  } catch (err: any) {
    console.error('Error generating single export file:', err);
    res.status(500).json({ error: err?.message || 'Gagal membuat file ekspor.' });
  }
});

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

    const zipBuffer = await generateAllClassesZip(assessments, version, format);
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
// Vite Middleware / Static Production Server
// ---------------------------------------------------------------------------
async function startServer() {
  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Siskor SKI server running on http://localhost:${PORT}`);
  });
}

startServer();
