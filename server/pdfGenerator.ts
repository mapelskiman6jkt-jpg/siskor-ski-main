import { jsPDF } from 'jspdf';
import autoTable, { type RowInput, type Styles } from 'jspdf-autotable';
import type { ClassAssessment, ExportVersion } from '../shared/types.ts';
import { buildAssessmentExportModel, formatScoreDisplay } from './exportLayout.ts';

// Indonesian F4 / Folio dimensions in mm: 215 mm x 330 mm (Landscape: 330 mm wide x 215 mm tall)
const F4_LANDSCAPE_MM: [number, number] = [330, 215];
const MARGIN_LR_MM = 10;
const MARGIN_TB_MM = 12;
const PRINTABLE_WIDTH_MM = 330 - MARGIN_LR_MM * 2; // 310 mm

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

export async function generateClassAssessmentPdf(
  assessment: ClassAssessment,
  version: ExportVersion = 'guru'
): Promise<Buffer> {
  const model = buildAssessmentExportModel(assessment, version);

  const doc = new jsPDF({
    orientation: 'landscape',
    unit: 'mm',
    format: F4_LANDSCAPE_MM,
    compress: true,
  });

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

  // Compute proportional column widths summing strictly to 310 mm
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
          : col.kind === 'tgl_upload' || col.kind === 'jenis_tugas'
          ? 6.2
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
    styles: {
      halign: 'center' as const,
      valign: 'middle' as const,
      fontSize: grp.titleLines.join(' ').length > 24 ? 5.8 : 6.6,
    },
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
      fontSize: 7.4,
      cellPadding: { top: 1.4, bottom: 1.4, left: 1.2, right: 1.2 },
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
      fontSize: 6.3,
      cellPadding: { top: 1.8, bottom: 1.8, left: 1.0, right: 1.0 },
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

  return Buffer.from(doc.output('arraybuffer'));
}
