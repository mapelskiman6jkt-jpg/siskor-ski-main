import ExcelJS from 'exceljs';
import { jsPDF } from 'jspdf';
import autoTable, { type RowInput, type Styles } from 'jspdf-autotable';
import {
  AlignmentType,
  BorderStyle,
  Document,
  HeightRule,
  Packer,
  PageOrientation,
  Paragraph,
  ShadingType,
  SimpleField,
  Table,
  TableCell,
  TableLayoutType,
  TableRow,
  TextRun,
  VerticalAlign,
  WidthType,
} from 'docx';
import type {
  ClassAssessment,
  ExportFormat,
  ExportVersion,
  StudentGradeRow,
  SubmissionItem,
} from '../shared/types.ts';
import type {
  RubricCriterion,
  RubricDefinition,
  CriterionScoreResult,
} from '../shared/rubricTypes.ts';
import { generateClassAssessmentExcel } from './excelGenerator.ts';
import { generateClassAssessmentDocx } from './docxGenerator.ts';
import { generateClassAssessmentPdf } from './pdfGenerator.ts';
import {
  buildAssessmentExportModel,
  colIndexToLetter,
  formatScoreDisplay,
} from './exportLayout.ts';

// Indonesian F4 / Folio dimensions in mm: 215 mm x 330 mm (Landscape: 330 mm wide x 215 mm tall)
const F4_LANDSCAPE_MM: [number, number] = [330, 215];
const MARGIN_LR_MM = 10;
const MARGIN_TB_MM = 12;
const PRINTABLE_WIDTH_MM = 330 - MARGIN_LR_MM * 2; // 310 mm

// Indonesian F4 dimensions in Word DXA twips (215 mm x 330 mm)
const F4_PORTRAIT_W_TWIPS = 12189;
const F4_PORTRAIT_H_TWIPS = 18709;
const MARGIN_TWIPS = 567; // 10 mm on all sides
const PRINTABLE_WIDTH_DXA = F4_PORTRAIT_H_TWIPS - MARGIN_TWIPS * 2; // 17575 DXA (~310 mm)

const DOCX_CELL_BORDER = {
  top: { style: BorderStyle.SINGLE, size: 6, color: '334155' },
  bottom: { style: BorderStyle.SINGLE, size: 6, color: '334155' },
  left: { style: BorderStyle.SINGLE, size: 6, color: '334155' },
  right: { style: BorderStyle.SINGLE, size: 6, color: '334155' },
};

const DOCX_HEADER_SHADING = {
  type: ShadingType.SOLID,
  color: 'E2E8F0',
  fill: 'E2E8F0',
};

const DOCX_FOOTER_SHADING = {
  type: ShadingType.SOLID,
  color: 'F1F5F9',
  fill: 'F1F5F9',
};

const DOCX_BANNER_SHADING = {
  type: ShadingType.SOLID,
  color: 'F8FAFC',
  fill: 'F8FAFC',
};

export interface ExtractedRubricItem {
  studentNo: number;
  studentName: string;
  studentNis?: string;
  taskName: string;
  submissionDate: string;
  deadlineStatus: string;
  deadlineNote: string;
  rubricTitle: string;
  rubricVersion: number;
  rubricDescription: string;
  criteria: Array<{
    no: number;
    criterionId: string;
    name: string;
    description: string;
    weight: number;
    scaleMin: number;
    scaleMax: number;
    score: number | null;
    normalizedScore: number | null;
    weightedScore: number;
    gradable: boolean;
    reasoning: string;
    evidence: string;
  }>;
  totalWeight: number;
  weightedTotal: number;
  finalScore: number | null;
  overallReasoning: string;
  overallEvidence: string;
  aiFeedback: string;
  verificationNote: string;
  zeroReason: string;
  sourceUrl?: string;
}

export function hasCustomRubricSubmissions(assessment: ClassAssessment): boolean {
  if (!assessment || !Array.isArray(assessment.students)) return false;
  return assessment.students.some((st) =>
    st.submissions?.some(
      (sub) =>
        Boolean(sub.rubricSnapshot) ||
        Boolean(sub.rubricId) ||
        (Array.isArray(sub.criterionScores) && sub.criterionScores.length > 0)
    )
  );
}

export function extractCustomRubricItems(assessment: ClassAssessment): ExtractedRubricItem[] {
  const result: ExtractedRubricItem[] = [];

  for (const st of assessment.students) {
    if (!st.submissions || st.submissions.length === 0) continue;

    for (const sub of st.submissions) {
      const hasRubricData =
        Boolean(sub.rubricSnapshot) ||
        Boolean(sub.rubricId) ||
        (Array.isArray(sub.criterionScores) && sub.criterionScores.length > 0);

      if (!hasRubricData) continue;

      const taskName =
        sub.workType === 'document'
          ? 'Tugas Dokumen'
          : `Infografis ${sub.infographicIndex ?? 1}`;

      const submissionDate =
        sub.timestampDisplayWIB ||
        sub.submissionTimestampWIB ||
        'Waktu kumpul tercatat';

      let deadlineStatus = sub.deadlineNote || '';
      if (!deadlineStatus) {
        if (sub.eligibilityStatus === 'zero_deadline_late') {
          deadlineStatus = 'Terlambat';
        } else if (sub.eligibilityStatus === 'zero_no_link_or_timestamp') {
          deadlineStatus = 'Tanpa Link/Waktu';
        } else if (sub.eligibilityStatus === 'graded') {
          deadlineStatus = 'Tepat Waktu';
        } else {
          deadlineStatus = 'Belum Terverifikasi';
        }
      }

      const snapshot: RubricDefinition | undefined = sub.rubricSnapshot;
      const rubricTitle =
        snapshot?.title || (sub.rubricId ? `Rubrik Kustom (${sub.rubricId})` : 'Rubrik Kustom SKI');
      const rubricVersion = sub.rubricVersion ?? snapshot?.version ?? 1;
      const rubricDescription =
        snapshot?.description || 'Rubrik kustom penilaian penugasan Sejarah Kebudayaan Islam.';

      const criteriaList: ExtractedRubricItem['criteria'] = [];

      if (snapshot?.criteria && Array.isArray(snapshot.criteria) && snapshot.criteria.length > 0) {
        snapshot.criteria.forEach((crit, idx) => {
          const match = sub.criterionScores?.find(
            (c) => c.criterionId === crit.id || c.criterionName === crit.name
          );

          const score =
            match?.score !== undefined && match?.score !== null
              ? match.score
              : sub.finalScore === 0
              ? 0
              : null;

          const weight = typeof match?.weight === 'number' ? match.weight : crit.weight ?? 0;

          let weightedScore = 0;
          if (match && typeof match.weightedScore === 'number') {
            weightedScore = match.weightedScore;
          } else if (score !== null && crit.scaleMax > crit.scaleMin) {
            weightedScore =
              Math.round(((score - crit.scaleMin) / (crit.scaleMax - crit.scaleMin)) * weight * 100) /
              100;
          }

          criteriaList.push({
            no: idx + 1,
            criterionId: crit.id || `crit_${idx + 1}`,
            name: crit.name || `Kriteria ${idx + 1}`,
            description: crit.description || '-',
            weight,
            scaleMin: crit.scaleMin ?? 0,
            scaleMax: crit.scaleMax ?? 100,
            score,
            normalizedScore: match?.normalizedScore ?? (score !== null ? Math.round(score) : null),
            weightedScore,
            gradable: match?.gradable ?? (score !== null),
            reasoning: match?.reasoning || sub.reasoning || sub.aiFeedback || '-',
            evidence: match?.evidence || sub.evidence || sub.observedVisualElements || '-',
          });
        });
      } else if (
        sub.criterionScores &&
        Array.isArray(sub.criterionScores) &&
        sub.criterionScores.length > 0
      ) {
        sub.criterionScores.forEach((cs, idx) => {
          criteriaList.push({
            no: idx + 1,
            criterionId: cs.criterionId || `crit_${idx + 1}`,
            name: cs.criterionName || `Kriteria ${idx + 1}`,
            description: '-',
            weight: cs.weight ?? 0,
            scaleMin: cs.scaleMin ?? 0,
            scaleMax: cs.scaleMax ?? 100,
            score: cs.score,
            normalizedScore: cs.normalizedScore,
            weightedScore: cs.weightedScore ?? 0,
            gradable: cs.gradable ?? true,
            reasoning: cs.reasoning || sub.reasoning || sub.aiFeedback || '-',
            evidence: cs.evidence || sub.evidence || sub.observedVisualElements || '-',
          });
        });
      } else {
        criteriaList.push({
          no: 1,
          criterionId: 'crit_default',
          name: 'Penilaian Kustom Keseluruhan',
          description: rubricDescription,
          weight: 100,
          scaleMin: 0,
          scaleMax: 100,
          score: sub.finalScore ?? null,
          normalizedScore: sub.finalScore ?? null,
          weightedScore: sub.weightedTotal ?? sub.finalScore ?? 0,
          gradable: sub.finalScore !== null && sub.finalScore !== undefined,
          reasoning: sub.reasoning || sub.aiFeedback || sub.verificationNote || '-',
          evidence: sub.evidence || sub.observedVisualElements || '-',
        });
      }

      const totalWeight = criteriaList.reduce((sum, c) => sum + c.weight, 0);
      const computedWeightedTotal = criteriaList.reduce((sum, c) => sum + c.weightedScore, 0);
      const weightedTotal =
        typeof sub.weightedTotal === 'number'
          ? sub.weightedTotal
          : Math.round(computedWeightedTotal * 100) / 100;

      result.push({
        studentNo: st.no,
        studentName: st.name,
        studentNis: st.nis,
        taskName,
        submissionDate,
        deadlineStatus,
        deadlineNote: sub.deadlineNote || '',
        rubricTitle,
        rubricVersion,
        rubricDescription,
        criteria: criteriaList,
        totalWeight,
        weightedTotal,
        finalScore: sub.finalScore ?? null,
        overallReasoning: sub.reasoning || sub.aiFeedback || '-',
        overallEvidence: sub.evidence || sub.observedVisualElements || '-',
        aiFeedback: sub.aiFeedback || '-',
        verificationNote: sub.verificationNote || '',
        zeroReason: sub.zeroReason || '',
        sourceUrl: sub.sourceUrl,
      });
    }
  }

  return result;
}

