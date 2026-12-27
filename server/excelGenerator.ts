import ExcelJS from 'exceljs';
import type { ClassAssessment, ExportVersion } from '../shared/types.ts';
import { buildAssessmentExportModel, colIndexToLetter } from './exportLayout.ts';

const BORDER_THIN: Partial<ExcelJS.Borders> = {
  top: { style: 'thin', color: { argb: 'FF334155' } },
  bottom: { style: 'thin', color: { argb: 'FF334155' } },
  left: { style: 'thin', color: { argb: 'FF334155' } },
  right: { style: 'thin', color: { argb: 'FF334155' } },
};

const HEADER_FILL: ExcelJS.Fill = {
  type: 'pattern',
  pattern: 'solid',
  fgColor: { argb: 'FFE2E8F0' },
};

const FOOTER_FILL: ExcelJS.Fill = {
  type: 'pattern',
  pattern: 'solid',
  fgColor: { argb: 'FFF1F5F9' },
};

function styleCell(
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
  cell.border = BORDER_THIN;
  if (opts.fill) cell.fill = opts.fill;
  if (opts.numFmt) cell.numFmt = opts.numFmt;
}

export async function generateClassAssessmentExcel(
  assessment: ClassAssessment,
  version: ExportVersion = 'guru'
): Promise<Buffer> {
  const model = buildAssessmentExportModel(assessment, version);
  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'Siskor SKI';
  workbook.created = new Date();

  const totalCols = model.columns.length;
  const lastColLetter = colIndexToLetter(totalCols - 1);

  const safeSheetName = `Kelas ${model.className}`
    .replace(/[\\/*?:\[\]]/g, '-')
    .slice(0, 31);

  const sheet = workbook.addWorksheet(safeSheetName, {
    views: [{ showGridLines: true }],
    pageSetup: {
      // PaperSize 14 = Folio (8.5 x 13 in / F4 Indonesian print format)
      paperSize: 14 as ExcelJS.PaperSize,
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

  // Explicit column widths tuned for F4 Landscape 1-page width
  sheet.columns = model.columns.map((col) => {
    let width = 12;
    if (col.kind === 'no') width = 6;
    else if (col.kind === 'name') width = 26;
    else if (col.kind === 'link_asli') width = 26;
    else if (col.kind === 'jenis_tugas') width = 16;
    else if (col.kind === 'tgl_upload') width = 18;
    else if (
      col.kind === 'inf1_orig' ||
      col.kind === 'inf1_theme' ||
      col.kind === 'inf2_orig' ||
      col.kind === 'inf2_theme' ||
      col.kind === 'inf3_orig' ||
      col.kind === 'inf3_theme'
    ) {
      width = 12;
    } else if (col.kind === 'inf_desc') {
      width = 46;
    } else if (col.kind === 'inf_avg') {
      width = 16;
    } else if (col.kind === 'lks_blank') {
      width = 16;
    } else if (col.kind === 'ats' || col.kind === 'asas' || col.kind === 'raport') {
      width = 11.5;
    }
    return { key: col.key, width };
  });

  let rowCursor = 1;

  for (let i = 0; i < model.titleLines.length; i++) {
    sheet.mergeCells(`A${rowCursor}:${lastColLetter}${rowCursor}`);
    const c = sheet.getCell(`A${rowCursor}`);
    c.value = model.titleLines[i];
    c.font = { name: 'Calibri', size: i === 0 ? 13 : 11, bold: true, color: { argb: 'FF0F172A' } };
    c.alignment = { horizontal: 'center', vertical: 'middle' };
    sheet.getRow(rowCursor).height = i === 0 ? 22 : 18;
    rowCursor++;
  }

  rowCursor++;

  sheet.mergeCells(`A${rowCursor}:${lastColLetter}${rowCursor}`);
  const metaCell = sheet.getCell(`A${rowCursor}`);
  metaCell.value = [
    `Kelas : ${model.className}`,
    model.homeroomTeacher ? `Wali Kelas : ${model.homeroomTeacher}` : null,
    `[${model.versionLabel} · F4 Landscape]`,
  ]
    .filter(Boolean)
    .join('          ');
  metaCell.font = { name: 'Calibri', size: 11, bold: true, color: { argb: 'FF0F172A' } };
  metaCell.alignment = { horizontal: 'left', vertical: 'middle' };
  sheet.getRow(rowCursor).height = 20;
  rowCursor++;

  // 2-row merged table headers (height expanded for long labels)
  const headerRow1Num = rowCursor;
  const headerRow2Num = rowCursor + 1;
  const hr1 = sheet.getRow(headerRow1Num);
  const hr2 = sheet.getRow(headerRow2Num);
  hr1.height = 52;
  hr2.height = 24;

  let colCursor = 1;
  for (const grp of model.topGroups) {
    const startLetter = colIndexToLetter(colCursor - 1);
    const endLetter = colIndexToLetter(colCursor + grp.colSpan - 2);
    if (grp.rowSpan === 2) {
      sheet.mergeCells(`${startLetter}${headerRow1Num}:${startLetter}${headerRow2Num}`);
      const c1 = hr1.getCell(colCursor);
      c1.value = grp.titleLines.join('\n');
      styleCell(c1, { bold: true, size: 9, align: 'center', fill: HEADER_FILL, wrapText: true });
      styleCell(hr2.getCell(colCursor), {
        bold: true,
        size: 9,
        align: 'center',
        fill: HEADER_FILL,
        wrapText: true,
      });
    } else {
      sheet.mergeCells(`${startLetter}${headerRow1Num}:${endLetter}${headerRow1Num}`);
      const c1 = hr1.getCell(colCursor);
      c1.value = grp.titleLines.join('\n');
      styleCell(c1, { bold: true, size: 8.5, align: 'center', fill: HEADER_FILL, wrapText: true });
      styleCell(hr1.getCell(colCursor + 1), {
        bold: true,
        size: 8.5,
        align: 'center',
        fill: HEADER_FILL,
        wrapText: true,
      });

      const subLeft = hr2.getCell(colCursor);
      const subRight = hr2.getCell(colCursor + 1);
      subLeft.value = 'Orisinalitas';
      subRight.value = 'Kesesuaian Tema';
      styleCell(subLeft, { bold: true, size: 8.5, align: 'center', fill: HEADER_FILL, wrapText: true });
      styleCell(subRight, { bold: true, size: 8.5, align: 'center', fill: HEADER_FILL, wrapText: true });
    }
    colCursor += grp.colSpan;
  }

  sheet.pageSetup.printTitlesRow = `${headerRow1Num}:${headerRow2Num}`;
  rowCursor += 2;

  const firstDataRow = rowCursor;
  const infFirstLetter = colIndexToLetter(model.infFirstColIdx);
  const infLastLetter = colIndexToLetter(model.infLastColIdx);
  const infAvgLetter = colIndexToLetter(model.infAvgColIdx);
  const asasLetter = colIndexToLetter(model.asasColIdx);

  for (const st of model.rows) {
    const rNum = rowCursor;
    const row = sheet.getRow(rNum);
    const estDescLines = st.infDesc ? Math.max(1, Math.ceil(st.infDesc.length / 44)) : 1;
    const estLinkLines = st.linkAsli ? Math.max(1, Math.ceil(st.linkAsli.length / 24)) : 1;
    const estTypeLines = st.jenisTugas ? Math.max(1, Math.ceil(st.jenisTugas.length / 15)) : 1;
    const estLines = Math.max(estDescLines, estLinkLines, estTypeLines);
    row.height = Math.max(20, estLines * 14);

    model.columns.forEach((col, idx) => {
      const cell = row.getCell(idx + 1);
      switch (col.kind) {
        case 'no':
          cell.value = st.no;
          styleCell(cell, { align: 'center', size: 9.5 });
          break;
        case 'name':
          cell.value = st.name;
          styleCell(cell, { align: 'left', size: 9.5, wrapText: true });
          break;
        case 'link_asli':
          if (st.linkAsli && /^https?:\/\/\S+$/i.test(st.linkAsli.trim()) && !st.linkAsli.includes(' | ')) {
            cell.value = { text: st.linkAsli.trim(), hyperlink: st.linkAsli.trim() };
          } else {
            cell.value = st.linkAsli || null;
          }
          styleCell(cell, { align: 'left', size: 8, wrapText: true });
          break;
        case 'jenis_tugas':
          cell.value = st.jenisTugas || null;
          styleCell(cell, { align: 'center', size: 8.5, wrapText: true });
          break;
        case 'tgl_upload':
          cell.value = st.tglUpload || null;
          styleCell(cell, { align: 'center', size: 8.5, wrapText: true });
          break;
        case 'inf1_orig':
          cell.value = st.inf1Orig !== null ? st.inf1Orig : null;
          styleCell(cell, { align: 'center', size: 9.5, numFmt: '0.##' });
          break;
        case 'inf1_theme':
          cell.value = st.inf1Theme !== null ? st.inf1Theme : null;
          styleCell(cell, { align: 'center', size: 9.5, numFmt: '0.##' });
          break;
        case 'inf2_orig':
          cell.value = st.inf2Orig !== null ? st.inf2Orig : null;
          styleCell(cell, { align: 'center', size: 9.5, numFmt: '0.##' });
          break;
        case 'inf2_theme':
          cell.value = st.inf2Theme !== null ? st.inf2Theme : null;
          styleCell(cell, { align: 'center', size: 9.5, numFmt: '0.##' });
          break;
        case 'inf3_orig':
          cell.value = st.inf3Orig !== null ? st.inf3Orig : null;
          styleCell(cell, { align: 'center', size: 9.5, numFmt: '0.##' });
          break;
        case 'inf3_theme':
          cell.value = st.inf3Theme !== null ? st.inf3Theme : null;
          styleCell(cell, { align: 'center', size: 9.5, numFmt: '0.##' });
          break;
        case 'inf_desc':
          cell.value = st.infDesc || null;
          styleCell(cell, { align: 'left', size: 8.5, wrapText: true });
          break;
        case 'inf_avg':
          if (st.infAvg !== null) {
            cell.value = {
              formula: `AVERAGE(${infFirstLetter}${rNum}:${infLastLetter}${rNum})`,
              result: st.infAvg,
            };
          } else {
            cell.value = null;
          }
          styleCell(cell, { bold: true, align: 'center', size: 9.5, numFmt: '0.##' });
          break;
        case 'lks_blank':
          cell.value = null;
          styleCell(cell, { align: 'center', size: 9.5 });
          break;
        case 'ats':
          if (st.ats !== null) {
            cell.value = { formula: `${infAvgLetter}${rNum}`, result: st.ats };
          } else {
            cell.value = null;
          }
          styleCell(cell, { align: 'center', size: 9.5, numFmt: '0.##' });
          break;
        case 'asas':
          cell.value = st.asas !== null ? st.asas : null;
          styleCell(cell, { align: 'center', size: 9.5, numFmt: '0.##' });
          break;
        case 'raport':
          if (st.raport !== null) {
            cell.value = {
              formula: `AVERAGE(${infAvgLetter}${rNum},${asasLetter}${rNum})`,
              result: st.raport,
            };
          } else {
            cell.value = null;
          }
          styleCell(cell, { bold: true, align: 'center', size: 9.5, numFmt: '0.##' });
          break;
      }
    });

    rowCursor++;
  }

  const lastDataRow = Math.max(firstDataRow, rowCursor - 1);

  // Bottom Row: RATA-RATA KELAS
  const leadingSpan = Math.max(1, model.infFirstColIdx);
  const leadingEndLetter = colIndexToLetter(leadingSpan - 1);
  const footerRowNum = rowCursor;
  const footerRow = sheet.getRow(footerRowNum);
  footerRow.height = 22;
  sheet.mergeCells(`A${footerRowNum}:${leadingEndLetter}${footerRowNum}`);
  footerRow.getCell(1).value = 'RATA-RATA KELAS';
  for (let c = 1; c <= leadingSpan; c++) {
    styleCell(footerRow.getCell(c), {
      bold: true,
      size: 9.5,
      align: 'center',
      fill: FOOTER_FILL,
    });
  }

  model.columns.forEach((col, idx) => {
    if (idx < leadingSpan) return;
    const cell = footerRow.getCell(idx + 1);
    const letter = colIndexToLetter(idx);
    let cached: number | null = null;
    if (col.kind === 'inf1_orig') cached = model.footerAverages.inf1Orig;
    else if (col.kind === 'inf1_theme') cached = model.footerAverages.inf1Theme;
    else if (col.kind === 'inf2_orig') cached = model.footerAverages.inf2Orig;
    else if (col.kind === 'inf2_theme') cached = model.footerAverages.inf2Theme;
    else if (col.kind === 'inf3_orig') cached = model.footerAverages.inf3Orig;
    else if (col.kind === 'inf3_theme') cached = model.footerAverages.inf3Theme;
    else if (col.kind === 'inf_avg') cached = model.footerAverages.infAvg;
    else if (col.kind === 'ats') cached = model.footerAverages.ats;
    else if (col.kind === 'asas') cached = model.footerAverages.asas;
    else if (col.kind === 'raport') cached = model.footerAverages.raport;

    if (model.rows.length > 0 && cached !== null) {
      cell.value = {
        formula: `AVERAGE(${letter}${firstDataRow}:${letter}${lastDataRow})`,
        result: cached,
      };
    } else {
      cell.value = null;
    }
    styleCell(cell, {
      bold: true,
      size: 9.5,
      align: 'center',
      fill: FOOTER_FILL,
      numFmt: '0.##',
    });
  });
  rowCursor += 2;

  for (let i = 0; i < model.notes.length; i++) {
    sheet.mergeCells(`A${rowCursor}:${lastColLetter}${rowCursor}`);
    const noteCell = sheet.getCell(`A${rowCursor}`);
    noteCell.value = model.notes[i];
    noteCell.font = {
      name: 'Calibri',
      size: 9,
      bold: i === 0,
      color: { argb: i === 0 ? 'FF0F172A' : 'FF334155' },
    };
    noteCell.alignment = { horizontal: 'left', vertical: 'middle', wrapText: true };
    sheet.getRow(rowCursor).height = i === 0 ? 18 : 26;
    rowCursor++;
  }

  const arrBuf = await workbook.xlsx.writeBuffer();
  return Buffer.from(arrBuf);
}
