import type { Request, Response, NextFunction } from 'express';
import { getAdminAuth } from './firebaseAdmin.ts';

declare global {
  namespace Express {
    interface Request {
      actorUid?: string;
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

const GENERAL_WINDOW_MS = 60 * 1000; // 1 minute
const MAX_GENERAL_REQ_PER_IP = 180;   // 180 req/min per IP
const MAX_GENERAL_REQ_PER_UID = 180;  // 180 req/min per UID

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
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    res.status(401).json({ error: 'Akses ditolak: Token autentikasi diperlukan.' });
    return;
  }

  const token = authHeader.slice(7).trim();
  if (!token) {
    res.status(401).json({ error: 'Akses ditolak: Token autentikasi kosong.' });
    return;
  }

  // IP-level rate limit check prior to token verification
  const ip = getClientIp(req);
  if (!checkRateLimit(ipBuckets, ip, MAX_GENERAL_REQ_PER_IP, GENERAL_WINDOW_MS)) {
    res.status(429).json({ error: 'Terlalu banyak permintaan dari IP ini. Coba lagi dalam 1 menit.' });
    return;
  }

  try {
    const adminAuth = getAdminAuth();
    // Default checkRevoked=false ensures verification uses cached Google public certificates
    // without requiring Identity Toolkit Admin API (which is blocked by container IAM)
    const decoded = await adminAuth.verifyIdToken(token, false);

    if (!decoded || !decoded.uid) {
      res.status(401).json({ error: 'Akses ditolak: Sesi pengguna tidak sah.' });
      return;
    }

    if (decoded.aud !== 'siskor-ski') {
      res.status(401).json({ error: 'Akses ditolak: Token berasal dari proyek berbeda.' });
      return;
    }

    // Set authoritative UID exclusively from verified token
    req.actorUid = decoded.uid;

    // Purge any client-supplied spoofed UID attempts from body/query
    if (req.body && typeof req.body === 'object') {
      delete (req.body as any).actorUid;
      delete (req.body as any).uid;
    }
    if (req.query && typeof req.query === 'object') {
      delete (req.query as any).actorUid;
      delete (req.query as any).uid;
    }

    // UID-level rate limit check
    if (!checkRateLimit(uidBuckets, decoded.uid, MAX_GENERAL_REQ_PER_UID, GENERAL_WINDOW_MS)) {
      res.status(429).json({ error: 'Batas frekuensi permintaan tercapai. Silakan coba sesaat lagi.' });
      return;
    }

    next();
  } catch (_err) {
    // Never leak token verification error stack or credential details to client
    res.status(401).json({ error: 'Akses ditolak: Token tidak valid atau kedaluwarsa.' });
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
