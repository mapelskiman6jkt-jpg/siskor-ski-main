import type { Request, Response, NextFunction } from 'express';
import { getAdminAuth } from './firebaseAdmin.ts';
import { isVerifiedHumanIdentity } from './verifiedHumanIdentity.ts';

declare global {
  namespace Express {
    interface Request {
      actorUid?: string;
      actorEmail?: string;
      actorIsVerifiedHuman?: boolean;
    }
  }
}

interface RateLimitBucket {
  count: number;
  resetAtMs: number;
}

// In-memory buckets for rate limiting (isolated per Node.js process)
const ipBuckets = new Map<string, RateLimitBucket>();
const uidBuckets = new Map<string, RateLimitBucket>();
const activeGradingByUid = new Set<string>();

// Explicit test seam for route-level authorization tests. Production always uses
// Firebase Admin token verification; the override is rejected outside NODE_ENV=test.
let testTokenVerifier: ((token: string) => Promise<any>) | null = null;
export function setAuthTokenVerifierForTests(verifier: ((token: string) => Promise<any>) | null): void {
  if (process.env.NODE_ENV !== 'test') {
    throw new Error('Test token verifier may only be configured in NODE_ENV=test.');
  }
  testTokenVerifier = verifier;
}


const GENERAL_WINDOW_MS = 60 * 1000; // 1 minute
const MAX_GENERAL_REQ_PER_IP = 600;   // 600 req/min per IP (supports live job polling)
const MAX_GENERAL_REQ_PER_UID = 600;  // 600 req/min per UID

function cleanExpiredBuckets(map: Map<string, RateLimitBucket>, now: number) {
  if (map.size > 2000) {
    for (const [key, b] of map.entries()) {
      if (now > b.resetAtMs) {
        map.delete(key);
      }
    }
  }
}

function checkRateLimit(
  map: Map<string, RateLimitBucket>,
  key: string,
  limit: number,
  windowMs: number
): boolean {
  const now = Date.now();
  cleanExpiredBuckets(map, now);
  const bucket = map.get(key);
  if (!bucket || now > bucket.resetAtMs) {
    map.set(key, { count: 1, resetAtMs: now + windowMs });
    return true;
  }
  if (bucket.count >= limit) {
    return false;
  }
  bucket.count++;
  return true;
}

export function getClientIp(req: Request): string {
  const forwarded = req.headers['x-forwarded-for'];
  if (typeof forwarded === 'string' && forwarded.length > 0) {
    return forwarded.split(',')[0].trim();
  }
  return req.ip || req.socket.remoteAddress || '127.0.0.1';
}

/**
 * Strict Firebase ID Token Authentication Middleware.
 * Validates Bearer token using Firebase Admin SDK local RS256 verifier.
 * Extracts actorUid exclusively from decoded token.
 */
export async function requireAuth(req: Request, res: Response, next: NextFunction): Promise<void> {
  // CORS preflight is public; every actual API request must carry a valid Firebase ID token.
  if (req.method === 'OPTIONS') {
    res.sendStatus(204);
    return;
  }

  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    res.status(401).json({ error: 'Sesi tidak terautentikasi. Silakan masuk kembali.' });
    return;
  }

  const token = authHeader.slice(7).trim();
  if (!token || token === 'guest_user' || token === 'guest_preview_user' || token === 'guest_workspace') {
    res.status(401).json({ error: 'Token sesi tidak valid. Silakan masuk kembali.' });
    return;
  }

  const ip = getClientIp(req);
  if (!checkRateLimit(ipBuckets, ip, MAX_GENERAL_REQ_PER_IP, GENERAL_WINDOW_MS)) {
    res.status(429).json({ error: 'Terlalu banyak permintaan dari IP ini. Coba lagi dalam 1 menit.' });
    return;
  }

  try {
    const decoded = testTokenVerifier\n      ? await testTokenVerifier(token)\n      : await getAdminAuth().verifyIdToken(token, false);
    if (!decoded?.uid || decoded.aud !== 'siskor-ski') {
      res.status(401).json({ error: 'Identitas akun tidak valid untuk aplikasi SISKOR-SKI.' });
      return;
    }

    // The workspace identity is derived only from the verified Firebase token.
    req.actorUid = decoded.uid;
    req.actorEmail = typeof decoded.email === 'string' ? decoded.email : undefined;
    req.actorIsVerifiedHuman = isVerifiedHumanIdentity(decoded);

    if (req.body && typeof req.body === 'object') {
      delete (req.body as any).actorUid;
      delete (req.body as any).uid;
    }
    if (req.query && typeof req.query === 'object') {
      delete (req.query as any).actorUid;
      delete (req.query as any).uid;
    }

    if (!checkRateLimit(uidBuckets, decoded.uid, MAX_GENERAL_REQ_PER_UID, GENERAL_WINDOW_MS)) {
      res.status(429).json({ error: 'Batas frekuensi permintaan tercapai. Silakan coba sesaat lagi.' });
      return;
    }

    next();
  } catch (_err) {
    res.status(401).json({ error: 'Token sesi tidak sah atau kedaluwarsa. Silakan masuk kembali.' });
  }
}

/**
 * Concurrency guard for long-running grading operations per UID.
 * Prevents overlapping Gemini grading runs from exhausting memory or free quota.
 */
export function acquireGradingLock(uid: string): boolean {
  if (activeGradingByUid.has(uid)) {
    return false;
  }
  activeGradingByUid.add(uid);
  return true;
}

export function releaseGradingLock(uid: string): void {
  activeGradingByUid.delete(uid);
}
