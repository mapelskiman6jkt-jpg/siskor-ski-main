import JSZip from 'jszip';
import * as XLSX from 'xlsx';
import { XMLParser } from 'fast-xml-parser';
import type { ClassRoster, StudentEntry, TemplateSchema, TimestampCandidate } from '../shared/types.ts';
import {
  extractAllTimestampDetailsFromText,
  extractTimestampFromText,
  type ParsedTimestampDetail,
  parseTimestampDetailed,
  parseWibTimestamp,
} from './deadlineEngine.ts';

export interface ParsedDocxBlock {
  kind: 'paragraph' | 'table_row';
  tableId?: number;
  text: string;
  cells?: string[];
  links: Array<{ url: string; label: string; cellIndex?: number }>;
  embeddedImages: Array<{
    rId: string;
    fileName: string;
    mimeType: string;
    buffer: Buffer;
    cellIndex?: number;
  }>;
  detectedTimestampWIB: string | null;
  detectedTimestampDetails?: ParsedTimestampDetail[];
}

export interface ParsedDocxContent {
  fileName: string;
  createdTimestampWIB: string | null;
  createdTimestampRaw?: string | null;
  modifiedTimestampWIB?: string | null;
  modifiedTimestampRaw?: string | null;
  blocks: ParsedDocxBlock[];
  tables: Array<{ rows: string[][]; classHint?: string }>;
  allLinks: string[];
  rawText: string;
}

export interface ExtractedAssignmentUnit {
  sourceFileName: string;
  studentNameHint: string;
  classNameHint: string;
  infographicIndexHint: 1 | 2 | 3 | null;
  timestampWIB: string | null;
  timestampSource: 'document_text' | 'file_metadata' | 'missing';
  timestampCandidates?: TimestampCandidate[];
  kind: 'url' | 'buffer' | 'no_link';
  url?: string;
  buffer?: Buffer;
  mimeType?: string;
  contextText: string;
}

function detailsToTimestampCandidates(
  details: ParsedTimestampDetail[],
  source: string,
  validClassification: 'VERIFIED_SUBMISSION_TIME' | 'DECLARED_SUBMISSION_TIME'
): TimestampCandidate[] {
  return details
    .filter((d) => Boolean(d.originalRaw))
    .map((d) => ({
      source,
      classification: d.hasTime ? validClassification : 'UNKNOWN_OR_AMBIGUOUS_TIME',
      rawValue: d.originalRaw ?? '',
      normalizedWib: d.hasTime ? d.normalizedWib : null,
      timezone: d.originalTimezone,
      hasTime: d.hasTime,
    }));
}

export interface ExtractedAsasScoreEntry {
  sourceFileName: string;
  studentNameRaw: string;
  matchedStudentName: string | null;
  className: string;
  score: number;
}

export type SniffedKind =
  | 'xlsx'
  | 'xls'
  | 'csv'
  | 'docx'
  | 'pdf'
  | 'zip'
  | 'image'
  | 'txt'
  | 'unknown';

function normalizeImageMime(mime: string): string {
  const clean = mime.split(';')[0].trim().toLowerCase();
  if (clean === 'image/jpg' || clean === 'image/pjpeg') return 'image/jpeg';
  return clean;
}

export function detectImageMimeFromBuffer(
  buffer: Buffer,
  fallbackExtOrMime = ''
): string | null {
  if (buffer.length >= 4) {
    if (buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47) {
      return 'image/png';
    }
    if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
      return 'image/jpeg';
    }
    if (
      buffer.length >= 12 &&
      buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
      buffer.subarray(8, 12).toString('ascii') === 'WEBP'
    ) {
      return 'image/webp';
    }
    if (
      buffer.length >= 6 &&
      (buffer.subarray(0, 6).toString('ascii') === 'GIF87a' ||
        buffer.subarray(0, 6).toString('ascii') === 'GIF89a')
    ) {
      return 'image/gif';
    }
  }

  const lower = fallbackExtOrMime.trim().toLowerCase();
  if (lower.startsWith('image/')) {
    return normalizeImageMime(lower);
  }
  const ext = lower.replace(/^\./, '');
  if (ext === 'png') return 'image/png';
  if (ext === 'jpg' || ext === 'jpeg' || ext === 'jfif') return 'image/jpeg';
  if (ext === 'webp') return 'image/webp';
  if (ext === 'gif') return 'image/gif';
  return null;
}

export async function sniffFileKind(
  fileName: string,
  buffer: Buffer,
  mimetype = ''
): Promise<{ kind: SniffedKind; mimeType: string }> {
  const ext = fileName.includes('.') ? fileName.split('.').pop()?.toLowerCase() ?? '' : '';

  if (buffer.length >= 4) {
    if (buffer[0] === 0x25 && buffer[1] === 0x50 && buffer[2] === 0x44 && buffer[3] === 0x46) {
      return { kind: 'pdf', mimeType: 'application/pdf' };
    }
    const magicImageMime = detectImageMimeFromBuffer(buffer);
    if (magicImageMime) {
      return { kind: 'image', mimeType: magicImageMime };
    }
    if (buffer[0] === 0xd0 && buffer[1] === 0xcf && buffer[2] === 0x11 && buffer[3] === 0xe0) {
      return { kind: 'xls', mimeType: 'application/vnd.ms-excel' };
    }
    if (buffer[0] === 0x50 && buffer[1] === 0x4b && buffer[2] === 0x03 && buffer[3] === 0x04) {
      try {
        const zip = await JSZip.loadAsync(buffer);
        if (zip.file('word/document.xml')) {
          return {
            kind: 'docx',
            mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
          };
        }
        if (zip.file('xl/workbook.xml')) {
          return {
            kind: 'xlsx',
            mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
          };
        }
        return { kind: 'zip', mimeType: 'application/zip' };
      } catch {
        // Fallback to extension
      }
    }
  }

  if (['xlsx'].includes(ext)) {
    return {
      kind: 'xlsx',
      mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    };
  }
  if (ext === 'xls') return { kind: 'xls', mimeType: 'application/vnd.ms-excel' };
  if (ext === 'csv' || mimetype.includes('csv')) return { kind: 'csv', mimeType: 'text/csv' };
  if (ext === 'docx') {
    return {
      kind: 'docx',
      mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    };
  }
  if (ext === 'pdf') return { kind: 'pdf', mimeType: 'application/pdf' };
  if (ext === 'zip') return { kind: 'zip', mimeType: 'application/zip' };
  const extOrMimeImage =
    detectImageMimeFromBuffer(Buffer.alloc(0), ext) ||
    (mimetype.toLowerCase().startsWith('image/') ? normalizeImageMime(mimetype) : null);
  if (extOrMimeImage) {
    return { kind: 'image', mimeType: extOrMimeImage };
  }
  if (ext === 'txt') return { kind: 'txt', mimeType: 'text/plain' };

  // Content sniff for extensionless CSV / TSV / text (e.g. "Kelas_X-1_a80d06ca")
  const sample = buffer.subarray(0, 4096).toString('utf8');
  if (sample.includes('\n') && (sample.includes(',') || sample.includes(';'))) {
    return { kind: 'csv', mimeType: 'text/csv' };
  }

  return { kind: 'unknown', mimeType: mimetype || 'application/octet-stream' };
}

export function canonicalClassKey(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/^kelas\s*[:\-]?\s*/i, '')
    .replace(/[^a-z0-9]/g, '');
}

const xmlParser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  preserveOrder: true,
  trimValues: false,
});

function getOrderedChildren(node: any, tagName?: string): any[] {
  if (!Array.isArray(node)) return [];
  const children: any[] = [];
  for (const item of node) {
    if (typeof item !== 'object' || item === null) continue;
    for (const key of Object.keys(item)) {
      if (key === ':@' || key === '#text') continue;
      if (!tagName || key === tagName || key.endsWith(`:${tagName}`)) {
        children.push({ key, content: item[key], attrs: item[':@'] ?? {} });
      }
    }
  }
  return children;
}

export function normalizeExtractedUrl(raw: string): string | null {
  let u = String(raw ?? '')
    .trim()
    .replace(/&amp;/g, '&')
    .replace(/^[\s<>"'(\[{]+/, '')
    .replace(/[.,;:!?<>'"\])}]+$/, '');
  if (!u) return null;

  if (!/^https?:\/\//i.test(u)) {
    if (
      /^(?:www\.)?(?:drive\.google\.com|docs\.google\.com|canva\.com|canva\.link|[a-z0-9-]+\.my\.canva\.site)\//i.test(
        u
      )
    ) {
      u = `https://${u}`;
    } else {
      return null;
    }
  }

  try {
    const parsed = new URL(u);
    const host = parsed.hostname.toLowerCase();
    // Unwrap Google redirect wrapper links (e.g. https://www.google.com/url?q=https://drive.google.com/...)
    if ((host === 'www.google.com' || host === 'google.com') && parsed.pathname === '/url') {
      const inner = parsed.searchParams.get('q') || parsed.searchParams.get('url');
      if (inner) {
        const unwrapped = normalizeExtractedUrl(inner);
        if (unwrapped) return unwrapped;
      }
    }
    return parsed.toString();
  } catch {
    return null;
  }
}

export function extractUrlsFromText(text: string): string[] {
  if (!text) return [];
  // Separate URLs accidentally glued by commas or semicolons
  const prepared = text.replace(
    /[,;](?=(?:https?:\/\/|(?:www\.)?(?:drive\.google\.com|docs\.google\.com|canva\.com|canva\.link|[a-z0-9-]+\.my\.canva\.site)\/))/gi,
    ' '
  );
  const urlPattern =
    /(?:https?:\/\/[^\s<>"')\]\}]+|(?:^|(?<=[\s(\[{"']))(?:www\.)?(?:drive\.google\.com|docs\.google\.com|canva\.com|canva\.link|[a-z0-9-]+\.my\.canva\.site)\/[^\s<>"')\]\}]+)/gi;
  const matches = prepared.match(urlPattern) ?? [];
  const results: string[] = [];
  const seen = new Set<string>();
  for (const m of matches) {
    const normalized = normalizeExtractedUrl(m);
    if (normalized && !seen.has(normalized)) {
      seen.add(normalized);
      results.push(normalized);
    }
  }
  return results;
}

interface CollectedBlockAcc {
  texts: string[];
  instrTexts: string[];
  links: Array<{ url: string; label: string }>;
  images: Array<{ rId: string; fileName: string; mimeType: string; buffer: Buffer }>;
}

