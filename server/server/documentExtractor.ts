import AdmZip from 'adm-zip';
import mammoth from 'mammoth';
import * as XLSX from 'xlsx';
import crypto from 'crypto';
import { GoogleGenAI, Type } from '@google/genai';
import {
  ClassAssessment,
  ClassRoster,
  StudentAssessment,
  SubmissionItem,
  TemplateSchema,
  TimestampCandidate,
  UploadedFileReport,
} from '../shared/types.js';
import type { RubricDefinition } from '../shared/rubricTypes.js';
import {
  evaluateStudentDeadlineRules,
  formatNowWIB,
  normalizeDateToWIB,
} from './wibDeadlineEngine.js';

export interface ExtractAndGradeInput {
  files: Array<{ originalname: string; buffer: Buffer }>;
  rosters: ClassRoster[];
  templateMeta: TemplateSchema | null;
  existingAssessments: Record<string, ClassAssessment>;
  isSupplemental: boolean;
  targetClassName?: string;
  rubric?: RubricDefinition | null;
  onProgress?: (done: number, total: number, message: string) => void;
}

export interface ExtractAndGradeOutput {
  assessments: Record<string, ClassAssessment>;
  fileReports: UploadedFileReport[];
  unmatchedSubmissions: SubmissionItem[];
}

interface RawExtractedEntry {
  rawStudentName: string;
  rawClassName: string;
  infographicNumber: 1 | 2 | 3;
  themeTitle: string;
  linkUrl: string;
  linkType: 'google_drive' | 'canva' | 'direct_file' | 'other_url' | 'none';
  rawTimestampText: string;
  inlineTextSnippet: string;
  embeddedImageBuffer?: Buffer;
  embeddedImageMime?: string;
  sourceFileName: string;
}

// ---------------------------------------------------------------------------
// 1. Multi-Key Gemini Rotation Helper
// ---------------------------------------------------------------------------

function getConfiguredGeminiKeys(): string[] {
  const keys: string[] = [];
  const primary = process.env.GEMINI_API_KEY;
  if (primary) {
    for (const part of primary.split(/[,;\s]+/)) {
      const k = part.trim();
      if (k && !keys.includes(k)) keys.push(k);
    }
  }
  for (let i = 1; i <= 20; i++) {
    const extra = process.env[`GEMINI_API_KEY_${i}`];
    if (extra && !keys.includes(extra.trim())) {
      keys.push(extra.trim());
    }
  }
  return keys;
}

let keyCursor = 0;

async function callGeminiWithKeyRotation<T>(
  fn: (ai: GoogleGenAI) => Promise<T>
): Promise<T> {
  const keys = getConfiguredGeminiKeys();
  if (keys.length === 0) {
    throw new Error('GEMINI_API_KEY belum diatur di environment server.');
  }

  let lastErr: any = null;
  for (let attempt = 0; attempt < keys.length; attempt++) {
    const idx = (keyCursor + attempt) % keys.length;
    const key = keys[idx];
    try {
      const ai = new GoogleGenAI({ apiKey: key });
      const res = await fn(ai);
      keyCursor = (idx + 1) % keys.length;
      return res;
    } catch (err: any) {
      lastErr = err;
      const msg = String(err?.message || '').toLowerCase();
      const status = err?.status;
      if (
        status === 429 ||
        status === 403 ||
        msg.includes('quota') ||
        msg.includes('rate limit') ||
        msg.includes('resource exhausted') ||
        msg.includes('429')
      ) {
        continue;
      }
      throw err;
    }
  }
  throw lastErr || new Error('Seluruh kuota GEMINI_API_KEY sedang habis/limit.');
}

// ---------------------------------------------------------------------------
// 2. Link Detection & Remote Fetching (Google Drive, Canva, Direct Images)
// ---------------------------------------------------------------------------

function classifyUrl(url: string): RawExtractedEntry['linkType'] {
  const lower = url.toLowerCase();
  if (lower.includes('drive.google.com') || lower.includes('docs.google.com')) {
    return 'google_drive';
  }
  if (lower.includes('canva.com') || lower.includes('canva.link')) {
    return 'canva';
  }
  if (/\.(png|jpe?g|webp|pdf)(\?|$)/i.test(lower)) {
    return 'direct_file';
  }
  if (/^https?:\/\//i.test(lower)) {
    return 'other_url';
  }
  return 'none';
}

function extractGoogleDriveFileId(url: string): string | null {
  const patterns = [
    /\/file\/d\/([a-zA-Z0-9_-]{15,})/,
    /\/d\/([a-zA-Z0-9_-]{15,})/,
    /[?&]id=([a-zA-Z0-9_-]{15,})/,
    /\/folders\/([a-zA-Z0-9_-]{15,})/,
  ];
  for (const p of patterns) {
    const m = url.match(p);
    if (m?.[1]) return m[1];
  }
  return null;
}

interface RemoteArtifactResult {
  accessible: boolean;
  lockReason?: string;
  detectedTimestampWIB?: string;
  detectedTimestampEpochMs?: number;
  imageBuffer?: Buffer;
  imageMime?: string;
  extractedText?: string;
  canonicalUrl: string;
}

