import * as XLSX from 'xlsx';
import JSZip from 'jszip';
import mammoth from 'mammoth';
import type {
  ClassRoster,
  StudentEntry,
  TemplateSchema,
  UploadedFileReport,
} from '../../shared/types.ts';

export interface ExtractedLinkItem {
  url: string;
  label?: string;
  kind: 'google_drive_folder' | 'google_drive_file' | 'canva' | 'other';
  sourceName: string;
}

export function canonicalClassKey(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/^kelas\s*[:\-]?\s*/i, '')
    .replace(/[^a-z0-9]/g, '');
}

export function normalizeClassLabel(raw: string): string {
  return raw
    .replace(/^(?:kelas\s*)?[:\-]+\s*/i, '')
    .replace(/^kelas\s+/i, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function classifyUrlKind(rawUrl: string): ExtractedLinkItem['kind'] {
  const u = rawUrl.trim().toLowerCase();
  if (u.includes('drive.google.com/drive/folders') || u.includes('drive.google.com/open?id=') && u.includes('folder')) {
    return 'google_drive_folder';
  }
  if (u.includes('drive.google.com') || u.includes('docs.google.com')) {
    return 'google_drive_file';
  }
  if (u.includes('canva.com')) {
    return 'canva';
  }
  return 'other';
}

export function extractUrlsFromText(text: string): string[] {
  if (!text) return [];
  const matches = text.match(/https?:\/\/[^\s<>"')\]]+/gi) || [];
  const cleaned = matches
    .map((u) => u.replace(/[.,;!?]+$/g, '').trim())
    .filter(Boolean);
  return Array.from(new Set(cleaned));
}

function parseNumericScore(raw: unknown): number | null {
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    return raw >= 0 && raw <= 100 ? Math.round(raw * 100) / 100 : null;
  }
  const str = String(raw ?? '').trim();
  if (!str) return null;
  const fracMatch = str.match(/^(\d+(?:[.,]\d+)?)\s*\/\s*100$/);
  const candidate = fracMatch ? fracMatch[1] : str;
  const normalized = candidate.replace(',', '.');
  if (!/^\d+(?:\.\d+)?$/.test(normalized)) return null;
  const val = Number(normalized);
  if (!Number.isFinite(val) || val < 0 || val > 100) return null;
  return Math.round(val * 100) / 100;
}

function formatNowWIB(): string {
  try {
    const formatter = new Intl.DateTimeFormat('id-ID', {
      timeZone: 'Asia/Jakarta',
      day: 'numeric',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    });
    return `${formatter.format(new Date())} WIB`;
  } catch {
    return `${new Date().toLocaleDateString('id-ID')} WIB`;
  }
}

interface RawFileUnit {
  name: string;
  size: number;
  buffer: ArrayBuffer;
  ext: string;
}

const SUPPORTED_DOC_EXTS = ['xlsx', 'xls', 'csv', 'docx', 'pdf', 'txt'];
const SUPPORTED_IMG_EXTS = ['jpg', 'jpeg', 'png', 'webp'];

async function flattenFilesRecursively(files: File[]): Promise<RawFileUnit[]> {
  const result: RawFileUnit[] = [];

  for (const file of files) {
    const ext = file.name.split('.').pop()?.toLowerCase() || '';
    const buf = await file.arrayBuffer();

    if (ext === 'zip') {
      try {
        const zip = await JSZip.loadAsync(buf);
        for (const [entryPath, entry] of Object.entries(zip.files)) {
          if (entry.dir) continue;
          if (entryPath.includes('__MACOSX') || entryPath.split('/').pop()?.startsWith('._')) {
            continue;
          }
          const entryExt = entryPath.split('.').pop()?.toLowerCase() || '';
          if ([...SUPPORTED_DOC_EXTS, ...SUPPORTED_IMG_EXTS].includes(entryExt)) {
            const entryBuf = await entry.async('arraybuffer');
            result.push({
              name: `${file.name} → ${entryPath}`,
              size: entryBuf.byteLength,
              buffer: entryBuf,
              ext: entryExt,
            });
          }
        }
      } catch (err) {
        console.warn('Gagal membaca zip client-side:', err);
      }
    } else {
      result.push({
        name: file.name,
        size: file.size,
        buffer: buf,
        ext,
      });
    }
  }

  return result;
}

async function extractDocxHyperlinks(zip: JSZip, xmlDoc: Document): Promise<ExtractedLinkItem[]> {
  const links: ExtractedLinkItem[] = [];
  const relsEntry = zip.file('word/_rels/document.xml.rels');
  const relMap = new Map<string, string>();

  if (relsEntry) {
    const relsXml = await relsEntry.async('string');
    const parser = new DOMParser();
    const relsDoc = parser.parseFromString(relsXml, 'text/xml');
    const relationships = Array.from(relsDoc.getElementsByTagName('Relationship'));
    for (const rel of relationships) {
      const id = rel.getAttribute('Id');
      const target = rel.getAttribute('Target');
      if (id && target && /^https?:\/\//i.test(target)) {
        relMap.set(id, target.trim());
      }
    }
  }

  const hyperlinks = Array.from(xmlDoc.getElementsByTagName('w:hyperlink'));
  for (const hl of hyperlinks) {
    const rId = hl.getAttribute('r:id') || hl.getAttribute('id');
    const url = rId ? relMap.get(rId) : undefined;
    const label = hl.textContent?.replace(/\s+/g, ' ').trim() || undefined;
    if (url) {
      links.push({
        url,
        label,
        kind: classifyUrlKind(url),
        sourceName: 'docx_hyperlink',
      });
    }
  }

  const plainUrls = extractUrlsFromText(xmlDoc.documentElement?.textContent || '');
  for (const u of plainUrls) {
    if (!links.some((item) => item.url === u)) {
      links.push({
        url: u,
        kind: classifyUrlKind(u),
        sourceName: 'docx_text',
      });
    }
  }

  return links;
}

/**
 * Client-side parser for student roster & template files (.xlsx, .xls, .csv, .docx, .pdf, .zip).
 * Acts as an instant offline/network fallback if the backend endpoint is unreachable.
 */
export async function parseRosterFilesClientSide(files: File[]): Promise<{
  rosters: ClassRoster[];
  templateMeta: TemplateSchema | null;
  reports: UploadedFileReport[];
  extractedLinks: ExtractedLinkItem[];
}> {
  const flattened = await flattenFilesRecursively(files);
  const classStudentsMap = new Map<
    string,
    { displayName: string; homeroomTeacher?: string; students: StudentEntry[] }
  >();
  let mergedTemplate: TemplateSchema | null = null;
  const reports: UploadedFileReport[] = [];
  const extractedLinks: ExtractedLinkItem[] = [];
  const now = formatNowWIB();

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

  for (const item of flattened) {
    const fileClasses = new Set<string>();
    let fileStudentsCount = 0;
    const details: string[] = [];

    try {
      if (['xlsx', 'xls', 'csv'].includes(item.ext)) {
        const workbook = XLSX.read(item.buffer, { type: 'array' });
        for (const sheetName of workbook.SheetNames) {
          const sheet = workbook.Sheets[sheetName];
          const rows = XLSX.utils.sheet_to_json<any[]>(sheet, { header: 1, defval: '' });
          if (!rows.length) continue;

          // Collect hyperlinks embedded in Excel cells
          for (const [cellAddr, cellObj] of Object.entries(sheet as Record<string, any>)) {
            if (cellAddr.startsWith('!')) continue;
            const targetUrl = cellObj?.l?.Target;
            if (typeof targetUrl === 'string' && /^https?:\/\//i.test(targetUrl)) {
              extractedLinks.push({
                url: targetUrl.trim(),
                label: String(cellObj?.v ?? '').trim() || undefined,
                kind: classifyUrlKind(targetUrl),
                sourceName: item.name,
              });
            }
          }

          let headerIdx = -1;
          let nameCol = -1;
          let noCol = -1;
          let nisCol = -1;
          let classCol = -1;
          let asasCol = -1;

          for (let r = 0; r < Math.min(rows.length, 25); r++) {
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

          let sheetClassContext =
            /^sheet\d*$/i.test(sheetName) || /^lembar/i.test(sheetName) ? '' : sheetName;
          let homeroomTeacher: string | undefined;

          const topLimit = headerIdx === -1 ? Math.min(rows.length, 10) : headerIdx;
          for (let r = 0; r < topLimit; r++) {
            const cells = rows[r].map((v) => String(v ?? '').trim());
            for (let c = 0; c < cells.length; c++) {
              const cell = cells[c];
              if (/^kelas\b/i.test(cell)) {
                const inline = cell.match(/^kelas\s*[:\-]\s*(.+)$/i);
                const val = inline ? inline[1] : cells[c + 1] ?? '';
                if (val.trim()) sheetClassContext = normalizeClassLabel(val);
              }
              if (/^wali\s*kelas\b/i.test(cell)) {
                const inline = cell.match(/^wali\s*kelas\s*[:\-]\s*(.+)$/i);
                const val = inline ? inline[1] : cells[c + 1] ?? '';
                const cleanVal = val.replace(/^[:\-]\s*/, '').trim();
                if (cleanVal) homeroomTeacher = cleanVal;
              }
            }
          }

          if (!sheetClassContext) {
            const fnMatch = item.name.match(/kelas[_\-\s]*([A-Za-z0-9]+(?:[_\-\s][0-9]+)?)/i);
            if (fnMatch) sheetClassContext = normalizeClassLabel(fnMatch[1].replace(/_/g, ' '));
          }

          if (headerIdx === -1) {
            nameCol = rows[0].length > 1 ? 1 : 0;
            headerIdx = 0;
          }

          let currentClass = sheetClassContext || 'Kelas Umum';
          let sheetStudents = 0;

          for (let r = headerIdx + 1; r < rows.length; r++) {
            const row = rows[r].map((v) => String(v ?? '').trim());
            if (!row.some(Boolean)) continue;

            for (const cellVal of row) {
              for (const u of extractUrlsFromText(cellVal)) {
                extractedLinks.push({
                  url: u,
                  kind: classifyUrlKind(u),
                  sourceName: item.name,
                });
              }
            }

            if (classCol !== -1 && row[classCol]) {
              const colVal = normalizeClassLabel(row[classCol]);
              if (colVal) currentClass = colVal;
            }

            const rawName = row[nameCol] ?? '';
            if (!rawName || rawName.length < 2) continue;
            if (/^(nama|siswa|keterangan|rata|jumlah|total)/i.test(rawName)) continue;

            const noVal = noCol !== -1 ? parseInt(row[noCol], 10) : undefined;
            const nisVal = nisCol !== -1 ? row[nisCol] : undefined;
            const rawAsas = asasCol !== -1 ? row[asasCol] : undefined;
            const initialAsasScore = rawAsas ? parseNumericScore(rawAsas) : null;

            addStudent(
              currentClass,
              {
                no: Number.isFinite(noVal) ? noVal : undefined,
                name: rawName,
                nis: nisVal,
                initialAsasScore,
              },
              homeroomTeacher
            );

            fileClasses.add(currentClass);
            fileStudentsCount++;
            sheetStudents++;
          }

          if (sheetStudents > 0) {
            details.push(`Lembar "${sheetName}": ${sheetStudents} siswa (Kelas ${currentClass}).`);
          }
        }
      } else if (item.ext === 'docx') {
        const zip = await JSZip.loadAsync(item.buffer);
        const docXmlEntry = zip.file('word/document.xml');
        if (docXmlEntry) {
          const xmlText = await docXmlEntry.async('string');
          const parser = new DOMParser();
          const xmlDoc = parser.parseFromString(xmlText, 'text/xml');

          const docLinks = await extractDocxHyperlinks(zip, xmlDoc);
          for (const l of docLinks) {
            extractedLinks.push({ ...l, sourceName: item.name });
          }

          let detectedClass = '';
          let detectedHomeroom = '';

          const paragraphs = Array.from(xmlDoc.getElementsByTagName('w:p'));
          for (const p of paragraphs.slice(0, 15)) {
            const pText = p.textContent?.trim() || '';
            const matchClass = pText.match(/kelas\s*[:\-]\s*(.+)/i);
            if (matchClass) detectedClass = normalizeClassLabel(matchClass[1]);
            const matchWali = pText.match(/wali\s*kelas\s*[:\-]\s*(.+)/i);
            if (matchWali) detectedHomeroom = matchWali[1].replace(/^[:\-]\s*/, '').trim();
          }

          if (!detectedClass) {
            const fnMatch = item.name.match(/kelas[_\-\s]*([A-Za-z0-9]+(?:[_\-\s][0-9]+)?)/i);
            if (fnMatch) detectedClass = normalizeClassLabel(fnMatch[1].replace(/_/g, ' '));
          }
          if (!detectedClass) detectedClass = 'Kelas Umum';

          const tables = Array.from(xmlDoc.getElementsByTagName('w:tbl'));
          let docxStudents = 0;

          for (const tbl of tables) {
            const rows = Array.from(tbl.getElementsByTagName('w:tr'));
            if (rows.length < 2) continue;

            let nameColIdx = 1;
            let nisColIdx = -1;
            let noColIdx = 0;

            const headerCells = Array.from(rows[0].getElementsByTagName('w:tc')).map(
              (c) => c.textContent?.trim().toLowerCase() || ''
            );

            const foundName = headerCells.findIndex((c) => c.includes('nama'));
            if (foundName !== -1) {
              nameColIdx = foundName;
              noColIdx = headerCells.findIndex((c) => c === 'no' || c === 'no.');
              nisColIdx = headerCells.findIndex((c) => c.includes('nis'));
            }

            for (let r = 1; r < rows.length; r++) {
              const cells = Array.from(rows[r].getElementsByTagName('w:tc')).map(
                (c) => c.textContent?.trim() || ''
              );
              if (cells.length === 0) continue;

              const rawName = cells[nameColIdx] || '';
              if (!rawName || rawName.length < 2) continue;
              if (/^(nama|siswa|no|nomor|jumlah|total|rata)/i.test(rawName)) continue;

              const noVal = noColIdx !== -1 ? parseInt(cells[noColIdx], 10) : undefined;
              const nisVal = nisColIdx !== -1 ? cells[nisColIdx] : undefined;

              addStudent(
                detectedClass,
                {
                  no: Number.isFinite(noVal) ? noVal : undefined,
                  name: rawName,
                  nis: nisVal,
                },
                detectedHomeroom || undefined
              );

              fileClasses.add(detectedClass);
              fileStudentsCount++;
              docxStudents++;
            }
          }

          if (docxStudents > 0) {
            details.push(`Dokumen Word: ${docxStudents} siswa terdeteksi di kelas ${detectedClass}.`);
          } else {
            try {
              const { value: rawText } = await mammoth.extractRawText({ arrayBuffer: item.buffer });
              for (const u of extractUrlsFromText(rawText)) {
                extractedLinks.push({
                  url: u,
                  kind: classifyUrlKind(u),
                  sourceName: item.name,
                });
              }
              const lines = rawText
                .split('\n')
                .map((l) => l.trim())
                .filter(Boolean);
              for (const line of lines) {
                const lineMatch = line.match(/^\d+[\.\)]\s+([A-Za-z\s'\.]{3,})/);
                if (lineMatch) {
                  const studentName = lineMatch[1].trim();
                  if (studentName.length > 2 && !/^(nama|kelas|wali)/i.test(studentName)) {
                    addStudent(detectedClass, { name: studentName }, detectedHomeroom || undefined);
                    fileClasses.add(detectedClass);
                    fileStudentsCount++;
                  }
                }
              }
              if (fileStudentsCount > 0) {
                details.push(`Ekstraksi teks Word: ${fileStudentsCount} siswa terdeteksi.`);
              }
            } catch {
              // ignore mammoth error
            }
          }
          if (docLinks.length > 0) {
            details.push(`Tautan/hyperlink terdeteksi di Word: ${docLinks.length} tautan.`);
          }
        }
      } else if (item.ext === 'pdf') {
        try {
          const pdfjs = await import('pdfjs-dist');
          const loadingTask = pdfjs.getDocument({ data: new Uint8Array(item.buffer) });
          const pdf = await loadingTask.promise;
          let pdfText = '';

          for (let p = 1; p <= pdf.numPages; p++) {
            const page = await pdf.getPage(p);
            const content = await page.getTextContent();
            const pageStrings = content.items.map((it: any) => it.str || '').join(' ');
            pdfText += pageStrings + '\n';

            try {
              const annotations = await page.getAnnotations();
              for (const ann of annotations as any[]) {
                if (typeof ann?.url === 'string' && /^https?:\/\//i.test(ann.url)) {
                  extractedLinks.push({
                    url: ann.url.trim(),
                    label: ann?.title || undefined,
                    kind: classifyUrlKind(ann.url),
                    sourceName: item.name,
                  });
                }
              }
            } catch {
              // ignore annotation errors
            }
          }

          for (const u of extractUrlsFromText(pdfText)) {
            extractedLinks.push({
              url: u,
              kind: classifyUrlKind(u),
              sourceName: item.name,
            });
          }

          let detectedClass = 'Kelas Umum';
          const classMatch = pdfText.match(/kelas\s*[:\-]\s*([A-Za-z0-9\s\-]+)/i);
          if (classMatch) detectedClass = normalizeClassLabel(classMatch[1]);

          const lines = pdfText
            .split(/[\r\n]+/)
            .map((l) => l.trim())
            .filter(Boolean);
          for (const line of lines) {
            const match = line.match(
              /(?:^|\s)(\d{1,2})[\.\s]+([A-Za-z\s'\.\-]{3,40})(?:\s+(\d{4,10}))?/
            );
            if (match) {
              const name = match[2].trim();
              if (name && !/^(nama|nomor|no|siswa|kelas|ujian|tahun)/i.test(name)) {
                addStudent(detectedClass, {
                  no: parseInt(match[1], 10),
                  name,
                  nis: match[3],
                });
                fileClasses.add(detectedClass);
                fileStudentsCount++;
              }
            }
          }
          if (fileStudentsCount > 0) {
            details.push(`Dokumen PDF: ${fileStudentsCount} siswa terdeteksi (Kelas ${detectedClass}).`);
          }
        } catch (pdfErr) {
          console.warn('PDF client parsing skipped:', pdfErr);
        }
      } else if (item.ext === 'txt') {
        const textContent = new TextDecoder().decode(item.buffer);
        for (const u of extractUrlsFromText(textContent)) {
          extractedLinks.push({
            url: u,
            kind: classifyUrlKind(u),
            sourceName: item.name,
          });
        }
      }

      reports.push({
        id: crypto.randomUUID(),
        fileName: item.name,
        fileSize: item.size,
        fileType: item.ext.toUpperCase(),
        role: 'roster_template',
        status: fileStudentsCount > 0 ? 'success' : 'error',
        summary:
          fileStudentsCount > 0
            ? `Berhasil membaca ${fileStudentsCount} siswa secara lokal di browser.`
            : 'Tidak ditemukan tabel daftar siswa dalam file.',
        details,
        classesDetected: Array.from(fileClasses),
        studentsDetected: fileStudentsCount,
        uploadedAtWIB: now,
      });
    } catch (err: any) {
      reports.push({
        id: crypto.randomUUID(),
        fileName: item.name,
        fileSize: item.size,
        fileType: item.ext.toUpperCase(),
        role: 'roster_template',
        status: 'error',
        summary: 'Gagal membaca format file di browser.',
        details: [err?.message || 'Format tidak didukung.'],
        classesDetected: [],
        studentsDetected: 0,
        uploadedAtWIB: now,
      });
    }
  }

  const rosters: ClassRoster[] = Array.from(classStudentsMap.values()).map((c) => ({
    className: c.displayName,
    homeroomTeacher: c.homeroomTeacher,
    templateMeta: mergedTemplate ?? undefined,
    students: c.students.sort((a, b) => a.no - b.no),
  }));

  return {
    rosters,
    templateMeta: mergedTemplate,
    reports,
    extractedLinks,
  };
}

/**
 * Client-side parser for ASAS score files (.xlsx, .xls, .csv, .docx, .pdf, .zip).
 */
export async function parseAsasFilesClientSide(files: File[]): Promise<{
  scores: Array<{ name: string; score: number; className?: string }>;
  reports: UploadedFileReport[];
}> {
  const flattened = await flattenFilesRecursively(files);
  const scores: Array<{ name: string; score: number; className?: string }> = [];
  const reports: UploadedFileReport[] = [];
  const now = formatNowWIB();

  for (const item of flattened) {
    let count = 0;
    const details: string[] = [];

    try {
      if (['xlsx', 'xls', 'csv'].includes(item.ext)) {
        const workbook = XLSX.read(item.buffer, { type: 'array' });
        for (const sheetName of workbook.SheetNames) {
          const sheet = workbook.Sheets[sheetName];
          const rows = XLSX.utils.sheet_to_json<any[]>(sheet, { header: 1, defval: '' });
          if (!rows.length) continue;

          let nameCol = -1;
          let scoreCol = -1;
          let headerIdx = -1;

          for (let r = 0; r < Math.min(rows.length, 25); r++) {
            const row = rows[r].map((v) => String(v ?? '').trim().toLowerCase());
            const foundName = row.findIndex((c) => c.includes('nama') || c === 'siswa');
            const foundScore = row.findIndex(
              (c) => c.includes('asas') || c.includes('nilai') || c.includes('skor')
            );
            if (foundName !== -1 && foundScore !== -1 && foundName !== foundScore) {
              nameCol = foundName;
              scoreCol = foundScore;
              headerIdx = r;
              break;
            }
          }

          if (nameCol !== -1 && scoreCol !== -1) {
            let sheetCount = 0;
            for (let r = headerIdx + 1; r < rows.length; r++) {
              const row = rows[r];
              const name = String(row[nameCol] ?? '').trim();
              const score = parseNumericScore(row[scoreCol]);
              if (name && score !== null) {
                scores.push({ name, score, className: sheetName });
                count++;
                sheetCount++;
              }
            }
            if (sheetCount > 0) {
              details.push(`Lembar "${sheetName}": ${sheetCount} nilai ASAS terbaca.`);
            }
          }
        }
      } else if (item.ext === 'docx') {
        const { value: rawText } = await mammoth.extractRawText({ arrayBuffer: item.buffer });
        const lines = rawText
          .split(/[\r\n]+/)
          .map((l) => l.trim())
          .filter(Boolean);
        for (const line of lines) {
          const m = line.match(/^([A-Za-z\s'\.]{3,40})[\s\t\|\-:;]+(\d{1,3}(?:[.,]\d+)?)$/);
          if (m) {
            const name = m[1].replace(/^\d+[\.\)]\s*/, '').trim();
            const score = parseNumericScore(m[2]);
            if (name && score !== null && !/^(nama|kelas|jumlah|rata)/i.test(name)) {
              scores.push({ name, score });
              count++;
            }
          }
        }
        if (count > 0) details.push(`Dokumen Word: ${count} nilai ASAS terbaca.`);
      } else if (item.ext === 'pdf') {
        const pdfjs = await import('pdfjs-dist');
        const loadingTask = pdfjs.getDocument({ data: new Uint8Array(item.buffer) });
        const pdf = await loadingTask.promise;
        let pdfText = '';
        for (let p = 1; p <= pdf.numPages; p++) {
          const page = await pdf.getPage(p);
          const content = await page.getTextContent();
          pdfText += content.items.map((it: any) => it.str || '').join(' ') + '\n';
        }
        const lines = pdfText
          .split(/[\r\n]+/)
          .map((l) => l.trim())
          .filter(Boolean);
        for (const line of lines) {
          const m = line.match(
            /(?:^|\s)\d{1,2}[\.\s]+([A-Za-z\s'\.\-]{3,35})\s+(\d{1,3}(?:[.,]\d+)?)(?:\s|$)/
          );
          if (m) {
            const name = m[1].trim();
            const score = parseNumericScore(m[2]);
            if (name && score !== null && !/^(nama|kelas|jumlah|rata)/i.test(name)) {
              scores.push({ name, score });
              count++;
            }
          }
        }
        if (count > 0) details.push(`Dokumen PDF: ${count} nilai ASAS terbaca.`);
      }

      reports.push({
        id: crypto.randomUUID(),
        fileName: item.name,
        fileSize: item.size,
        fileType: item.ext.toUpperCase(),
        role: 'asas',
        status: count > 0 ? 'success' : 'error',
        summary:
          count > 0
            ? `Berhasil mengekstrak ${count} nilai ASAS di browser.`
            : 'Tidak ada kolom nilai ASAS yang cocok.',
        details,
        classesDetected: [],
        studentsDetected: count,
        uploadedAtWIB: now,
      });
    } catch (err: any) {
      reports.push({
        id: crypto.randomUUID(),
        fileName: item.name,
        fileSize: item.size,
        fileType: item.ext.toUpperCase(),
        role: 'asas',
        status: 'error',
        summary: 'Gagal membaca file ASAS di browser.',
        details: [err?.message || 'Error parsing.'],
        classesDetected: [],
        studentsDetected: 0,
        uploadedAtWIB: now,
      });
    }
  }

  return { scores, reports };
}
