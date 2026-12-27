import {
  AlignmentType,
  BorderStyle,
  Document,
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
import type { ClassAssessment, ExportVersion } from '../shared/types.ts';
import {
  buildAssessmentExportModel,
  colIndexToLetter,
  formatScoreDisplay,
} from './exportLayout.ts';

// Indonesian F4 / Folio dimensions in DXA twips (215 mm x 330 mm)
// PageOrientation.LANDSCAPE swaps width and height internally -> w:w=18709 (330mm), w:h=12189 (215mm)
const F4_PORTRAIT_W_TWIPS = 12189;
const F4_PORTRAIT_H_TWIPS = 18709;
const MARGIN_TWIPS = 567; // 10 mm on all sides
const PRINTABLE_WIDTH_DXA = F4_PORTRAIT_H_TWIPS - MARGIN_TWIPS * 2; // 17575 DXA (~310 mm)

const CELL_BORDER = {
  top: { style: BorderStyle.SINGLE, size: 6, color: '334155' },
  bottom: { style: BorderStyle.SINGLE, size: 6, color: '334155' },
  left: { style: BorderStyle.SINGLE, size: 6, color: '334155' },
  right: { style: BorderStyle.SINGLE, size: 6, color: '334155' },
};

const HEADER_SHADING = {
  type: ShadingType.SOLID,
  color: 'E2E8F0',
  fill: 'E2E8F0',
};

const FOOTER_SHADING = {
  type: ShadingType.SOLID,
  color: 'F1F5F9',
  fill: 'F1F5F9',
};

function makeHeaderCell(
  lines: string[],
  options?: {
    columnSpan?: number;
    rowSpan?: number;
    widthDxa?: number;
    fontSizeHalfPts?: number;
  }
): TableCell {
  const joinedLen = lines.join(' ').length;
  const autoFontSize =
    options?.fontSizeHalfPts ?? (joinedLen > 24 ? 13 : 15);

  return new TableCell({
    columnSpan: options?.columnSpan,
    rowSpan: options?.rowSpan,
    verticalAlign: VerticalAlign.CENTER,
    shading: HEADER_SHADING,
    borders: CELL_BORDER,
    margins: { top: 55, bottom: 55, left: 40, right: 40 },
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
              size: autoFontSize,
              font: 'Calibri',
              color: '0F172A',
            }),
          ],
        })
    ),
  });
}

function makeDataCell(
  text: string,
  options?: {
    align?: (typeof AlignmentType)[keyof typeof AlignmentType];
    bold?: boolean;
    formulaField?: SimpleField;
    columnSpan?: number;
    widthDxa?: number;
    fontSizeHalfPts?: number;
    shading?: typeof FOOTER_SHADING;
  }
): TableCell {
  return new TableCell({
    columnSpan: options?.columnSpan,
    shading: options?.shading,
    verticalAlign: VerticalAlign.CENTER,
    borders: CELL_BORDER,
    margins: { top: 45, bottom: 45, left: 45, right: 45 },
    width: options?.widthDxa ? { size: options.widthDxa, type: WidthType.DXA } : undefined,
    children: [
      new Paragraph({
        alignment: options?.align ?? AlignmentType.CENTER,
        children: options?.formulaField
          ? [options.formulaField]
          : [
              new TextRun({
                text,
                bold: options?.bold ?? false,
                size: options?.fontSizeHalfPts ?? 16,
                font: 'Calibri',
                color: '0F172A',
              }),
            ],
      }),
    ],
  });
}

function computeDxaWidths(ratios: number[], totalDxa: number, absorbIdx: number): number[] {
  const sum = ratios.reduce((a, b) => a + b, 0);
  const widths = ratios.map((r) => Math.floor((r / sum) * totalDxa));
  const diff = totalDxa - widths.reduce((a, b) => a + b, 0);
  if (absorbIdx >= 0 && absorbIdx < widths.length) {
    widths[absorbIdx] += diff;
  } else if (widths.length > 0) {
    widths[0] += diff;
  }
  return widths;
}