// ---------------------------------------------------------------------------
// 1. Enhanced XLSX Generator (Main Sheet + Sheet 2 'Rincian Rubrik Kustom')
// ---------------------------------------------------------------------------

const XLSX_BORDER_THIN: Partial<ExcelJS.Borders> = {
  top: { style: 'thin', color: { argb: 'FF334155' } },
  bottom: { style: 'thin', color: { argb: 'FF334155' } },
  left: { style: 'thin', color: { argb: 'FF334155' } },
  right: { style: 'thin', color: { argb: 'FF334155' } },
};

const XLSX_HEADER_FILL: ExcelJS.Fill = {
  type: 'pattern',
  pattern: 'solid',
  fgColor: { argb: 'FFE2E8F0' },
};

const XLSX_SUBHEADER_FILL: ExcelJS.Fill = {
  type: 'pattern',
  pattern: 'solid',
  fgColor: { argb: 'FFF1F5F9' },
};

const XLSX_HIGHLIGHT_FILL: ExcelJS.Fill = {
  type: 'pattern',
  pattern: 'solid',
  fgColor: { argb: 'FFF8FAFC' },
};

function styleXlsxCell(
  cell: ExcelJS.Cell,
  opts: {
    bold?: boolean;
    size?: number;
    align?: 'left' | 'center' | 'right';
    fill?: ExcelJS.Fill;
    wrapText?: boolean;
    numFmt?: string;
  }
) {
  cell.font = {
    name: 'Calibri',
    size: opts.size ?? 10,
    bold: opts.bold ?? false,
    color: { argb: 'FF0F172A' },
  };
  cell.alignment = {
    horizontal: opts.align ?? 'center',
    vertical: 'middle',
    wrapText: opts.wrapText ?? false,
  };
  cell.border = XLSX_BORDER_THIN;
  if (opts.fill) cell.fill = opts.fill;
  if (opts.numFmt) cell.numFmt = opts.numFmt;
}

