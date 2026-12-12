import dns from 'node:dns/promises';
import net from 'node:net';
import JSZip from 'jszip';
import { parseWibTimestamp } from './deadlineEngine.ts';
import {
  getRotatedReadyGeminiKeys,
  markGeminiKeyInvalid,
  markGeminiKeyRateLimited,
} from './geminiKeyManager.ts';

export interface FetchedLinkContent {
  status: 'verified' | 'restricted' | 'broken' | 'unverified';
  accessStatus?: 'verified' | 'locked_private' | 'not_found_404' | 'broken_empty';
  note: string;
  contentType: 'image' | 'pdf' | 'gdrive' | 'canva' | 'url';
  mimeType?: string;
  buffer?: Buffer;
  extractedText?: string;
  title?: string;
  previewImageBuffer?: Buffer;
  previewImageMimeType?: string;
  nestedFiles?: Array<{ name: string; buffer: Buffer; mimeType: string; date?: Date }>;
  finalUrl: string;
  lastModifiedWIB?: string | null;
  lastModifiedRaw?: string | null;
  createdTimeWIB?: string | null;
  createdTimeRaw?: string | null;
  gdriveFileId?: string;
  isFolder?: boolean;
  needsUrlContextFallback?: boolean;
}

const MAX_DOWNLOAD_BYTES = 15 * 1024 * 1024;
const FETCH_TIMEOUT_MS = 7000;

export type LinkFetchCache = Map<string, Promise<FetchedLinkContent>>;

export function createLinkFetchCache(): LinkFetchCache {
  return new Map();
}

function isPrivateIp(ip: string): boolean {
  if (!ip) return true;
  const clean = ip.replace(/^::ffff:/i, '');
  if (net.isIPv4(clean)) {
    const parts = clean.split('.').map(Number);
    if (parts.length !== 4 || parts.some((n) => Number.isNaN(n))) return true;
    const [a, b] = parts;
    if (a === 10 || a === 127 || a === 0) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    return false;
  }
  if (net.isIPv6(ip)) {
    const lower = ip.toLowerCase();
    if (
      lower === '::1' ||
      lower === '::' ||
      lower.startsWith('fe80:') ||
      lower.startsWith('fc') ||
      lower.startsWith('fd')
    ) {
      return true;
    }
    return false;
  }
  return true;
}

export async function validateSafeExternalUrl(rawUrl: string): Promise<URL> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new Error('Format tautan URL tidak valid.');
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Hanya tautan http/https yang diizinkan.');
  }

  const host = parsed.hostname.toLowerCase();
  if (
    !host ||
    host === 'localhost' ||
    host.endsWith('.local') ||
    host.endsWith('.internal')
  ) {
    throw new Error('Host tautan internal tidak diizinkan.');
  }

  if (net.isIP(host)) {
    if (isPrivateIp(host)) {
      throw new Error('Alamat IP privat atau lokal tidak diizinkan.');
    }
    return parsed;
  }

  let records: Array<{ address: string }>;
  try {
    records = await dns.lookup(host, { all: true });
  } catch (err: any) {
    const netErr = new Error(
      `Gagal mencari host tautan di DNS/jaringan (${err?.code ?? err?.message ?? 'DNS error'}).`
    ) as Error & { isNetworkError?: boolean };
    netErr.isNetworkError = true;
    throw netErr;
  }
  if (!records.length || records.some((r) => isPrivateIp(r.address))) {
    throw new Error('Host tautan mengarah ke alamat jaringan privat.');
  }

  return parsed;
}

async function safeFetch(
  rawUrl: string,
  maxRedirects = 3
): Promise<{ response: Response; finalUrl: string; buffer: Buffer }> {
  let currentUrl = rawUrl;

  for (let i = 0; i <= maxRedirects; i++) {
    const parsed = await validateSafeExternalUrl(currentUrl);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);

    try {
      const response = await fetch(parsed.toString(), {
        method: 'GET',
        redirect: 'manual',
        signal: controller.signal,
        headers: {
          'User-Agent':
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
          Accept: 'text/html,application/xhtml+xml,application/pdf,image/*,*/*;q=0.8',
          'Accept-Language': 'id-ID,id;q=0.9,en-US;q=0.8,en;q=0.7',
        },
      });

      if (
        response.status >= 300 &&
        response.status < 400 &&
        response.headers.get('location')
      ) {
        const nextLocation = response.headers.get('location')!;
        currentUrl = new URL(nextLocation, parsed).toString();
        continue;
      }

      const contentLengthHeader = response.headers.get('content-length');
      if (contentLengthHeader && Number(contentLengthHeader) > MAX_DOWNLOAD_BYTES) {
        throw new Error('Ukuran file pada tautan melebihi batas 15 MB.');
      }

      const arr = await response.arrayBuffer();
      if (arr.byteLength > MAX_DOWNLOAD_BYTES) {
        throw new Error('Ukuran file pada tautan melebihi batas 15 MB.');
      }

      return {
        response,
        finalUrl: currentUrl,
        buffer: Buffer.from(arr),
      };
    } finally {
      clearTimeout(timer);
    }
  }

  throw new Error('Terlalu banyak pengalihan (redirect) pada tautan.');
}