function wrapLongTextForDocx(val: string, chunkLen = 28): string {
  if (!val) return '';
  return val
    .split(/\s+/)
    .map((token) => {
      if (token.length <= chunkLen) return token;
      return token.replace(new RegExp(`(.{1,${chunkLen}})`, 'g'), '$1\u200B').replace(/\u200B$/, '');
    })
    .join(' ');
}

export async function generateClassAssessmentDocx(
  assessment: ClassAssessment,
  version: ExportVersion = 'guru'
): Promise<Buffer> {
  const model = buildAssessmentExportModel(assessment, version);
  const descIdx = model.columns.findIndex((c) => c.kind === 'inf_desc');
  const colWidthsDxa = computeDxaWidths(
    model.columns.map((c) => c.widthRatio),
    PRINTABLE_WIDTH_DXA,
    descIdx
  );

  const infFirstColLetter = colIndexToLetter(model.infFirstColIdx);
  const infLastColLetter = colIndexToLetter(model.infLastColIdx);
  const infAvgColLetter = colIndexToLetter(model.infAvgColIdx);
  const asasColLetter = colIndexToLetter(model.asasColIdx);

  // Build 2-row merged header
  const headerRow1Cells: TableCell[] = [];
  let cursorCol = 0;
  for (const grp of model.topGroups) {
    let grpWidth = 0;
    for (let k = 0; k < grp.colSpan; k++) {
      grpWidth += colWidthsDxa[cursorCol + k] ?? 0;
    }
    headerRow1Cells.push(
      makeHeaderCell(grp.titleLines, {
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
        ? makeHeaderCell([col.subLabel], { widthDxa: colWidthsDxa[idx], fontSizeHalfPts: 12 })
        : null
    )
    .filter((cell): cell is TableCell => cell !== null);

  // 2 header rows -> Student data rows start at Word row 3!
  const firstDataWordRow = 3;
  const lastDataWordRow = model.rows.length + 2;

  const studentRows: TableRow[] = model.rows.map((st, rowIdx) => {
    const wordRowNum = firstDataWordRow + rowIdx;
    const cells: TableCell[] = model.columns.map((col, colIdx) => {
      const w = colWidthsDxa[colIdx];
      switch (col.kind) {
        case 'no':
          return makeDataCell(String(st.no), { align: AlignmentType.CENTER, widthDxa: w });
        case 'name':
          return makeDataCell(st.name, { align: AlignmentType.LEFT, widthDxa: w, fontSizeHalfPts: 15 });
        case 'link_asli':
          return makeDataCell(wrapLongTextForDocx(st.linkAsli, 22), {
            align: AlignmentType.LEFT,
            widthDxa: w,
            fontSizeHalfPts: 12,
          });
        case 'jenis_tugas':
          return makeDataCell(st.jenisTugas, {
            align: AlignmentType.CENTER,
            widthDxa: w,
            fontSizeHalfPts: 13,
          });
        case 'tgl_upload':
          return makeDataCell(st.tglUpload, {
            align: AlignmentType.CENTER,
            widthDxa: w,
            fontSizeHalfPts: 13,
          });
        case 'inf1_orig':
          return makeDataCell(formatScoreDisplay(st.inf1Orig), { widthDxa: w });
        case 'inf1_theme':
          return makeDataCell(formatScoreDisplay(st.inf1Theme), { widthDxa: w });
        case 'inf2_orig':
          return makeDataCell(formatScoreDisplay(st.inf2Orig), { widthDxa: w });
        case 'inf2_theme':
          return makeDataCell(formatScoreDisplay(st.inf2Theme), { widthDxa: w });
        case 'inf3_orig':
          return makeDataCell(formatScoreDisplay(st.inf3Orig), { widthDxa: w });
        case 'inf3_theme':
          return makeDataCell(formatScoreDisplay(st.inf3Theme), { widthDxa: w });
        case 'inf_desc':
          return makeDataCell(st.infDesc, {
            align: AlignmentType.LEFT,
            widthDxa: w,
            fontSizeHalfPts: 13,
          });
        case 'inf_avg': {
          const disp = formatScoreDisplay(st.infAvg);
          return st.infAvg !== null
            ? makeDataCell(disp, {
                bold: true,
                widthDxa: w,
                formulaField: new SimpleField(
                  `=AVERAGE(${infFirstColLetter}${wordRowNum}:${infLastColLetter}${wordRowNum})`,
                  disp
                ),
              })
            : makeDataCell('', { bold: true, widthDxa: w });
        }
        case 'lks_blank':
          return makeDataCell('', { widthDxa: w });
        case 'ats': {
          const disp = formatScoreDisplay(st.ats);
          return st.ats !== null
            ? makeDataCell(disp, {
                widthDxa: w,
                formulaField: new SimpleField(
                  `=AVERAGE(${infFirstColLetter}${wordRowNum}:${infLastColLetter}${wordRowNum})`,
                  disp
                ),
              })
            : makeDataCell('', { widthDxa: w });
        }
        case 'asas':
          return makeDataCell(formatScoreDisplay(st.asas), { widthDxa: w });
        case 'raport': {
          const disp = formatScoreDisplay(st.raport);
          return st.raport !== null
            ? makeDataCell(disp, {
                bold: true,
                widthDxa: w,
                formulaField: new SimpleField(
                  `=AVERAGE(${infAvgColLetter}${wordRowNum},${asasColLetter}${wordRowNum})`,
                  disp
                ),
              })
            : makeDataCell('', { bold: true, widthDxa: w });
        }
      }
    });

    return new TableRow({ cantSplit: true, children: cells });
  });

  // Bottom Row: RATA-RATA KELAS
  const leadingSpan = Math.max(1, model.infFirstColIdx);
  const leadingWidth = colWidthsDxa.slice(0, leadingSpan).reduce((a, b) => a + b, 0);
  const classAvgCells: TableCell[] = [
    makeDataCell('RATA-RATA KELAS', {
      align: AlignmentType.CENTER,
      bold: true,
      columnSpan: leadingSpan,
      widthDxa: leadingWidth,
      shading: FOOTER_SHADING,
    }),
  ];

  for (let idx = leadingSpan; idx < model.columns.length; idx++) {
    const col = model.columns[idx];
    const letter = colIndexToLetter(idx);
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

    const display = formatScoreDisplay(val);
    const formula =
      model.rows.length > 0 && display !== ''
        ? `=AVERAGE(${letter}${firstDataWordRow}:${letter}${lastDataWordRow})`
        : '';

    classAvgCells.push(
      makeDataCell(display, {
        bold: true,
        widthDxa: colWidthsDxa[idx],
        shading: FOOTER_SHADING,
        formulaField: formula ? new SimpleField(formula, display) : undefined,
      })
    );
  }

  const mainTable = new Table({
    layout: TableLayoutType.FIXED,
    width: { size: PRINTABLE_WIDTH_DXA, type: WidthType.DXA },
    columnWidths: colWidthsDxa,
    rows: [
      new TableRow({ tableHeader: true, cantSplit: true, children: headerRow1Cells }),
      new TableRow({ tableHeader: true, cantSplit: true, children: headerRow2Cells }),
      ...studentRows,
      new TableRow({ cantSplit: true, children: classAvgCells }),
    ],
  });

  const headerParagraphs = model.titleLines.map(
    (line, i) =>
      new Paragraph({
        alignment: AlignmentType.CENTER,
        spacing: { after: i === model.titleLines.length - 1 ? 90 : 22 },
        children: [
          new TextRun({
            text: line,
            bold: true,
            size: i === 0 ? 22 : 19,
            font: 'Calibri',
            color: '0F172A',
          }),
        ],
      })
  );

  const metaChildren: TextRun[] = [
    new TextRun({ text: `Kelas : ${model.className}`, bold: true, size: 19, font: 'Calibri' }),
  ];
  if (model.homeroomTeacher) {
    metaChildren.push(
      new TextRun({
        text: `          Wali Kelas : ${model.homeroomTeacher}`,
        bold: true,
        size: 19,
        font: 'Calibri',
      })
    );
  }
  metaChildren.push(
    new TextRun({
      text: `          [${model.versionLabel} · F4 Landscape]`,
      size: 16,
      font: 'Calibri',
      color: '475569',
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
    ],
  });

  return Buffer.from(await Packer.toBuffer(doc));
}