export async function generateCustomRubricExcel(
  assessment: ClassAssessment,
  version: ExportVersion = 'guru'
): Promise<Buffer> {
  // Step 1: Generate base Excel buffer (contains standard class gradebook on Sheet 1)
  const baseBuffer = await generateClassAssessmentExcel(assessment, version);
  const rubricItems = extractCustomRubricItems(assessment);

  if (rubricItems.length === 0) {
    return baseBuffer;
  }

  // Step 2: Load base workbook and append Sheet 2
  const workbook = new ExcelJS.Workbook();
  await (workbook.xlsx as any).load(baseBuffer);

  const sheet = workbook.addWorksheet('Rincian Rubrik Kustom', {
    views: [{ showGridLines: true }],
    pageSetup: {
      paperSize: 14 as ExcelJS.PaperSize, // Folio / F4 Indonesian format
      orientation: 'landscape',
      fitToPage: true,
      fitToWidth: 1,
      fitToHeight: 0,
      horizontalCentered: true,
      margins: {
        left: 0.35,
        right: 0.35,
        top: 0.4,
        bottom: 0.4,
        header: 0.2,
        footer: 0.2,
      },
    },
  });

  const isGuru = version === 'guru';

  // Columns specification
  const columnsDef = isGuru
    ? [
        { key: 'no', header: 'No', width: 6 },
        { key: 'studentName', header: 'Nama Siswa', width: 24 },
        { key: 'nis', header: 'NIS', width: 12 },
        { key: 'task', header: 'Tugas', width: 14 },
        { key: 'rubricTitle', header: 'Nama Rubrik', width: 22 },
        { key: 'rubricVer', header: 'Versi', width: 8 },
        { key: 'critNo', header: 'No Krit', width: 8 },
        { key: 'critName', header: 'Nama Kriteria', width: 24 },
        { key: 'critDesc', header: 'Deskripsi Kriteria', width: 34 },
        { key: 'weight', header: 'Bobot (%)', width: 11 },
        { key: 'scale', header: 'Skala', width: 11 },
        { key: 'score', header: 'Skor AI', width: 11 },
        { key: 'weightedScore', header: 'Nilai Berbobot', width: 14 },
        { key: 'reasoning', header: 'Alasan Penilaian (Reasoning)', width: 44 },
        { key: 'evidence', header: 'Bukti Penilaian (Evidence)', width: 40 },
        { key: 'finalScore', header: 'Skor Akhir', width: 12 },
        { key: 'deadlineStatus', header: 'Status Batas Waktu', width: 22 },
        { key: 'verificationNote', header: 'Catatan Verifikasi Guru', width: 28 },
      ]
    : [
        { key: 'no', header: 'No', width: 6 },
        { key: 'studentName', header: 'Nama Siswa', width: 24 },
        { key: 'nis', header: 'NIS', width: 12 },
        { key: 'task', header: 'Tugas', width: 14 },
        { key: 'rubricTitle', header: 'Nama Rubrik', width: 22 },
        { key: 'critNo', header: 'No Krit', width: 8 },
        { key: 'critName', header: 'Nama Kriteria', width: 24 },
        { key: 'critDesc', header: 'Deskripsi Kriteria', width: 36 },
        { key: 'weight', header: 'Bobot (%)', width: 11 },
        { key: 'scale', header: 'Skala', width: 11 },
        { key: 'score', header: 'Skor Diperoleh', width: 13 },
        { key: 'weightedScore', header: 'Nilai Berbobot', width: 14 },
        { key: 'feedback', header: 'Umpan Balik Guru & AI', width: 48 },
        { key: 'finalScore', header: 'Skor Akhir', width: 12 },
        { key: 'deadlineStatus', header: 'Status Batas Waktu', width: 22 },
      ];

  sheet.columns = columnsDef.map((c) => ({ key: c.key, width: c.width }));
  const lastColLetter = colIndexToLetter(columnsDef.length - 1);

  // Row 1: Main Title
  sheet.mergeCells(`A1:${lastColLetter}1`);
  const titleCell = sheet.getCell('A1');
  titleCell.value = 'LAPORAN RINCIAN PENILAIAN RUBRIK KUSTOM';
  styleXlsxCell(titleCell, { bold: true, size: 13, align: 'center', fill: XLSX_HEADER_FILL });
  sheet.getRow(1).height = 24;

  // Row 2: Subtitle Metadata
  sheet.mergeCells(`A2:${lastColLetter}2`);
  const subCell = sheet.getCell('A2');
  subCell.value = `Mata Pelajaran: Sejarah Kebudayaan Islam (SKI) | Kelas: ${
    assessment.className
  } | Format: [${isGuru ? 'Versi Guru · Lengkap dengan Bukti & Catatan' : 'Versi Siswa · Umpan Balik Belajar'}]`;
  styleXlsxCell(subCell, { bold: true, size: 10, align: 'center', fill: XLSX_SUBHEADER_FILL });
  sheet.getRow(2).height = 19;

  // Row 3: Blank separator
  sheet.getRow(3).height = 8;

  // Row 4: Column Headers
  const headerRow = sheet.getRow(4);
  headerRow.height = 24;
  columnsDef.forEach((col, idx) => {
    const cell = headerRow.getCell(idx + 1);
    cell.value = col.header;
    styleXlsxCell(cell, { bold: true, size: 10, align: 'center', fill: XLSX_HEADER_FILL, wrapText: true });
  });

  let rowCursor = 5;

  rubricItems.forEach((item) => {
    const startRowForStudent = rowCursor;

    item.criteria.forEach((crit) => {
      const row = sheet.getRow(rowCursor);
      row.height = 28;

      if (isGuru) {
        row.getCell(1).value = item.studentNo;
        styleXlsxCell(row.getCell(1), { align: 'center' });

        row.getCell(2).value = item.studentName;
        styleXlsxCell(row.getCell(2), { align: 'left', bold: true });

        row.getCell(3).value = item.studentNis || '-';
        styleXlsxCell(row.getCell(3), { align: 'center' });

        row.getCell(4).value = item.taskName;
        styleXlsxCell(row.getCell(4), { align: 'center' });

        row.getCell(5).value = item.rubricTitle;
        styleXlsxCell(row.getCell(5), { align: 'left' });

        row.getCell(6).value = `v${item.rubricVersion}`;
        styleXlsxCell(row.getCell(6), { align: 'center' });

        row.getCell(7).value = crit.no;
        styleXlsxCell(row.getCell(7), { align: 'center' });

        row.getCell(8).value = crit.name;
        styleXlsxCell(row.getCell(8), { align: 'left', bold: true });

        row.getCell(9).value = crit.description;
        styleXlsxCell(row.getCell(9), { align: 'left', wrapText: true, size: 9 });

        row.getCell(10).value = `${crit.weight}%`;
        styleXlsxCell(row.getCell(10), { align: 'center' });

        row.getCell(11).value = `${crit.scaleMin} - ${crit.scaleMax}`;
        styleXlsxCell(row.getCell(11), { align: 'center' });

        row.getCell(12).value = formatScoreDisplay(crit.score);
        styleXlsxCell(row.getCell(12), { align: 'center', bold: true });

        row.getCell(13).value = formatScoreDisplay(crit.weightedScore);
        styleXlsxCell(row.getCell(13), { align: 'center', bold: true });

        row.getCell(14).value = crit.reasoning;
        styleXlsxCell(row.getCell(14), { align: 'left', wrapText: true, size: 9 });

        row.getCell(15).value = crit.evidence;
        styleXlsxCell(row.getCell(15), { align: 'left', wrapText: true, size: 9 });

        row.getCell(16).value = formatScoreDisplay(item.finalScore);
        styleXlsxCell(row.getCell(16), { align: 'center', bold: true });

        row.getCell(17).value = item.deadlineStatus;
        styleXlsxCell(row.getCell(17), { align: 'left', wrapText: true, size: 9 });

        row.getCell(18).value = item.verificationNote || '-';
        styleXlsxCell(row.getCell(18), { align: 'left', wrapText: true, size: 9 });
      } else {
        // Versi Siswa
        row.getCell(1).value = item.studentNo;
        styleXlsxCell(row.getCell(1), { align: 'center' });

        row.getCell(2).value = item.studentName;
        styleXlsxCell(row.getCell(2), { align: 'left', bold: true });

        row.getCell(3).value = item.studentNis || '-';
        styleXlsxCell(row.getCell(3), { align: 'center' });

        row.getCell(4).value = item.taskName;
        styleXlsxCell(row.getCell(4), { align: 'center' });

        row.getCell(5).value = item.rubricTitle;
        styleXlsxCell(row.getCell(5), { align: 'left' });

        row.getCell(6).value = crit.no;
        styleXlsxCell(row.getCell(6), { align: 'center' });

        row.getCell(7).value = crit.name;
        styleXlsxCell(row.getCell(7), { align: 'left', bold: true });

        row.getCell(8).value = crit.description;
        styleXlsxCell(row.getCell(8), { align: 'left', wrapText: true, size: 9 });

        row.getCell(9).value = `${crit.weight}%`;
        styleXlsxCell(row.getCell(9), { align: 'center' });

        row.getCell(10).value = `${crit.scaleMin} - ${crit.scaleMax}`;
        styleXlsxCell(row.getCell(10), { align: 'center' });

        row.getCell(11).value = formatScoreDisplay(crit.score);
        styleXlsxCell(row.getCell(11), { align: 'center', bold: true });

        row.getCell(12).value = formatScoreDisplay(crit.weightedScore);
        styleXlsxCell(row.getCell(12), { align: 'center', bold: true });

        row.getCell(13).value = crit.reasoning || item.aiFeedback;
        styleXlsxCell(row.getCell(13), { align: 'left', wrapText: true, size: 9.5 });

        row.getCell(14).value = formatScoreDisplay(item.finalScore);
        styleXlsxCell(row.getCell(14), { align: 'center', bold: true });

        row.getCell(15).value = item.deadlineStatus;
        styleXlsxCell(row.getCell(15), { align: 'left', wrapText: true, size: 9 });
      }

      rowCursor++;
    });

    // Subtotal / Recapitulation row for this submission
    const subtotalRow = sheet.getRow(rowCursor);
    subtotalRow.height = 22;

    const labelColEnd = isGuru ? 9 : 8;
    sheet.mergeCells(`A${rowCursor}:${colIndexToLetter(labelColEnd - 1)}${rowCursor}`);
    const summaryLabel = subtotalRow.getCell(1);
    summaryLabel.value = `TOTAL & SKOR AKHIR: ${item.studentName} — ${item.taskName} (${item.rubricTitle})`;
    styleXlsxCell(summaryLabel, {
      bold: true,
      size: 9.5,
      align: 'right',
      fill: XLSX_SUBHEADER_FILL,
    });

    // Total weight cell
    const weightColIdx = isGuru ? 10 : 9;
    const weightCell = subtotalRow.getCell(weightColIdx);
    weightCell.value = `${item.totalWeight}%`;
    styleXlsxCell(weightCell, { bold: true, size: 10, align: 'center', fill: XLSX_SUBHEADER_FILL });

    // Scale cell blank
    const scaleColIdx = isGuru ? 11 : 10;
    const scaleCell = subtotalRow.getCell(scaleColIdx);
    scaleCell.value = '-';
    styleXlsxCell(scaleCell, { align: 'center', fill: XLSX_SUBHEADER_FILL });

    // AI score cell
    const scoreColIdx = isGuru ? 12 : 11;
    const scoreCell = subtotalRow.getCell(scoreColIdx);
    scoreCell.value = '-';
    styleXlsxCell(scoreCell, { align: 'center', fill: XLSX_SUBHEADER_FILL });

    // Weighted total cell
    const weightedColIdx = isGuru ? 13 : 12;
    const weightedCell = subtotalRow.getCell(weightedColIdx);
    weightedCell.value = formatScoreDisplay(item.weightedTotal);
    styleXlsxCell(weightedCell, { bold: true, size: 10.5, align: 'center', fill: XLSX_SUBHEADER_FILL });

    // Remaining cells to last column
    for (let c = weightedColIdx + 1; c <= columnsDef.length; c++) {
      const restCell = subtotalRow.getCell(c);
      if (c === (isGuru ? 16 : 14)) {
        restCell.value = formatScoreDisplay(item.finalScore);
        styleXlsxCell(restCell, { bold: true, size: 10.5, align: 'center', fill: XLSX_SUBHEADER_FILL });
      } else {
        restCell.value = '';
        styleXlsxCell(restCell, { fill: XLSX_SUBHEADER_FILL });
      }
    }

    rowCursor++;
  });

  return Buffer.from(await workbook.xlsx.writeBuffer());
}

// ---------------------------------------------------------------------------
// 2. Enhanced PDF Generator (Main Summary Table + Rubric Breakdown Pages)
// ---------------------------------------------------------------------------

function wrapUrlForPdf(val: string, chunkLen = 22): string {
  if (!val) return '';
  return val
    .split(/\s+/)
    .map((token) => {
      if (token.length <= chunkLen) return token;
      return token.replace(new RegExp(`(.{1,${chunkLen}})`, 'g'), '$1\n').trimEnd();
    })
    .join(' ');
}