function detectMagicMime(buf: Buffer, headerType: string): string {
  if (buf.length >= 4) {
    if (buf[0] === 0x25 && buf[1] === 0x50 && buf[2] === 0x44 && buf[3] === 0x46) {
      return 'application/pdf';
    }
    if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
      return 'image/png';
    }
    if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
      return 'image/jpeg';
    }
    if (buf[0] === 0x50 && buf[1] === 0x4b && buf[2] === 0x03 && buf[3] === 0x04) {
      return 'application/zip';
    }
    if (
      buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
      buf.subarray(8, 12).toString('ascii') === 'WEBP'
    ) {
      return 'image/webp';
    }
  }
  return headerType.split(';')[0].trim().toLowerCase() || 'application/octet-stream';
}

function extractMetaTags(html: string): {
  title: string;
  description: string;
  ogImage: string | null;
  plainText: string;
} {
  const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const ogTitleMatch = html.match(
    /<meta[^>]+(?:property|name)=["']og:title["'][^>]+content=["']([^"']+)["']/i
  );
  const ogDescMatch = html.match(
    /<meta[^>]+(?:property|name)=["'](?:og:description|description)["'][^>]+content=["']([^"']+)["']/i
  );
  const ogImgMatch =
    html.match(/<meta[^>]+(?:property|name)=["']og:image["'][^>]+content=["']([^"']+)["']/i) ??
    html.match(/<meta[^>]+content=["']([^"']+)["'][^>]+(?:property|name)=["']og:image["']/i);

  const plainText = html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 4000);

  return {
    title: decodeHtmlEntities((ogTitleMatch?.[1] ?? titleMatch?.[1] ?? '').trim()),
    description: decodeHtmlEntities((ogDescMatch?.[1] ?? '').trim()),
    ogImage: ogImgMatch?.[1] ? decodeHtmlEntities(ogImgMatch[1].trim()) : null,
    plainText,
  };
}

function decodeHtmlEntities(str: string): string {
  return str
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>');
}

function extractGoogleDriveFileId(url: string): string | null {
  const m1 = url.match(/drive\.google\.com\/file\/d\/([a-zA-Z0-9_-]+)/i);
  if (m1) return m1[1];
  const m2 = url.match(/drive\.google\.com\/open\?id=([a-zA-Z0-9_-]+)/i);
  if (m2) return m2[1];
  const m3 = url.match(/drive\.google\.com\/uc\?[^#]*\bid=([a-zA-Z0-9_-]+)/i);
  if (m3) return m3[1];
  return null;
}

export function extractGoogleDriveFolderId(url: string): string | null {
  const m1 = url.match(/drive\.google\.com\/(?:drive\/(?:u\/\d+\/)?)?folders\/([a-zA-Z0-9_-]+)/i);
  if (m1) return m1[1];
  return null;
}

export function getCanonicalLinkKey(url: string): string {
  const trimmed = url.trim();
  const fileId = extractGoogleDriveFileId(trimmed);
  if (fileId) return `gdrive:file:${fileId}`;
  const folderId = extractGoogleDriveFolderId(trimmed);
  if (folderId) return `gdrive:folder:${folderId}`;
  const doc = extractGoogleDocsOrSlides(trimmed);
  if (doc) return `gdrive:${doc.kind}:${doc.id}`;
  const canvaMatch = trimmed.match(/canva\.com\/design\/([a-zA-Z0-9_-]+)/i);
  if (canvaMatch) return `canva:${canvaMatch[1]}`;
  const canvaSiteMatch = trimmed.match(/(canva\.link\/[a-zA-Z0-9_-]+|[a-zA-Z0-9_-]+\.my\.canva\.site\/[^\s?#]*)/i);
  if (canvaSiteMatch) return `canva:${canvaSiteMatch[1].toLowerCase()}`;

  try {
    const u = new URL(trimmed);
    u.searchParams.delete('usp');
    u.searchParams.delete('utm_source');
    u.searchParams.delete('utm_medium');
    u.searchParams.delete('utm_campaign');
    u.searchParams.delete('utm_content');
    u.searchParams.delete('fbclid');
    u.searchParams.delete('gclid');
    return u.toString().toLowerCase().replace(/\/+$/, '');
  } catch {
    return trimmed.toLowerCase().replace(/\/+$/, '');
  }
}

function extractGoogleDocsOrSlides(url: string): { kind: 'document' | 'presentation'; id: string } | null {
  const docMatch = url.match(/docs\.google\.com\/document\/d\/([a-zA-Z0-9_-]+)/i);
  if (docMatch) return { kind: 'document', id: docMatch[1] };
  const slideMatch = url.match(/docs\.google\.com\/presentation\/d\/([a-zA-Z0-9_-]+)/i);
  if (slideMatch) return { kind: 'presentation', id: slideMatch[1] };
  return null;
}

async function fetchGoogleDriveViaApi(
  id: string,
  isFolder: boolean,
  apiKey: string
): Promise<{
  handled: boolean;
  retryNextKey?: boolean;
  result?: FetchedLinkContent;
}> {
  try {
    const metaUrl = `https://www.googleapis.com/drive/v3/files/${id}?key=${encodeURIComponent(apiKey)}&fields=id,name,mimeType,createdTime,modifiedTime,size,trashed`;
    const res = await fetch(metaUrl, {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    });

    if (res.status === 429) {
      markGeminiKeyRateLimited(apiKey);
      return { handled: false, retryNextKey: true };
    }

    if (res.status === 400 || res.status === 403 || res.status === 401) {
      const errText = await res.text();
      if (
        errText.includes('API_KEY_INVALID') ||
        errText.includes('keyInvalid') ||
        errText.includes('API key not valid') ||
        errText.includes('keyExpired') ||
        errText.includes('API_KEY_SERVICE_BLOCKED') ||
        errText.includes('SERVICE_DISABLED') ||
        errText.includes('accessNotConfigured') ||
        errText.includes('API has not been used')
      ) {
        markGeminiKeyInvalid(apiKey);
        return { handled: false, retryNextKey: true };
      }
      if (
        errText.includes('quotaExceeded') ||
        errText.includes('rateLimitExceeded') ||
        errText.includes('userRateLimitExceeded') ||
        errText.includes('dailyLimitExceeded')
      ) {
        markGeminiKeyRateLimited(apiKey);
        return { handled: false, retryNextKey: true };
      }
      if (res.status === 400) {
        return { handled: false };
      }
      return {
        handled: true,
        result: {
          status: 'restricted',
          accessStatus: 'locked_private',
          note: 'Tautan Google Drive terkunci / privat (403: perlu izin akses).',
          contentType: 'gdrive',
          gdriveFileId: id,
          finalUrl: isFolder ? `https://drive.google.com/drive/folders/${id}` : `https://drive.google.com/file/d/${id}/view`,
        },
      };
    }

    if (res.status === 404) {
      return {
        handled: true,
        result: {
          status: 'broken',
          accessStatus: 'not_found_404',
          note: 'File Google Drive tidak ditemukan / telah dihapus (404).',
          contentType: 'gdrive',
          gdriveFileId: id,
          finalUrl: isFolder ? `https://drive.google.com/drive/folders/${id}` : `https://drive.google.com/file/d/${id}/view`,
        },
      };
    }

    if (!res.ok) {
      return { handled: false, retryNextKey: res.status >= 500 };
    }

    const data = (await res.json()) as {
      id: string;
      name: string;
      mimeType: string;
      createdTime?: string;
      modifiedTime?: string;
      size?: string;
      trashed?: boolean;
    };

    if (data.trashed) {
      return {
        handled: true,
        result: {
          status: 'broken',
          accessStatus: 'not_found_404',
          note: 'File Google Drive berada di kotak sampah (trashed).',
          contentType: 'gdrive',
          gdriveFileId: id,
          finalUrl: isFolder ? `https://drive.google.com/drive/folders/${id}` : `https://drive.google.com/file/d/${id}/view`,
        },
      };
    }

    const createdRaw = data.createdTime ?? null;
    const modifiedRaw = data.modifiedTime ?? null;
    const createdTs = createdRaw ? parseWibTimestamp(new Date(createdRaw)) : null;
    const modifiedTs = modifiedRaw ? parseWibTimestamp(new Date(modifiedRaw)) : null;

    // Folder listing
    if (data.mimeType === 'application/vnd.google-apps.folder' || isFolder) {
      const childrenUrl = `https://www.googleapis.com/drive/v3/files?q='${id}'+in+parents+and+trashed=false&key=${apiKey}&fields=files(id,name,mimeType,createdTime,modifiedTime,size)&pageSize=20`;
      const childRes = await fetch(childrenUrl, {
        headers: { 'User-Agent': 'aistudio-build' },
      });
      if (childRes.ok) {
        const childData = (await childRes.json()) as { files?: Array<any> };
        const files = childData.files ?? [];
        if (files.length === 0) {
          return {
            handled: true,
            result: {
              status: 'broken',
              accessStatus: 'broken_empty',
              note: `Folder Google Drive "${data.name}" kosong (tidak ada file).`,
              contentType: 'gdrive',
              gdriveFileId: id,
              isFolder: true,
              lastModifiedWIB: modifiedTs,
              lastModifiedRaw: modifiedRaw,
              createdTimeWIB: createdTs,
              createdTimeRaw: createdRaw,
              finalUrl: `https://drive.google.com/drive/folders/${id}`,
            },
          };
        }

        const primaryFile =
          files.find((f) => f.mimeType?.startsWith('image/') || f.mimeType === 'application/pdf') ||
          files[0];

        const childCreatedRaw: string | null = primaryFile.createdTime ?? createdRaw;
        const childModifiedRaw: string | null = primaryFile.modifiedTime ?? modifiedRaw;
        const childCreatedTs = childCreatedRaw
          ? parseWibTimestamp(new Date(childCreatedRaw))
          : createdTs;
        const childModifiedTs = childModifiedRaw
          ? parseWibTimestamp(new Date(childModifiedRaw))
          : modifiedTs;

        let childBuffer: Buffer | undefined;
        let childMime = primaryFile.mimeType;

        if (primaryFile.mimeType === 'application/vnd.google-apps.document') {
          const exportUrl = `https://www.googleapis.com/drive/v3/files/${primaryFile.id}/export?mimeType=text/plain&key=${apiKey}`;
          const expRes = await fetch(exportUrl, { headers: { 'User-Agent': 'aistudio-build' } });
          if (expRes.ok) {
            const txt = await expRes.text();
            return {
              handled: true,
              result: {
                status: 'verified',
                accessStatus: 'verified',
                note: `Folder Google Drive memuat dokumen "${primaryFile.name}".`,
                contentType: 'gdrive',
                mimeType: 'text/plain',
                extractedText: txt,
                title: primaryFile.name,
                gdriveFileId: id,
                isFolder: true,
                lastModifiedWIB: childModifiedTs,
                lastModifiedRaw: childModifiedRaw,
                createdTimeWIB: childCreatedTs,
                createdTimeRaw: childCreatedRaw,
                finalUrl: `https://drive.google.com/drive/folders/${id}`,
              },
            };
          }
        }

        try {
          const mediaUrl = `https://www.googleapis.com/drive/v3/files/${primaryFile.id}?alt=media&key=${apiKey}`;
          const mRes = await fetch(mediaUrl, { headers: { 'User-Agent': 'aistudio-build' } });
          if (mRes.ok) {
            const arr = await mRes.arrayBuffer();
            if (arr.byteLength > 0 && arr.byteLength <= MAX_DOWNLOAD_BYTES) {
              childBuffer = Buffer.from(arr);
            }
          }
        } catch {}

        if (!childBuffer) {
          try {
            const thumb = await safeFetch(`https://drive.google.com/thumbnail?id=${primaryFile.id}&sz=w1600`);
            const tm = detectMagicMime(thumb.buffer, thumb.response.headers.get('content-type') ?? '');
            if (tm.startsWith('image/')) {
              childBuffer = thumb.buffer;
              childMime = tm;
            }
          } catch {}
        }

        return {
          handled: true,
          result: {
            status: 'verified',
            accessStatus: 'verified',
            note: `Folder Google Drive terbaca (${files.length} file, karya: ${primaryFile.name}).`,
            contentType: 'gdrive',
            mimeType: childMime,
            buffer: childBuffer,
            title: primaryFile.name,
            gdriveFileId: id,
            isFolder: true,
            lastModifiedWIB: childModifiedTs,
            lastModifiedRaw: childModifiedRaw,
            createdTimeWIB: childCreatedTs,
            createdTimeRaw: childCreatedRaw,
            finalUrl: `https://drive.google.com/drive/folders/${id}`,
          },
        };
      }
    }

    // Google Docs plain text export
    if (data.mimeType === 'application/vnd.google-apps.document') {
      const exportUrl = `https://www.googleapis.com/drive/v3/files/${id}/export?mimeType=text/plain&key=${apiKey}`;
      const expRes = await fetch(exportUrl, { headers: { 'User-Agent': 'aistudio-build' } });
      if (expRes.ok) {
        const txt = await expRes.text();
        return {
          handled: true,
          result: {
            status: 'verified',
            accessStatus: 'verified',
            note: `Google Docs "${data.name}" berhasil diekstrak teksnya.`,
            contentType: 'gdrive',
            mimeType: 'text/plain',
            extractedText: txt,
            title: data.name,
            gdriveFileId: id,
            lastModifiedWIB: modifiedTs,
            lastModifiedRaw: modifiedRaw,
            createdTimeWIB: createdTs,
            createdTimeRaw: createdRaw,
            finalUrl: `https://docs.google.com/document/d/${id}/view`,
          },
        };
      }
    }

    // Binary file media
    try {
      const mediaUrl = `https://www.googleapis.com/drive/v3/files/${id}?alt=media&key=${apiKey}`;
      const mRes = await fetch(mediaUrl, { headers: { 'User-Agent': 'aistudio-build' } });
      if (mRes.ok) {
        const arr = await mRes.arrayBuffer();
        if (arr.byteLength > 0 && arr.byteLength <= MAX_DOWNLOAD_BYTES) {
          const buf = Buffer.from(arr);
          const detectedMime = detectMagicMime(buf, data.mimeType || '');
          return {
            handled: true,
            result: {
              status: 'verified',
              accessStatus: 'verified',
              note: `File Google Drive "${data.name}" berhasil diunduh via API (${detectedMime}).`,
              contentType: 'gdrive',
              mimeType: detectedMime,
              buffer: buf,
              title: data.name,
              gdriveFileId: id,
              lastModifiedWIB: modifiedTs,
              lastModifiedRaw: modifiedRaw,
              createdTimeWIB: createdTs,
              createdTimeRaw: createdRaw,
              finalUrl: `https://drive.google.com/file/d/${id}/view`,
            },
          };
        }
      }
    } catch {}

    // Return metadata info with separated timestamps if binary download not available
    return {
      handled: true,
      result: {
        status: 'verified',
        accessStatus: 'verified',
        note: `Metadata file Google Drive "${data.name}" berhasil ditarik via API.`,
        contentType: 'gdrive',
        title: data.name,
        gdriveFileId: id,
        lastModifiedWIB: modifiedTs,
        lastModifiedRaw: modifiedRaw,
        createdTimeWIB: createdTs,
        createdTimeRaw: createdRaw,
        finalUrl: `https://drive.google.com/file/d/${id}/view`,
        needsUrlContextFallback: true,
      },
    };
  } catch {
    return { handled: false };
  }
}

async function unpackZipBuffer(buffer: Buffer): Promise<Array<{ name: string; buffer: Buffer; mimeType: string; date?: Date }>> {
  const zip = await JSZip.loadAsync(buffer);
  const results: Array<{ name: string; buffer: Buffer; mimeType: string; date?: Date }> = [];

  for (const [entryPath, entry] of Object.entries(zip.files)) {
    if (entry.dir) continue;
    if (entryPath.includes('__MACOSX') || entryPath.split('/').pop()?.startsWith('._')) continue;
    const ext = entryPath.split('.').pop()?.toLowerCase() ?? '';
    if (!['jpg', 'jpeg', 'png', 'webp', 'pdf'].includes(ext)) continue;

    const buf = await entry.async('nodebuffer');
    const mime =
      ext === 'pdf'
        ? 'application/pdf'
        : ext === 'png'
        ? 'image/png'
        : ext === 'webp'
        ? 'image/webp'
        : 'image/jpeg';
    results.push({ name: entryPath, buffer: buf, mimeType: mime, date: entry.date });
  }
  return results;
}

export async function fetchExternalLinkContent(rawUrl: string): Promise<FetchedLinkContent> {
  try {
    await validateSafeExternalUrl(rawUrl);
  } catch (err: any) {
    if (err?.isNetworkError) {
      return {
        status: 'unverified',
        note: err instanceof Error ? err.message : 'Kendala jaringan/DNS saat membuka tautan.',
        contentType: 'url',
        finalUrl: rawUrl,
      };
    }
    return {
      status: 'broken',
      accessStatus: 'broken_empty',
      note: err instanceof Error ? err.message : 'Tautan tidak valid.',
      contentType: 'url',
      finalUrl: rawUrl,
    };
  }

  const lower = rawUrl.toLowerCase();
  const isGdrive = lower.includes('drive.google.com') || lower.includes('docs.google.com');
  const isCanva =
    lower.includes('canva.com') || lower.includes('canva.link') || lower.includes('canva.site');
  const rotatedApiKeys = getRotatedReadyGeminiKeys();

  const tryGoogleDriveAcrossKeys = async (
    id: string,
    isFolder: boolean
  ): Promise<{ handled: boolean; result?: FetchedLinkContent }> => {
    for (const key of rotatedApiKeys) {
      const apiRes = await fetchGoogleDriveViaApi(id, isFolder, key);
      if (apiRes.handled && apiRes.result) {
        return apiRes;
      }
      if (!apiRes.retryNextKey) {
        break;
      }
    }
    return { handled: false };
  };

  try {
    // 1. Google Docs / Slides -> export PDF (while preserving Drive API / header timestamps)
    const gDoc = extractGoogleDocsOrSlides(rawUrl);
    if (gDoc) {
      let gdocMeta: FetchedLinkContent | undefined;
      if (rotatedApiKeys.length > 0) {
        const apiRes = await tryGoogleDriveAcrossKeys(gDoc.id, false);
        if (apiRes.handled && apiRes.result) {
          if (apiRes.result.status !== 'verified') {
            return apiRes.result;
          }
          gdocMeta = apiRes.result;
        }
      }
      const exportUrl = `https://docs.google.com/${gDoc.kind}/d/${gDoc.id}/export?format=pdf`;
      const { response, buffer, finalUrl } = await safeFetch(exportUrl);
      const rawHeaderLastMod = response.headers.get('last-modified');
      const headerLastMod = rawHeaderLastMod
        ? parseWibTimestamp(new Date(rawHeaderLastMod))
        : null;
      const mime = detectMagicMime(buffer, response.headers.get('content-type') ?? '');
      if (mime === 'application/pdf') {
        return {
          status: 'verified',
          accessStatus: 'verified',
          note: `Berhasil mengunduh PDF dari Google ${gDoc.kind === 'document' ? 'Docs' : 'Slides'}.`,
          contentType: 'gdrive',
          mimeType: 'application/pdf',
          buffer,
          gdriveFileId: gDoc.id,
          createdTimeWIB: gdocMeta?.createdTimeWIB,
          createdTimeRaw: gdocMeta?.createdTimeRaw,
          lastModifiedWIB: gdocMeta?.lastModifiedWIB ?? headerLastMod,
          lastModifiedRaw: gdocMeta?.lastModifiedRaw ?? rawHeaderLastMod,
          finalUrl,
        };
      }
      if (finalUrl.includes('accounts.google.com') || response.status === 401 || response.status === 403) {
        return {
          status: 'restricted',
          accessStatus: 'locked_private',
          note: 'Tautan Google Docs/Slides bersifat privat (memerlukan izin akses publik).',
          contentType: 'gdrive',
          gdriveFileId: gDoc.id,
          createdTimeWIB: gdocMeta?.createdTimeWIB,
          createdTimeRaw: gdocMeta?.createdTimeRaw,
          lastModifiedWIB: gdocMeta?.lastModifiedWIB ?? headerLastMod,
          lastModifiedRaw: gdocMeta?.lastModifiedRaw ?? rawHeaderLastMod,
          finalUrl,
        };
      }
    }

    // 2. Google Drive Folder
    const gdriveFolderId = extractGoogleDriveFolderId(rawUrl);
    if (gdriveFolderId) {
      if (rotatedApiKeys.length > 0) {
        const apiRes = await tryGoogleDriveAcrossKeys(gdriveFolderId, true);
        if (apiRes.handled && apiRes.result) {
          return apiRes.result;
        }
      }
    }

    // 3. Google Drive File
    const gdriveFileId = extractGoogleDriveFileId(rawUrl);
    if (gdriveFileId) {
      let apiMetadataResult: FetchedLinkContent | undefined;
      if (rotatedApiKeys.length > 0) {
        const apiRes = await tryGoogleDriveAcrossKeys(gdriveFileId, false);
        if (apiRes.handled && apiRes.result) {
          if (apiRes.result.status !== 'verified' || apiRes.result.buffer || apiRes.result.extractedText) {
            return apiRes.result;
          }
          apiMetadataResult = apiRes.result;
        }
      }

      const dlUrl = `https://drive.google.com/uc?export=download&id=${gdriveFileId}`;
      const { response, buffer, finalUrl } = await safeFetch(dlUrl);
      if (finalUrl.includes('accounts.google.com') || response.status === 401 || response.status === 403) {
        return {
          status: 'restricted',
          accessStatus: 'locked_private',
          note: 'Tautan Google Drive memerlukan izin akses (tidak dibagikan ke publik).',
          contentType: 'gdrive',
          gdriveFileId,
          createdTimeWIB: apiMetadataResult?.createdTimeWIB,
          lastModifiedWIB: apiMetadataResult?.lastModifiedWIB,
          finalUrl,
        };
      }
      const rawDlHeaderLastMod = response.headers.get('last-modified');
      const dlHeaderLastMod = rawDlHeaderLastMod
        ? parseWibTimestamp(new Date(rawDlHeaderLastMod))
        : null;
      const mime = detectMagicMime(buffer, response.headers.get('content-type') ?? '');

      if (mime.startsWith('image/') || mime === 'application/pdf') {
        return {
          status: 'verified',
          accessStatus: 'verified',
          note: `Berhasil membaca file Google Drive (${mime}).`,
          contentType: 'gdrive',
          mimeType: mime,
          buffer,
          gdriveFileId,
          createdTimeWIB: apiMetadataResult?.createdTimeWIB,
          createdTimeRaw: apiMetadataResult?.createdTimeRaw,
          lastModifiedWIB: apiMetadataResult?.lastModifiedWIB ?? dlHeaderLastMod,
          lastModifiedRaw: apiMetadataResult?.lastModifiedRaw ?? rawDlHeaderLastMod,
          finalUrl,
        };
      }

      if (mime === 'application/zip') {
        const nestedFiles = await unpackZipBuffer(buffer);
        return {
          status: nestedFiles.length > 0 ? 'verified' : 'broken',
          accessStatus: nestedFiles.length > 0 ? 'verified' : 'broken_empty',
          note:
            nestedFiles.length > 0
              ? `Berhasil membuka arsip ZIP Google Drive (${nestedFiles.length} file karya).`
              : 'Arsip ZIP Google Drive tidak berisi file gambar/PDF.',
          contentType: 'gdrive',
          mimeType: 'application/zip',
          nestedFiles,
          gdriveFileId,
          createdTimeWIB: apiMetadataResult?.createdTimeWIB,
          createdTimeRaw: apiMetadataResult?.createdTimeRaw,
          lastModifiedWIB: apiMetadataResult?.lastModifiedWIB ?? dlHeaderLastMod,
          lastModifiedRaw: apiMetadataResult?.lastModifiedRaw ?? rawDlHeaderLastMod,
          finalUrl,
        };
      }

      // Check HTML response for permission wall
      const html = buffer.toString('utf8');
      if (
        finalUrl.includes('accounts.google.com') ||
        html.includes('ServiceLogin') ||
        html.includes('You need access') ||
        html.includes('Minta akses')
      ) {
        return {
          status: 'restricted',
          accessStatus: 'locked_private',
          note: 'Tautan Google Drive memerlukan izin akses (tidak dibagikan ke publik).',
          contentType: 'gdrive',
          gdriveFileId,
          createdTimeWIB: apiMetadataResult?.createdTimeWIB,
          lastModifiedWIB: apiMetadataResult?.lastModifiedWIB,
          finalUrl,
        };
      }

      // Try Googleusercontent direct image fetch
      try {
        const directUrl = `https://lh3.googleusercontent.com/d/${gdriveFileId}=s1600`;
        const directRes = await safeFetch(directUrl);
        const directMime = detectMagicMime(
          directRes.buffer,
          directRes.response.headers.get('content-type') ?? ''
        );
        if (directMime.startsWith('image/') && directRes.buffer.length > 1500) {
          const meta = extractMetaTags(html);
          return {
            status: 'verified',
            accessStatus: 'verified',
            note: 'Berhasil mengunduh gambar langsung dari Google Drive content.',
            contentType: 'gdrive',
            mimeType: directMime,
            buffer: directRes.buffer,
            title: meta.title,
            extractedText: meta.description,
            gdriveFileId,
            createdTimeWIB: apiMetadataResult?.createdTimeWIB,
            lastModifiedWIB: apiMetadataResult?.lastModifiedWIB,
            finalUrl,
          };
        }
      } catch {}

      // Try Google Drive preview thumbnail
      try {
        const thumbUrl = `https://drive.google.com/thumbnail?id=${gdriveFileId}&sz=w1600`;
        const thumbRes = await safeFetch(thumbUrl);
        const thumbMime = detectMagicMime(
          thumbRes.buffer,
          thumbRes.response.headers.get('content-type') ?? ''
        );
        if (thumbMime.startsWith('image/') && thumbRes.buffer.length > 2000) {
          const meta = extractMetaTags(html);
          return {
            status: 'verified',
            accessStatus: 'verified',
            note: 'Berhasil mengambil pratinjau visual beresolusi tinggi dari Google Drive.',
            contentType: 'gdrive',
            mimeType: thumbMime,
            buffer: thumbRes.buffer,
            title: meta.title,
            extractedText: meta.description,
            gdriveFileId,
            createdTimeWIB: apiMetadataResult?.createdTimeWIB,
            lastModifiedWIB: apiMetadataResult?.lastModifiedWIB,
            finalUrl,
          };
        }
      } catch {}

      // Fallback: view page metadata + Gemini URL context
      const viewRes = await safeFetch(`https://drive.google.com/file/d/${gdriveFileId}/view`);
      const viewHtml = viewRes.buffer.toString('utf8');
      if (
        viewRes.finalUrl.includes('accounts.google.com') ||
        viewHtml.includes('You need access') ||
        viewHtml.includes('Minta akses')
      ) {
        return {
          status: 'restricted',
          accessStatus: 'locked_private',
          note: 'Tautan Google Drive bersifat privat (membutuhkan login/izin akses).',
          contentType: 'gdrive',
          gdriveFileId,
          createdTimeWIB: apiMetadataResult?.createdTimeWIB,
          lastModifiedWIB: apiMetadataResult?.lastModifiedWIB,
          finalUrl: viewRes.finalUrl,
        };
      }
      const meta = extractMetaTags(viewHtml);
      return {
        status: meta.title || meta.ogImage ? 'verified' : 'broken',
        accessStatus: meta.title || meta.ogImage ? 'verified' : 'broken_empty',
        note: meta.title
          ? `Tautan Google Drive terbaca (${meta.title}).`
          : 'Tautan Google Drive tidak dapat diekstrak kontennya.',
        contentType: 'gdrive',
        title: meta.title,
        extractedText: `${meta.title}\n${meta.description}`,
        gdriveFileId,
        createdTimeWIB: apiMetadataResult?.createdTimeWIB,
        lastModifiedWIB: apiMetadataResult?.lastModifiedWIB,
        finalUrl: viewRes.finalUrl,
        needsUrlContextFallback: true,
      };
    }

    // 4. General URL, Canva, or Direct Image/PDF/ZIP URL
    const { response, buffer, finalUrl } = await safeFetch(rawUrl);
    if (response.status === 401 || response.status === 403) {
      return {
        status: 'restricted',
        accessStatus: 'locked_private',
        note: `Tautan menolak akses publik (HTTP ${response.status}: perlu izin akses).`,
        contentType: isCanva ? 'canva' : isGdrive ? 'gdrive' : 'url',
        finalUrl,
      };
    }
    if (response.status === 404) {
      return {
        status: 'broken',
        accessStatus: 'not_found_404',
        note: `Tautan tidak ditemukan (HTTP 404: file/halaman dihapus).`,
        contentType: isCanva ? 'canva' : isGdrive ? 'gdrive' : 'url',
        finalUrl,
      };
    }
    if (response.status === 429 || response.status >= 500) {
      return {
        status: 'unverified',
        note: `Gangguan sementara server tautan (HTTP ${response.status}); perlu pemeriksaan ulang.`,
        contentType: isCanva ? 'canva' : isGdrive ? 'gdrive' : 'url',
        finalUrl,
      };
    }
    if (response.status >= 400) {
      return {
        status: 'broken',
        accessStatus: 'broken_empty',
        note: `Tautan tidak dapat diakses (HTTP ${response.status}).`,
        contentType: isCanva ? 'canva' : isGdrive ? 'gdrive' : 'url',
        finalUrl,
      };
    }

    const mime = detectMagicMime(buffer, response.headers.get('content-type') ?? '');
    const rawLastMod = response.headers.get('last-modified');
    const lastModifiedWIB = rawLastMod ? parseWibTimestamp(new Date(rawLastMod)) : null;

    if (mime.startsWith('image/') || mime === 'application/pdf') {
      return {
        status: 'verified',
        accessStatus: 'verified',
        note: `Berhasil mengunduh konten langsung (${mime}).`,
        contentType: isCanva ? 'canva' : mime === 'application/pdf' ? 'pdf' : 'image',
        mimeType: mime,
        buffer,
        finalUrl,
        lastModifiedWIB,
        lastModifiedRaw: rawLastMod,
      };
    }

    if (mime === 'application/zip') {
      const nestedFiles = await unpackZipBuffer(buffer);
      return {
        status: nestedFiles.length > 0 ? 'verified' : 'broken',
        accessStatus: nestedFiles.length > 0 ? 'verified' : 'broken_empty',
        note:
          nestedFiles.length > 0
            ? `Berhasil membuka file ZIP eksternal (${nestedFiles.length} file karya).`
            : 'File ZIP tidak berisi gambar atau PDF.',
        contentType: 'url',
        mimeType: 'application/zip',
        nestedFiles,
        finalUrl,
        lastModifiedWIB,
        lastModifiedRaw: rawLastMod,
      };
    }

    const html = buffer.toString('utf8');
    if (
      finalUrl.includes('accounts.google.com') ||
      html.includes('You need access') ||
      html.includes('Minta akses') ||
      (isCanva && (html.includes('Log in to Canva') || html.includes('Sign in to view')))
    ) {
      return {
        status: 'restricted',
        accessStatus: 'locked_private',
        note: isCanva
          ? 'Tautan Canva bersifat privat (tidak dibagikan sebagai tautan publik / view-only).'
          : 'Tautan memerlukan login untuk diakses.',
        contentType: isCanva ? 'canva' : isGdrive ? 'gdrive' : 'url',
        finalUrl,
      };
    }

    const meta = extractMetaTags(html);
    let previewImageBuffer: Buffer | undefined;
    let previewImageMimeType: string | undefined;

    if (meta.ogImage) {
      try {
        const imgUrl = new URL(meta.ogImage, finalUrl).toString();
        const imgRes = await safeFetch(imgUrl);
        const imgMime = detectMagicMime(
          imgRes.buffer,
          imgRes.response.headers.get('content-type') ?? ''
        );
        if (imgMime.startsWith('image/') && imgRes.buffer.length > 1500) {
          previewImageBuffer = imgRes.buffer;
          previewImageMimeType = imgMime;
        }
      } catch {
        // Ignore if preview image fetch fails
      }
    }

    const isGenericShell =
      /enable javascript|you need to enable javascript|cloudflare|just a moment/i.test(
        meta.plainText
      );
    const extractedContentText =
      isGenericShell && !previewImageBuffer
        ? [meta.title, meta.description].filter(Boolean).join('\n')
        : [meta.title, meta.description, meta.plainText].filter(Boolean).join('\n');

    return {
      status: 'verified',
      accessStatus: 'verified',
      note: previewImageBuffer
        ? `Berhasil membaca pratinjau visual dan metadata dari ${isCanva ? 'Canva' : 'tautan'}.`
        : `Berhasil membaca halaman ${isCanva ? 'Canva' : 'tautan'} (${meta.title || rawUrl}).`,
      contentType: isCanva ? 'canva' : isGdrive ? 'gdrive' : 'url',
      title: meta.title,
      extractedText: extractedContentText,
      previewImageBuffer,
      previewImageMimeType,
      finalUrl,
      lastModifiedWIB,
      lastModifiedRaw: rawLastMod,
      needsUrlContextFallback: !previewImageBuffer,
    };
  } catch (err) {
    return {
      status: 'unverified',
      note: `Kendala jaringan/timeout saat membuka tautan: ${
        err instanceof Error ? err.message : 'Timeout/Error jaringan'
      }`,
      contentType: isCanva ? 'canva' : isGdrive ? 'gdrive' : 'url',
      finalUrl: rawUrl,
    };
  }
}

export function fetchExternalLinkCached(
  rawUrl: string,
  cache?: LinkFetchCache
): Promise<FetchedLinkContent> {
  const key = rawUrl.trim();
  if (!cache) return fetchExternalLinkContent(key);
  const existing = cache.get(key);
  if (existing) return existing;
  const promise = fetchExternalLinkContent(key);
  cache.set(key, promise);
  return promise;
}