async function fetchGoogleDriveArtifact(url: string): Promise<RemoteArtifactResult> {
  const fileId = extractGoogleDriveFileId(url);
  if (!fileId) {
    return {
      accessible: false,
      lockReason: 'Format tautan Google Drive tidak valid atau ID file tidak ditemukan.',
      canonicalUrl: url,
    };
  }

  if (url.includes('/folders/')) {
    try {
      const resp = await fetch(url, {
        headers: { 'User-Agent': 'Mozilla/5.0' },
        redirect: 'follow',
      });
      const html = await resp.text();
      if (
        html.includes('ServiceLogin') ||
        html.includes('accounts.google.com') ||
        html.includes('Request access') ||
        html.includes('Minta akses')
      ) {
        return {
          accessible: false,
          lockReason: 'Folder Google Drive terkunci (memerlukan izin akses / privat).',
          canonicalUrl: url,
        };
      }
      return {
        accessible: true,
        extractedText: `Folder Google Drive terbuka (ID: ${fileId}).`,
        canonicalUrl: url,
      };
    } catch {
      return {
        accessible: false,
        lockReason: 'Gagal menjangkau folder Google Drive.',
        canonicalUrl: url,
      };
    }
  }

  // 1. Cek metadata halaman view untuk mendeteksi status akses & timestamp upload
  let detectedTimestampWIB: string | undefined;
  let detectedTimestampEpochMs: number | undefined;
  try {
    const viewUrl = `https://drive.google.com/file/d/${fileId}/view`;
    const metaResp = await fetch(viewUrl, {
      headers: { 'User-Agent': 'Mozilla/5.0' },
      redirect: 'follow',
    });
    const finalUrl = metaResp.url || viewUrl;
    const html = await metaResp.text();

    if (
      finalUrl.includes('accounts.google.com') ||
      html.includes('ServiceLogin') ||
      html.includes('Request access') ||
      html.includes('Minta akses') ||
      html.includes('You need access')
    ) {
      return {
        accessible: false,
        lockReason: 'Link Google Drive terkunci / belum dibuka akses publiknya.',
        canonicalUrl: url,
      };
    }

    const dateMatch = html.match(
      /(\d{1,2}\s+(?:Jan|Feb|Mar|Apr|Mei|May|Jun|Jul|Agu|Aug|Sep|Okt|Oct|Nov|Des|Dec)[a-z]*\s+202\d(?:\s+\d{1,2}[:.]\d{2})?)/i
    );
    if (dateMatch?.[1]) {
      const parsed = normalizeDateToWIB(dateMatch[1]);
      if (parsed) {
        detectedTimestampWIB = parsed.formattedWIB;
        detectedTimestampEpochMs = parsed.epochMs;
      }
    }
  } catch {
    // Lanjut coba unduh langsung via uc?export=download
  }

  // 2. Unduh konten file (gambar / PDF) atau thumbnail resolusi tinggi dari Google Drive
  try {
    const downloadUrl = `https://drive.google.com/uc?export=download&id=${fileId}`;
    const dlResp = await fetch(downloadUrl, {
      headers: { 'User-Agent': 'Mozilla/5.0' },
      redirect: 'follow',
    });
    const contentType = (dlResp.headers.get('content-type') || '').toLowerCase();
    const buf = Buffer.from(await dlResp.arrayBuffer());

    if (contentType.startsWith('image/') && buf.length > 500) {
      return {
        accessible: true,
        detectedTimestampWIB,
        detectedTimestampEpochMs,
        imageBuffer: buf,
        imageMime: contentType.split(';')[0],
        canonicalUrl: url,
      };
    }

    if (contentType.includes('pdf') && buf.length > 500) {
      return {
        accessible: true,
        detectedTimestampWIB,
        detectedTimestampEpochMs,
        imageBuffer: buf,
        imageMime: 'application/pdf',
        canonicalUrl: url,
      };
    }

    // Fallback: ambil thumbnail HD dari endpoint Drive thumbnail
    const thumbUrl = `https://drive.google.com/thumbnail?id=${fileId}&sz=w1600`;
    const thumbResp = await fetch(thumbUrl, {
      headers: { 'User-Agent': 'Mozilla/5.0' },
      redirect: 'follow',
    });
    const thumbMime = (thumbResp.headers.get('content-type') || '').toLowerCase();
    const thumbBuf = Buffer.from(await thumbResp.arrayBuffer());
    if (thumbMime.startsWith('image/') && thumbBuf.length > 1000) {
      return {
        accessible: true,
        detectedTimestampWIB,
        detectedTimestampEpochMs,
        imageBuffer: thumbBuf,
        imageMime: thumbMime.split(';')[0],
        canonicalUrl: url,
      };
    }

    if (
      dlResp.url.includes('accounts.google.com') ||
      buf.toString('utf8', 0, Math.min(buf.length, 4000)).includes('ServiceLogin')
    ) {
      return {
        accessible: false,
        lockReason: 'File Google Drive terkunci (akses ditolak).',
        canonicalUrl: url,
      };
    }

    return {
      accessible: true,
      detectedTimestampWIB,
      detectedTimestampEpochMs,
      extractedText: `File Google Drive terbuka (ID: ${fileId}, tipe: ${contentType || 'dokumen'}).`,
      canonicalUrl: url,
    };
  } catch (err: any) {
    return {
      accessible: false,
      lockReason: `Gagal mengunduh file Google Drive: ${err?.message || 'network error'}`,
      canonicalUrl: url,
    };
  }
}