function collectTextAndMediaFromOrdered(
  node: any[],
  relsMap: Map<string, string>,
  mediaMap: Map<string, { fileName: string; mimeType: string; buffer: Buffer }>,
  out: CollectedBlockAcc
) {
  if (!Array.isArray(node)) return;
  for (const item of node) {
    if (typeof item !== 'object' || item === null) continue;
    for (const key of Object.keys(item)) {
      if (key === ':@') continue;
      if (key === '#text') {
        out.texts.push(String(item[key]));
        continue;
      }

      if (key === 'w:t') {
        const inner = item[key];
        if (Array.isArray(inner)) {
          for (const sub of inner) {
            if (sub['#text'] !== undefined) out.texts.push(String(sub['#text']));
          }
        }
        continue;
      }

      if (key === 'w:instrText') {
        const inner = item[key];
        if (Array.isArray(inner)) {
          for (const sub of inner) {
            if (sub['#text'] !== undefined) out.instrTexts.push(String(sub['#text']));
          }
        }
        continue;
      }

      if (key === 'w:br' || key === 'w:tab') {
        out.texts.push(' ');
        continue;
      }

      if (key === 'w:hyperlink') {
        const rId = item[':@']?.['@_r:id'];
        const rawUrl = rId ? relsMap.get(rId) : undefined;
        const normalizedUrl = rawUrl ? normalizeExtractedUrl(rawUrl) : null;
        const subOut: CollectedBlockAcc = {
          texts: [],
          instrTexts: [],
          links: [],
          images: [],
        };
        collectTextAndMediaFromOrdered(item[key], relsMap, mediaMap, subOut);
        const label = subOut.texts.join('').trim();
        if (label) out.texts.push(label);
        if (subOut.instrTexts.length > 0) {
          out.instrTexts.push(...subOut.instrTexts);
        }
        if (normalizedUrl) {
          out.links.push({ url: normalizedUrl, label: label || normalizedUrl });
        }
        out.links.push(...subOut.links);
        out.images.push(...subOut.images);
        continue;
      }

      if (key === 'w:fldSimple') {
        const instr = item[':@']?.['@_w:instr'] || '';
        const m = instr.match(/HYPERLINK\s+["']?([^"'\s]+)/i);
        const normalizedUrl = m ? normalizeExtractedUrl(m[1]) : null;
        if (normalizedUrl) {
          out.links.push({ url: normalizedUrl, label: normalizedUrl });
        }
      }

      if (key === 'a:blip') {
        const rId = item[':@']?.['@_r:embed'] || item[':@']?.['@_r:link'];
        if (rId && mediaMap.has(rId)) {
          const media = mediaMap.get(rId)!;
          out.images.push({ rId, ...media });
        }
        continue;
      }

      if (Array.isArray(item[key])) {
        collectTextAndMediaFromOrdered(item[key], relsMap, mediaMap, out);
      }
    }
  }
}

function finalizeCollectedBlock(out: CollectedBlockAcc): {
  text: string;
  links: Array<{ url: string; label: string }>;
  images: Array<{ rId: string; fileName: string; mimeType: string; buffer: Buffer }>;
} {
  const text = out.texts.join('').replace(/\s+/g, ' ').trim();
  const dedupedLinks: Array<{ url: string; label: string }> = [];
  const seenUrls = new Set<string>();

  const pushLink = (url: string, label: string) => {
    const normalized = normalizeExtractedUrl(url);
    if (!normalized || seenUrls.has(normalized)) return;
    seenUrls.add(normalized);
    dedupedLinks.push({ url: normalized, label: label || normalized });
  };

  for (const l of out.links) {
    pushLink(l.url, l.label);
  }
  if (out.instrTexts.length > 0) {
    const instrJoined = out.instrTexts.join('');
    for (const u of extractUrlsFromText(instrJoined)) {
      pushLink(u, text || u);
    }
  }
  for (const u of extractUrlsFromText(text)) {
    pushLink(u, u);
  }

  return {
    text,
    links: dedupedLinks,
    images: out.images,
  };
}

function collectParagraphNodesInCell(nodes: any[]): any[] {
  const paragraphs: any[] = [];
  for (const child of getOrderedChildren(nodes)) {
    if (child.key === 'w:p') {
      paragraphs.push(child);
    } else if (child.key === 'w:tbl') {
      continue;
    } else if (Array.isArray(child.content)) {
      paragraphs.push(...collectParagraphNodesInCell(child.content));
    }
  }
  return paragraphs;
}

export async function parseDocxDetailed(buffer: Buffer, fileName: string): Promise<ParsedDocxContent> {
  const zip = await JSZip.loadAsync(buffer);
  const relsMap = new Map<string, string>();
  const mediaRelMap = new Map<string, { fileName: string; mimeType: string; buffer: Buffer }>();

  const relsFile = zip.file('word/_rels/document.xml.rels');
  if (relsFile) {
    const relsXml = await relsFile.async('text');
    const relsParser = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: '@_' });
    const parsedRels = relsParser.parse(relsXml);
    const relationships = parsedRels?.Relationships?.Relationship;
    const relList = Array.isArray(relationships)
      ? relationships
      : relationships
      ? [relationships]
      : [];
    for (const rel of relList) {
      const id = rel['@_Id'];
      const target = rel['@_Target'];
      const type = rel['@_Type'] ?? '';
      if (!id || !target) continue;
      if (type.includes('/hyperlink') || /^https?:\/\//i.test(target)) {
        const normalizedTarget = normalizeExtractedUrl(target);
        relsMap.set(id, normalizedTarget ?? target);
      } else if (type.includes('/image')) {
        const cleanPath = target.startsWith('/')
          ? target.slice(1)
          : `word/${target.replace(/^\.\//, '')}`;
        const mediaEntry = zip.file(cleanPath) ?? zip.file(`word/${target}`);
        if (mediaEntry) {
          const buf = await mediaEntry.async('nodebuffer');
          const ext = cleanPath.split('.').pop()?.toLowerCase() ?? 'png';
          const mime = detectImageMimeFromBuffer(buf, ext) ?? 'image/png';
          mediaRelMap.set(id, {
            fileName: cleanPath.split('/').pop() || 'image.png',
            mimeType: mime,
            buffer: buf,
          });
        }
      }
    }
  }

  let createdTimestampWIB: string | null = null;
  let createdTimestampRaw: string | null = null;
  let modifiedTimestampWIB: string | null = null;
  let modifiedTimestampRaw: string | null = null;
  const coreFile = zip.file('docProps/core.xml');
  if (coreFile) {
    const coreXml = await coreFile.async('text');
    const createdMatch = coreXml.match(/<dcterms:created[^>]*>([^<]+)<\/dcterms:created>/i);
    if (createdMatch) {
      createdTimestampRaw = createdMatch[1].trim();
      createdTimestampWIB = parseWibTimestamp(createdTimestampRaw);
    }
    const modifiedMatch = coreXml.match(/<dcterms:modified[^>]*>([^<]+)<\/dcterms:modified>/i);
    if (modifiedMatch) {
      modifiedTimestampRaw = modifiedMatch[1].trim();
      modifiedTimestampWIB = parseWibTimestamp(modifiedTimestampRaw);
    }
  }

  const docFile = zip.file('word/document.xml');
  if (!docFile) {
    throw new Error(`File ${fileName} tidak memiliki struktur word/document.xml yang valid.`);
  }

  const docXml = await docFile.async('text');
  const ordered = xmlParser.parse(docXml);
  const docNode = getOrderedChildren(ordered, 'document')[0];
  const bodyNode = docNode ? getOrderedChildren(docNode.content, 'body')[0] : undefined;

  const blocks: ParsedDocxBlock[] = [];
  const tables: Array<{ rows: string[][]; classHint?: string }> = [];
  const allLinks = new Set<string>();
  const rawLines: string[] = [];
  let runningClassHeading: string | undefined;
  let tableCounter = 0;

  const flattenBodyElements = (nodes: any[]): any[] => {
    const out: any[] = [];
    for (const child of getOrderedChildren(nodes)) {
      if (child.key === 'w:p' || child.key === 'w:tbl') {
        out.push(child);
      } else if (child.key === 'w:sdt') {
        for (const sub of getOrderedChildren(child.content, 'sdtContent')) {
          out.push(...flattenBodyElements(sub.content));
        }
      } else if (Array.isArray(child.content)) {
        out.push(...flattenBodyElements(child.content));
      }
    }
    return out;
  };

  if (bodyNode) {
    for (const child of flattenBodyElements(bodyNode.content)) {
      if (child.key === 'w:p') {
        const rawOut: CollectedBlockAcc = {
          texts: [],
          instrTexts: [],
          links: [],
          images: [],
        };
        collectTextAndMediaFromOrdered(child.content, relsMap, mediaRelMap, rawOut);
        const { text, links, images } = finalizeCollectedBlock(rawOut);
        for (const l of links) allLinks.add(l.url);
        if (text && !/wali\s*kelas/i.test(text)) {
          const clsMatch = text.match(/kelas\s*[:\-]?\s*([A-Za-z0-9\-./\s]{1,22})/i);
          if (clsMatch) {
            runningClassHeading = normalizeClassLabel(clsMatch[1]);
          }
        }
        if (text || links.length > 0 || images.length > 0) {
          const textDetails = extractAllTimestampDetailsFromText(text);
          blocks.push({
            kind: 'paragraph',
            text,
            links,
            embeddedImages: images,
            detectedTimestampWIB: textDetails.find((d) => d.hasTime)?.normalizedWib ?? null,
            detectedTimestampDetails: textDetails,
          });
          if (text) rawLines.push(text);
        }
      } else if (child.key === 'w:tbl') {
        tableCounter++;
        const currentTableId = tableCounter;
        const tblRows: string[][] = [];
        for (const tr of getOrderedChildren(child.content, 'tr')) {
          const rowCells: string[] = [];
          const rowLinks: Array<{ url: string; label: string; cellIndex?: number }> = [];
          const seenRowLinkKeys = new Set<string>();
          const rowImages: Array<{
            rId: string;
            fileName: string;
            mimeType: string;
            buffer: Buffer;
            cellIndex?: number;
          }> = [];

          const tcs = getOrderedChildren(tr.content, 'tc');
          tcs.forEach((tc, cellIdx) => {
            const cellTexts: string[] = [];
            for (const p of collectParagraphNodesInCell(tc.content)) {
              const rawOut: CollectedBlockAcc = {
                texts: [],
                instrTexts: [],
                links: [],
                images: [],
              };
              collectTextAndMediaFromOrdered(p.content, relsMap, mediaRelMap, rawOut);
              const { text: pText, links: pLinks, images: pImages } = finalizeCollectedBlock(rawOut);
              if (pText) cellTexts.push(pText);
              for (const l of pLinks) {
                const cellUrlKey = `${cellIdx}::${l.url}`;
                if (!seenRowLinkKeys.has(cellUrlKey)) {
                  seenRowLinkKeys.add(cellUrlKey);
                  rowLinks.push({ ...l, cellIndex: cellIdx });
                }
                allLinks.add(l.url);
              }
              for (const img of pImages) {
                rowImages.push({ ...img, cellIndex: cellIdx });
              }
            }
            rowCells.push(cellTexts.join(' | ').trim());
          });

          tblRows.push(rowCells);
          const rowText = rowCells.filter(Boolean).join(' | ');
          if (rowText || rowLinks.length > 0 || rowImages.length > 0) {
            const nonUrlRowText = rowCells
              .map((c) => c.replace(/https?:\/\/\S+/gi, ''))
              .filter(Boolean)
              .join(' | ');
            const rowDetails = extractAllTimestampDetailsFromText(nonUrlRowText);
            blocks.push({
              kind: 'table_row',
              tableId: currentTableId,
              text: rowText,
              cells: rowCells,
              links: rowLinks,
              embeddedImages: rowImages,
              detectedTimestampWIB: rowDetails.find((d) => d.hasTime)?.normalizedWib ?? null,
              detectedTimestampDetails: rowDetails,
            });
            if (rowText) rawLines.push(rowText);
          }
        }
        if (tblRows.length > 0) {
          tables.push({ rows: tblRows, classHint: runningClassHeading });
          runningClassHeading = undefined;
        }
      }
    }
  }

  return {
    fileName,
    createdTimestampWIB,
    createdTimestampRaw,
    modifiedTimestampWIB,
    modifiedTimestampRaw,
    blocks,
    tables,
    allLinks: Array.from(allLinks),
    rawText: rawLines.join('\n'),
  };
}

