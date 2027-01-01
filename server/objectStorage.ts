import crypto from 'node:crypto';

const MAX_OBJECT_BYTES = 100 * 1024 * 1024;
const SAFE_UID = /^[A-Za-z0-9_-]{8,128}$/;
const SHA256 = /^[a-f0-9]{64}$/i;

export class ObjectStorageError extends Error {
  constructor(message: string, readonly statusCode = 400) {
    super(message);
    this.name = 'ObjectStorageError';
  }
}

export interface ObjectStorageConfig {
  endpoint: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
  region: string;
}

function readConfig(): ObjectStorageConfig {
  const endpoint = process.env.OBJECT_STORAGE_ENDPOINT?.trim();
  const bucket = process.env.OBJECT_STORAGE_BUCKET?.trim();
  const accessKeyId = process.env.OBJECT_STORAGE_ACCESS_KEY_ID?.trim();
  const secretAccessKey = process.env.OBJECT_STORAGE_SECRET_ACCESS_KEY?.trim();
  const region = process.env.OBJECT_STORAGE_REGION?.trim() || 'auto';
  if (!endpoint || !bucket || !accessKeyId || !secretAccessKey) {
    throw new ObjectStorageError('Penyimpanan file belum dikonfigurasi. Tidak ada file yang diunggah.', 503);
  }
  let parsed: URL;
  try { parsed = new URL(endpoint); } catch { throw new ObjectStorageError('Endpoint penyimpanan tidak valid.', 503); }
  const localTestHttp = process.env.NODE_ENV === 'test' && parsed.protocol === 'http:' && ['127.0.0.1', 'localhost'].includes(parsed.hostname);
  if ((!localTestHttp && parsed.protocol !== 'https:') || parsed.username || parsed.password || parsed.search || parsed.hash || (parsed.pathname !== '/' && parsed.pathname !== '')) {
    throw new ObjectStorageError('Endpoint penyimpanan harus URL HTTPS yang valid.', 503);
  }
  return { endpoint: parsed.origin, bucket, accessKeyId, secretAccessKey, region };
}

function assertPrivateObjectKey(uid: string, objectKey: string): void {
  const prefix = `workspaces/${uid}/incoming/`;
  const objectId = typeof objectKey === 'string' && objectKey.startsWith(prefix)
    ? objectKey.slice(prefix.length)
    : '';
  if (!SAFE_UID.test(uid) || !/^[a-f0-9-]{36}$/i.test(objectId)) {
    throw new ObjectStorageError('Object key tidak berada dalam ruang kerja pemilik atau formatnya tidak valid.', 403);
  }
}