async function fetchCanvaArtifact(url: string): Promise<RemoteArtifactResult> {
  try {
    const resp = await fetch(url, {
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/126.0.0.0 Safari/537.36',
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      },
      redirect: 'follow',
    });

    const finalUrl = resp.url || url;
    const html = await resp.text();

    if (
      resp.status === 401 ||
      resp.status === 403 ||
      resp.status === 404 ||
      html.includes('You don’t have access') ||
      html.includes("You don't have access") ||
      html.includes('Private design') ||
      html.includes('Desain pribadi')
    ) {
      return {
        accessible: false,
        lockReason: 'Link Canva terkunci / privat atau desain tidak ditemukan.',
        canonicalUrl: finalUrl,
      };
    }

    const titleMatch = html.match(/<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)["']/i);
    const descMatch = html.match(
      /<meta[^>]+property=["']og:description["'][^>]+content=["']([^"']+)["']/i
    );
    const ogImgMatch = html.match(
      /<meta[^>]+property=["']og:image["'][^>]+content=["']([^"']+)["']/i
    );

    const title = titleMatch?.[1] || '';
    const desc = descMatch?.[1] || '';
    const ogImageUrl = ogImgMatch?.[1]?.replace(/&amp;/g, '&');

    let imageBuffer: Buffer | undefined;
    let imageMime: string | undefined;

    if (ogImageUrl && ogImageUrl.startsWith('http')) {
      try {
        const imgResp = await fetch(ogImageUrl, {
          headers: { 'User-Agent': 'Mozilla/5.0' },
        });
        const mime = (imgResp.headers.get('content-type') || '').toLowerCase();
        const buf = Buffer.from(await imgResp.arrayBuffer());
        if (mime.startsWith('image/') && buf.length > 1000) {
          imageBuffer = buf;
          imageMime = mime.split(';')[0];
        }
      } catch {
        // Abaikan jika pratinjau og:image tidak terunduh, tetap pakai metadata judul/deskripsi
      }
    }

    return {
      accessible: true,
      imageBuffer,
      imageMime,
      extractedText: [
        title ? `Judul Desain Canva: ${title}` : '',
        desc ? `Deskripsi Canva: ${desc}` : '',
        `URL Canva: ${finalUrl}`,
      ]
        .filter(Boolean)
        .join(' | '),
      canonicalUrl: finalUrl,
    };
  } catch (err: any) {
    return {
      accessible: false,
      lockReason: `Link Canva tidak dapat dibuka: ${err?.message || 'gagal terhubung'}`,
      canonicalUrl: url,
    };
  }
}

async function fetchDirectUrlArtifact(url: string): Promise<RemoteArtifactResult> {
  try {
    const resp = await fetch(url, {
      headers: { 'User-Agent': 'Mozilla/5.0' },
      redirect: 'follow',
    });
    if (!resp.ok) {
      return {
        accessible: false,
        lockReason: `Tautan mengembalikan status HTTP ${resp.status}.`,
        canonicalUrl: url,
      };
    }
    const mime = (resp.headers.get('content-type') || '').toLowerCase();
    const buf = Buffer.from(await resp.arrayBuffer());
    if ((mime.startsWith('image/') || mime.includes('pdf')) && buf.length > 500) {
      return {
        accessible: true,
        imageBuffer: buf,
        imageMime: mime.split(';')[0],
        canonicalUrl: url,
      };
    }
    const textSnippet = buf.toString('utf8', 0, Math.min(buf.length, 4000)).replace(/<[^>]+>/g, ' ');
    return {
      accessible: true,
      extractedText: textSnippet.slice(0, 1200),
      canonicalUrl: url,
    };
  } catch (err: any) {
    return {
      accessible: false,
      lockReason: `Tautan gagal diakses: ${err?.message || 'error'}`,
      canonicalUrl: url,
    };
  }
}

// ---------------------------------------------------------------------------
// 3. Document Parsing (DOCX with Embedded Hyperlinks & Images, XLSX, PDF, ZIP, IMG)
// ---------------------------------------------------------------------------

function extractHyperlinksFromDocxBuffer(buffer: Buffer): Array<{ text: string; url: string }> {
  const results: Array<{ text: string; url: string }> = [];
  try {
    const zip = new AdmZip(buffer);
    const relsEntry = zip.getEntry('word/_rels/document.xml.rels');
    const docEntry = zip.getEntry('word/document.xml');
    if (!relsEntry || !docEntry) return results;

    const relsXml = relsEntry.getData().toString('utf8');
    const docXml = docEntry.getData().toString('utf8');

    const relMap = new Map<string, string>();
    const relRegex = /<Relationship[^>]+Id=["']([^"']+)["'][^>]+Target=["']([^"']+)["'][^>]*>/gi;
    let m: RegExpExecArray | null;
    while ((m = relRegex.exec(relsXml)) !== null) {
      relMap.set(m[1], m[2].replace(/&amp;/g, '&'));
    }

    const linkRegex = /<w:hyperlink[^>]+r:id=["']([^"']+)["'][^>]*>([\s\S]*?)<\/w:hyperlink>/gi;
    while ((m = linkRegex.exec(docXml)) !== null) {
      const rId = m[1];
      const innerXml = m[2];
      const targetUrl = relMap.get(rId);
      if (!targetUrl || !targetUrl.startsWith('http')) continue;
      const textParts: string[] = [];
      const tRegex = /<w:t[^>]*>([\s\S]*?)<\/w:t>/gi;
      let tm: RegExpExecArray | null;
      while ((tm = tRegex.exec(innerXml)) !== null) {
        textParts.push(tm[1]);
      }
      results.push({
        text: textParts.join('').trim(),
        url: targetUrl,
      });
    }
  } catch {
    // Abaikan jika struktur XML tidak standar
  }
  return results;
}

function extractEmbeddedImagesFromDocx(
  buffer: Buffer
): Array<{ name: string; buffer: Buffer; mime: string }> {
  const images: Array<{ name: string; buffer: Buffer; mime: string }> = [];
  try {
    const zip = new AdmZip(buffer);
    for (const entry of zip.getEntries()) {
      if (!entry.entryName.startsWith('word/media/')) continue;
      const lower = entry.entryName.toLowerCase();
      let mime = '';
      if (lower.endsWith('.png')) mime = 'image/png';
      else if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) mime = 'image/jpeg';
      else if (lower.endsWith('.webp')) mime = 'image/webp';
      if (!mime) continue;
      const data = entry.getData();
      if (data.length > 1500) {
        images.push({ name: entry.entryName, buffer: data, mime });
      }
    }
  } catch {
    // Abaikan
  }
  return images;
}

function guessClassFromFileName(fileName: string, rosters: ClassRoster[]): string {
  const upper = fileName.toUpperCase();
  for (const r of rosters) {
    const cls = r.className.toUpperCase();
    const compact = cls.replace(/[^A-Z0-9]/g, '');
    if (upper.includes(cls) || upper.replace(/[^A-Z0-9]/g, '').includes(compact)) {
      return r.className;
    }
  }
  const m = upper.match(/\b(X|XI|XII|10|11|12)\s*[-_.]?\s*([A-Z0-9]{1,3})\b/);
  if (m) {
    const grade = m[1] === '10' ? 'X' : m[1] === '11' ? 'XI' : m[1] === '12' ? 'XII' : m[1];
    return `${grade}-${m[2]}`;
  }
  return '';
}

function guessInfographicNumber(text: string): 1 | 2 | 3 {
  const lower = text.toLowerCase();
  if (/\b(?:infografis|tugas|bab|ke)?\s*3\b|\bketiga\b|\biii\b/.test(lower)) return 3;
  if (/\b(?:infografis|tugas|bab|ke)?\s*2\b|\bkedua\b|\bii\b/.test(lower)) return 2;
  return 1;
}

async function parseSingleFileToEntries(
  fileName: string,
  buffer: Buffer,
  rosters: ClassRoster[],
  defaultClassName?: string
): Promise<RawExtractedEntry[]> {
  const lower = fileName.toLowerCase();
  const guessedClass = defaultClassName || guessClassFromFileName(fileName, rosters);
  const guessedInf = guessInfographicNumber(fileName);

  // 1. Arsip ZIP -> bongkar semua file di dalamnya secara rekursif
  if (lower.endsWith('.zip')) {
    const zip = new AdmZip(buffer);
    const out: RawExtractedEntry[] = [];
    for (const entry of zip.getEntries()) {
      if (entry.isDirectory) continue;
      const baseName = entry.entryName.split('/').pop() || entry.entryName;
      if (baseName.startsWith('.') || baseName.startsWith('__MACOSX')) continue;
      const subEntries = await parseSingleFileToEntries(
        baseName,
        entry.getData(),
        rosters,
        guessedClass
      );
      out.push(...subEntries);
    }
    return out;
  }

  // 2. File Gambar Langsung (JPEG, PNG, WEBP)
  if (/\.(png|jpe?g|webp)$/i.test(lower)) {
    const mime = lower.endsWith('.png')
      ? 'image/png'
      : lower.endsWith('.webp')
        ? 'image/webp'
        : 'image/jpeg';
    const cleanStem = fileName
      .replace(/\.[^.]+$/, '')
      .replace(/[_-]+/g, ' ')
      .trim();
    return [
      {
        rawStudentName: cleanStem,
        rawClassName: guessedClass,
        infographicNumber: guessedInf,
        themeTitle: cleanStem,
        linkUrl: '',
        linkType: 'none',
        rawTimestampText: '',
        inlineTextSnippet: `File gambar langsung: ${fileName}`,
        embeddedImageBuffer: buffer,
        embeddedImageMime: mime,
        sourceFileName: fileName,
      },
    ];
  }

  // 3. File PDF Langsung
  if (lower.endsWith('.pdf')) {
    const cleanStem = fileName
      .replace(/\.[^.]+$/, '')
      .replace(/[_-]+/g, ' ')
      .trim();
    const rawText = buffer.toString('latin1');
    const urls = Array.from(
      new Set(rawText.match(/https?:\/\/[^\s)>\]"'\\]+/gi) || [])
    );

    if (urls.length > 0) {
      return urls.map((u) => ({
        rawStudentName: cleanStem,
        rawClassName: guessedClass,
        infographicNumber: guessedInf,
        themeTitle: cleanStem,
        linkUrl: u,
        linkType: classifyUrl(u),
        rawTimestampText: '',
        inlineTextSnippet: `Tautan diekstrak dari PDF ${fileName}`,
        sourceFileName: fileName,
      }));
    }

    return [
      {
        rawStudentName: cleanStem,
        rawClassName: guessedClass,
        infographicNumber: guessedInf,
        themeTitle: cleanStem,
        linkUrl: '',
        linkType: 'none',
        rawTimestampText: '',
        inlineTextSnippet: `Dokumen PDF tugas: ${fileName}`,
        embeddedImageBuffer: buffer,
        embeddedImageMime: 'application/pdf',
        sourceFileName: fileName,
      },
    ];
  }

  // 4. File Spreadsheet (.xlsx, .xls, .csv)
  if (/\.(xlsx|xls|csv)$/i.test(lower)) {
    const wb = XLSX.read(buffer, { type: 'buffer' });
    const entries: RawExtractedEntry[] = [];
    for (const sheetName of wb.SheetNames) {
      const sheet = wb.Sheets[sheetName];
      const rows = XLSX.utils.sheet_to_json<any[]>(sheet, { header: 1, defval: '' });
      const sheetClass = guessClassFromFileName(sheetName, rosters) || guessedClass;

      for (let r = 0; r < rows.length; r++) {
        const row = rows[r];
        if (!Array.isArray(row)) continue;
        const rowStr = row.map((c) => String(c ?? '').trim()).join(' | ');
        const urlMatch = rowStr.match(/https?:\/\/[^\s|"'<>]+/i);

        // Cek juga hyperlink cell tersembunyi di sheet
        let cellLink = urlMatch?.[0] || '';
        if (!cellLink) {
          for (let c = 0; c < row.length; c++) {
            const addr = XLSX.utils.encode_cell({ r, c });
            const cellObj = sheet[addr];
            if (cellObj?.l?.Target && String(cellObj.l.Target).startsWith('http')) {
              cellLink = String(cellObj.l.Target);
              break;
            }
          }
        }

        const candidateName = row
          .map((c) => String(c ?? '').trim())
          .find(
            (val) =>
              val.length >= 3 &&
              !/^\d+$/.test(val) &&
              !val.startsWith('http') &&
              !/^(no|nama|kelas|link|tanggal|waktu|skor|nilai)$/i.test(val)
          );

        if (candidateName && (cellLink || row.some((c) => String(c).length > 15))) {
          const tsMatch = rowStr.match(
            /(\d{1,2}[\/\-]\d{1,2}[\/\-]202\d(?:\s+\d{1,2}[:.]\d{2})?|\d{1,2}\s+[A-Za-z]+\s+202\d(?:\s+\d{1,2}[:.]\d{2})?)/
          );
          entries.push({
            rawStudentName: candidateName,
            rawClassName: sheetClass,
            infographicNumber: guessInfographicNumber(rowStr) || guessedInf,
            themeTitle: candidateName,
            linkUrl: cellLink,
            linkType: cellLink ? classifyUrl(cellLink) : 'none',
            rawTimestampText: tsMatch?.[1] || '',
            inlineTextSnippet: rowStr.slice(0, 400),
            sourceFileName: fileName,
          });
        }
      }
    }
    return entries;
  }

  // 5. File Word (.docx) & Teks (.txt)
  let plainText = '';
  let embeddedHyperlinks: Array<{ text: string; url: string }> = [];
  let embeddedImages: Array<{ name: string; buffer: Buffer; mime: string }> = [];

  if (lower.endsWith('.docx')) {
    const rawRes = await mammoth.extractRawText({ buffer });
    plainText = rawRes.value || '';
    embeddedHyperlinks = extractHyperlinksFromDocxBuffer(buffer);
    embeddedImages = extractEmbeddedImagesFromDocx(buffer);
  } else {
    plainText = buffer.toString('utf8');
  }

  const lines = plainText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  const entries: RawExtractedEntry[] = [];
  const usedUrls = new Set<string>();

  // 5a. Proses hyperlink tersembunyi di balik teks/nama pada DOCX
  for (const hl of embeddedHyperlinks) {
    if (usedUrls.has(hl.url)) continue;
    usedUrls.add(hl.url);
    const contextLine =
      lines.find((l) => hl.text && l.toLowerCase().includes(hl.text.toLowerCase())) || hl.text;
    const tsMatch = contextLine.match(
      /(\d{1,2}[\/\-]\d{1,2}[\/\-]202\d(?:\s+\d{1,2}[:.]\d{2})?|\d{1,2}\s+[A-Za-z]+\s+202\d(?:\s+\d{1,2}[:.]\d{2})?)/
    );
    entries.push({
      rawStudentName: hl.text || contextLine,
      rawClassName: guessedClass,
      infographicNumber: guessInfographicNumber(contextLine) || guessedInf,
      themeTitle: hl.text || fileName,
      linkUrl: hl.url,
      linkType: classifyUrl(hl.url),
      rawTimestampText: tsMatch?.[1] || '',
      inlineTextSnippet: contextLine.slice(0, 400),
      sourceFileName: fileName,
    });
  }

  // 5b. Proses baris-baris yang mengandung URL langsung (Drive, Canva, dll.)
  for (const line of lines) {
    const urlsInLine = line.match(/https?:\/\/[^\s)>\]"'<>]+/gi) || [];
    for (const url of urlsInLine) {
      if (usedUrls.has(url)) continue;
      usedUrls.add(url);

      const withoutUrl = line.replace(url, '').replace(/^[\d.)\-\s]+/, '').trim();
      const tsMatch = line.match(
        /(\d{1,2}[\/\-]\d{1,2}[\/\-]202\d(?:\s+\d{1,2}[:.]\d{2})?|\d{1,2}\s+[A-Za-z]+\s+202\d(?:\s+\d{1,2}[:.]\d{2})?)/
      );

      entries.push({
        rawStudentName: withoutUrl || fileName.replace(/\.[^.]+$/, ''),
        rawClassName: guessedClass,
        infographicNumber: guessInfographicNumber(line) || guessedInf,
        themeTitle: withoutUrl || fileName,
        linkUrl: url,
        linkType: classifyUrl(url),
        rawTimestampText: tsMatch?.[1] || '',
        inlineTextSnippet: line.slice(0, 400),
        sourceFileName: fileName,
      });
    }
  }

  // 5c. Jika DOCX tidak berisi link tetapi berisi gambar infografis tertanam (JPEG/PNG)
  if (entries.length === 0 && embeddedImages.length > 0) {
    const cleanStem = fileName.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ').trim();
    const headerStudent =
      lines.find((l) => /nama\s*:/i.test(l))?.replace(/.*nama\s*:\s*/i, '').trim() || cleanStem;

    embeddedImages.forEach((img, idx) => {
      entries.push({
        rawStudentName: headerStudent,
        rawClassName: guessedClass,
        infographicNumber: idx === 0 ? 1 : idx === 1 ? 2 : 3,
        themeTitle: cleanStem,
        linkUrl: '',
        linkType: 'none',
        rawTimestampText: '',
        inlineTextSnippet: `Gambar tertanam dalam ${fileName} (${img.name})`,
        embeddedImageBuffer: img.buffer,
        embeddedImageMime: img.mime,
        sourceFileName: fileName,
      });
    });
  }

  return entries;
}

// ---------------------------------------------------------------------------
// 4. Student & Class Matching Helper
// ---------------------------------------------------------------------------

function normalizeNameTokens(name: string): string[] {
  return name
    .toLowerCase()
    .replace(/[^a-z\s]/g, ' ')
    .split(/\s+/)
    .filter((t) => t.length >= 2);
}

function findBestStudentMatch(
  rawText: string,
  preferredClass: string,
  rosters: ClassRoster[]
): { className: string; studentName: string } | null {
  const candidateTokens = normalizeNameTokens(rawText);
  if (candidateTokens.length === 0) return null;

  const orderedRosters = preferredClass
    ? [
        ...rosters.filter((r) => r.className.toLowerCase() === preferredClass.toLowerCase()),
        ...rosters.filter((r) => r.className.toLowerCase() !== preferredClass.toLowerCase()),
      ]
    : rosters;

  let bestScore = 0;
  let bestMatch: { className: string; studentName: string } | null = null;

  for (const r of orderedRosters) {
    const isPreferred =
      preferredClass && r.className.toLowerCase() === preferredClass.toLowerCase();
    for (const st of r.students) {
      const stTokens = normalizeNameTokens(st.name);
      if (stTokens.length === 0) continue;

      let overlap = 0;
      for (const tok of stTokens) {
        if (candidateTokens.includes(tok)) overlap++;
      }
      if (overlap === 0) continue;

      const ratio = overlap / stTokens.length;
      const weighted = ratio + (isPreferred ? 0.25 : 0);

      if (ratio >= 0.5 && weighted > bestScore) {
        bestScore = weighted;
        bestMatch = { className: r.className, studentName: st.name };
      }
    }
  }

  return bestMatch;
}

// ---------------------------------------------------------------------------
// 5. AI Visual & Content Grading via Gemini
// ---------------------------------------------------------------------------

async function gradeArtifactWithGemini(params: {
  studentName: string;
  infographicNumber: 1 | 2 | 3;
  themeTitle: string;
  textContext: string;
  imageBuffer?: Buffer;
  imageMime?: string;
  rubric?: RubricDefinition | null;
}): Promise<{
  score: number;
  detectedTheme: string;
  summaryNote: string;
}> {
  const {
    studentName,
    infographicNumber,
    themeTitle,
    textContext,
    imageBuffer,
    imageMime,
    rubric,
  } = params;

  const rubricInstruction = rubric
    ? `Gunakan rubrik khusus "${rubric.title}" dengan kriteria:\n${rubric.criteria
        .map((c) => `- ${c.name} (bobot ${c.weight}%): ${c.description}`)
        .join('\n')}`
    : `Gunakan standar penilaian infografis SKI (rentang 80–95 untuk karya yang layak, meliputi orisinalitas desain, kreativitas tata letak, dan kesesuaian materi SKI).`;

  const prompt = [
    `Anda adalah guru Sejarah Kebudayaan Islam (SKI) yang menilai tugas Infografis ke-${infographicNumber} milik siswa: ${studentName}.`,
    rubricInstruction,
    `Judul/konteks awal: ${themeTitle || '-'}`,
    `Informasi tambahan: ${textContext || '-'}`,
    `Berikan nilai angka bulat antara 80 sampai 95 apabila karya sesuai dan terbaca, identifikasi tema/topik infografisnya, dan tuliskan catatan evaluasi singkat dalam Bahasa Indonesia.`,
  ].join('\n\n');

  return callGeminiWithKeyRotation(async (ai) => {
    const parts: any[] = [{ text: prompt }];
    if (imageBuffer && imageMime) {
      parts.push({
        inlineData: {
          mimeType: imageMime,
          data: imageBuffer.toString('base64'),
        },
      });
    }

    const response = await ai.models.generateContent({
      model: 'gemini-2.5-flash',
      contents: [{ role: 'user', parts }],
      config: {
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            score: { type: Type.INTEGER },
            detectedTheme: { type: Type.STRING },
            summaryNote: { type: Type.STRING },
          },
          required: ['score', 'detectedTheme', 'summaryNote'],
        },
      },
    });

    const parsed = JSON.parse(response.text || '{}');
    const rawScore = Number(parsed.score ?? 85);
    const clamped = Math.max(0, Math.min(100, Math.round(rawScore)));

    return {
      score: clamped,
      detectedTheme: String(parsed.detectedTheme || themeTitle || `Infografis ${infographicNumber}`),
      summaryNote: String(parsed.summaryNote || 'Dinilai otomatis berdasarkan isi infografis.'),
    };
  });
}

// ---------------------------------------------------------------------------
// 6. Main Orchestrator: extractAndGradeSubmissions
// ---------------------------------------------------------------------------

export async function extractAndGradeSubmissions(
  input: ExtractAndGradeInput
): Promise<ExtractAndGradeOutput> {
  const {
    files,
    rosters,
    templateMeta,
    existingAssessments,
    targetClassName,
    rubric,
    onProgress,
  } = input;

  const workingAssessments: Record<string, ClassAssessment> = {};
  for (const [k, v] of Object.entries(existingAssessments || {})) {
    workingAssessments[k] = {
      ...v,
      students: v.students.map((s) => ({
        ...s,
        submissions: [...(s.submissions || [])],
      })),
    };
  }

  for (const r of rosters) {
    if (!workingAssessments[r.className]) {
      workingAssessments[r.className] = {
        className: r.className,
        homeroomTeacher: r.homeroomTeacher ?? templateMeta?.homeroomTeacher,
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
        templateMeta: templateMeta ?? r.templateMeta,
        updatedAtWIB: formatNowWIB(),
        sourceDocs: [],
      };
    }
  }

  const fileReports: UploadedFileReport[] = [];
  const unmatchedSubmissions: SubmissionItem[] = [];
  const seenUrlsAcrossWorkspace = new Set<string>();

  for (const cls of Object.values(workingAssessments)) {
    for (const st of cls.students) {
      for (const sub of st.submissions) {
        if (sub.linkUrl) seenUrlsAcrossWorkspace.add(sub.linkUrl.trim().toLowerCase());
      }
    }
  }

  const allEntries: RawExtractedEntry[] = [];
  for (const f of files) {
    try {
      const extracted = await parseSingleFileToEntries(
        f.originalname,
        f.buffer,
        rosters,
        targetClassName
      );
      allEntries.push(...extracted);
      fileReports.push({
        id: `rep_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`,
        fileName: f.originalname,
        role: input.isSupplemental ? 'supplemental' : 'assignment',
        status: extracted.length > 0 ? 'success' : 'warning',
        summary:
          extracted.length > 0
            ? `Terdeteksi ${extracted.length} entri tugas/tautan.`
            : 'Tidak ditemukan tautan atau gambar tugas di dalam file ini.',
        uploadedAtWIB: formatNowWIB(),
      });
    } catch (err: any) {
      fileReports.push({
        id: `rep_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`,
        fileName: f.originalname,
        role: input.isSupplemental ? 'supplemental' : 'assignment',
        status: 'error',
        summary: err?.message || 'Gagal mengekstrak dokumen.',
        uploadedAtWIB: formatNowWIB(),
      });
    }
  }

  const totalEntries = allEntries.length;
  const touchedStudents = new Set<string>();

  for (let idx = 0; idx < allEntries.length; idx++) {
    const entry = allEntries[idx];
    onProgress?.(
      idx,
      Math.max(1, totalEntries),
      `Memeriksa ${entry.rawStudentName || entry.sourceFileName} (${idx + 1}/${totalEntries})...`
    );

    const matched = findBestStudentMatch(
      `${entry.rawStudentName} ${entry.inlineTextSnippet}`,
      entry.rawClassName || targetClassName || '',
      rosters
    );

    let remoteResult: RemoteArtifactResult | null = null;
    if (entry.linkUrl) {
      if (entry.linkType === 'google_drive') {
        remoteResult = await fetchGoogleDriveArtifact(entry.linkUrl);
      } else if (entry.linkType === 'canva') {
        remoteResult = await fetchCanvaArtifact(entry.linkUrl);
      } else if (entry.linkType === 'direct_file' || entry.linkType === 'other_url') {
        remoteResult = await fetchDirectUrlArtifact(entry.linkUrl);
      }
    }

    const normalizedUrlKey = entry.linkUrl.trim().toLowerCase();
    const isDuplicateLink =
      Boolean(normalizedUrlKey) && seenUrlsAcrossWorkspace.has(normalizedUrlKey);
    if (normalizedUrlKey) {
      seenUrlsAcrossWorkspace.add(normalizedUrlKey);
    }

    const timestampCandidates: TimestampCandidate[] = [];
    let resolvedWIB = '';
    let resolvedEpochMs: number | undefined;
    let timestampSource = 'Tidak terdeteksi';
    let timestampConfidence: 'high' | 'medium' | 'low' = 'low';

    if (remoteResult?.detectedTimestampWIB) {
      resolvedWIB = remoteResult.detectedTimestampWIB;
      resolvedEpochMs = remoteResult.detectedTimestampEpochMs;
      timestampSource = 'Metadata Google Drive (WIB)';
      timestampConfidence = 'high';
      timestampCandidates.push({
        source: 'drive_metadata',
        rawText: remoteResult.detectedTimestampWIB,
        normalizedWIB: remoteResult.detectedTimestampWIB,
        confidence: 'high',
      });
    } else if (entry.rawTimestampText) {
      const parsed = normalizeDateToWIB(entry.rawTimestampText);
      if (parsed) {
        resolvedWIB = parsed.formattedWIB;
        resolvedEpochMs = parsed.epochMs;
        timestampSource = 'Dokumen Rekap (WIB)';
        timestampConfidence = 'medium';
        timestampCandidates.push({
          source: 'document_text',
          rawText: entry.rawTimestampText,
          normalizedWIB: parsed.formattedWIB,
          confidence: 'medium',
        });
      }
    }

    // Jika file gambar langsung diunggah oleh guru tanpa stempel waktu eksternal,
    // gunakan waktu upload saat ini agar tidak otomatis hangus karena kosong.
    if (!resolvedWIB && entry.embeddedImageBuffer && !entry.linkUrl) {
      const nowWib = formatNowWIB();
      const parsedNow = normalizeDateToWIB(nowWib);
      resolvedWIB = nowWib;
      resolvedEpochMs = parsedNow?.epochMs ?? Date.now();
      timestampSource = 'Waktu Unggah File Langsung (WIB)';
      timestampConfidence = 'medium';
    }

    let originalScore = 0;
    let zeroReason = '';
    let detectedTheme = entry.themeTitle || `Infografis ${entry.infographicNumber}`;
    let evaluationNote = '';

    if (isDuplicateLink) {
      originalScore = 0;
      zeroReason = 'Tautan duplikat / identik dengan kiriman lain.';
      evaluationNote = zeroReason;
    } else if (entry.linkUrl && remoteResult && !remoteResult.accessible) {
      originalScore = 0;
      zeroReason = remoteResult.lockReason || 'Tautan terkunci atau tidak dapat diakses.';
      evaluationNote = zeroReason;
    } else {
      const imgBuf = remoteResult?.imageBuffer || entry.embeddedImageBuffer;
      const imgMime = remoteResult?.imageMime || entry.embeddedImageMime;
      const extraText = [entry.inlineTextSnippet, remoteResult?.extractedText]
        .filter(Boolean)
        .join('\n');

      const graded = await gradeArtifactWithGemini({
        studentName: matched?.studentName || entry.rawStudentName || 'Siswa',
        infographicNumber: entry.infographicNumber,
        themeTitle: detectedTheme,
        textContext: extraText,
        imageBuffer: imgBuf,
        imageMime: imgMime,
        rubric,
      });

      originalScore = graded.score;
      detectedTheme = graded.detectedTheme;
      evaluationNote = graded.summaryNote;
    }

    const previewImg = remoteResult?.imageBuffer || entry.embeddedImageBuffer;
    const previewMime = remoteResult?.imageMime || entry.embeddedImageMime;
    const visualPreviewDataUrl =
      previewImg &&
      previewMime &&
      previewMime.startsWith('image/') &&
      previewImg.length < 350_000
        ? `data:${previewMime};base64,${previewImg.toString('base64')}`
        : undefined;

    const submissionItem: SubmissionItem = {
      id: `sub_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`,
      infographicNumber: entry.infographicNumber,
      rawStudentName: entry.rawStudentName,
      rawClassName: entry.rawClassName,
      matchedStudentName: matched?.studentName,
      matchedClassName: matched?.className,
      linkUrl: entry.linkUrl || '',
      linkType: entry.linkType,
      workType:
        entry.linkType === 'google_drive'
          ? 'Link Google Drive'
          : entry.linkType === 'canva'
            ? 'Link Canva'
            : entry.embeddedImageMime === 'application/pdf'
              ? 'File PDF'
              : entry.embeddedImageBuffer
                ? 'Gambar (PNG/JPEG)'
                : 'Tautan / Dokumen',
      sourceFileName: entry.sourceFileName,
      uploadDateWIB: resolvedWIB,
      uploadEpochMs: resolvedEpochMs,
      timestampSource,
      timestampConfidence,
      timestampCandidates: timestampCandidates.length > 0 ? timestampCandidates : undefined,
      originalScore,
      finalScore: originalScore,
      themeTitle: detectedTheme,
      evaluationNote,
      zeroReason: zeroReason || undefined,
      deadlineCategory: 'on_time',
      visualPreviewDataUrl,
    };

    if (matched && workingAssessments[matched.className]) {
      const clsObj = workingAssessments[matched.className];
      const stIdx = clsObj.students.findIndex(
        (s) => s.name.toLowerCase() === matched.studentName.toLowerCase()
      );
      if (stIdx !== -1) {
        clsObj.students[stIdx].submissions.push(submissionItem);
        touchedStudents.add(`${matched.className}::${matched.studentName}`);
      } else {
        unmatchedSubmissions.push(submissionItem);
      }
    } else {
      unmatchedSubmissions.push(submissionItem);
    }
  }

  // Hitung ulang aturan batas waktu WIB & rata-rata ATS/Rapor untuk semua siswa yang terdampak
  for (const key of touchedStudents) {
    const [clsName, stName] = key.split('::');
    const clsObj = workingAssessments[clsName];
    if (!clsObj) continue;
    const stIdx = clsObj.students.findIndex((s) => s.name === stName);
    if (stIdx === -1) continue;
    const st = clsObj.students[stIdx];
    clsObj.students[stIdx] = evaluateStudentDeadlineRules(
      st,
      st.submissions,
      st.asasScore
    );
  }

  onProgress?.(totalEntries, Math.max(1, totalEntries), 'Penilaian selesai.');

  return {
    assessments: workingAssessments,
    fileReports,
    unmatchedSubmissions,
  };
}