function normalizeClassLabel(raw: string): string {
  return raw
    .replace(/^(?:kelas\s*)?[:\-]+\s*/i, '')
    .replace(/^kelas\s+/i, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function parseNumericScore(raw: unknown): number | null {
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    return raw >= 0 && raw <= 100 ? Math.round(raw * 100) / 100 : null;
  }
  const str = String(raw ?? '').trim();
  if (!str) return null;
  // Support "86 / 100" or "86,5" or "86.5"
  const fracMatch = str.match(/^(\d+(?:[.,]\d+)?)\s*\/\s*100$/);
  const candidate = fracMatch ? fracMatch[1] : str;
  const normalized = candidate.replace(',', '.');
  if (!/^\d+(?:\.\d+)?$/.test(normalized)) return null;
  const val = Number(normalized);
  if (!Number.isFinite(val) || val < 0 || val > 100) return null;
  return Math.round(val * 100) / 100;
}

function looksLikeStudentHeaderRow(cells: string[]): boolean {
  const joined = cells.map((c) => c.toLowerCase()).join(' ');
  return (
    (joined.includes('nama') || joined.includes('peserta didik') || joined.includes('siswa')) &&
    !joined.includes('wali kelas') &&
    !joined.includes('guru')
  );
}

function looksLikeAssessmentHeaderRow(cells: string[]): boolean {
  const joined = cells.map((c) => c.toLowerCase()).join(' ');
  return (
    joined.includes('infografis') ||
    joined.includes('orisinalitas') ||
    joined.includes('kesesuaian') ||
    joined.includes('raport') ||
    joined.includes('rapor') ||
    joined.includes('rata2') ||
    joined.includes('asas') ||
    joined.includes('ats') ||
    joined.includes('lks') ||
    joined.includes('nilai')
  );
}

export async function parseRosterAndTemplateFiles(
  files: Array<{ originalname: string; buffer: Buffer; mimetype: string }>
): Promise<{
  rosters: ClassRoster[];
  templateMeta: TemplateSchema | null;
  reports: Array<{
    fileName: string;
    status: 'success' | 'partial' | 'error';
    summary: string;
    classesDetected: string[];
    studentsDetected: number;
    details: string[];
  }>;
}> {
  const classStudentsMap = new Map<string, { displayName: string; homeroomTeacher?: string; students: StudentEntry[] }>();
  let mergedTemplate: TemplateSchema | null = null;
  const reports: Array<{
    fileName: string;
    status: 'success' | 'partial' | 'error';
    summary: string;
    classesDetected: string[];
    studentsDetected: number;
    details: string[];
  }> = [];

  const addStudent = (
    className: string,
    student: Omit<StudentEntry, 'no'> & { no?: number },
    homeroomTeacher?: string
  ) => {
    const cleanClass = normalizeClassLabel(className) || 'Kelas Umum';
    const key = canonicalClassKey(cleanClass) || 'kelasumum';
    const cleanName = student.name.replace(/\s+/g, ' ').trim();
    if (!cleanName || cleanName.length < 2) return;
    if (
      /^(nama|no|nomor|nis|nisn|jumlah|rata-rata|rata2|rata-rata kelas|total|keterangan|kelas|wali kelas)$/i.test(
        cleanName
      )
    ) {
      return;
    }

    let bucket = classStudentsMap.get(key);
    if (!bucket) {
      bucket = { displayName: cleanClass, homeroomTeacher, students: [] };
      classStudentsMap.set(key, bucket);
    } else if (homeroomTeacher && !bucket.homeroomTeacher) {
      bucket.homeroomTeacher = homeroomTeacher;
    }

    if (!bucket.students.some((s) => s.name.toLowerCase() === cleanName.toLowerCase())) {
      bucket.students.push({
        no: student.no && Number.isFinite(student.no) ? student.no : bucket.students.length + 1,
        name: cleanName,
        nis: student.nis?.trim() || undefined,
        initialAsasScore: student.initialAsasScore ?? null,
      });
    }
  };

  // Expand any .zip archive containing multiple class spreadsheets / Word templates
  const expandedRosterFiles: Array<{ originalname: string; buffer: Buffer; mimetype: string }> = [];
  for (const file of files) {
    const sniffedTop = await sniffFileKind(file.originalname, file.buffer, file.mimetype);
    if (sniffedTop.kind === 'zip') {
      try {
        const zip = await JSZip.loadAsync(file.buffer);
        let unpackedCount = 0;
        for (const [entryPath, entry] of Object.entries(zip.files)) {
          if (entry.dir) continue;
          if (entryPath.includes('__MACOSX') || entryPath.split('/').pop()?.startsWith('._')) continue;
          const ext = entryPath.split('.').pop()?.toLowerCase() ?? '';
          if (!['xlsx', 'xls', 'csv', 'docx'].includes(ext)) continue;
          const buf = await entry.async('nodebuffer');
          expandedRosterFiles.push({
            originalname: `${file.originalname} → ${entryPath}`,
            buffer: buf,
            mimetype: '',
          });
          unpackedCount++;
        }
        if (unpackedCount === 0) {
          reports.push({
            fileName: file.originalname,
            status: 'error',
            summary: 'Arsip ZIP tidak berisi file Excel, CSV, atau Word',
            classesDetected: [],
            studentsDetected: 0,
            details: ['Masukkan file .xlsx, .xls, .csv, atau .docx di dalam arsip ZIP.'],
          });
        }
      } catch (err) {
        reports.push({
          fileName: file.originalname,
          status: 'error',
          summary: 'Gagal membuka arsip ZIP data siswa',
          classesDetected: [],
          studentsDetected: 0,
          details: [err instanceof Error ? err.message : 'ZIP rusak'],
        });
      }
    } else {
      expandedRosterFiles.push(file);
    }
  }

  for (const file of expandedRosterFiles) {
    const sniffed = await sniffFileKind(file.originalname, file.buffer, file.mimetype);
    const fileClasses = new Set<string>();
    let fileStudentsCount = 0;
    const details: string[] = [];

    try {
      if (sniffed.kind === 'xlsx' || sniffed.kind === 'xls' || sniffed.kind === 'csv') {
        const workbook =
          sniffed.kind === 'csv'
            ? XLSX.read(file.buffer.toString('utf8'), { type: 'string' })
            : XLSX.read(file.buffer, { type: 'buffer' });

        for (const sheetName of workbook.SheetNames) {
          const sheet = workbook.Sheets[sheetName];
          const rows = XLSX.utils.sheet_to_json<any[]>(sheet, { header: 1, defval: '' });
          if (!rows.length) continue;

          let headerIdx = -1;
          let nameCol = -1;
          let noCol = -1;
          let nisCol = -1;
          let classCol = -1;
          let asasCol = -1;

          for (let r = 0; r < Math.min(rows.length, 20); r++) {
            const row = rows[r].map((v) => String(v ?? '').trim());
            const lower = row.map((v) => v.toLowerCase().replace(/\s+/g, ' '));
            const foundName = lower.findIndex(
              (c) =>
                c === 'nama' ||
                c.includes('nama siswa') ||
                c.includes('nama murid') ||
                c.includes('nama peserta') ||
                c.includes('nama lengkap') ||
                c === 'siswa'
            );
            if (foundName !== -1) {
              headerIdx = r;
              nameCol = foundName;
              noCol = lower.findIndex((c) => c === 'no' || c === 'no.' || c === 'nomor');
              nisCol = lower.findIndex((c) => c.includes('nis'));
              classCol = lower.findIndex((c) => c === 'kelas' || c.includes('rombel'));
              asasCol = lower.findIndex((c) => c.includes('asas') || c === 'uas' || c === 'pas');
              break;
            }
          }

          // Extract metadata lines above header (e.g. MAN 6 Jakarta, Tahun Ajaran, Kelas, Wali Kelas)
          const titleLines: string[] = [];
          let sheetClassContext =
            /^sheet\d*$/i.test(sheetName) || /^lembar/i.test(sheetName) ? '' : sheetName;
          let homeroomTeacher: string | undefined;

          const topLimit = headerIdx === -1 ? Math.min(rows.length, 8) : headerIdx;
          for (let r = 0; r < topLimit; r++) {
            const cells = rows[r].map((v) => String(v ?? '').trim());
            const nonEmpty = cells.filter(Boolean);
            if (!nonEmpty.length) continue;

            // Check key-value pairs like ["Kelas", ": X - 1", "Wali Kelas", ": Ahmad ..."]
            let rowHasMeta = false;
            for (let c = 0; c < cells.length; c++) {
              const cell = cells[c];
              if (/^kelas\b/i.test(cell)) {
                rowHasMeta = true;
                const inline = cell.match(/^kelas\s*[:\-]\s*(.+)$/i);
                const val = inline ? inline[1] : cells[c + 1] ?? '';
                if (val.trim()) sheetClassContext = normalizeClassLabel(val);
              }
              if (/^wali\s*kelas\b/i.test(cell)) {
                rowHasMeta = true;
                const inline = cell.match(/^wali\s*kelas\s*[:\-]\s*(.+)$/i);
                const val = inline ? inline[1] : cells[c + 1] ?? '';
                const cleanVal = val.replace(/^[:\-]\s*/, '').trim();
                if (cleanVal) homeroomTeacher = cleanVal;
              }
            }

            if (!rowHasMeta && nonEmpty.length <= 2) {
              titleLines.push(nonEmpty.join(' '));
            }
          }

          // Fallback class name from filename if still empty (e.g. "Kelas_X-1_a80d06ca")
          if (!sheetClassContext) {
            const fnMatch = file.originalname.match(/kelas[_\-\s]*([A-Za-z0-9]+(?:[_\-\s][0-9]+)?)/i);
            if (fnMatch) {
              sheetClassContext = normalizeClassLabel(fnMatch[1].replace(/_/g, ' '));
            }
          }

          if (headerIdx !== -1) {
            const headerCells = rows[headerIdx].map((v) => String(v ?? '').trim());
            if (looksLikeAssessmentHeaderRow(headerCells)) {
              const otherTaskColumns = headerCells.filter((c) => {
                const lc = c.toLowerCase();
                if (!lc) return false;
                if (
                  lc === 'no' ||
                  lc === 'no.' ||
                  lc === 'nomor' ||
                  lc === 'nama' ||
                  lc.includes('nama ') ||
                  lc.includes('nis') ||
                  lc.includes('infografis') ||
                  lc.includes('asas') ||
                  lc.includes('rata') ||
                  lc.includes('raport') ||
                  lc.includes('rapor')
                ) {
                  return false;
                }
                return true;
              });

              const prevTemplate = mergedTemplate as TemplateSchema | null;
              mergedTemplate = {
                sourceFileName: file.originalname,
                titleLines: titleLines.length > 0 ? titleLines : prevTemplate?.titleLines ?? [],
                homeroomTeacher: homeroomTeacher ?? prevTemplate?.homeroomTeacher,
                tableHeaders: headerCells.filter(Boolean),
                otherTaskColumns:
                  otherTaskColumns.length > 0
                    ? otherTaskColumns
                    : prevTemplate?.otherTaskColumns ?? ['Nilai LKS + Buku Paket / Resume', 'Nilai ATS'],
                extraCriteriaNotes: prevTemplate?.extraCriteriaNotes ?? [],
                hasInfographicColumns: headerCells.some((c) => /infografis/i.test(c)),
              };
            }
          }

          if (headerIdx === -1) {
            nameCol = rows[0].length > 1 ? 1 : 0;
            headerIdx = 0;
          }

          let currentClass = sheetClassContext || 'Kelas Umum';
          for (let r = headerIdx + 1; r < rows.length; r++) {
            const row = rows[r].map((v) => String(v ?? '').trim());
            const joined = row.filter(Boolean).join(' ');
            if (!joined) continue;

            if (/^rata[\s\-]?rata\b/i.test(joined) || /^jumlah\b/i.test(joined)) continue;

            const inlineClassMatch = joined.match(/^kelas\s*[:\-]?\s*([A-Za-z0-9\-./\s]{1,25})$/i);
            if (inlineClassMatch && row.filter(Boolean).length <= 2) {
              currentClass = normalizeClassLabel(inlineClassMatch[1]);
              continue;
            }

            const rawName = row[nameCol] ?? '';
            if (!rawName || /^\d+$/.test(rawName)) continue;
            if (/^(jumlah|rata-rata|rata2|total|kepala sekolah|guru|wali kelas)/i.test(rawName)) continue;

            const rowClass =
              classCol !== -1 && row[classCol] ? normalizeClassLabel(row[classCol]) : currentClass;
            const rowNo = noCol !== -1 ? Number(row[noCol]) : undefined;
            const rowNis = nisCol !== -1 ? row[nisCol] : undefined;
            const initialAsas = asasCol !== -1 ? parseNumericScore(row[asasCol]) : null;

            addStudent(
              rowClass,
              { no: rowNo, name: rawName, nis: rowNis, initialAsasScore: initialAsas },
              homeroomTeacher
            );
            fileClasses.add(rowClass);
            fileStudentsCount++;
          }
        }

        if (fileStudentsCount > 0) {
          details.push(
            `Berhasil membaca ${fileStudentsCount} nama siswa dari ${fileClasses.size} kelas (${Array.from(
              fileClasses
            ).join(', ')}).`
          );
          if (mergedTemplate?.otherTaskColumns.length) {
            details.push(
              `Format kolom tabel terdeteksi (kolom tugas lain dibiarkan kosong: ${mergedTemplate.otherTaskColumns.join(', ')}).`
            );
          }
          reports.push({
            fileName: file.originalname,
            status: 'success',
            summary: `${fileStudentsCount} siswa (${fileClasses.size} kelas)`,
            classesDetected: Array.from(fileClasses),
            studentsDetected: fileStudentsCount,
            details,
          });
        } else {
          reports.push({
            fileName: file.originalname,
            status: 'error',
            summary: 'Tidak ditemukan daftar nama siswa pada file tabel',
            classesDetected: [],
            studentsDetected: 0,
            details: ['Pastikan terdapat kolom "Nama" atau "Nama Siswa".'],
          });
        }
      } else if (sniffed.kind === 'docx') {
        const parsed = await parseDocxDetailed(file.buffer, file.originalname);
        const titleLines: string[] = [];
        const extraCriteriaNotes: string[] = [];
        const fnClassMatch = file.originalname.match(/kelas[_\-\s]*([A-Za-z0-9]+(?:[_\-\s][0-9]+)?)/i);
        let fallbackDocClass = fnClassMatch
          ? normalizeClassLabel(fnClassMatch[1].replace(/_/g, ' '))
          : 'Kelas Umum';
        let homeroomTeacher: string | undefined;

        for (const block of parsed.blocks) {
          if (block.kind === 'paragraph') {
            const clsMatch = block.text.match(/kelas\s*[:\-]?\s*([A-Za-z0-9\-./\s]{1,20})/i);
            if (clsMatch && !/wali\s*kelas/i.test(block.text) && fallbackDocClass === 'Kelas Umum') {
              fallbackDocClass = normalizeClassLabel(clsMatch[1]);
            }
            const wkMatch = block.text.match(/wali\s*kelas\s*[:\-]?\s*(.+)$/i);
            if (wkMatch) {
              homeroomTeacher = wkMatch[1].trim();
            }
            if (
              /kriteria|rubrik|orisinalitas|kesesuaian|ketentuan|catatan penilaian|bobot/i.test(
                block.text
              )
            ) {
              extraCriteriaNotes.push(block.text);
            } else if (
              titleLines.length < 6 &&
              block.text.length > 3 &&
              block.text.length < 140 &&
              !/^kelas\s*[:\-]/i.test(block.text)
            ) {
              titleLines.push(block.text);
            }
          }
        }

        let detectedTableHeaders: string[] = [];
        let otherTaskColumns: string[] = [];
        let hasInfographicColumns = false;

        for (const tbl of parsed.tables) {
          if (tbl.rows.length === 0) continue;
          const tableClassContext = tbl.classHint || fallbackDocClass;

          const headerRowIdx = tbl.rows.findIndex((r) => looksLikeStudentHeaderRow(r));
          if (headerRowIdx !== -1) {
            const headerCells = tbl.rows[headerRowIdx];
            const subHeaderCells =
              tbl.rows[headerRowIdx + 1] &&
              tbl.rows[headerRowIdx + 1].some((c) => /orisinalitas|kesesuaian|tema|infografis/i.test(c))
                ? tbl.rows[headerRowIdx + 1]
                : null;

            if (looksLikeAssessmentHeaderRow(headerCells) || subHeaderCells) {
              detectedTableHeaders = headerCells.filter(Boolean);
              hasInfographicColumns =
                headerCells.some((c) => /infografis|orisinalitas|kesesuaian/i.test(c)) ||
                Boolean(subHeaderCells);

              otherTaskColumns = headerCells.filter((c) => {
                const lc = c.toLowerCase().trim();
                if (!lc) return false;
                if (
                  lc === 'no' ||
                  lc === 'no.' ||
                  lc === 'nomor' ||
                  lc.includes('nis') ||
                  lc.includes('nama') ||
                  lc.includes('infografis') ||
                  lc.includes('orisinalitas') ||
                  lc.includes('kesesuaian') ||
                  lc.includes('asas') ||
                  lc.includes('raport') ||
                  lc.includes('rapor') ||
                  lc.includes('rata')
                ) {
                  return false;
                }
                return true;
              });
            }

            const lowerHeaders = headerCells.map((c) => c.toLowerCase());
            const nameCol = lowerHeaders.findIndex(
              (c) => c.includes('nama') || c.includes('siswa') || c.includes('peserta')
            );
            const noCol = lowerHeaders.findIndex((c) => c === 'no' || c === 'no.' || c === 'nomor');
            const nisCol = lowerHeaders.findIndex((c) => c.includes('nis'));
            const classCol = lowerHeaders.findIndex((c) => c === 'kelas' || c.includes('rombel'));
            const asasCol = lowerHeaders.findIndex((c) => c.includes('asas'));

            const dataStart = subHeaderCells ? headerRowIdx + 2 : headerRowIdx + 1;
            for (let r = dataStart; r < tbl.rows.length; r++) {
              const row = tbl.rows[r];
              const rawName = nameCol !== -1 ? row[nameCol]?.trim() : '';
              if (!rawName || /^\d+$/.test(rawName)) continue;
              if (/^(jumlah|rata-rata|rata2|total|keterangan|kepala|guru)/i.test(rawName)) continue;

              const rowClass =
                classCol !== -1 && row[classCol]?.trim()
                  ? normalizeClassLabel(row[classCol])
                  : tableClassContext;
              const rowNo = noCol !== -1 ? Number(row[noCol]) : undefined;
              const rowNis = nisCol !== -1 ? row[nisCol] : undefined;
              const initialAsas = asasCol !== -1 ? parseNumericScore(row[asasCol]) : null;

              addStudent(
                rowClass,
                { no: rowNo, name: rawName, nis: rowNis, initialAsasScore: initialAsas },
                homeroomTeacher
              );
              fileClasses.add(rowClass);
              fileStudentsCount++;
            }
          }
        }

        if (detectedTableHeaders.length > 0 || extraCriteriaNotes.length > 0 || titleLines.length > 0) {
          const prevTemplate = mergedTemplate as TemplateSchema | null;
          mergedTemplate = {
            sourceFileName: file.originalname,
            titleLines: titleLines.length > 0 ? titleLines : prevTemplate?.titleLines ?? [],
            homeroomTeacher: homeroomTeacher ?? prevTemplate?.homeroomTeacher,
            tableHeaders:
              detectedTableHeaders.length > 0
                ? detectedTableHeaders
                : prevTemplate?.tableHeaders ?? [],
            otherTaskColumns:
              otherTaskColumns.length > 0
                ? otherTaskColumns
                : prevTemplate?.otherTaskColumns ?? [],
            extraCriteriaNotes: [
              ...(prevTemplate?.extraCriteriaNotes ?? []),
              ...extraCriteriaNotes,
            ],
            hasInfographicColumns,
          };
          details.push(
            `Format tabel penilaian terdeteksi${
              otherTaskColumns.length
                ? ` (kolom tugas lain dibiarkan kosong: ${otherTaskColumns.join(', ')})`
                : ''
            }.`
          );
          if (extraCriteriaNotes.length > 0) {
            details.push(`Ditemukan ${extraCriteriaNotes.length} rincian kriteria tambahan.`);
          }
        }

        if (fileStudentsCount > 0) {
          details.push(`Ditemukan ${fileStudentsCount} nama siswa dari tabel Word.`);
        }

        const ok = fileStudentsCount > 0 || Boolean(mergedTemplate);
        reports.push({
          fileName: file.originalname,
          status: ok ? 'success' : 'partial',
          summary:
            [
              mergedTemplate ? 'Format tabel terbaca' : '',
              fileStudentsCount > 0 ? `${fileStudentsCount} siswa` : '',
            ]
              .filter(Boolean)
              .join(' · ') || 'Dokumen Word terbaca',
          classesDetected: Array.from(fileClasses),
          studentsDetected: fileStudentsCount,
          details,
        });
      } else {
        reports.push({
          fileName: file.originalname,
          status: 'error',
          summary: 'Format file tidak didukung untuk daftar nama/format tabel',
          classesDetected: [],
          studentsDetected: 0,
          details: ['Gunakan file .xlsx, .xls, .csv, atau .docx.'],
        });
      }
    } catch (err) {
      reports.push({
        fileName: file.originalname,
        status: 'error',
        summary: 'Gagal memproses dokumen',
        classesDetected: [],
        studentsDetected: 0,
        details: [err instanceof Error ? err.message : 'Kesalahan parsing'],
      });
    }
  }

  const rosters: ClassRoster[] = Array.from(classStudentsMap.values()).map((bucket) => ({
    className: bucket.displayName,
    homeroomTeacher: bucket.homeroomTeacher ?? mergedTemplate?.homeroomTeacher,
    students: bucket.students.map((s, idx) => ({ ...s, no: idx + 1 })),
    templateMeta: mergedTemplate ?? undefined,
  }));

  return {
    rosters,
    templateMeta: mergedTemplate,
    reports,
  };
}

export function inferInfographicNumber(text: string): 1 | 2 | 3 | null {
  const m = text.match(/(?:infografis|tugas|info|infographic)\s*[-_#:]?\s*([123])\b/i);
  if (m) return Number(m[1]) as 1 | 2 | 3;
  const m2 = text.match(/\b([123])\s*(?:infografis|infographic)/i);
  if (m2) return Number(m2[1]) as 1 | 2 | 3;
  return null;
}

export function extractClassFromText(text: string, knownClasses: string[]): string | null {
  const lower = text.toLowerCase();
  const sorted = [...knownClasses].sort((a, b) => b.length - a.length);
  for (const cls of sorted) {
    const clean = cls.toLowerCase();
    const regex = new RegExp(`(?:^|[\\s_\\-:|/(])${escapeRegex(clean)}(?:$|[\\s_\\-:|/)])`, 'i');
    if (regex.test(lower)) return cls;
  }
  const canonText = canonicalClassKey(text);
  for (const cls of sorted) {
    const canonCls = canonicalClassKey(cls);
    if (canonCls.length >= 2 && canonText.includes(canonCls)) {
      // Prevent "x1" from falsely matching "x10" or "x11"
      if (/\d$/.test(canonCls) && new RegExp(`${escapeRegex(canonCls)}\\d`).test(canonText)) {
        continue;
      }
      return cls;
    }
  }
  const m = text.match(/kelas\s*[:\-]?\s*([A-Za-z0-9\-./\s]{1,20})/i);
  if (m) return normalizeClassLabel(m[1]);
  return null;
}

function escapeRegex(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function cleanPersonName(raw: string): string {
  if (!raw) return '';
  let s = raw.trim();
  // Strip leading list numbering: "1. ", "01. ", "No. 1 ", "1 - ", "1) "
  s = s.replace(/^\s*(?:no\.?|nomor)?\s*\d+\s*[\.\-\)\:\/]\s*/i, '');
  // Strip common label prefixes
  s = s.replace(/^\s*(?:nama\s*(?:siswa|murid|peserta|lengkap)?|siswa|peserta|murid)\s*[:\-]?\s*/i, '');
  // Strip bracketed class or info: "(X-1)", "[X - 1]", "(Kelas X.1)"
  s = s.replace(/\s*[\(\[]\s*(?:kelas\s*)?[A-Za-z0-9\s\.\-]{1,20}[\)\]]/gi, ' ');
  // Strip common task keywords: "tugas infografis 1", "infografis 2", "ski", "tugas"
  s = s.replace(/\b(?:infografis|infographic|tugas|ski|bab\s*\d+|revisi)\s*[-_#:]?\s*[123]?\b/gi, ' ');
  // Strip common file extensions
  s = s.replace(/\b(?:pdf|docx?|jpe?g|png|webp|zip)\b/gi, ' ');
  return s.toLowerCase().replace(/[^a-z\s]/g, ' ').replace(/\s+/g, ' ').trim();
}

export function isStudentNameMatch(nameA: string, nameB: string): boolean {
  if (!nameA || !nameB) return false;
  const trimA = nameA.trim().toLowerCase();
  const trimB = nameB.trim().toLowerCase();
  if (trimA === trimB) return true;

  const cleanA = cleanPersonName(nameA);
  const cleanB = cleanPersonName(nameB);
  if (!cleanA || !cleanB) return false;
  if (cleanA === cleanB) return true;

  // Substring containment if length >= 4
  if (cleanA.length >= 4 && cleanB.length >= 4) {
    if (cleanA.includes(cleanB) || cleanB.includes(cleanA)) return true;
  }

  const tokensA = cleanA.split(' ').filter((t) => t.length >= 3);
  const tokensB = cleanB.split(' ').filter((t) => t.length >= 3);
  if (tokensA.length === 0 || tokensB.length === 0) return false;

  const setB = new Set(tokensB);
  let overlap = 0;
  for (const t of tokensA) {
    if (setB.has(t)) overlap++;
  }

  const minTokens = Math.min(tokensA.length, tokensB.length);
  const maxTokens = Math.max(tokensA.length, tokensB.length);

  // If 2 or more distinctive tokens overlap and ratio is high
  if (overlap >= 2 && overlap / minTokens >= 0.6) {
    return true;
  }

  // Single word names or 1-word overlap where the other token is a common prefix
  if (minTokens === 1 && overlap === 1 && maxTokens <= 2) {
    const commonPrefixes = ['muhammad', 'ahmad', 'nur', 'siti', 'abdul', 'mohamad', 'mohammad', 'muh'];
    if (!commonPrefixes.includes(tokensA[0])) {
      return true;
    }
  }

  return false;
}

interface IndexedStudent {
  classKey: string;
  className: string;
  studentName: string;
  cleanName: string;
  tokens: string[];
}

interface RosterIndex {
  allStudents: IndexedStudent[];
  byClassExact: Map<string, Map<string, IndexedStudent>>;
  globalExact: Map<string, IndexedStudent[]>;
  tokenMap: Map<string, IndexedStudent[]>;
}

const rosterIndexCache = new WeakMap<ClassRoster[], RosterIndex>();

function getRosterIndex(rosters: ClassRoster[]): RosterIndex {
  const cached = rosterIndexCache.get(rosters);
  if (cached) return cached;

  const allStudents: IndexedStudent[] = [];
  const byClassExact = new Map<string, Map<string, IndexedStudent>>();
  const globalExact = new Map<string, IndexedStudent[]>();
  const tokenMap = new Map<string, IndexedStudent[]>();

  for (const r of rosters) {
    const cKey = canonicalClassKey(r.className);
    let classExactMap = byClassExact.get(cKey);
    if (!classExactMap) {
      classExactMap = new Map();
      byClassExact.set(cKey, classExactMap);
    }

    for (const s of r.students) {
      const cleanName = cleanPersonName(s.name);
      if (!cleanName) continue;
      const tokens = cleanName.split(' ').filter((t) => t.length >= 3);
      const entry: IndexedStudent = {
        classKey: cKey,
        className: r.className,
        studentName: s.name,
        cleanName,
        tokens,
      };
      allStudents.push(entry);
      classExactMap.set(cleanName, entry);

      const gArr = globalExact.get(cleanName) ?? [];
      gArr.push(entry);
      globalExact.set(cleanName, gArr);

      for (const t of new Set(tokens)) {
        const tArr = tokenMap.get(t) ?? [];
        tArr.push(entry);
        tokenMap.set(t, tArr);
      }
    }
  }

  const index: RosterIndex = { allStudents, byClassExact, globalExact, tokenMap };
  rosterIndexCache.set(rosters, index);
  return index;
}

export function matchStudentInRoster(
  hint: string,
  rosters: ClassRoster[],
  preferredClass?: string | null
): { className: string; studentName: string } | null {
  if (rosters.length === 0) return null;
  const cleanHint = cleanPersonName(hint);
  if (!cleanHint || cleanHint.length < 3) return null;

  const idx = getRosterIndex(rosters);
  const prefKey = preferredClass ? canonicalClassKey(preferredClass) : '';

  // 1. O(1) exact match in preferred class or globally
  if (prefKey) {
    const hit = idx.byClassExact.get(prefKey)?.get(cleanHint);
    if (hit) return { className: hit.className, studentName: hit.studentName };
  }
  const exactHits = idx.globalExact.get(cleanHint);
  if (exactHits && exactHits.length > 0) {
    const hit = exactHits[0];
    return { className: hit.className, studentName: hit.studentName };
  }

  // 2. Gather candidate students via token inverted index (avoids scanning thousands of unrelated students)
  const hintTokens = Array.from(new Set(cleanHint.split(' ').filter((t) => t.length >= 3)));
  const candidateSet = new Set<IndexedStudent>();
  for (const t of hintTokens) {
    const list = idx.tokenMap.get(t);
    if (list) {
      for (const s of list) candidateSet.add(s);
    }
  }

  if (candidateSet.size === 0) {
    return null;
  }

  const candidates = Array.from(candidateSet);
  if (prefKey) {
    candidates.sort((a, b) => (a.classKey === prefKey ? -1 : b.classKey === prefKey ? 1 : 0));
  }

  // Substring containment check among matching-token candidates
  for (const s of candidates) {
    if (
      cleanHint.includes(s.cleanName) ||
      (cleanHint.length >= 5 && s.cleanName.includes(cleanHint))
    ) {
      return { className: s.className, studentName: s.studentName };
    }
  }

  const hintTokenSet = new Set(hintTokens);
  let bestMatch: { className: string; studentName: string; score: number } | null = null;
  for (const s of candidates) {
    if (s.tokens.length === 0) continue;
    let overlap = 0;
    for (const t of s.tokens) {
      if (hintTokenSet.has(t)) overlap++;
    }
    const ratio = overlap / Math.max(s.tokens.length, 1);
    const classBonus = prefKey && s.classKey === prefKey ? 0.05 : 0;
    if (overlap >= 2 || (overlap === 1 && s.tokens.length === 1) || ratio >= 0.6) {
      if (!bestMatch || ratio + classBonus > bestMatch.score) {
        bestMatch = { className: s.className, studentName: s.studentName, score: ratio + classBonus };
      }
    }
  }

  return bestMatch ? { className: bestMatch.className, studentName: bestMatch.studentName } : null;
}

export function extractAsasEntriesFromSpreadsheet(
  buffer: Buffer,
  fileName: string,
  kind: 'xlsx' | 'xls' | 'csv',
  rosters: ClassRoster[],
  targetClassName?: string
): { entries: ExtractedAsasScoreEntry[]; summary: string } {
  const wb =
    kind === 'csv'
      ? XLSX.read(buffer.toString('utf8'), { type: 'string' })
      : XLSX.read(buffer, { type: 'buffer' });

  const entries: ExtractedAsasScoreEntry[] = [];
  const knownClasses = rosters.map((r) => r.className);

  for (const sheetName of wb.SheetNames) {
    const rows = XLSX.utils.sheet_to_json<any[]>(wb.Sheets[sheetName], { header: 1, defval: '' });
    if (!rows.length) continue;

    let headerIdx = -1;
    let nameCol = -1;
    let scoreCol = -1;
    let classCol = -1;

    for (let r = 0; r < Math.min(rows.length, 20); r++) {
      const lower = rows[r].map((v) => String(v ?? '').trim().toLowerCase().replace(/\s+/g, ' '));
      const nCol = lower.findIndex(
        (c) =>
          c === 'nama' ||
          c.includes('nama siswa') ||
          c.includes('nama murid') ||
          c.includes('nama peserta') ||
          c.includes('nama lengkap') ||
          c === 'siswa'
      );
      if (nCol !== -1) {
        headerIdx = r;
        nameCol = nCol;
        classCol = lower.findIndex((c) => c === 'kelas' || c.includes('rombel'));

        // Priority 1: explicit ASAS / PAS / UAS column
        scoreCol = lower.findIndex(
          (c) => c.includes('asas') || c === 'uas' || c === 'pas' || c.includes('sumatif akhir')
        );
        // Priority 2: generic score/nilai column (not infografis/nomor)
        if (scoreCol === -1) {
          scoreCol = lower.findIndex(
            (c) =>
              (c.includes('nilai') || c.includes('skor') || c.includes('score') || c === 'hasil') &&
              !c.includes('infografis') &&
              !c.includes('rata') &&
              !c.includes('ats') &&
              !c.includes('lks')
          );
        }
        break;
      }
    }

    if (headerIdx === -1 || nameCol === -1 || scoreCol === -1) continue;

    let sheetClassHint =
      targetClassName ??
      extractClassFromText(`${sheetName} ${fileName}`, knownClasses) ??
      '';

    if (!sheetClassHint) {
      for (let r = 0; r < headerIdx; r++) {
        const rowCells = rows[r].map((v) => String(v ?? '').trim());
        for (let c = 0; c < rowCells.length; c++) {
          if (/^kelas\b/i.test(rowCells[c])) {
            const inline = rowCells[c].match(/^kelas\s*[:\-]\s*(.+)$/i);
            const val = inline ? inline[1] : rowCells[c + 1] ?? '';
            if (val.trim()) sheetClassHint = normalizeClassLabel(val);
          }
        }
      }
    }
    if (!sheetClassHint) sheetClassHint = 'Kelas Umum';

    let currentSheetClass = sheetClassHint;
    for (let r = headerIdx + 1; r < rows.length; r++) {
      const row = rows[r].map((v) => String(v ?? '').trim());
      const nonEmpty = row.filter(Boolean);
      const joined = nonEmpty.join(' ');
      if (!joined) continue;
      if (/^(jumlah|rata-rata|rata2|total)\b/i.test(joined)) continue;

      const inlineClassMatch = joined.match(/^kelas\s*[:\-]?\s*([A-Za-z0-9\-./\s]{1,25})$/i);
      if (inlineClassMatch && nonEmpty.length <= 2) {
        currentSheetClass = normalizeClassLabel(inlineClassMatch[1]);
        continue;
      }

      const rawName = row[nameCol] ?? '';
      if (!rawName || /^(jumlah|rata-rata|rata2|total)/i.test(rawName)) continue;

      const score = parseNumericScore(row[scoreCol]);
      if (score === null) continue;

      const rowClassHint = classCol !== -1 && row[classCol] ? row[classCol] : currentSheetClass;
      const matched = matchStudentInRoster(rawName, rosters, rowClassHint);

      entries.push({
        sourceFileName: fileName,
        studentNameRaw: rawName,
        matchedStudentName: matched?.studentName ?? null,
        className: matched?.className ?? (normalizeClassLabel(rowClassHint) || 'Kelas Umum'),
        score,
      });
    }
  }

  return {
    entries,
    summary:
      entries.length > 0
        ? `Berhasil membaca ${entries.length} nilai ASAS dari spreadsheet`
        : 'Tidak ditemukan kolom Nama & Nilai ASAS pada spreadsheet',
  };
}

export function extractAsasEntriesFromDocx(
  parsed: ParsedDocxContent,
  rosters: ClassRoster[],
  targetClassName?: string
): ExtractedAsasScoreEntry[] {
  const entries: ExtractedAsasScoreEntry[] = [];
  const knownClasses = rosters.map((r) => r.className);
  const docClassHint =
    targetClassName ?? extractClassFromText(parsed.rawText.slice(0, 800), knownClasses) ?? 'Kelas Umum';

  for (const tbl of parsed.tables) {
    if (tbl.rows.length < 2) continue;
    const headerIdx = tbl.rows.findIndex((r) => looksLikeStudentHeaderRow(r));
    if (headerIdx === -1) continue;

    const tableClassHint = tbl.classHint ?? docClassHint;

    const lower = tbl.rows[headerIdx].map((c) => c.toLowerCase().trim());
    const nameCol = lower.findIndex((c) => c.includes('nama') || c.includes('siswa') || c.includes('murid'));
    const classCol = lower.findIndex((c) => c === 'kelas' || c.includes('rombel'));
    let scoreCol = lower.findIndex((c) => c.includes('asas') || c === 'uas' || c === 'pas');
    if (scoreCol === -1) {
      scoreCol = lower.findIndex(
        (c) =>
          (c.includes('nilai') || c.includes('skor') || c.includes('score')) &&
          !c.includes('infografis') &&
          !c.includes('rata') &&
          !c.includes('ats') &&
          !c.includes('lks')
      );
    }

    if (nameCol === -1 || scoreCol === -1) continue;

    for (let r = headerIdx + 1; r < tbl.rows.length; r++) {
      const row = tbl.rows[r];
      const rawName = row[nameCol]?.trim() ?? '';
      if (!rawName || /^(jumlah|rata-rata|rata2|total)/i.test(rawName)) continue;

      const score = parseNumericScore(row[scoreCol]);
      if (score === null) continue;

      const rowClass = classCol !== -1 && row[classCol]?.trim() ? row[classCol] : tableClassHint;
      const matched = matchStudentInRoster(rawName, rosters, rowClass);
      entries.push({
        sourceFileName: parsed.fileName,
        studentNameRaw: rawName,
        matchedStudentName: matched?.studentName ?? null,
        className: matched?.className ?? (normalizeClassLabel(rowClass) || 'Kelas Umum'),
        score,
      });
    }
  }

  return entries;
}

function extractUrlsFromSpreadsheetCell(cell: any, displayVal: string): string[] {
  const urls: string[] = [];
  const seen = new Set<string>();
  const addUrl = (raw: string | undefined | null) => {
    if (!raw) return;
    const norm = normalizeExtractedUrl(raw);
    if (norm && !seen.has(norm)) {
      seen.add(norm);
      urls.push(norm);
    }
  };

  if (cell) {
    // 1. Excel hidden hyperlink object (cell.l?.Target)
    if (cell.l && typeof cell.l.Target === 'string') {
      addUrl(cell.l.Target);
    }
    // 2. Formula: =HYPERLINK("https://...", "label") or =HYPERLINK("..."; "label")
    if (typeof cell.f === 'string' && cell.f) {
      const m = cell.f.match(/HYPERLINK\s*\(\s*["']([^"']+)["']/i);
      if (m) addUrl(m[1]);
      for (const u of extractUrlsFromText(cell.f)) {
        addUrl(u);
      }
    }
    // 3. HTML anchor attribute in cell.h if present
    if (typeof cell.h === 'string' && cell.h) {
      const hrefMatches = cell.h.match(/href\s*=\s*["']([^"']+)["']/gi) ?? [];
      for (const hm of hrefMatches) {
        const inner = hm.replace(/^href\s*=\s*["']|["']$/gi, '');
        addUrl(inner);
      }
    }
    // 4. Raw cell string value (in case cell.w formatted text hid part of cell.v)
    if (typeof cell.v === 'string' && cell.v) {
      for (const u of extractUrlsFromText(cell.v)) {
        addUrl(u);
      }
    }
  }

  // 5. Plain text URLs (Drive, Canva, HTTP/HTTPS, multiple links in one cell)
  if (displayVal) {
    for (const u of extractUrlsFromText(displayVal)) {
      addUrl(u);
    }
  }

  return urls;
}

export function extractAssignmentUnitsFromSpreadsheet(
  buffer: Buffer,
  fileName: string,
  kind: 'xlsx' | 'xls' | 'csv',
  knownClasses: string[],
  rosters: ClassRoster[],
  targetClassName?: string
): {
  units: ExtractedAssignmentUnit[];
  report: { ok: boolean; summary: string; details: string[] };
} {
  const wb =
    kind === 'csv'
      ? XLSX.read(buffer.toString('utf8'), { type: 'string' })
      : XLSX.read(buffer, { type: 'buffer', cellFormula: true, cellHTML: true });

  const units: ExtractedAssignmentUnit[] = [];
  let totalLinks = 0;
  let totalNoLinks = 0;

  for (const sheetName of wb.SheetNames) {
    const sheet = wb.Sheets[sheetName];
    if (!sheet || !sheet['!ref']) continue;

    const range = XLSX.utils.decode_range(sheet['!ref']);
    const rows: string[][] = [];
    const cellHyperlinks = new Map<string, string[]>();

    for (let R = range.s.r; R <= range.e.r; ++R) {
      const rowArr: string[] = [];
      for (let C = range.s.c; C <= range.e.c; ++C) {
        const cellAddress = XLSX.utils.encode_cell({ r: R, c: C });
        const cell = sheet[cellAddress];
        const val = cell ? String(cell.w ?? cell.v ?? '').trim() : '';
        const urls = extractUrlsFromSpreadsheetCell(cell, val);
        if (urls.length > 0) {
          cellHyperlinks.set(`${R}:${C}`, urls);
        }
        rowArr.push(val);
      }
      rows.push(rowArr);
    }

    if (rows.length < 1) continue;

    let headerIdx = -1;
    let nameCol = -1;
    let classCol = -1;
    let timestampCol = -1;
    const taskCols: Array<{ colIdx: number; infIdx: 1 | 2 | 3 }> = [];

    for (let r = 0; r < Math.min(rows.length, 40); r++) {
      const lower = rows[r].map((v) => String(v ?? '').trim().toLowerCase().replace(/\s+/g, ' '));
      const nCol = lower.findIndex(
        (c) =>
          c === 'nama' ||
          c === 'name' ||
          c === 'siswa' ||
          c === 'student' ||
          c.includes('nama siswa') ||
          c.includes('nama murid') ||
          c.includes('nama peserta') ||
          c.includes('peserta didik') ||
          c.includes('nama lengkap')
      );

      if (nCol !== -1) {
        headerIdx = r;
        nameCol = nCol;
        classCol = lower.findIndex((c) => c === 'kelas' || c.includes('rombel'));
        timestampCol = lower.findIndex(
          (c) => c.includes('waktu') || c.includes('tanggal') || c.includes('timestamp') || c.includes('upload')
        );

        lower.forEach((colHeader, cIdx) => {
          if (cIdx === nameCol || cIdx === classCol || cIdx === timestampCol) return;
          const inf1 = /infografis\s*1|tugas\s*1|info\s*1/i.test(colHeader);
          const inf2 = /infografis\s*2|tugas\s*2|info\s*2/i.test(colHeader);
          const inf3 = /infografis\s*3|tugas\s*3|info\s*3/i.test(colHeader);
          const genericLink =
            /infografis|infographic|poster|link|tautan|gdrive|drive|canva|tugas|karya|hasil|url|lampiran|submission|dokumen|file/i.test(
              colHeader
            );

          if (inf1) taskCols.push({ colIdx: cIdx, infIdx: 1 });
          else if (inf2) taskCols.push({ colIdx: cIdx, infIdx: 2 });
          else if (inf3) taskCols.push({ colIdx: cIdx, infIdx: 3 });
          else if (genericLink) {
            const idx = taskCols.length + 1 <= 3 ? ((taskCols.length + 1) as 1 | 2 | 3) : 1;
            taskCols.push({ colIdx: cIdx, infIdx: idx });
          }
        });
        break;
      }
    }

    let sheetClassHint =
      targetClassName ??
      extractClassFromText(`${sheetName} ${fileName}`, knownClasses) ??
      '';

    if (!sheetClassHint && headerIdx > 0) {
      for (let r = 0; r < headerIdx; r++) {
        for (let c = 0; c < rows[r].length; c++) {
          const cellTxt = String(rows[r][c] ?? '').trim();
          if (/^kelas\b/i.test(cellTxt)) {
            const inline = cellTxt.match(/^kelas\s*[:\-]\s*(.+)$/i);
            const val = inline ? inline[1] : rows[r][c + 1] ?? '';
            if (val.trim()) sheetClassHint = normalizeClassLabel(val);
          }
        }
      }
    }

    // Headerless spreadsheet fallback (e.g. simple 2-column sheet: Nama | Link Drive/Canva)
    if (headerIdx === -1 || nameCol === -1) {
      for (let r = 0; r < rows.length; r++) {
        const row = rows[r];
        const rowUrls: Array<{ col: number; urls: string[] }> = [];
        for (let c = 0; c < row.length; c++) {
          const urls = cellHyperlinks.get(`${r}:${c}`);
          if (urls && urls.length > 0) {
            rowUrls.push({ col: c, urls });
          }
        }
        if (rowUrls.length === 0) continue;

        let inferredName = '';
        for (let c = 0; c < row.length; c++) {
          if (cellHyperlinks.has(`${r}:${c}`)) continue;
          const txt = String(row[c] ?? '').trim();
          if (
            txt.length >= 2 &&
            !/^\d+$/.test(txt) &&
            !/^(nama|kelas|link|tautan|no|nomor)$/i.test(txt)
          ) {
            const m = matchStudentInRoster(txt, rosters, sheetClassHint);
            if (m) {
              inferredName = m.studentName;
              break;
            }
            if (!inferredName) inferredName = txt;
          }
        }
        const matched = inferredName
          ? matchStudentInRoster(inferredName, rosters, sheetClassHint)
          : null;
        const studentName = matched?.studentName ?? (inferredName || `Baris ${r + 1}`);
        const className = matched?.className ?? (sheetClassHint || 'Kelas Umum');
        const rowText = row.map((v) => String(v ?? '').replace(/https?:\/\/\S+/gi, '')).join(' ');
        const rowDetails = extractAllTimestampDetailsFromText(rowText);
        const rowTsCandidates = detailsToTimestampCandidates(
          rowDetails,
          'document_text (baris spreadsheet)',
          'VERIFIED_SUBMISSION_TIME'
        );
        const rowTs = rowTsCandidates.find((c) => c.hasTime && c.normalizedWib)?.normalizedWib ?? null;
        const rowTsSource: ExtractedAssignmentUnit['timestampSource'] =
          rowTsCandidates.length > 0 ? 'document_text' : 'missing';

        rowUrls.forEach(({ col, urls }) => {
          urls.forEach((targetUrl, uIdx) => {
            const infIdx =
              inferInfographicNumber(`${row[col] ?? ''} ${rowText}`) ??
              ((uIdx + 1 <= 3 ? uIdx + 1 : 1) as 1 | 2 | 3);
            units.push({
              sourceFileName: `${fileName} (${sheetName})`,
              studentNameHint: studentName,
              classNameHint: className,
              infographicIndexHint: infIdx,
              timestampWIB: rowTs,
              timestampSource: rowTsSource,
              timestampCandidates: rowTsCandidates,
              kind: 'url',
              url: targetUrl,
              contextText: `Baris ${r + 1}: ${studentName} (${row[col] ?? targetUrl})`,
            });
            totalLinks++;
          });
        });
      }
      continue;
    }

    let currentSheetClass = sheetClassHint || 'Kelas Umum';

    for (let r = headerIdx + 1; r < rows.length; r++) {
      const row = rows[r];
      const nonEmptyJoined = row.map((v) => String(v ?? '').trim()).filter(Boolean).join(' ');
      if (nonEmptyJoined && row.filter((v) => String(v ?? '').trim()).length <= 2) {
        const inlineClassMatch = nonEmptyJoined.match(/^kelas\s*[:\-]?\s*([A-Za-z0-9\-./\s]{1,25})$/i);
        if (inlineClassMatch) {
          currentSheetClass = normalizeClassLabel(inlineClassMatch[1]);
          continue;
        }
      }

      const rawName = String(row[nameCol] ?? '').trim();
      if (!rawName || /^(jumlah|rata-rata|rata2|total)\b/i.test(rawName)) continue;

      const rowClassHint =
        classCol !== -1 && row[classCol]
          ? normalizeClassLabel(String(row[classCol]))
          : currentSheetClass;

      const matched = matchStudentInRoster(rawName, rosters, rowClassHint);
      const studentName = matched?.studentName ?? rawName;
      const className = matched?.className ?? rowClassHint;

      const rowTsCandidates: TimestampCandidate[] = [];
      if (timestampCol !== -1 && row[timestampCol] !== undefined && String(row[timestampCol]).trim()) {
        const colRaw = String(row[timestampCol]).trim();
        const details = extractAllTimestampDetailsFromText(colRaw);
        if (details.length > 0) {
          rowTsCandidates.push(
            ...detailsToTimestampCandidates(details, 'document_text (kolom waktu)', 'VERIFIED_SUBMISSION_TIME')
          );
        } else {
          const single = parseTimestampDetailed(colRaw);
          if (single.originalRaw) {
            rowTsCandidates.push({
              source: 'document_text (kolom waktu)',
              classification: single.hasTime ? 'VERIFIED_SUBMISSION_TIME' : 'UNKNOWN_OR_AMBIGUOUS_TIME',
              rawValue: single.originalRaw,
              normalizedWib: single.hasTime ? single.normalizedWib : null,
              timezone: single.originalTimezone,
              hasTime: single.hasTime,
            });
          }
        }
      }

      const otherRowText = row
        .filter((_, cIdx) => cIdx !== nameCol && cIdx !== timestampCol)
        .map((c) => String(c ?? '').replace(/https?:\/\/\S+/gi, ''))
        .filter(Boolean)
        .join(' ');
      if (otherRowText.trim()) {
        const otherDetails = extractAllTimestampDetailsFromText(otherRowText);
        for (const d of detailsToTimestampCandidates(
          otherDetails,
          'document_text (baris spreadsheet)',
          'VERIFIED_SUBMISSION_TIME'
        )) {
          if (!rowTsCandidates.some((existing) => existing.rawValue === d.rawValue)) {
            rowTsCandidates.push(d);
          }
        }
      }

      const firstTimed = rowTsCandidates.find((c) => c.hasTime && c.normalizedWib);
      const rowTs: string | null = firstTimed?.normalizedWib ?? null;
      const rowTsSource: ExtractedAssignmentUnit['timestampSource'] =
        rowTsCandidates.length > 0 ? 'document_text' : 'missing';

      if (taskCols.length > 0) {
        let linksFoundInTaskCols = 0;
        const pendingNoLinkUnits: ExtractedAssignmentUnit[] = [];

        for (const tCol of taskCols) {
          const cellUrls = cellHyperlinks.get(`${r}:${tCol.colIdx}`) ?? [];
          const cellVal = String(row[tCol.colIdx] ?? '').trim();

          if (cellUrls.length > 0) {
            for (const targetUrl of cellUrls) {
              units.push({
                sourceFileName: `${fileName} (${sheetName})`,
                studentNameHint: studentName,
                classNameHint: className,
                infographicIndexHint: tCol.infIdx,
                timestampWIB: rowTs,
                timestampSource: rowTsSource,
                timestampCandidates: rowTsCandidates,
                kind: 'url',
                url: targetUrl,
                contextText: `Baris ${r + 1}: ${rawName} - Infografis ${tCol.infIdx} (${cellVal || targetUrl})`,
              });
              totalLinks++;
              linksFoundInTaskCols++;
            }
          } else {
            pendingNoLinkUnits.push({
              sourceFileName: `${fileName} (${sheetName})`,
              studentNameHint: studentName,
              classNameHint: className,
              infographicIndexHint: tCol.infIdx,
              timestampWIB: rowTs,
              timestampSource: rowTsSource,
              timestampCandidates: rowTsCandidates,
              kind: 'no_link',
              contextText: `Baris ${r + 1}: ${rawName} - Infografis ${tCol.infIdx} (kolom kosong/tanpa tautan)`,
            });
          }
        }

        // Fallback: if taskCols had no links in this row, scan other columns in case a Drive/Canva link was pasted outside taskCols
        if (linksFoundInTaskCols === 0) {
          const taskColSet = new Set(taskCols.map((t) => t.colIdx));
          let extraLinksFound = 0;
          for (let c = 0; c < row.length; c++) {
            if (c === nameCol || c === classCol || c === timestampCol || taskColSet.has(c)) continue;
            const cellUrls = cellHyperlinks.get(`${r}:${c}`) ?? [];
            const cellVal = String(row[c] ?? '').trim();
            for (const targetUrl of cellUrls) {
              const infIdx = inferInfographicNumber(cellVal) ?? 1;
              units.push({
                sourceFileName: `${fileName} (${sheetName})`,
                studentNameHint: studentName,
                classNameHint: className,
                infographicIndexHint: infIdx,
                timestampWIB: rowTs,
                timestampSource: rowTsSource,
                timestampCandidates: rowTsCandidates,
                kind: 'url',
                url: targetUrl,
                contextText: `Baris ${r + 1}: ${rawName} (${cellVal || targetUrl})`,
              });
              totalLinks++;
              extraLinksFound++;
            }
          }
          if (extraLinksFound === 0) {
            units.push(...pendingNoLinkUnits);
            totalNoLinks += pendingNoLinkUnits.length;
          }
        } else if (pendingNoLinkUnits.length > 0) {
          units.push(...pendingNoLinkUnits);
          totalNoLinks += pendingNoLinkUnits.length;
        }
      } else {
        let foundAnyLink = false;
        let rowLinkIdx = 0;
        for (let c = 0; c < row.length; c++) {
          if (c === nameCol || c === classCol || c === timestampCol) continue;
          const cellUrls = cellHyperlinks.get(`${r}:${c}`) ?? [];
          const cellVal = String(row[c] ?? '').trim();

          for (const targetUrl of cellUrls) {
            const infIdx =
              inferInfographicNumber(cellVal) ??
              ((rowLinkIdx + 1 <= 3 ? rowLinkIdx + 1 : 1) as 1 | 2 | 3);
            units.push({
              sourceFileName: `${fileName} (${sheetName})`,
              studentNameHint: studentName,
              classNameHint: className,
              infographicIndexHint: infIdx,
              timestampWIB: rowTs,
              timestampSource: rowTsSource,
              timestampCandidates: rowTsCandidates,
              kind: 'url',
              url: targetUrl,
              contextText: `Baris ${r + 1}: ${rawName} (${cellVal || targetUrl})`,
            });
            totalLinks++;
            rowLinkIdx++;
            foundAnyLink = true;
          }
        }
        if (!foundAnyLink) {
          units.push({
            sourceFileName: `${fileName} (${sheetName})`,
            studentNameHint: studentName,
            classNameHint: className,
            infographicIndexHint: 1,
            timestampWIB: rowTs,
            timestampSource: rowTsSource,
            timestampCandidates: rowTsCandidates,
            kind: 'no_link',
            contextText: `Baris ${r + 1}: ${rawName} (baris tanpa tautan)`,
          });
          totalNoLinks++;
        }
      }
    }
  }

  const ok = totalLinks > 0 || totalNoLinks > 0;
  return {
    units,
    report: {
      ok,
      summary: ok
        ? `Berhasil mengekstrak ${totalLinks} tautan asli${
            totalNoLinks > 0 ? ` & ${totalNoLinks} tugas tanpa tautan` : ''
          } dari spreadsheet`
        : 'Tidak ditemukan kolom nama siswa dan tautan tugas pada spreadsheet',
      details: [
        `File: ${fileName}`,
        `Total tautan tugas: ${totalLinks}`,
        `Tugas tanpa tautan: ${totalNoLinks}`,
      ],
    },
  };
}

export function extractLinksAndTextFromPdf(buffer: Buffer): {
  urls: string[];
  rawText: string;
} {
  const str = buffer.toString('binary');
  const urls = new Set<string>();

  // 1. PDF Annotations: /URI (https://...) or /URI <hex>
  const uriRegex = /\/URI\s*(?:\(([^)]+)\)|<([0-9a-fA-F]+)>)/g;
  let match: RegExpExecArray | null;
  while ((match = uriRegex.exec(str)) !== null) {
    if (match[1]) {
      const u = match[1].replace(/\\([\\()])/g, '$1').trim();
      if (/^https?:\/\//i.test(u)) urls.add(u);
    } else if (match[2]) {
      try {
        const decoded = Buffer.from(match[2], 'hex').toString('utf8');
        if (/^https?:\/\//i.test(decoded)) urls.add(decoded);
      } catch {}
    }
  }

  // 2. Plain text URLs in stream or text
  const plainUrlRegex = /https?:\/\/[^\s<>"')\]\}]+/g;
  while ((match = plainUrlRegex.exec(str)) !== null) {
    urls.add(match[0]);
  }

  // 3. Simple text extraction: find string literals ( ... ) Tj or [ (...) (...) ] TJ
  const textParts: string[] = [];
  const textLiteralRegex = /\(([^)]+)\)\s*(?:Tj|'|")/g;
  while ((match = textLiteralRegex.exec(str)) !== null) {
    textParts.push(match[1].replace(/\\([\\()])/g, '$1'));
  }

  return {
    urls: Array.from(urls),
    rawText: textParts.join(' '),
  };
}

export async function unpackAssignmentFiles(
  files: Array<{ originalname: string; buffer: Buffer; mimetype: string }>,
  knownClasses: string[],
  rosters: ClassRoster[],
  targetClassName?: string
): Promise<{
  units: ExtractedAssignmentUnit[];
  pdfCandidates: Array<{
    fileName: string;
    buffer: Buffer;
    mimeType: string;
    zipMetaCandidate?: TimestampCandidate;
  }>;
  docxSummaries: ParsedDocxContent[];
  fileParseReports: Array<{ fileName: string; ok: boolean; summary: string; details: string[] }>;
}> {
  const units: ExtractedAssignmentUnit[] = [];
  const pdfCandidates: Array<{
    fileName: string;
    buffer: Buffer;
    mimeType: string;
    zipMetaCandidate?: TimestampCandidate;
  }> = [];
  const docxSummaries: ParsedDocxContent[] = [];
  const fileParseReports: Array<{ fileName: string; ok: boolean; summary: string; details: string[] }> = [];

  const handleSingleFile = async (
    name: string,
    buf: Buffer,
    mimetype: string,
    entryDate?: Date,
    parentFileName?: string
  ) => {
    const sniffed = await sniffFileKind(name, buf, mimetype);
    const displayFileName = parentFileName ? `${parentFileName} → ${name}` : name;
    const classFromName = extractClassFromText(name, knownClasses);
    const infFromName = inferInfographicNumber(name);
    const metaDetail =
      entryDate && entryDate.getFullYear() >= 2020 ? parseTimestampDetailed(entryDate) : null;
    const metaTimestamp = metaDetail?.hasTime ? metaDetail.normalizedWib : null;
    const zipMetaCandidate: TimestampCandidate | undefined =
      metaDetail && metaDetail.hasTime && metaDetail.normalizedWib
        ? {
            source: 'zip_entry_date',
            classification: 'DOCUMENT_MODIFIED_TIME',
            rawValue: metaDetail.originalRaw ?? entryDate!.toISOString(),
            normalizedWib: metaDetail.normalizedWib,
            timezone: metaDetail.originalTimezone ?? 'UTC',
            hasTime: true,
          }
        : undefined;

    if (sniffed.kind === 'docx') {
      const parsed = await parseDocxDetailed(buf, displayFileName);
      docxSummaries.push(parsed);

      const docClassHint =
        targetClassName ??
        extractClassFromText(parsed.rawText.slice(0, 800), knownClasses) ??
        classFromName;

      // Detect whether this Word document covers multiple students (so docProps/core.xml time isn't leaked to every student row)
      const matchedStudentsInDoc = new Set<string>();
      for (const block of parsed.blocks) {
        const m = matchStudentInRoster(block.text, rosters, docClassHint);
        if (m) matchedStudentsInDoc.add(m.studentName);
      }
      const isMultiStudentDoc =
        parsed.tables.some((t) => t.rows.length > 3) || matchedStudentsInDoc.size > 1;

      const buildSingleDocCoreCandidates = (): TimestampCandidate[] => {
        if (isMultiStudentDoc) return [];
        const list: TimestampCandidate[] = [];
        if (parsed.createdTimestampWIB) {
          list.push({
            source: 'docx_core_created',
            classification: 'DOCUMENT_CREATED_TIME',
            rawValue: parsed.createdTimestampRaw ?? parsed.createdTimestampWIB,
            normalizedWib: parsed.createdTimestampWIB,
            timezone: 'UTC',
            hasTime: true,
          });
        }
        if (parsed.modifiedTimestampWIB) {
          list.push({
            source: 'docx_core_modified',
            classification: 'DOCUMENT_MODIFIED_TIME',
            rawValue: parsed.modifiedTimestampRaw ?? parsed.modifiedTimestampWIB,
            normalizedWib: parsed.modifiedTimestampWIB,
            timezone: 'UTC',
            hasTime: true,
          });
        }
        return list;
      };

      let unitsInDoc = 0;
      let linkUnitsInDoc = 0;
      let embeddedImagesInDoc = 0;
      let noLinkUnitsInDoc = 0;
      let currentStudentContext = '';
      let currentClassContext = docClassHint ?? '';
      let currentTimestampContext: string | null = null;
      let currentTimestampCandidates: TimestampCandidate[] = [];
      let activeTableId: number | undefined;
      const tableInfColMap = new Map<number, 1 | 2 | 3>();
      let tableTsColIdx: number | null = null;

      for (const block of parsed.blocks) {
        const blockClass = extractClassFromText(block.text, knownClasses);
        if (blockClass) currentClassContext = blockClass;

        const blockTs = block.detectedTimestampWIB;

        let rawStudentNameInRow = '';
        if (block.kind === 'table_row' && block.cells && block.cells.length > 0) {
          for (const c of block.cells.slice(0, 4)) {
            const trimmed = c.replace(/^\s*(?:no\.?|nomor)?\s*\d+[\s.:)\-]+\s*/i, '').trim();
            if (
              trimmed.length >= 2 &&
              trimmed.length <= 60 &&
              !/^\d+$/.test(trimmed) &&
              !/^https?:\/\//i.test(trimmed) &&
              !/^(nama|no|nomor|nis|nisn|kelas|rombel|link|tautan|infografis|waktu|tanggal|drive|canva|status|keterangan)/i.test(trimmed)
            ) {
              rawStudentNameInRow = trimmed;
              break;
            }
          }
        }

        // Isolate context in table rows so one student's row/timestamp never bleeds into the next student's row
        let rowStudentMatch = matchStudentInRoster(rawStudentNameInRow || block.text, rosters, currentClassContext);
        if (!rowStudentMatch && rawStudentNameInRow) {
          rowStudentMatch = matchStudentInRoster(rawStudentNameInRow, rosters);
        }
        if (!rowStudentMatch && block.kind === 'table_row' && block.cells && block.cells.length > 0) {
          for (const c of block.cells.slice(0, 4)) {
            const cleanC = c.replace(/^\s*(?:no\.?|nomor)?\s*\d+[\s.:)\-]+\s*/i, '').trim();
            if (cleanC.length >= 3 && cleanC.length <= 60 && !/^https?:\/\//i.test(cleanC) && !/^\d+$/.test(cleanC)) {
              const m = matchStudentInRoster(cleanC, rosters, currentClassContext) || matchStudentInRoster(cleanC, rosters);
              if (m) {
                rowStudentMatch = m;
                break;
              }
            }
          }
        }

        if (block.kind === 'table_row') {
          if (block.tableId !== activeTableId) {
            activeTableId = block.tableId;
            tableInfColMap.clear();
            tableTsColIdx = null;
          }
          if (
            block.cells &&
            block.links.length === 0 &&
            block.embeddedImages.length === 0 &&
            looksLikeStudentHeaderRow(block.cells)
          ) {
            tableInfColMap.clear();
            tableTsColIdx = null;
            block.cells.forEach((hdrCell, cIdx) => {
              const infHit = inferInfographicNumber(hdrCell);
              if (infHit) {
                tableInfColMap.set(cIdx, infHit);
              } else if (/waktu|tanggal|tgl|timestamp|upload|kumpul/i.test(hdrCell)) {
                tableTsColIdx = cIdx;
              }
            });
            continue;
          }
          if (/^\s*(jumlah|rata-rata|rata2|total)\b/i.test(block.text)) {
            continue;
          }
          if (rowStudentMatch) {
            currentStudentContext = rowStudentMatch.studentName;
            currentClassContext = rowStudentMatch.className;
          } else if (rawStudentNameInRow) {
            currentStudentContext = rawStudentNameInRow;
          }

          const rowCandidates: TimestampCandidate[] = [];
          let cellTs: string | null = null;
          if (tableTsColIdx !== null && block.cells && block.cells[tableTsColIdx]) {
            const cellRaw = block.cells[tableTsColIdx].trim();
            const cellDetails = extractAllTimestampDetailsFromText(cellRaw);
            const parsedDetails =
              cellDetails.length > 0
                ? cellDetails
                : cellRaw
                ? [parseTimestampDetailed(cellRaw)]
                : [];
            rowCandidates.push(
              ...detailsToTimestampCandidates(
                parsedDetails,
                'document_text (kolom waktu DOCX)',
                'VERIFIED_SUBMISSION_TIME'
              )
            );
            cellTs = parsedDetails.find((d) => d.hasTime)?.normalizedWib ?? null;
          }

          if (block.detectedTimestampDetails && block.detectedTimestampDetails.length > 0) {
            for (const c of detailsToTimestampCandidates(
              block.detectedTimestampDetails,
              'document_text (baris DOCX)',
              'VERIFIED_SUBMISSION_TIME'
            )) {
              if (!rowCandidates.some((e) => e.rawValue === c.rawValue)) {
                rowCandidates.push(c);
              }
            }
          }

          for (const coreCand of buildSingleDocCoreCandidates()) {
            rowCandidates.push(coreCand);
          }
          if (!isMultiStudentDoc && zipMetaCandidate) {
            rowCandidates.push(zipMetaCandidate);
          }

          const effectiveRowTs = cellTs ?? blockTs;
          const rowEffectiveTs = effectiveRowTs ?? (!isMultiStudentDoc ? parsed.createdTimestampWIB : null);
          const rowTsSource: ExtractedAssignmentUnit['timestampSource'] =
            effectiveRowTs || rowCandidates.some((c) => c.source.startsWith('document_text'))
              ? 'document_text'
              : rowCandidates.length > 0
              ? 'file_metadata'
              : 'missing';

          if (block.links.length === 0 && block.embeddedImages.length === 0) {
            if (rowStudentMatch || currentStudentContext) {
              const infIdx = inferInfographicNumber(block.text) ?? infFromName ?? 1;
              units.push({
                sourceFileName: displayFileName,
                studentNameHint: rowStudentMatch?.studentName || currentStudentContext,
                classNameHint: rowStudentMatch?.className || currentClassContext || 'Kelas Umum',
                infographicIndexHint: infIdx,
                timestampWIB: rowEffectiveTs,
                timestampSource: rowTsSource,
                timestampCandidates: rowCandidates,
                kind: 'no_link',
                contextText: block.text,
              });
              unitsInDoc++;
              noLinkUnitsInDoc++;
            }
            continue;
          }

          const linkCount = block.links.length;
          block.links.forEach((link, linkIdx) => {
            const cellText =
              block.cells && link.cellIndex !== undefined ? block.cells[link.cellIndex] ?? '' : '';
            const colInfIdx =
              link.cellIndex !== undefined ? tableInfColMap.get(link.cellIndex) : undefined;
            let infIdx =
              colInfIdx ??
              inferInfographicNumber(link.label) ??
              inferInfographicNumber(cellText) ??
              inferInfographicNumber(block.text) ??
              infFromName;

            if (!infIdx && linkCount > 1 && linkIdx < 3) {
              infIdx = (linkIdx + 1) as 1 | 2 | 3;
            } else if (!infIdx) {
              infIdx = 1;
            }

            units.push({
              sourceFileName: displayFileName,
              studentNameHint:
                rowStudentMatch?.studentName || currentStudentContext || rawStudentNameInRow || block.text.slice(0, 60),
              classNameHint:
                rowStudentMatch?.className || currentClassContext || docClassHint || 'Kelas Umum',
              infographicIndexHint: infIdx,
              timestampWIB: rowEffectiveTs,
              timestampSource: rowTsSource,
              timestampCandidates: rowCandidates,
              kind: 'url',
              url: link.url,
              contextText: `${block.text} (${link.label})`,
            });
            unitsInDoc++;
            linkUnitsInDoc++;
          });

          for (const img of block.embeddedImages) {
            const cellText =
              block.cells && img.cellIndex !== undefined ? block.cells[img.cellIndex] ?? '' : '';
            const colInfIdx =
              img.cellIndex !== undefined ? tableInfColMap.get(img.cellIndex) : undefined;
            const infIdx =
              colInfIdx ??
              inferInfographicNumber(cellText) ??
              inferInfographicNumber(img.fileName) ??
              inferInfographicNumber(block.text) ??
              infFromName;

            units.push({
              sourceFileName: `${displayFileName} [${img.fileName}]`,
              studentNameHint:
                rowStudentMatch?.studentName || currentStudentContext || block.text.slice(0, 60),
              classNameHint:
                rowStudentMatch?.className || currentClassContext || docClassHint || 'Kelas Umum',
              infographicIndexHint: infIdx,
              timestampWIB: rowEffectiveTs,
              timestampSource: rowTsSource,
              timestampCandidates: rowCandidates,
              kind: 'buffer',
              buffer: img.buffer,
              mimeType: img.mimeType,
              contextText: block.text || img.fileName,
            });
            unitsInDoc++;
            embeddedImagesInDoc++;
          }
          continue;
        }

        // Paragraph block
        if (rowStudentMatch) {
          if (rowStudentMatch.studentName !== currentStudentContext) {
            currentTimestampContext = null;
            currentTimestampCandidates = [];
          }
          currentStudentContext = rowStudentMatch.studentName;
          currentClassContext = rowStudentMatch.className;
        }
        const blockParaCandidates = detailsToTimestampCandidates(
          block.detectedTimestampDetails ?? [],
          'document_text (paragraf DOCX)',
          'VERIFIED_SUBMISSION_TIME'
        );
        if (blockParaCandidates.length > 0) {
          currentTimestampCandidates = blockParaCandidates;
        }
        if (blockTs) {
          currentTimestampContext = blockTs;
        }

        const paraCandidates: TimestampCandidate[] = [
          ...(blockParaCandidates.length > 0 ? blockParaCandidates : currentTimestampCandidates),
          ...buildSingleDocCoreCandidates(),
          ...(!isMultiStudentDoc && zipMetaCandidate ? [zipMetaCandidate] : []),
        ];

        const paraTs =
          blockTs ??
          currentTimestampContext ??
          (!isMultiStudentDoc ? parsed.createdTimestampWIB : null);
        const paraTsSource: ExtractedAssignmentUnit['timestampSource'] =
          blockTs || currentTimestampContext || blockParaCandidates.length > 0 || currentTimestampCandidates.length > 0
            ? 'document_text'
            : paraCandidates.length > 0
            ? 'file_metadata'
            : 'missing';

        if (block.links.length === 0 && block.embeddedImages.length === 0) {
          const urlsInText = extractUrlsFromText(block.text);
          if (
            urlsInText.length === 0 &&
            rowStudentMatch &&
            /\b(infografis|tugas|belum|tidak ada|kosong|link|tautan|kumpul)\b/i.test(block.text)
          ) {
            units.push({
              sourceFileName: displayFileName,
              studentNameHint: rowStudentMatch.studentName,
              classNameHint: rowStudentMatch.className || currentClassContext || 'Kelas Umum',
              infographicIndexHint: inferInfographicNumber(block.text) ?? infFromName ?? 1,
              timestampWIB: paraTs,
              timestampSource: paraTsSource,
              timestampCandidates: paraCandidates,
              kind: 'no_link',
              contextText: block.text,
            });
            unitsInDoc++;
            noLinkUnitsInDoc++;
          }
          continue;
        }

        for (const link of block.links) {
          const infIdx =
            inferInfographicNumber(link.label) ??
            inferInfographicNumber(block.text) ??
            infFromName;

          units.push({
            sourceFileName: displayFileName,
            studentNameHint:
              rowStudentMatch?.studentName || currentStudentContext || block.text.slice(0, 60),
            classNameHint:
              rowStudentMatch?.className || currentClassContext || docClassHint || 'Kelas Umum',
            infographicIndexHint: infIdx,
            timestampWIB: paraTs,
            timestampSource: paraTsSource,
            timestampCandidates: paraCandidates,
            kind: 'url',
            url: link.url,
            contextText: `${block.text} (${link.label})`,
          });
          unitsInDoc++;
          linkUnitsInDoc++;
        }

        for (const img of block.embeddedImages) {
          const infIdx =
            inferInfographicNumber(img.fileName) ??
            inferInfographicNumber(block.text) ??
            infFromName;

          units.push({
            sourceFileName: `${displayFileName} [${img.fileName}]`,
            studentNameHint:
              rowStudentMatch?.studentName || currentStudentContext || block.text.slice(0, 60),
            classNameHint:
              rowStudentMatch?.className || currentClassContext || docClassHint || 'Kelas Umum',
            infographicIndexHint: infIdx,
            timestampWIB: paraTs,
            timestampSource: paraTsSource,
            timestampCandidates: paraCandidates,
            kind: 'buffer',
            buffer: img.buffer,
            mimeType: img.mimeType,
            contextText: block.text || img.fileName,
          });
          unitsInDoc++;
          embeddedImagesInDoc++;
        }
      }

      fileParseReports.push({
        fileName: displayFileName,
        ok: unitsInDoc > 0 || parsed.rawText.length > 0,
        summary:
          unitsInDoc > 0
            ? `${linkUnitsInDoc} tautan, ${embeddedImagesInDoc} gambar${
                noLinkUnitsInDoc > 0 ? `, ${noLinkUnitsInDoc} entri tanpa link (0)` : ''
              } terbaca`
            : 'Dokumen terbaca tanpa tautan/gambar',
        details: [
          docClassHint ? `Terdeteksi Kelas: ${docClassHint}` : 'Kelas dideteksi dari isi/daftar nama',
          `Total tautan eksternal: ${parsed.allLinks.length}`,
        ],
      });
    } else if (sniffed.kind === 'xlsx' || sniffed.kind === 'xls' || sniffed.kind === 'csv') {
      const parsedSpreadsheet = extractAssignmentUnitsFromSpreadsheet(
        buf,
        displayFileName,
        sniffed.kind,
        knownClasses,
        rosters,
        targetClassName
      );
      if (zipMetaCandidate && parsedSpreadsheet.units.length <= 1) {
        for (const u of parsedSpreadsheet.units) {
          if (!u.timestampCandidates || u.timestampCandidates.length === 0) {
            u.timestampCandidates = [zipMetaCandidate];
          }
        }
      }
      units.push(...parsedSpreadsheet.units);
      fileParseReports.push({
        fileName: displayFileName,
        ok: parsedSpreadsheet.report.ok,
        summary: parsedSpreadsheet.report.summary,
        details: parsedSpreadsheet.report.details,
      });
    } else if (sniffed.kind === 'pdf') {
      const pdfExtracted = extractLinksAndTextFromPdf(buf);
      const docClassHint =
        targetClassName ??
        extractClassFromText(pdfExtracted.rawText.slice(0, 800), knownClasses) ??
        classFromName;

      // If PDF has multiple extracted URLs, it is a task list document with hyperlinks!
      if (pdfExtracted.urls.length > 0) {
        let pdfUnitsCount = 0;
        const pdfTextNoUrls = pdfExtracted.rawText.replace(/https?:\/\/\S+/gi, '');
        const pdfCandidatesTs: TimestampCandidate[] = [
          ...detailsToTimestampCandidates(
            extractAllTimestampDetailsFromText(pdfTextNoUrls),
            'document_text (PDF)',
            'DECLARED_SUBMISSION_TIME'
          ),
          ...(zipMetaCandidate ? [zipMetaCandidate] : []),
        ];
        const pdfTs = pdfCandidatesTs.find((c) => c.hasTime)?.normalizedWib ?? metaTimestamp;
        for (const u of pdfExtracted.urls) {
          const infIdx = inferInfographicNumber(u) ?? infFromName ?? 1;
          const matched = matchStudentInRoster(pdfExtracted.rawText, rosters, docClassHint);
          units.push({
            sourceFileName: displayFileName,
            studentNameHint: matched?.studentName ?? name.replace(/\.pdf$/i, ''),
            classNameHint: matched?.className ?? docClassHint ?? 'Kelas Umum',
            infographicIndexHint: infIdx,
            timestampWIB: pdfTs,
            timestampSource: pdfCandidatesTs.some((c) => c.source.startsWith('document_text'))
              ? 'document_text'
              : zipMetaCandidate
              ? 'file_metadata'
              : 'missing',
            timestampCandidates: pdfCandidatesTs,
            kind: 'url',
            url: u,
            contextText: `PDF Hyperlink: ${u}`,
          });
          pdfUnitsCount++;
        }
        fileParseReports.push({
          fileName: displayFileName,
          ok: true,
          summary: `Ditemukan ${pdfUnitsCount} tautan tugas dalam dokumen PDF`,
          details: [`File: ${displayFileName}`, `Tautan: ${pdfExtracted.urls.slice(0, 3).join(', ')}`],
        });
      } else {
        // Single student work candidate
        pdfCandidates.push({
          fileName: displayFileName,
          buffer: buf,
          mimeType: 'application/pdf',
          zipMetaCandidate,
        });
        fileParseReports.push({
          fileName: displayFileName,
          ok: true,
          summary: `File PDF karya tugas siap diperiksa (${Math.round(buf.length / 1024)} KB)`,
          details: ['Diperiksa sebagai karya tugas infografis / dokumen PDF.'],
        });
      }
    } else if (sniffed.kind === 'image') {
      const baseName = name.split('/').pop()?.replace(/\.[^.]+$/, '') ?? name;
      const matched = matchStudentInRoster(baseName.replace(/[_-]+/g, ' '), rosters, classFromName);
      const nameDetails = extractAllTimestampDetailsFromText(name);
      const imgCandidates: TimestampCandidate[] = [
        ...detailsToTimestampCandidates(nameDetails, 'text_filename', 'DECLARED_SUBMISSION_TIME'),
        ...(zipMetaCandidate ? [zipMetaCandidate] : []),
      ];
      const tsFromName = nameDetails.find((d) => d.hasTime)?.normalizedWib ?? null;

      units.push({
        sourceFileName: displayFileName,
        studentNameHint: matched?.studentName ?? baseName.replace(/[_-]+/g, ' '),
        classNameHint: matched?.className ?? classFromName ?? targetClassName ?? 'Kelas Umum',
        infographicIndexHint: infFromName,
        timestampWIB: tsFromName ?? metaTimestamp,
        timestampSource: nameDetails.length > 0 ? 'document_text' : zipMetaCandidate ? 'file_metadata' : 'missing',
        timestampCandidates: imgCandidates,
        kind: 'buffer',
        buffer: buf,
        mimeType: sniffed.mimeType,
        contextText: `File: ${name}`,
      });

      fileParseReports.push({
        fileName: displayFileName,
        ok: true,
        summary: `Gambar siap dinilai (${Math.round(buf.length / 1024)} KB)`,
        details: [
          matched
            ? `Cocok dengan siswa: ${matched.studentName} (${matched.className})`
            : `Nama file: ${baseName}`,
        ],
      });
    } else if (sniffed.kind === 'txt') {
      const text = buf.toString('utf8');
      const urls = extractUrlsFromText(text);
      const textNoUrls = text.replace(/https?:\/\/\S+/gi, '');
      const txtDetails = extractAllTimestampDetailsFromText(textNoUrls);
      const txtCandidates: TimestampCandidate[] = [
        ...detailsToTimestampCandidates(txtDetails, 'document_text (TXT)', 'DECLARED_SUBMISSION_TIME'),
        ...(zipMetaCandidate ? [zipMetaCandidate] : []),
      ];
      const ts = txtDetails.find((d) => d.hasTime)?.normalizedWib ?? metaTimestamp;
      for (const u of urls) {
        units.push({
          sourceFileName: displayFileName,
          studentNameHint: name,
          classNameHint: classFromName ?? targetClassName ?? 'Kelas Umum',
          infographicIndexHint: infFromName,
          timestampWIB: ts,
          timestampSource: txtDetails.length > 0 ? 'document_text' : zipMetaCandidate ? 'file_metadata' : 'missing',
          timestampCandidates: txtCandidates,
          kind: 'url',
          url: u,
          contextText: text.slice(0, 500),
        });
      }
      fileParseReports.push({
        fileName: displayFileName,
        ok: urls.length > 0,
        summary: `${urls.length} tautan ditemukan di file teks`,
        details: [],
      });
    } else {
      fileParseReports.push({
        fileName: displayFileName,
        ok: false,
        summary: 'Format file tidak dikenali untuk tugas infografis',
        details: ['Gunakan .docx, .xlsx, .pdf, .jpg/.png, .txt, atau .zip pada Kolom Tugas Infografis.'],
      });
    }
  };

  for (const file of files) {
    const sniffed = await sniffFileKind(file.originalname, file.buffer, file.mimetype);
    try {
      if (sniffed.kind === 'zip') {
        const zip = await JSZip.loadAsync(file.buffer);
        let count = 0;
        for (const [entryPath, entry] of Object.entries(zip.files)) {
          if (entry.dir) continue;
          if (entryPath.includes('__MACOSX') || entryPath.split('/').pop()?.startsWith('._')) continue;
          const entryExt = entryPath.split('.').pop()?.toLowerCase() ?? '';
          if (!['docx', 'pdf', 'jpg', 'jpeg', 'jfif', 'png', 'webp', 'txt', 'xlsx', 'xls', 'csv'].includes(entryExt)) {
            continue;
          }
          const buf = await entry.async('nodebuffer');
          await handleSingleFile(entryPath, buf, '', entry.date, file.originalname);
          count++;
        }
        fileParseReports.push({
          fileName: file.originalname,
          ok: count > 0,
          summary: `Arsip ZIP dibuka (${count} file di dalam arsip)`,
          details: [],
        });
      } else {
        await handleSingleFile(file.originalname, file.buffer, file.mimetype);
      }
    } catch (err) {
      fileParseReports.push({
        fileName: file.originalname,
        ok: false,
        summary: `Gagal membaca file: ${err instanceof Error ? err.message : 'Format rusak'}`,
        details: [],
      });
    }
  }

  return {
    units,
    pdfCandidates,
    docxSummaries,
    fileParseReports,
  };
}

export async function unpackAsasFiles(
  files: Array<{ originalname: string; buffer: Buffer; mimetype: string }>,
  knownClasses: string[],
  rosters: ClassRoster[],
  targetClassName?: string
): Promise<{
  asasEntries: ExtractedAsasScoreEntry[];
  unstructuredCandidates: Array<{
    fileName: string;
    buffer?: Buffer;
    mimeType?: string;
    rawText?: string;
  }>;
  fileParseReports: Array<{ fileName: string; ok: boolean; summary: string; details: string[] }>;
  expandedFileNames: string[];
}> {
  const asasEntries: ExtractedAsasScoreEntry[] = [];
  const unstructuredCandidates: Array<{
    fileName: string;
    buffer?: Buffer;
    mimeType?: string;
    rawText?: string;
  }> = [];
  const fileParseReports: Array<{ fileName: string; ok: boolean; summary: string; details: string[] }> = [];

  const expandedAsasFiles: Array<{ originalname: string; buffer: Buffer; mimetype: string }> = [];
  for (const file of files) {
    const sniffedTop = await sniffFileKind(file.originalname, file.buffer, file.mimetype);
    if (sniffedTop.kind === 'zip') {
      try {
        const zip = await JSZip.loadAsync(file.buffer);
        let unpackedCount = 0;
        for (const [entryPath, entry] of Object.entries(zip.files)) {
          if (entry.dir) continue;
          if (entryPath.includes('__MACOSX') || entryPath.split('/').pop()?.startsWith('._')) continue;
          const ext = entryPath.split('.').pop()?.toLowerCase() ?? '';
          if (!['xlsx', 'xls', 'csv', 'docx', 'pdf'].includes(ext)) continue;
          const buf = await entry.async('nodebuffer');
          expandedAsasFiles.push({
            originalname: `${file.originalname} → ${entryPath}`,
            buffer: buf,
            mimetype: '',
          });
          unpackedCount++;
        }
        if (unpackedCount === 0) {
          fileParseReports.push({
            fileName: file.originalname,
            ok: false,
            summary: 'Arsip ZIP tidak berisi file Excel, CSV, Word, atau PDF',
            details: [],
          });
        }
      } catch (err) {
        fileParseReports.push({
          fileName: file.originalname,
          ok: false,
          summary: `Gagal membuka arsip ZIP ASAS: ${err instanceof Error ? err.message : 'Format rusak'}`,
          details: [],
        });
      }
    } else {
      expandedAsasFiles.push(file);
    }
  }

  for (const file of expandedAsasFiles) {
    try {
      const sniffed = await sniffFileKind(file.originalname, file.buffer, file.mimetype);
      if (sniffed.kind === 'xlsx' || sniffed.kind === 'xls' || sniffed.kind === 'csv') {
        const res = extractAsasEntriesFromSpreadsheet(
          file.buffer,
          file.originalname,
          sniffed.kind,
          rosters,
          targetClassName
        );
        asasEntries.push(...res.entries);
        fileParseReports.push({
          fileName: file.originalname,
          ok: res.entries.length > 0,
          summary: res.summary,
          details: [
            `Format: ${sniffed.kind.toUpperCase()}`,
            `Total nilai ASAS terbaca: ${res.entries.length}`,
          ],
        });
      } else if (sniffed.kind === 'docx') {
        const parsed = await parseDocxDetailed(file.buffer, file.originalname);
        const extracted = extractAsasEntriesFromDocx(parsed, rosters, targetClassName);
        if (extracted.length > 0) {
          asasEntries.push(...extracted);
          const docClassHint =
            targetClassName ?? extractClassFromText(parsed.rawText.slice(0, 800), knownClasses);
          fileParseReports.push({
            fileName: file.originalname,
            ok: true,
            summary: `Berhasil membaca ${extracted.length} nilai ASAS dari tabel Word`,
            details: [docClassHint ? `Kelas: ${docClassHint}` : 'Kelas dicocokkan dari daftar nama'],
          });
        } else if (parsed.rawText.trim().length > 0) {
          unstructuredCandidates.push({
            fileName: file.originalname,
            rawText: parsed.rawText,
          });
          fileParseReports.push({
            fileName: file.originalname,
            ok: true,
            summary: 'Dokumen Word Nilai ASAS siap diekstrak',
            details: [],
          });
        } else {
          fileParseReports.push({
            fileName: file.originalname,
            ok: false,
            summary: 'Dokumen Word kosong atau tidak berisi daftar nilai ASAS',
            details: [],
          });
        }
      } else if (sniffed.kind === 'pdf') {
        unstructuredCandidates.push({
          fileName: file.originalname,
          buffer: file.buffer,
          mimeType: 'application/pdf',
        });
        fileParseReports.push({
          fileName: file.originalname,
          ok: true,
          summary: `File PDF Nilai ASAS siap dibaca (${Math.round(file.buffer.length / 1024)} KB)`,
          details: [],
        });
      } else {
        fileParseReports.push({
          fileName: file.originalname,
          ok: false,
          summary: 'Format file Nilai ASAS tidak didukung',
          details: ['Gunakan file Excel (.xlsx/.xls), CSV, Word (.docx), PDF, atau ZIP.'],
        });
      }
    } catch (err) {
      fileParseReports.push({
        fileName: file.originalname,
        ok: false,
        summary: `Gagal membaca file ASAS: ${err instanceof Error ? err.message : 'Format rusak'}`,
        details: [],
      });
    }
  }

  return {
    asasEntries,
    unstructuredCandidates,
    fileParseReports,
    expandedFileNames: expandedAsasFiles.map((f) => f.originalname),
  };
}