export async function generateCustomRubricPdf(
  assessment: ClassAssessment,
  version: ExportVersion = 'guru'
): Promise<Buffer> {
  const rubricItems = extractCustomRubricItems(assessment);
  if (rubricItems.length === 0) {
    return await generateClassAssessmentPdf(assessment, version);
  }

  const model = buildAssessmentExportModel(assessment, version);
  const isGuru = version === 'guru';

  const doc = new jsPDF({
    orientation: 'landscape',
    unit: 'mm',
    format: F4_LANDSCAPE_MM,
    compress: true,
  });

  // ---- Page 1: Main Class Gradebook Summary ----
  let cursorY = MARGIN_TB_MM;

  for (let i = 0; i < model.titleLines.length; i++) {
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(i === 0 ? 11.5 : 10);
    doc.setTextColor(15, 23, 42);
    doc.text(model.titleLines[i], 330 / 2, cursorY, { align: 'center' });
    cursorY += i === 0 ? 5 : 4.3;
  }

  cursorY += 2;
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9.5);
  doc.setTextColor(15, 23, 42);
  const metaParts = [
    `Kelas : ${model.className}`,
    model.homeroomTeacher ? `Wali Kelas : ${model.homeroomTeacher}` : null,
    `[${model.versionLabel} · F4 Landscape]`,
  ].filter(Boolean);
  doc.text(metaParts.join('     '), MARGIN_LR_MM, cursorY);
  cursorY += 3.2;

  const totalRatio = model.columns.reduce((sum, c) => sum + c.widthRatio, 0);
  const columnStyles: Record<number, Partial<Styles>> = {};
  model.columns.forEach((col, idx) => {
    const colWidth = Math.round(((col.widthRatio / totalRatio) * PRINTABLE_WIDTH_MM) * 100) / 100;
    columnStyles[idx] = {
      cellWidth: colWidth,
      halign:
        col.kind === 'name' || col.kind === 'inf_desc' || col.kind === 'link_asli'
          ? 'left'
          : 'center',
      fontSize:
        col.kind === 'link_asli'
          ? 6
          : col.kind === 'tgl_upload'
          ? 6.4
          : col.kind === 'inf_desc'
          ? 6.6
          : 7.4,
      fontStyle: col.kind === 'inf_avg' || col.kind === 'raport' ? 'bold' : 'normal',
    };
  });

  const headRow1: RowInput = model.topGroups.map((grp) => ({
    content: grp.titleLines.join('\n'),
    colSpan: grp.colSpan,
    rowSpan: grp.rowSpan,
    styles: { halign: 'center' as const, valign: 'middle' as const },
  }));

  const headRow2: RowInput = model.columns
    .filter((col) => Boolean(col.subLabel))
    .map((col) => (col.subLabel === 'Orisinalitas' ? 'Oris.' : 'Keses.'));

  const bodyRows: RowInput[] = model.rows.map((st) =>
    model.columns.map((col) => {
      switch (col.kind) {
        case 'no':
          return String(st.no);
        case 'name':
          return st.name;
        case 'link_asli':
          return wrapUrlForPdf(st.linkAsli, 22);
        case 'jenis_tugas':
          return st.jenisTugas;
        case 'tgl_upload':
          return st.tglUpload;
        case 'inf1_orig':
          return formatScoreDisplay(st.inf1Orig);
        case 'inf1_theme':
          return formatScoreDisplay(st.inf1Theme);
        case 'inf2_orig':
          return formatScoreDisplay(st.inf2Orig);
        case 'inf2_theme':
          return formatScoreDisplay(st.inf2Theme);
        case 'inf3_orig':
          return formatScoreDisplay(st.inf3Orig);
        case 'inf3_theme':
          return formatScoreDisplay(st.inf3Theme);
        case 'inf_desc':
          return st.infDesc;
        case 'inf_avg':
          return formatScoreDisplay(st.infAvg);
        case 'lks_blank':
          return '';
        case 'ats':
          return formatScoreDisplay(st.ats);
        case 'asas':
          return formatScoreDisplay(st.asas);
        case 'raport':
          return formatScoreDisplay(st.raport);
      }
    })
  );

  const leadingSpan = Math.max(1, model.infFirstColIdx);
  const avgRow: RowInput = [
    {
      content: 'RATA-RATA KELAS',
      colSpan: leadingSpan,
      styles: { halign: 'center', fontStyle: 'bold', fillColor: [241, 245, 249] },
    },
    ...model.columns.slice(leadingSpan).map((col) => {
      let text = '';
      if (col.kind === 'inf1_orig') text = formatScoreDisplay(model.footerAverages.inf1Orig);
      else if (col.kind === 'inf1_theme') text = formatScoreDisplay(model.footerAverages.inf1Theme);
      else if (col.kind === 'inf2_orig') text = formatScoreDisplay(model.footerAverages.inf2Orig);
      else if (col.kind === 'inf2_theme') text = formatScoreDisplay(model.footerAverages.inf2Theme);
      else if (col.kind === 'inf3_orig') text = formatScoreDisplay(model.footerAverages.inf3Orig);
      else if (col.kind === 'inf3_theme') text = formatScoreDisplay(model.footerAverages.inf3Theme);
      else if (col.kind === 'inf_avg') text = formatScoreDisplay(model.footerAverages.infAvg);
      else if (col.kind === 'ats') text = formatScoreDisplay(model.footerAverages.ats);
      else if (col.kind === 'asas') text = formatScoreDisplay(model.footerAverages.asas);
      else if (col.kind === 'raport') text = formatScoreDisplay(model.footerAverages.raport);

      return {
        content: text,
        styles: {
          halign: 'center' as const,
          fontStyle: 'bold' as const,
          fillColor: [241, 245, 249] as [number, number, number],
        },
      };
    }),
  ];

  autoTable(doc, {
    startY: cursorY,
    margin: { left: MARGIN_LR_MM, right: MARGIN_LR_MM, top: MARGIN_TB_MM, bottom: MARGIN_TB_MM },
    tableWidth: PRINTABLE_WIDTH_MM,
    theme: 'grid',
    showHead: 'everyPage',
    head: [headRow1, headRow2],
    body: [...bodyRows, avgRow],
    styles: {
      font: 'helvetica',
      fontSize: 7.5,
      cellPadding: { top: 1.5, bottom: 1.5, left: 1.4, right: 1.4 },
      lineColor: [51, 65, 85],
      lineWidth: 0.25,
      textColor: [15, 23, 42],
      valign: 'middle',
      overflow: 'linebreak',
    },
    headStyles: {
      fillColor: [226, 232, 240],
      textColor: [15, 23, 42],
      fontStyle: 'bold',
      fontSize: 7.5,
      halign: 'center',
      valign: 'middle',
    },
    columnStyles,
  });

  const lastTableY =
    (doc as unknown as { lastAutoTable?: { finalY: number } }).lastAutoTable?.finalY ?? cursorY + 20;

  let noteY = lastTableY + 6;
  for (let i = 0; i < model.notes.length; i++) {
    if (noteY > 202) {
      doc.addPage(F4_LANDSCAPE_MM, 'landscape');
      noteY = MARGIN_TB_MM;
    }
    doc.setFont('helvetica', i === 0 ? 'bold' : 'normal');
    doc.setFontSize(8);
    doc.setTextColor(i === 0 ? 15 : 51, i === 0 ? 23 : 65, i === 0 ? 42 : 85);
    const wrapped = doc.splitTextToSize(model.notes[i], PRINTABLE_WIDTH_MM) as string[];
    doc.text(wrapped, MARGIN_LR_MM, noteY);
    noteY += wrapped.length * 3.8 + 0.8;
  }

  // ---- Page 2+: Custom Rubric Evaluation Appendix Sheets ----
  doc.addPage(F4_LANDSCAPE_MM, 'landscape');
  let rubricCursorY = MARGIN_TB_MM;

  // Appendix Main Title
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(12);
  doc.setTextColor(15, 23, 42);
  doc.text('LAMPIRAN RINCIAN PENILAIAN RUBRIK KUSTOM', 330 / 2, rubricCursorY, { align: 'center' });
  rubricCursorY += 5;

  doc.setFontSize(9);
  doc.setFont('helvetica', 'normal');
  doc.setTextColor(51, 65, 85);
  doc.text(
    `Mata Pelajaran: Sejarah Kebudayaan Islam (SKI)   |   Kelas: ${model.className}   |   Format: [${
      isGuru ? 'Versi Guru · Transparansi Penilaian Lengkap' : 'Versi Siswa · Laporan Capaian Belajar'
    }]`,
    330 / 2,
    rubricCursorY,
    { align: 'center' }
  );
  rubricCursorY += 6;

  for (let rIdx = 0; rIdx < rubricItems.length; rIdx++) {
    const item = rubricItems[rIdx];

    // Check if we need a new page for this student card
    if (rubricCursorY > 160) {
      doc.addPage(F4_LANDSCAPE_MM, 'landscape');
      rubricCursorY = MARGIN_TB_MM;
    }

    // Student Card Header Box
    doc.setFillColor(248, 250, 252);
    doc.setDrawColor(203, 213, 225);
    doc.setLineWidth(0.3);
    doc.roundedRect(MARGIN_LR_MM, rubricCursorY, PRINTABLE_WIDTH_MM, 14, 1.5, 1.5, 'FD');

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(9.5);
    doc.setTextColor(15, 23, 42);
    doc.text(
      `${item.studentNo}. ${item.studentName}${item.studentNis ? ` (NIS: ${item.studentNis})` : ''}  —  ${
        item.taskName
      }`,
      MARGIN_LR_MM + 3,
      rubricCursorY + 5.5
    );

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8);
    doc.setTextColor(71, 85, 105);
    const subInfo = [
      `Rubrik: ${item.rubricTitle} (v${item.rubricVersion})`,
      `Waktu: ${item.submissionDate}`,
      `Status: ${item.deadlineStatus}`,
      `Skor Akhir: ${formatScoreDisplay(item.finalScore)}`,
    ].join('    |    ');
    doc.text(subInfo, MARGIN_LR_MM + 3, rubricCursorY + 10.5);

    rubricCursorY += 16;

    // Criteria Table
    let tableHead: RowInput[];
    let tableBody: RowInput[];
    let tableColStyles: Record<number, Partial<Styles>>;

    if (isGuru) {
      tableHead = [
        [
          { content: 'No', styles: { halign: 'center' } },
          { content: 'Kriteria', styles: { halign: 'left' } },
          { content: 'Deskripsi Kriteria', styles: { halign: 'left' } },
          { content: 'Bobot', styles: { halign: 'center' } },
          { content: 'Skala', styles: { halign: 'center' } },
          { content: 'Skor AI', styles: { halign: 'center' } },
          { content: 'Nilai Berbobot', styles: { halign: 'center' } },
          { content: 'Alasan Penilaian (Reasoning)', styles: { halign: 'left' } },
          { content: 'Bukti Penilaian (Evidence)', styles: { halign: 'left' } },
        ],
      ];

      tableColStyles = {
        0: { cellWidth: 10, halign: 'center' },
        1: { cellWidth: 32, halign: 'left', fontStyle: 'bold' },
        2: { cellWidth: 50, halign: 'left', fontSize: 7 },
        3: { cellWidth: 14, halign: 'center' },
        4: { cellWidth: 14, halign: 'center' },
        5: { cellWidth: 14, halign: 'center', fontStyle: 'bold' },
        6: { cellWidth: 20, halign: 'center', fontStyle: 'bold' },
        7: { cellWidth: 78, halign: 'left', fontSize: 7 },
        8: { cellWidth: 78, halign: 'left', fontSize: 7 },
      };

      tableBody = item.criteria.map((c) => [
        String(c.no),
        c.name,
        c.description,
        `${c.weight}%`,
        `${c.scaleMin}-${c.scaleMax}`,
        formatScoreDisplay(c.score),
        formatScoreDisplay(c.weightedScore),
        c.reasoning,
        c.evidence,
      ]);

      // Footer row
      tableBody.push([
        {
          content: `TOTAL & SKOR AKHIR: ${item.studentName}`,
          colSpan: 3,
          styles: { halign: 'right', fontStyle: 'bold', fillColor: [241, 245, 249] },
        },
        { content: `${item.totalWeight}%`, styles: { halign: 'center', fontStyle: 'bold', fillColor: [241, 245, 249] } },
        { content: '-', styles: { halign: 'center', fillColor: [241, 245, 249] } },
        { content: '-', styles: { halign: 'center', fillColor: [241, 245, 249] } },
        { content: formatScoreDisplay(item.weightedTotal), styles: { halign: 'center', fontStyle: 'bold', fillColor: [241, 245, 249] } },
        {
          content: `Skor Akhir Tugas: ${formatScoreDisplay(item.finalScore)}`,
          colSpan: 2,
          styles: { halign: 'left', fontStyle: 'bold', fillColor: [241, 245, 249] },
        },
      ]);
    } else {
      // Versi Siswa
      tableHead = [
        [
          { content: 'No', styles: { halign: 'center' } },
          { content: 'Kriteria Penilaian', styles: { halign: 'left' } },
          { content: 'Deskripsi Kriteria', styles: { halign: 'left' } },
          { content: 'Bobot', styles: { halign: 'center' } },
          { content: 'Skala', styles: { halign: 'center' } },
          { content: 'Skor', styles: { halign: 'center' } },
          { content: 'Nilai Berbobot', styles: { halign: 'center' } },
          { content: 'Umpan Balik Guru & AI', styles: { halign: 'left' } },
        ],
      ];

      tableColStyles = {
        0: { cellWidth: 10, halign: 'center' },
        1: { cellWidth: 38, halign: 'left', fontStyle: 'bold' },
        2: { cellWidth: 62, halign: 'left', fontSize: 7.2 },
        3: { cellWidth: 16, halign: 'center' },
        4: { cellWidth: 16, halign: 'center' },
        5: { cellWidth: 16, halign: 'center', fontStyle: 'bold' },
        6: { cellWidth: 22, halign: 'center', fontStyle: 'bold' },
        7: { cellWidth: 130, halign: 'left', fontSize: 7.5 },
      };

      tableBody = item.criteria.map((c) => [
        String(c.no),
        c.name,
        c.description,
        `${c.weight}%`,
        `${c.scaleMin}-${c.scaleMax}`,
        formatScoreDisplay(c.score),
        formatScoreDisplay(c.weightedScore),
        c.reasoning || item.aiFeedback,
      ]);

      // Footer row
      tableBody.push([
        {
          content: `TOTAL & SKOR AKHIR: ${item.studentName}`,
          colSpan: 3,
          styles: { halign: 'right', fontStyle: 'bold', fillColor: [241, 245, 249] },
        },
        { content: `${item.totalWeight}%`, styles: { halign: 'center', fontStyle: 'bold', fillColor: [241, 245, 249] } },
        { content: '-', styles: { halign: 'center', fillColor: [241, 245, 249] } },
        { content: '-', styles: { halign: 'center', fillColor: [241, 245, 249] } },
        { content: formatScoreDisplay(item.weightedTotal), styles: { halign: 'center', fontStyle: 'bold', fillColor: [241, 245, 249] } },
        {
          content: `Skor Akhir Tugas: ${formatScoreDisplay(item.finalScore)}`,
          styles: { halign: 'left', fontStyle: 'bold', fillColor: [241, 245, 249] },
        },
      ]);
    }

    autoTable(doc, {
      startY: rubricCursorY,
      margin: { left: MARGIN_LR_MM, right: MARGIN_LR_MM, top: MARGIN_TB_MM, bottom: MARGIN_TB_MM },
      tableWidth: PRINTABLE_WIDTH_MM,
      theme: 'grid',
      showHead: 'everyPage',
      head: tableHead,
      body: tableBody,
      styles: {
        font: 'helvetica',
        fontSize: 7.2,
        cellPadding: { top: 1.2, bottom: 1.2, left: 1.4, right: 1.4 },
        lineColor: [51, 65, 85],
        lineWidth: 0.2,
        textColor: [15, 23, 42],
        valign: 'middle',
        overflow: 'linebreak',
      },
      headStyles: {
        fillColor: [226, 232, 240],
        textColor: [15, 23, 42],
        fontStyle: 'bold',
        fontSize: 7.4,
        valign: 'middle',
      },
      columnStyles: tableColStyles,
    });

    const currentFinalY =
      (doc as unknown as { lastAutoTable?: { finalY: number } }).lastAutoTable?.finalY ??
      rubricCursorY + 30;

    let subNoteY = currentFinalY + 3;

    if (isGuru && item.verificationNote) {
      doc.setFont('helvetica', 'italic');
      doc.setFontSize(7.2);
      doc.setTextColor(71, 85, 105);
      doc.text(`Catatan Verifikasi Guru: ${item.verificationNote}`, MARGIN_LR_MM, subNoteY);
      subNoteY += 4;
    }

    rubricCursorY = subNoteY + 4;
  }

  return Buffer.from(doc.output('arraybuffer'));
}