function sha256(value: string | Buffer): string {
  return crypto.createHash('sha256').update(value).digest('hex');
}
function hmac(key: Buffer | string, value: string): Buffer {
  return crypto.createHmac('sha256', key).update(value).digest();
}
function encode(value: string): string {
  return encodeURIComponent(value).replace(/[!'()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase());
}
function encodePath(path: string): string {
  return path.split('/').map(encode).join('/');
}
function amzDate(date: Date): { full: string; day: string } {
  const full = date.toISOString().replace(/[:-]|\.\d{3}/g, '');
  return { full, day: full.slice(0, 8) };
}
function signingKey(secret: string, day: string, region: string): Buffer {
  const dateKey = hmac('AWS4' + secret, day);
  const regionKey = hmac(dateKey, region);
  const serviceKey = hmac(regionKey, 's3');
  return hmac(serviceKey, 'aws4_request');
}

function presign(method: 'PUT' | 'GET', objectKey: string, expiresSeconds: number, now = new Date()): string {
  const config = readConfig();
  if (!Number.isInteger(expiresSeconds) || expiresSeconds < 1 || expiresSeconds > 900) {
    throw new ObjectStorageError('Masa berlaku URL harus 1–900 detik.');
  }
  const date = amzDate(now);
  const scope = `${date.day}/${config.region}/s3/aws4_request`;
  const url = new URL(config.endpoint);
  const canonicalUri = `/${encodePath(config.bucket)}/${encodePath(objectKey)}`;
  const query: Array<[string, string]> = [
    ['X-Amz-Algorithm', 'AWS4-HMAC-SHA256'],
    ['X-Amz-Credential', `${config.accessKeyId}/${scope}`],
    ['X-Amz-Date', date.full],
    ['X-Amz-Expires', String(expiresSeconds)],
    ['X-Amz-SignedHeaders', 'host'],
  ];
  const canonicalQuery = query.map(([k, v]) => [encode(k), encode(v)] as const)
    .sort((a, b) => a[0].localeCompare(b[0]) || a[1].localeCompare(b[1]))
    .map(([k, v]) => `${k}=${v}`).join('&');
  const canonicalRequest = [method, canonicalUri, canonicalQuery, `host:${url.host}\n`, 'host', 'UNSIGNED-PAYLOAD'].join('\n');
  const stringToSign = ['AWS4-HMAC-SHA256', date.full, scope, sha256(canonicalRequest)].join('\n');
  const signature = hmac(signingKey(config.secretAccessKey, date.day, config.region), stringToSign).toString('hex');
  return `${url.origin}${canonicalUri}?${canonicalQuery}&X-Amz-Signature=${signature}`;
}

export function createPrivateObjectKey(uid: string, randomId: string): string {
  if (!SAFE_UID.test(uid)) throw new ObjectStorageError('UID tidak valid.');
  if (!/^[a-f0-9-]{36}$/i.test(randomId)) throw new ObjectStorageError('ID objek tidak valid.');
  return `workspaces/${uid}/incoming/${randomId}`;
}

export function createObjectUploadIntent(input: {
  uid: string;
  sizeBytes: number;
  sha256: string;
  contentType: string;
  now?: Date;
}): { objectKey: string; uploadUrl: string; method: 'PUT'; headers: Record<string, string>; expiresInSeconds: number } {
  if (!Number.isSafeInteger(input.sizeBytes) || input.sizeBytes < 1 || input.sizeBytes > MAX_OBJECT_BYTES) {
    throw new ObjectStorageError('Ukuran file harus antara 1 byte dan 100 MiB.', 413);
  }
  if (!SHA256.test(input.sha256)) throw new ObjectStorageError('Hash file harus SHA-256 hexadecimal.');
  if (typeof input.contentType !== 'string' || input.contentType.length < 1 || input.contentType.length > 128 ||
      /[\r\n]/.test(input.contentType)) throw new ObjectStorageError('Content-Type tidak valid.');
  const objectKey = createPrivateObjectKey(input.uid, crypto.randomUUID());
  return {
    objectKey,
    uploadUrl: presign('PUT', objectKey, 300, input.now),
    method: 'PUT',
    headers: { 'Content-Type': input.contentType, 'x-amz-meta-sha256': input.sha256.toLowerCase() },
    expiresInSeconds: 300,
  };
}

/** Downloads the private object server-side and verifies actual bytes, not client metadata. */
export async function verifyPrivateObject(input: {
  uid: string;
  objectKey: string;
  expectedSizeBytes: number;
  expectedSha256: string;
  now?: Date;
}): Promise<{ sizeBytes: number; sha256: string }> {
  assertPrivateObjectKey(input.uid, input.objectKey);
  if (!Number.isSafeInteger(input.expectedSizeBytes) || input.expectedSizeBytes < 1 ||
      input.expectedSizeBytes > MAX_OBJECT_BYTES || !SHA256.test(input.expectedSha256)) {
    throw new ObjectStorageError('Metadata verifikasi file tidak valid.');
  }
  const response = await fetch(presign('GET', input.objectKey, 300, input.now));
  if (!response.ok) throw new ObjectStorageError('File belum tersedia atau tidak dapat dibaca dari penyimpanan.', 409);
  const declaredLength = Number(response.headers.get('content-length') || 0);
  if (declaredLength > MAX_OBJECT_BYTES) {
    await response.body?.cancel();
    throw new ObjectStorageError('File tersimpan melewati batas 100 MiB.', 413);
  }
  if (declaredLength && declaredLength !== input.expectedSizeBytes) {
    await response.body?.cancel();
    throw new ObjectStorageError('Ukuran file yang tersimpan tidak cocok.', 409);
  }
  if (!response.body) throw new ObjectStorageError('Penyimpanan tidak mengembalikan isi file.', 502);
  const reader = response.body.getReader();
  const digest = crypto.createHash('sha256');
  let totalBytes = 0;
  while (true) {
    const part = await reader.read();
    if (part.done) break;
    totalBytes += part.value.byteLength;
    if (totalBytes > MAX_OBJECT_BYTES || totalBytes > input.expectedSizeBytes) {
      await reader.cancel();
      throw new ObjectStorageError('Ukuran file yang tersimpan melewati batas atau tidak cocok.', 413);
    }
    digest.update(part.value);
  }
  if (totalBytes !== input.expectedSizeBytes) throw new ObjectStorageError('Ukuran file yang tersimpan tidak cocok.', 409);
  const actualHash = digest.digest('hex');
  if (actualHash !== input.expectedSha256.toLowerCase()) throw new ObjectStorageError('Hash file yang tersimpan tidak cocok.', 409);
  return { sizeBytes: totalBytes, sha256: actualHash };
}

/** Downloads a private object into a bounded Buffer and verifies the actual bytes. */
export async function downloadVerifiedPrivateObject(input: {
  uid: string; objectKey: string; expectedSizeBytes: number; expectedSha256: string; now?: Date;
}): Promise<Buffer> {
  assertPrivateObjectKey(input.uid, input.objectKey);
  if (!Number.isSafeInteger(input.expectedSizeBytes) || input.expectedSizeBytes < 1 || input.expectedSizeBytes > MAX_OBJECT_BYTES || !SHA256.test(input.expectedSha256)) throw new ObjectStorageError('Metadata unduhan file tidak valid.');
  const response = await fetch(presign('GET', input.objectKey, 300, input.now), { signal: AbortSignal.timeout(60_000) });
  if (!response.ok) throw new ObjectStorageError('File tidak dapat diunduh dari penyimpanan privat.', response.status >= 500 ? 503 : 409);
  const declaredLength = Number(response.headers.get('content-length') || 0);
  if (declaredLength && declaredLength !== input.expectedSizeBytes) { await response.body?.cancel(); throw new ObjectStorageError('Ukuran file yang diunduh tidak cocok dengan manifest.', 409); }
  if (!response.body) throw new ObjectStorageError('Penyimpanan tidak mengembalikan isi file.', 502);
  const reader = response.body.getReader(), chunks: Buffer[] = [], digest = crypto.createHash('sha256');
  let totalBytes = 0;
  try {
    while (true) {
      const part = await reader.read();
      if (part.done) break;
      totalBytes += part.value.byteLength;
      if (totalBytes > MAX_OBJECT_BYTES || totalBytes > input.expectedSizeBytes) { await reader.cancel(); throw new ObjectStorageError('File yang diunduh melewati batas ukuran atau metadata.', 413); }
      const chunk = Buffer.from(part.value); chunks.push(chunk); digest.update(chunk);
    }
  } finally { reader.releaseLock(); }
  if (totalBytes !== input.expectedSizeBytes) throw new ObjectStorageError('Ukuran file yang diunduh tidak cocok dengan manifest.', 409);
  if (digest.digest('hex') !== input.expectedSha256.toLowerCase()) throw new ObjectStorageError('Hash file yang diunduh tidak cocok dengan manifest.', 409);
  return Buffer.concat(chunks, totalBytes);
}
export function createPrivateObjectDownloadUrl(input: { uid: string; objectKey: string }): string {
  assertPrivateObjectKey(input.uid, input.objectKey);
  return presign('GET', input.objectKey, 300);
}

export const OBJECT_STORAGE_MAX_FILE_BYTES = MAX_OBJECT_BYTES;
