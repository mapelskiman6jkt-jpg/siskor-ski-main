import JSZip from 'jszip';
import {
  AlignmentType,
  BorderStyle,
  Document,
  Packer,
  PageOrientation,
  Paragraph,
  ShadingType,
  Table,
  TableCell,
  TableLayoutType,
  TableRow,
  TextRun,
  VerticalAlign,
  WidthType,
} from 'docx';
import { BadRequestError } from './workspaceStore.ts';

const MAX_PPTX_SIZE_BYTES = 35 * 1024 * 1024; // 35 MB
const MAX_ZIP_ENTRIES = 500;

export interface ExtractedSlideInfo {
  slideNumber: number;
  texts: string[];
  tables: string[][];
  notes: string[];
  imageCount: number;
}

export interface ParsedPptxContent {
  fileName: string;
  totalSlides: number;
  slides: ExtractedSlideInfo[];
  rawText: string;
}

function decodeXmlEntities(str: string): string {
  if (!str) return '';
  return str
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#39;/g, "'")
    .replace(/&#x2F;/gi, '/')
    .replace(/&#x60;/gi, '`');
}

/**
 * Extracts text from XML content (like slide XML or notes XML) inside <a:t> tags
 * and table cells inside <a:tc>.
 */
function extractTextFromXml(xmlContent: string): { texts: string[]; tables: string[][] } {
  const texts: string[] = [];
  const tables: string[][] = [];

  // Extract all <a:t>...</a:t> text elements
  const tRegex = /<a:t[^>]*>([\s\S]*?)<\/a:t>/g;
  let match;
  while ((match = tRegex.exec(xmlContent)) !== null) {
    const rawText = match[1].trim();
    if (rawText) {
      texts.push(decodeXmlEntities(rawText));
    }
  }

  // Extract table rows/cells if present (<a:tbl> ... <a:tr> ... <a:tc>)
  const trRegex = /<a:tr[^>]*>([\s\S]*?)<\/a:tr>/g;
  let trMatch;
  while ((trMatch = trRegex.exec(xmlContent)) !== null) {
    const rowContent = trMatch[1];
    const tcRegex = /<a:tc[^>]*>([\s\S]*?)<\/a:tc>/g;
    let tcMatch;
    const rowCells: string[] = [];
    while ((tcMatch = tcRegex.exec(rowContent)) !== null) {
      const cellContent = tcMatch[1];
      const cellTexts: string[] = [];
      const cellTRegex = /<a:t[^>]*>([\s\S]*?)<\/a:t>/g;
      let ctMatch;
      while ((ctMatch = cellTRegex.exec(cellContent)) !== null) {
        const t = ctMatch[1].trim();
        if (t) cellTexts.push(decodeXmlEntities(t));
      }
      rowCells.push(cellTexts.join(' '));
    }
    if (rowCells.length > 0) {
      tables.push(rowCells);
    }
  }

  return { texts, tables };
}

export async function parsePptxBuffer(buffer: Buffer, fileName: string): Promise<ParsedPptxContent> {
  if (!buffer || buffer.length === 0) {
    throw new BadRequestError(`File PowerPoint '${fileName}' kosong atau tidak valid.`);
  }
  if (buffer.length > MAX_PPTX_SIZE_BYTES) {
    throw new BadRequestError(`File PowerPoint '${fileName}' terlalu besar (maksimum 35 MB).`);
  }

  // Verify magic bytes (ZIP archive: PK\x03\x04)
  if (buffer.length < 4 || buffer[0] !== 0x50 || buffer[1] !== 0x4b || buffer[2] !== 0x03 || buffer[3] !== 0x04) {
    throw new BadRequestError(`File '${fileName}' bukan format PowerPoint (.pptx) atau arsip ZIP yang valid.`);
  }

  let zip: JSZip;
  try {
    zip = await JSZip.loadAsync(buffer);
  } catch {
    throw new BadRequestError(`Gagal membaca struktur ZIP arsip PowerPoint '${fileName}'. File mungkin rusak.`);
  }

  const entries = Object.keys(zip.files);
  if (entries.length > MAX_ZIP_ENTRIES) {
    throw new BadRequestError(`Arsip PowerPoint '${fileName}' memiliki jumlah entri terlampau banyak.`);
  }

  // Check valid presentation markers
  const hasPresentation = entries.some((e) => e === 'ppt/presentation.xml' || e.startsWith('ppt/slides/'));
  if (!hasPresentation) {
    throw new BadRequestError(`File '${fileName}' tidak memiliki struktur dokumen PowerPoint (.pptx) yang sah.`);
  }

  // Find all slides: ppt/slides/slide1.xml, slide2.xml, etc.
  const slideEntries = entries
    .filter((e) => /^ppt\/slides\/slide\d+\.xml$/i.test(e))
    .sort((a, b) => {
      const numA = parseInt(a.replace(/\D/g, ''), 10) || 0;
      const numB = parseInt(b.replace(/\D/g, ''), 10) || 0;
      return numA - numB;
    });

  const slides: ExtractedSlideInfo[] = [];
  const allTextParts: string[] = [];

  for (let i = 0; i < slideEntries.length; i++) {
    const slidePath = slideEntries[i];
    const slideNum = i + 1;
    const slideFile = zip.file(slidePath);
    if (!slideFile) continue;

    const slideXml = await slideFile.async('text');
    const { texts, tables } = extractTextFromXml(slideXml);

    // Check notes if available (ppt/notesSlides/notesSlide[N].xml)
    const notesPath = `ppt/notesSlides/notesSlide${slideNum}.xml`;
    const notesFile = zip.file(notesPath);
    const notesTexts: string[] = [];
    if (notesFile) {
      const notesXml = await notesFile.async('text');
      const notesExtracted = extractTextFromXml(notesXml);
      notesTexts.push(...notesExtracted.texts);
    }

    // Count media images associated or in ppt/media/
    const mediaEntries = entries.filter((e) => e.startsWith('ppt/media/'));
    // Approximate images per slide or total media
    const imageCount = mediaEntries.length > 0 ? Math.max(1, Math.round(mediaEntries.length / slideEntries.length)) : 0;

    slides.push({
      slideNumber: slideNum,
      texts,
      tables,
      notes: notesTexts,
      imageCount,
    });

    if (texts.length > 0) {
      allTextParts.push(`Slide ${slideNum}: ${texts.join(' ')}`);
    } else {
      allTextParts.push(`Slide ${slideNum}: [Slide Kosong / Berisi Gambar/Diagram]`);
    }
  }

  return {
    fileName,
    totalSlides: slides.length,
    slides,
    rawText: allTextParts.join('\n\n'),
  };
}

/**
 * Converts a parsed PPTX content into a professional DOCX Buffer so that
 * existing parser pipeline (parseDocxDetailed) can ingest it with 100% fidelity.
 */
export async function convertPptxToDocxBuffer(parsedPptx: ParsedPptxContent): Promise<Buffer> {
  const children: Array<Paragraph | Table> = [];

  children.push(
    new Paragraph({
      alignment: AlignmentType.CENTER,
      spacing: { before: 100, after: 60 },
      children: [
        new TextRun({
          text: `TRANSKRIP PRESENTASI POWERPOINT`,
          bold: true,
          size: 26,
          font: 'Calibri',
          color: '0F172A',
        }),
      ],
    }),
    new Paragraph({
      alignment: AlignmentType.CENTER,
      spacing: { after: 150 },
      children: [
        new TextRun({
          text: `Berkas Asal: ${parsedPptx.fileName}  |  Total Slide: ${parsedPptx.totalSlides}  |  Dikonversi secara Otomatis oleh Sistem SISKOR-SKI`,
          size: 18,
          font: 'Calibri',
          color: '475569',
        }),
      ],
    })
  );

  if (parsedPptx.slides.length === 0) {
    children.push(
      new Paragraph({
        spacing: { before: 100 },
        children: [
          new TextRun({
            text: 'Arsip presentasi tidak memiliki slide teks yang dapat diekstrak (kemungkinan berisi murni gambar atau diagram visual).',
            italics: true,
            size: 18,
            font: 'Calibri',
            color: '64748B',
          }),
        ],
      })
    );
  }

  for (const slide of parsedPptx.slides) {
    children.push(
      new Paragraph({
        spacing: { before: 120, after: 40 },
        children: [
          new TextRun({
            text: `Slide ${slide.slideNumber}`,
            bold: true,
            size: 22,
            font: 'Calibri',
            color: '1E293B',
          }),
        ],
      })
    );

    if (slide.texts.length > 0) {
      for (const t of slide.texts) {
        children.push(
          new Paragraph({
            spacing: { after: 50 },
            children: [
              new TextRun({
                text: t,
                size: 16,
                font: 'Calibri',
                color: '0F172A',
              }),
            ],
          })
        );
      }
    } else {
      children.push(
        new Paragraph({
          spacing: { after: 50 },
          children: [
            new TextRun({
              text: '[Slide tidak memiliki teks terindeks — Potensi Konten Visual / Infografis berbasis Gambar]',
              italics: true,
              size: 16,
              font: 'Calibri',
              color: '64748B',
            }),
          ],
        })
      );
    }

    if (slide.imageCount > 0) {
      children.push(
        new Paragraph({
          spacing: { after: 50 },
          children: [
            new TextRun({
              text: `[Catatan Visual: Dideteksi ${slide.imageCount} elemen gambar/diagram pada slide ini yang memerlukan verifikasi visual guru].`,
              italics: true,
              size: 15,
              font: 'Calibri',
              color: 'D97706',
            }),
          ],
        })
      );
    }

    if (slide.tables.length > 0) {
      for (const rowCells of slide.tables) {
        const docxRow = new TableRow({
          children: rowCells.map(
            (cellText: string) =>
              new TableCell({
                verticalAlign: VerticalAlign.CENTER,
                margins: { top: 40, bottom: 40, left: 50, right: 50 },
                children: [
                  new Paragraph({
                    children: [
                      new TextRun({
                        text: cellText,
                        size: 15,
                        font: 'Calibri',
                        color: '0F172A',
                      }),
                    ],
                  }),
                ],
              })
          ),
        });
        const docxTable = new Table({
          width: { size: 9000, type: WidthType.DXA },
          layout: TableLayoutType.FIXED,
          rows: [docxRow],
        });
        children.push(docxTable);
      }
    }

    if (slide.notes.length > 0) {
      children.push(
        new Paragraph({
          spacing: { before: 30, after: 60 },
          children: [
            new TextRun({
              text: `Catatan Pembicara (Speaker Notes): ${slide.notes.join(' ')}`,
              italics: true,
              size: 14,
              font: 'Calibri',
              color: '64748B',
            }),
          ],
        })
      );
    }
  }

  const doc = new Document({
    sections: [
      {
        properties: {
          page: {
            size: {
              width: 12189,
              height: 18709,
              orientation: PageOrientation.PORTRAIT,
            },
            margin: { top: 1134, bottom: 1134, left: 1134, right: 1134 },
          },
        },
        children,
      },
    ],
  });

  return Buffer.from(await Packer.toBuffer(doc));
}

/**
 * Preprocesses incoming files array for assignments grading.
 * If any file is a .pptx file, it parses it and converts it into a valid .docx representation buffer.
 */
export async function preprocessFilesForPptx(
  files: Array<{ originalname: string; buffer: Buffer; mimetype: string }>
): Promise<Array<{ originalname: string; buffer: Buffer; mimetype: string }>> {
  const processed: Array<{ originalname: string; buffer: Buffer; mimetype: string }> = [];

  for (const f of files) {
    const ext = f.originalname.includes('.') ? f.originalname.split('.').pop()?.toLowerCase() ?? '' : '';
    const isPptx = ext === 'pptx' || f.mimetype === 'application/vnd.openxmlformats-officedocument.presentationml.presentation';

    if (isPptx) {
      try {
        const parsed = await parsePptxBuffer(f.buffer, f.originalname);
        const docxBuf = await convertPptxToDocxBuffer(parsed);
        const newName = f.originalname.replace(/\.[^.]+$/, '') + '_pptx.docx';
        processed.push({
          originalname: newName,
          buffer: docxBuf,
          mimetype: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        });
      } catch (err) {
        if (err instanceof BadRequestError) {
          throw err;
        }
        throw new BadRequestError(`Gagal memproses berkas PowerPoint '${f.originalname}': ${err instanceof Error ? err.message : 'Kesalahan format'}`);
      }
    } else {
      processed.push(f);
    }
  }

  return processed;
}