// ---------------------------------------------------------------------------
// 3. Enhanced DOCX Generator (Section 1 Summary + Section 2 Rubric Appendix)
// ---------------------------------------------------------------------------

function makeDocxHeaderCell(
  lines: string[],
  options?: {
    columnSpan?: number;
    rowSpan?: number;
    widthDxa?: number;
    fontSizeHalfPts?: number;
  }
): TableCell {
  return new TableCell({
    columnSpan: options?.columnSpan,
    rowSpan: options?.rowSpan,
    verticalAlign: VerticalAlign.CENTER,
    shading: DOCX_HEADER_SHADING,
    borders: DOCX_CELL_BORDER,
    margins: { top: 55, bottom: 55, left: 45, right: 45 },
    width: options?.widthDxa ? { size: options.widthDxa, type: WidthType.DXA } : undefined,
    children: lines.map(
      (line, idx) =>
        new Paragraph({
          alignment: AlignmentType.CENTER,
          spacing: { after: idx === lines.length - 1 ? 0 : 12 },
          children: [
            new TextRun({
              text: line,
              bold: idx === 0,
              size: options?.fontSizeHalfPts ?? (idx === 0 ? 16 : 14),
              font: 'Calibri',
              color: '0F172A',
            }),
          ],
        })
    ),
  });
}

