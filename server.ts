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
  ExportFormatwExportFormat,
  ExportVersion,
  TeTemplateSchemamplateSchema,
  UploadedFileReport,
} from './shared/types.ts';
import {
  evaluateStudentDeadlineRules,
  formatNowWIB,
  formatTimestampWIB,
  parseWibTimestamp,
} from './server/deadlineEngine.ts';
import { parseRosterAndTemplateFiles } from './server/parsers.ts';
import { processAndGradeAssignments, processAsasFiles } from './server/assessmentEngine.ts';
import { runWithConcurrency } from './server/geminiGrader.ts';
import { generateClassAssessmentDocx } from './server/docxGenerator.ts';
import { generateClassAssessmentExcel } from './server/excelGenerator.ts';
import { generateClassAssessmentPdf } from './server/pdfGenerator.ts';

const PORT = 3000;
const app = express();

app.use(express.json({ limit: '100mb' }));

const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 50 * 1024 * 1024,
    fieldSize: 100 * 1024 * 1024,
    files: 300,
  },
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

  try {
    const files = (req.files as Express.Multer.File[]) ?? [];
    if (!files.length) {
      if (isStream) {
        sendLine({ type: 'error', error: 'Pilih minimal satu dokumen tugas atau nilai ASAS.' });
        res.end();
      } else {
        res.status(400).json({ error: 'Pilih minimal satu dokumen tugas atau nilai ASAS.' });
      }
      return;
    }

    const rosters: ClassRoster[] = req.body.rostersJson
      ? JSON.parse(String(req.body.rostersJson))
      : [];
    const templateMeta: TemplateSchema | null = req.body.templateMetaJson
      ? JSON.parse(String(req.body.templateMetaJson))
      : null;
    const existingAssessments: Record<string, ClassAssessment> | undefined = req.body
      .existingAssessmentsJson
      ? JSON.parse(String(req.body.existingAssessmentsJson))
      : undefined;
    const isSupplemental = String(req.body.isSupplemental) === 'true';
    const targetClassName = req.body.targetClassName
      ? String(req.body.targetClassName).trim()
      : undefined;

    const result = await processAndGradeAssignments({
      files,
      rosters,
      templateMeta,
      existingAssessments,
      isSupplemental,
      targetClassName,
      onProgress: isStream ? (info) => sendLine({ type: 'progress', ...info }) : undefined,
    });

    if (isStream) {
      sendLine({ type: 'result', data: result });
      res.end();
    } else {
      res.json(result);
    }
  } catch (err: any) {
    const msg = String(err?.message ?? 'Terjadi kesalahan saat menilai dokumen.');
    const status = msg.includes('GEMINI_API_KEY') ? 503 : 500;
    if (isStream) {
      sendLine({ type: 'error', error: msg });
      res.end();
    } else {
      res.status(status).json({ error: msg });
    }
  }
});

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
        res
          .status(400)
          .json({ error: 'Pilih minimal satu file Nilai ASAS (Excel, CSV, Word, PDF, atau ZIP).' });
      }
      return;
    }

    const rosters: ClassRoster[] = req.body.rostersJson
      ? JSON.parse(String(req.body.rostersJson))
      : [];
    const templateMeta: TemplateSchema | null = req.body.templateMetaJson
      ? JSON.parse(String(req.body.templateMetaJson))
      : null;
    const existingAssessments: Record<string, ClassAssessment> | undefined = req.body
      .existingAssessmentsJson
      ? JSON.parse(String(req.body.existingAssessmentsJson))
      : undefined;

    const result = await processAsasFiles({
      files,
      rosters,
      templateMeta,
      existingAssessments,
      onProgress: isStream ? (info) => sendLine({ type: 'progress', ...info }) : undefined,
    });

    if (isStream) {
      sendLine({ type: 'result', data: result });
      res.end();
    } else {
      res.json(result);
    }
  } catch (err: any) {
    const msg = String(err?.message ?? 'Terjadi kesalahan saat membaca file Nilai ASAS.');
    const status = msg.includes('GEMINI_API_KEY') ? 503 : 500;
    if (isStream) {
      sendLine({ type: 'error', error: msg });
      res.end();
    } else {
      res.status(status).json({ error: msg });
    }
  }
});