function makeDocxDataCell(
  text: string,
  options?: {
    align?: (typeof AlignmentType)[keyof typeof AlignmentType];
    bold?: boolean;
    formulaField?: SimpleField;
    columnSpan?: number;
    widthDxa?: number;
    fontSizeHalfPts?: number;
    shading?: typeof DOCX_FOOTER_SHADING;
  }
): TableCell {
  return new TableCell({
    columnSpan: options?.columnSpan,
    verticalAlign: VerticalAlign.CENTER,
    shading: options?.shading,
    borders: DOCX_CELL_BORDER,
    margins: { top: 40, bottom: 40, left: 40, right: 40 },
    width: options?.widthDxa ? { size: options.widthDxa, type: WidthType.DXA } : undefined,
    children: [
      new Paragraph({
        alignment: options?.align ?? AlignmentType.CENTER,
        spacing: { after: 0 },
        children: options?.formulaField
          ? [options.formulaField]
          : [
              new TextRun({
                text,
                bold: options?.bold ?? false,
                size: options?.fontSizeHalfPts ?? 14,
                font: 'Calibri',
                color: '0F172A',
              }),
            ],
      }),
    ],
  });
}

function computeDocxDxaWidths(
  ratios: number[],
  totalDxa: number,
  flexibleIndex: number
): number[] {
  const sumRatio = ratios.reduce((a, b) => a + b, 0);
  const widths = ratios.map((r) => Math.round((r / sumRatio) * totalDxa));
  const diff = totalDxa - widths.reduce((a, b) => a + b, 0);
  if (flexibleIndex >= 0 && flexibleIndex < widths.length) {
    widths[flexibleIndex] += diff;
  } else {
    widths[widths.length - 1] += diff;
  }
  return widths;
}