app.post('/api/assessments/recalculate', (req, res) => {
  try {
    const assessment = req.body.assessment as ClassAssessment | undefined;
    if (!assessment || !Array.isArray(assessment.students)) {
      res.status(400).json({ error: 'Data penilaian kelas tidak valid.' });
      return;
    }

    const updatedStudents = assessment.students.map((st) => {
      const normalizedSubs = st.submissions.map((sub) => {
        const parsedIso = sub.submissionTimestampWIB
          ? parseWibTimestamp(sub.submissionTimestampWIB)
          : null;
        return {
          ...sub,
          submissionTimestampWIB: parsedIso,
          timestampDisplayWIB: parsedIso ? formatTimestampWIB(parsedIso) : 'Tidak tercantum',
        };
      });
      const evalRes = evaluateStudentDeadlineRules(normalizedSubs, st.asasScore ?? null);
      return {
        ...st,
        inf1Orig: evalRes.inf1Orig,
        inf1Theme: evalRes.inf1Theme,
        inf2Orig: evalRes.inf2Orig,
        inf2Theme: evalRes.inf2Theme,
        inf3Orig: evalRes.inf3Orig,
        inf3Theme: evalRes.inf3Theme,
        inf1Score: evalRes.inf1Score,
        inf2Score: evalRes.inf2Score,
        inf3Score: evalRes.inf3Score,
        atsScore: evalRes.atsScore,
        raportAverage: evalRes.raportAverage,
        infographicDescription: evalRes.infographicDescription,
        submissions: evalRes.updatedSubmissions,
        deadlineSummary: evalRes.deadlineSummary,
        primaryLink: evalRes.primaryLink,
        workTypeSummary: evalRes.workTypeSummary,
        latestUploadDateWIB: evalRes.latestUploadDateWIB,
        zeroReasonSummary: evalRes.zeroReasonSummary,
      };
    });

    res.json({
      ...assessment,
      updatedAtWIB: formatNowWIB(),
      students: updatedStudents,
    });
  } catch (err) {
    res.status(500).json({
      error: err instanceof Error ? err.message : 'Gagal menghitung ulang nilai.',
    });
  }
});

async function buildExportPayload(
  assessment: ClassAssessment,
  version: ExportVersion,
  format: ExportFormat
): Promise<{ buffer: Buffer; mimeType: string; filename: string }> {
  const safeClassName = assessment.className.replace(/[^a-zA-Z0-9_-]+/g, '_');
  const suffix = version === 'siswa' ? 'Versi_Siswa' : 'Versi_Guru';

  if (format === 'xlsx') {
    const buffer = await generateClassAssessmentExcel(assessment, version);
    return {
      buffer,
      mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      filename: `Penilaian_SKI_Kelas_${safeClassName}_${suffix}.xlsx`,
    };
  }
  if (format === 'pdf') {
    const buffer = await generateClassAssessmentPdf(assessment, version);
    return {
      buffer,
      mimeType: 'application/pdf',
      filename: `Penilaian_SKI_Kelas_${safeClassName}_${suffix}.pdf`,
    };
  }
  const buffer = await generateClassAssessmentDocx(assessment, version);
  return {
    buffer,
    mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    filename: `Penilaian_SKI_Kelas_${safeClassName}_${suffix}.docx`,
  };
}

// Unified export route: Word (.docx), Excel (.xlsx), or PDF (.pdf) in F4 Landscape
app.post('/api/export/file', async (req, res) => {
  try {
    const assessment = req.body.assessment as ClassAssessment | undefined;
    const version: ExportVersion = req.body.version === 'siswa' ? 'siswa' : 'guru';
    const rawFormat = String(req.body.format ?? 'docx').toLowerCase();
    const format: ExportFormat =
      rawFormat === 'xlsx' ? 'xlsx' : rawFormat === 'pdf' ? 'pdf' : 'docx';

    if (!assessment || !assessment.className) {
      res.status(400).json({ error: 'Data kelas untuk ekspor tidak ditemukan.' });
      return;
    }

    const { buffer, mimeType, filename } = await buildExportPayload(assessment, version, format);
    res.setHeader('Content-Type', mimeType);
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.send(buffer);
  } catch (err) {
    res.status(500).json({
      error: err instanceof Error ? err.message : 'Gagal membuat file penilaian.',
    });
  }
});

// Legacy endpoint preserved for direct .docx export
app.post('/api/export/docx', async (req, res) => {
  try {
    const assessment = req.body.assessment as ClassAssessment | undefined;
    const version: ExportVersion = req.body.version === 'siswa' ? 'siswa' : 'guru';

    if (!assessment || !assessment.className) {
      res.status(400).json({ error: 'Data kelas untuk ekspor Word tidak ditemukan.' });
      return;
    }

    const { buffer, mimeType, filename } = await buildExportPayload(assessment, version, 'docx');
    res.setHeader('Content-Type', mimeType);
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.send(buffer);
  } catch (err) {
    res.status(500).json({
      error: err instanceof Error ? err.message : 'Gagal membuat dokumen Word.',
    });
  }
});

// Export one or multiple graded classes as ZIP containing Versi_Guru and/or Versi_Siswa in Word, Excel, and PDF
app.post('/api/export/all-zip', async (req, res) => {
  try {
    const assessments = (req.body.assessments ?? []) as ClassAssessment[];
    const versionMode = req.body.version as 'guru' | 'siswa' | 'both' | undefined;
    const formatMode = (req.body.format as ExportFormat | 'all' | undefined) ?? 'all';
    if (!Array.isArray(assessments) || assessments.length === 0) {
      res.status(400).json({ error: 'Belum ada dokumen kelas untuk diunduh.' });
      return;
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
  } catch (err) {
    res.status(500).json({
      error: err instanceof Error ? err.message : 'Gagal membuat arsip ZIP dokumen penilaian.',
    });
  }
});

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