export async function generateCustomRubricDocx(
  assessment: ClassAssessment,
  version: ExportVersion = 'guru'
): Promise<Buffer> {
  const rubricItems = extractCustomRubricItems(assessment);
  if (rubricItems.length === 0) {
    return await generateClassAssessmentDocx(assessment, version);
  }

  const model = buildAssessmentExportModel(assessment, version);
  const isGuru = version === 'guru';

  // Section 1: Main Gradebook Summary in F4 Landscape
  const descIdx = model.columns.findIndex((c) => c.kind === 'inf_desc');
  const colWidthsDxa = computeDocxDxaWidths(
    model.columns.map((c) => c.widthRatio),
    PRINTABLE_WIDTH_DXA,
    descIdx
  );

  const infFirstColLetter = colIndexToLetter(model.infFirstColIdx);
  const infLastColLetter = colIndexToLetter(model.infLastColIdx);
  const infAvgColLetter = colIndexToLetter(model.infAvgColIdx);
  const asasColLetter = colIndexToLetter(model.asasColIdx);

  const headerRow1Cells: TableCell[] = [];
  let cursorCol = 0;
  for (const grp of model.topGroups) {
    let grpWidth = 0;
    for (let k = 0; k < grp.colSpan; k++) {
      grpWidth += colWidthsDxa[cursorCol + k] ?? 0;
    }
    headerRow1Cells.push(
      makeDocxHeaderCell(grp.titleLines, {
        columnSpan: grp.colSpan > 1 ? grp.colSpan : undefined,
        rowSpan: grp.rowSpan > 1 ? grp.rowSpan : undefined,
        widthDxa: grpWidth,
      })
    );
    cursorCol += grp.colSpan;
  }

  const headerRow2Cells: TableCell[] = model.columns
    .map((col, idx) =>
      col.subLabel
        ? makeDocxHeaderCell([col.subLabel], { widthDxa: colWidthsDxa[idx], fontSizeHalfPts: 13 })
        : null
    )
    .filter((cell): cell is TableCell => cell !== null);

  const firstDataWordRow = 3;
  const studentRows: TableRow[] = model.rows.map((st, rowIdx) => {
    const wordRowNum = firstDataWordRow + rowIdx;
    const cells: TableCell[] = model.columns.map((col, colIdx) => {
      const w = colWidthsDxa[colIdx];
      switch (col.kind) {
        case 'no':
          return makeDocxDataCell(String(st.no), { align: AlignmentType.CENTER, widthDxa: w });
        case 'name':
          return makeDocxDataCell(st.name, { align: AlignmentType.LEFT, widthDxa: w, fontSizeHalfPts: 15 });
        case 'link_asli':
          return makeDocxDataCell(st.linkAsli, {
            align: AlignmentType.LEFT,
            widthDxa: w,
            fontSizeHalfPts: 12,
          });
        case 'jenis_tugas':
          return makeDocxDataCell(st.jenisTugas, {
            align: AlignmentType.CENTER,
            widthDxa: w,
            fontSizeHalfPts: 14,
          });
        case 'tgl_upload':
          return makeDocxDataCell(st.tglUpload, {
            align: AlignmentType.CENTER,
            widthDxa: w,
            fontSizeHalfPts: 13,
          });
        case 'inf1_orig':
          return makeDocxDataCell(formatScoreDisplay(st.inf1Orig), { widthDxa: w });
        case 'inf1_theme':
          return makeDocxDataCell(formatScoreDisplay(st.inf1Theme), { widthDxa: w });
        case 'inf2_orig':
          return makeDocxDataCell(formatScoreDisplay(st.inf2Orig), { widthDxa: w });
        case 'inf2_theme':
          return makeDocxDataCell(formatScoreDisplay(st.inf2Theme), { widthDxa: w });
        case 'inf3_orig':
          return makeDocxDataCell(formatScoreDisplay(st.inf3Orig), { widthDxa: w });
        case 'inf3_theme':
          return makeDocxDataCell(formatScoreDisplay(st.inf3Theme), { widthDxa: w });
        case 'inf_desc':
          return makeDocxDataCell(st.infDesc, {
            align: AlignmentType.LEFT,
            widthDxa: w,
            fontSizeHalfPts: 13,
          });
        case 'inf_avg': {
          const disp = formatScoreDisplay(st.infAvg);
          return st.infAvg !== null
            ? makeDocxDataCell(disp, {
                bold: true,
                widthDxa: w,
                formulaField: new SimpleField(
                  `=AVERAGE(${infFirstColLetter}${wordRowNum}:${infLastColLetter}${wordRowNum})`,
                  disp
                ),
              })
            : makeDocxDataCell('', { widthDxa: w });
        }
        case 'lks_blank':
          return makeDocxDataCell('', { widthDxa: w });
        case 'ats': {
          const disp = formatScoreDisplay(st.ats);
          return st.ats !== null
            ? makeDocxDataCell(disp, {
                bold: true,
                widthDxa: w,
                formulaField: new SimpleField(`=${infAvgColLetter}${wordRowNum}`, disp),
              })
            : makeDocxDataCell('', { widthDxa: w });
        }
        case 'asas':
          return makeDocxDataCell(formatScoreDisplay(st.asas), { widthDxa: w });
        case 'raport': {
          const disp = formatScoreDisplay(st.raport);
          return st.raport !== null
            ? makeDocxDataCell(disp, {
                bold: true,
                widthDxa: w,
                formulaField: new SimpleField(
                  `=AVERAGE(${infAvgColLetter}${wordRowNum},${asasColLetter}${wordRowNum})`,
                  disp
                ),
              })
            : makeDocxDataCell('', { widthDxa: w });
        }
      }
    });

    return new TableRow({
      children: cells,
      cantSplit: true,
    });
  });

  const leadingSpan = Math.max(1, model.infFirstColIdx);
  const labelWidth = colWidthsDxa.slice(0, leadingSpan).reduce((a, b) => a + b, 0);

  const footerCells: TableCell[] = [
    makeDocxDataCell('RATA-RATA KELAS', {
      columnSpan: leadingSpan,
      bold: true,
      align: AlignmentType.CENTER,
      widthDxa: labelWidth,
      shading: DOCX_FOOTER_SHADING,
      fontSizeHalfPts: 15,
    }),
    ...model.columns.slice(leadingSpan).map((col, idx) => {
      const realColIdx = leadingSpan + idx;
      const w = colWidthsDxa[realColIdx];
      let val: number | null = null;
      if (col.kind === 'inf1_orig') val = model.footerAverages.inf1Orig;
      else if (col.kind === 'inf1_theme') val = model.footerAverages.inf1Theme;
      else if (col.kind === 'inf2_orig') val = model.footerAverages.inf2Orig;
      else if (col.kind === 'inf2_theme') val = model.footerAverages.inf2Theme;
      else if (col.kind === 'inf3_orig') val = model.footerAverages.inf3Orig;
      else if (col.kind === 'inf3_theme') val = model.footerAverages.inf3Theme;
      else if (col.kind === 'inf_avg') val = model.footerAverages.infAvg;
      else if (col.kind === 'ats') val = model.footerAverages.ats;
      else if (col.kind === 'asas') val = model.footerAverages.asas;
      else if (col.kind === 'raport') val = model.footerAverages.raport;

      const disp = formatScoreDisplay(val);
      const colLetter = colIndexToLetter(realColIdx);
      const formula =
        val !== null && model.rows.length > 0
          ? `=AVERAGE(${colLetter}${firstDataWordRow}:${colLetter}${model.rows.length + 2})`
          : undefined;

      return makeDocxDataCell(disp, {
        bold: true,
        widthDxa: w,
        formulaField: formula ? new SimpleField(formula, disp) : undefined,
        shading: DOCX_FOOTER_SHADING,
      });
    }),
  ];

  const footerRow = new TableRow({
    children: footerCells,
    cantSplit: true,
  });

  const mainTableRows: TableRow[] = [
    new TableRow({ children: headerRow1Cells, tableHeader: true }),
    ...(headerRow2Cells.length > 0
      ? [new TableRow({ children: headerRow2Cells, tableHeader: true })]
      : []),
    ...studentRows,
    footerRow,
  ];

  const mainTable = new Table({
    width: { size: PRINTABLE_WIDTH_DXA, type: WidthType.DXA },
    layout: TableLayoutType.FIXED,
    rows: mainTableRows,
  });

  const headerParagraphs: Paragraph[] = model.titleLines.map(
    (line, idx) =>
      new Paragraph({
        alignment: AlignmentType.CENTER,
        spacing: { after: idx === model.titleLines.length - 1 ? 40 : 20 },
        children: [
          new TextRun({
            text: line,
            bold: idx === 0,
            size: idx === 0 ? 22 : 18,
            font: 'Calibri',
            color: '0F172A',
          }),
        ],
      })
  );

  const metaChildren: TextRun[] = [
    new TextRun({ text: 'Kelas : ', bold: true, size: 17, font: 'Calibri', color: '0F172A' }),
    new TextRun({ text: `${model.className}     `, size: 17, font: 'Calibri', color: '0F172A' }),
  ];
  if (model.homeroomTeacher) {
    metaChildren.push(
      new TextRun({ text: 'Wali Kelas : ', bold: true, size: 17, font: 'Calibri', color: '0F172A' }),
      new TextRun({ text: `${model.homeroomTeacher}     `, size: 17, font: 'Calibri', color: '0F172A' })
    );
  }
  metaChildren.push(
    new TextRun({
      text: `[${model.versionLabel} · F4 Landscape]`,
      size: 16,
      font: 'Calibri',
      color: '475569',
      italics: true,
    })
  );

  const metaParagraph = new Paragraph({
    alignment: AlignmentType.LEFT,
    spacing: { before: 35, after: 100 },
    children: metaChildren,
  });

  const noteParagraphs: Paragraph[] = [
    new Paragraph({ spacing: { before: 140, after: 25 }, children: [] }),
    ...model.notes.map(
      (note, i) =>
        new Paragraph({
          spacing: { after: 30 },
          children: [
            new TextRun({
              text: note,
              bold: i === 0,
              size: 16,
              font: 'Calibri',
              color: i === 0 ? '0F172A' : '334155',
            }),
          ],
        })
    ),
  ];

  // Section 2: Dedicated Lampiran Rincian Rubrik Kustom
  const rubricSectionChildren: Array<Paragraph | Table> = [];

  rubricSectionChildren.push(
    new Paragraph({
      alignment: AlignmentType.CENTER,
      spacing: { before: 100, after: 40 },
      children: [
        new TextRun({
          text: 'LAMPIRAN RINCIAN PENILAIAN RUBRIK KUSTOM',
          bold: true,
          size: 24,
          font: 'Calibri',
          color: '0F172A',
        }),
      ],
    }),
    new Paragraph({
      alignment: AlignmentType.CENTER,
      spacing: { after: 120 },
      children: [
        new TextRun({
          text: `Mata Pelajaran: Sejarah Kebudayaan Islam (SKI) · Kelas: ${model.className} · [${
            isGuru ? 'Versi Guru · Rincian Lengkap & Bukti Penilaian' : 'Versi Siswa · Laporan Capaian Belajar'
          }]`,
          size: 18,
          font: 'Calibri',
          color: '475569',
        }),
      ],
    })
  );

  for (const item of rubricItems) {
    // Student & Rubric Info Banner Table (1-row box)
    const bannerRow = new TableRow({
      children: [
        new TableCell({
          width: { size: PRINTABLE_WIDTH_DXA, type: WidthType.DXA },
          shading: DOCX_BANNER_SHADING,
          borders: DOCX_CELL_BORDER,
          margins: { top: 60, bottom: 60, left: 70, right: 70 },
          children: [
            new Paragraph({
              spacing: { after: 30 },
              children: [
                new TextRun({
                  text: `${item.studentNo}. ${item.studentName}`,
                  bold: true,
                  size: 19,
                  font: 'Calibri',
                  color: '0F172A',
                }),
                new TextRun({
                  text: item.studentNis ? ` (NIS: ${item.studentNis})` : '',
                  size: 17,
                  font: 'Calibri',
                  color: '475569',
                }),
                new TextRun({
                  text: `  —  ${item.taskName}  |  Rubrik: ${item.rubricTitle} (v${item.rubricVersion})`,
                  bold: true,
                  size: 17,
                  font: 'Calibri',
                  color: '1E293B',
                }),
              ],
            }),
            new Paragraph({
              spacing: { after: 0 },
              children: [
                new TextRun({
                  text: `Waktu Pengumpulan: ${item.submissionDate}  |  Status: ${item.deadlineStatus}  |  Total Bobot: ${item.totalWeight}%  |  Skor Akhir: `,
                  size: 16,
                  font: 'Calibri',
                  color: '475569',
                }),
                new TextRun({
                  text: `${formatScoreDisplay(item.finalScore)}`,
                  bold: true,
                  size: 18,
                  font: 'Calibri',
                  color: '0F172A',
                }),
              ],
            }),
          ],
        }),
      ],
    });

    const bannerTable = new Table({
      width: { size: PRINTABLE_WIDTH_DXA, type: WidthType.DXA },
      layout: TableLayoutType.FIXED,
      rows: [bannerRow],
    });

    rubricSectionChildren.push(bannerTable);
    rubricSectionChildren.push(new Paragraph({ spacing: { after: 40 }, children: [] }));

    // Criteria Evaluation Table
    // Proportions for Printable Width (17575 DXA)
    const critTableWidths = isGuru
      ? [700, 2200, 3000, 900, 900, 900, 1200, 3837, 3938]
      : [800, 2600, 3600, 1100, 1100, 1100, 1400, 5875];

    const critHeaderRow = new TableRow({
      tableHeader: true,
      children: isGuru
        ? [
            makeDocxHeaderCell(['No'], { widthDxa: critTableWidths[0], fontSizeHalfPts: 14 }),
            makeDocxHeaderCell(['Kriteria'], { widthDxa: critTableWidths[1], fontSizeHalfPts: 14 }),
            makeDocxHeaderCell(['Deskripsi Kriteria'], { widthDxa: critTableWidths[2], fontSizeHalfPts: 14 }),
            makeDocxHeaderCell(['Bobot'], { widthDxa: critTableWidths[3], fontSizeHalfPts: 14 }),
            makeDocxHeaderCell(['Skala'], { widthDxa: critTableWidths[4], fontSizeHalfPts: 14 }),
            makeDocxHeaderCell(['Skor AI'], { widthDxa: critTableWidths[5], fontSizeHalfPts: 14 }),
            makeDocxHeaderCell(['Nilai Berbobot'], { widthDxa: critTableWidths[6], fontSizeHalfPts: 14 }),
            makeDocxHeaderCell(['Alasan Penilaian (Reasoning)'], { widthDxa: critTableWidths[7], fontSizeHalfPts: 14 }),
            makeDocxHeaderCell(['Bukti Penilaian (Evidence)'], { widthDxa: critTableWidths[8], fontSizeHalfPts: 14 }),
          ]
        : [
            makeDocxHeaderCell(['No'], { widthDxa: critTableWidths[0], fontSizeHalfPts: 14 }),
            makeDocxHeaderCell(['Kriteria Penilaian'], { widthDxa: critTableWidths[1], fontSizeHalfPts: 14 }),
            makeDocxHeaderCell(['Deskripsi Kriteria'], { widthDxa: critTableWidths[2], fontSizeHalfPts: 14 }),
            makeDocxHeaderCell(['Bobot'], { widthDxa: critTableWidths[3], fontSizeHalfPts: 14 }),
            makeDocxHeaderCell(['Skala'], { widthDxa: critTableWidths[4], fontSizeHalfPts: 14 }),
            makeDocxHeaderCell(['Skor'], { widthDxa: critTableWidths[5], fontSizeHalfPts: 14 }),
            makeDocxHeaderCell(['Nilai Berbobot'], { widthDxa: critTableWidths[6], fontSizeHalfPts: 14 }),
            makeDocxHeaderCell(['Umpan Balik Guru & AI'], { widthDxa: critTableWidths[7], fontSizeHalfPts: 14 }),
          ],
    });

    const critDataRows = item.criteria.map((c) =>
      new TableRow({
        children: isGuru
          ? [
              makeDocxDataCell(String(c.no), { widthDxa: critTableWidths[0] }),
              makeDocxDataCell(c.name, { align: AlignmentType.LEFT, bold: true, widthDxa: critTableWidths[1] }),
              makeDocxDataCell(c.description, { align: AlignmentType.LEFT, fontSizeHalfPts: 13, widthDxa: critTableWidths[2] }),
              makeDocxDataCell(`${c.weight}%`, { widthDxa: critTableWidths[3] }),
              makeDocxDataCell(`${c.scaleMin}-${c.scaleMax}`, { widthDxa: critTableWidths[4] }),
              makeDocxDataCell(formatScoreDisplay(c.score), { bold: true, widthDxa: critTableWidths[5] }),
              makeDocxDataCell(formatScoreDisplay(c.weightedScore), { bold: true, widthDxa: critTableWidths[6] }),
              makeDocxDataCell(c.reasoning, { align: AlignmentType.LEFT, fontSizeHalfPts: 13, widthDxa: critTableWidths[7] }),
              makeDocxDataCell(c.evidence, { align: AlignmentType.LEFT, fontSizeHalfPts: 13, widthDxa: critTableWidths[8] }),
            ]
          : [
              makeDocxDataCell(String(c.no), { widthDxa: critTableWidths[0] }),
              makeDocxDataCell(c.name, { align: AlignmentType.LEFT, bold: true, widthDxa: critTableWidths[1] }),
              makeDocxDataCell(c.description, { align: AlignmentType.LEFT, fontSizeHalfPts: 13, widthDxa: critTableWidths[2] }),
              makeDocxDataCell(`${c.weight}%`, { widthDxa: critTableWidths[3] }),
              makeDocxDataCell(`${c.scaleMin}-${c.scaleMax}`, { widthDxa: critTableWidths[4] }),
              makeDocxDataCell(formatScoreDisplay(c.score), { bold: true, widthDxa: critTableWidths[5] }),
              makeDocxDataCell(formatScoreDisplay(c.weightedScore), { bold: true, widthDxa: critTableWidths[6] }),
              makeDocxDataCell(c.reasoning || item.aiFeedback, { align: AlignmentType.LEFT, fontSizeHalfPts: 13, widthDxa: critTableWidths[7] }),
            ],
      })
    );

    // Criteria Table Summary / Recapitulation Row
    const leadWidth = critTableWidths.slice(0, 3).reduce((a, b) => a + b, 0);
    const critSummaryRow = new TableRow({
      children: [
        makeDocxDataCell(`TOTAL BOBOT & NILAI BERBOBOT (${item.studentName})`, {
          columnSpan: 3,
          bold: true,
          align: AlignmentType.RIGHT,
          widthDxa: leadWidth,
          shading: DOCX_FOOTER_SHADING,
        }),
        makeDocxDataCell(`${item.totalWeight}%`, {
          bold: true,
          widthDxa: critTableWidths[3],
          shading: DOCX_FOOTER_SHADING,
        }),
        makeDocxDataCell('-', {
          widthDxa: critTableWidths[4],
          shading: DOCX_FOOTER_SHADING,
        }),
        makeDocxDataCell('-', {
          widthDxa: critTableWidths[5],
          shading: DOCX_FOOTER_SHADING,
        }),
        makeDocxDataCell(formatScoreDisplay(item.weightedTotal), {
          bold: true,
          widthDxa: critTableWidths[6],
          shading: DOCX_FOOTER_SHADING,
        }),
        ...(isGuru
          ? [
              makeDocxDataCell(`Skor Akhir Tugas: ${formatScoreDisplay(item.finalScore)}`, {
                columnSpan: 2,
                bold: true,
                align: AlignmentType.LEFT,
                widthDxa: critTableWidths[7] + critTableWidths[8],
                shading: DOCX_FOOTER_SHADING,
              }),
            ]
          : [
              makeDocxDataCell(`Skor Akhir Tugas: ${formatScoreDisplay(item.finalScore)}`, {
                bold: true,
                align: AlignmentType.LEFT,
                widthDxa: critTableWidths[7],
                shading: DOCX_FOOTER_SHADING,
              }),
            ]),
      ],
    });

    const critTable = new Table({
      width: { size: PRINTABLE_WIDTH_DXA, type: WidthType.DXA },
      layout: TableLayoutType.FIXED,
      rows: [critHeaderRow, ...critDataRows, critSummaryRow],
    });

    rubricSectionChildren.push(critTable);

    if (isGuru && item.verificationNote) {
      rubricSectionChildren.push(
        new Paragraph({
          spacing: { before: 40, after: 60 },
          children: [
            new TextRun({
              text: `Catatan Verifikasi Guru: `,
              bold: true,
              size: 15,
              font: 'Calibri',
              color: '475569',
            }),
            new TextRun({
              text: item.verificationNote,
              italics: true,
              size: 15,
              font: 'Calibri',
              color: '334155',
            }),
          ],
        })
      );
    } else {
      rubricSectionChildren.push(new Paragraph({ spacing: { after: 80 }, children: [] }));
    }
  }

  // Construct Document with both Section 1 and Section 2
  const doc = new Document({
    sections: [
      {
        properties: {
          page: {
            size: {
              width: F4_PORTRAIT_W_TWIPS,
              height: F4_PORTRAIT_H_TWIPS,
              orientation: PageOrientation.LANDSCAPE,
            },
            margin: {
              top: MARGIN_TWIPS,
              bottom: MARGIN_TWIPS,
              left: MARGIN_TWIPS,
              right: MARGIN_TWIPS,
            },
          },
        },
        children: [...headerParagraphs, metaParagraph, mainTable, ...noteParagraphs],
      },
      {
        properties: {
          page: {
            size: {
              width: F4_PORTRAIT_W_TWIPS,
              height: F4_PORTRAIT_H_TWIPS,
              orientation: PageOrientation.LANDSCAPE,
            },
            margin: {
              top: MARGIN_TWIPS,
              bottom: MARGIN_TWIPS,
              left: MARGIN_TWIPS,
              right: MARGIN_TWIPS,
            },
          },
        },
        children: rubricSectionChildren,
      },
    ],
  });

  return Buffer.from(await Packer.toBuffer(doc));
}

// ---------------------------------------------------------------------------
// 4. Unified Enhanced Build Payload Function
// ---------------------------------------------------------------------------

export async function buildEnhancedExportPayload(
  assessment: ClassAssessment,
  version: ExportVersion,
  format: ExportFormat
): Promise<{ buffer: Buffer; mimeType: string; filename: string }> {
  const safeClassName = assessment.className.replace(/[^a-zA-Z0-9_-]+/g, '_');
  const suffix = version === 'siswa' ? 'Versi_Siswa' : 'Versi_Guru';

  const hasRubrics = hasCustomRubricSubmissions(assessment);

  if (format === 'xlsx') {
    const buffer = hasRubrics
      ? await generateCustomRubricExcel(assessment, version)
      : await generateClassAssessmentExcel(assessment, version);
    return {
      buffer,
      mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      filename: `Penilaian_SKI_Kelas_${safeClassName}_${suffix}.xlsx`,
    };
  }

  if (format === 'pdf') {
    const buffer = hasRubrics
      ? await generateCustomRubricPdf(assessment, version)
      : await generateClassAssessmentPdf(assessment, version);
    return {
      buffer,
      mimeType: 'application/pdf',
      filename: `Penilaian_SKI_Kelas_${safeClassName}_${suffix}.pdf`,
    };
  }

  const buffer = hasRubrics
    ? await generateCustomRubricDocx(assessment, version)
    : await generateClassAssessmentDocx(assessment, version);
  return {
    buffer,
    mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    filename: `Penilaian_SKI_Kelas_${safeClassName}_${suffix}.docx`,
  };
}
