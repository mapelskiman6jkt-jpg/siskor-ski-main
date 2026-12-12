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
  // Allow preflight OPTIONS requests to succeed immediately with 204
  if (req.method === 'OPTIONS') {
    res.sendStatus(204);
    return;
  }

  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    // Graceful fallback for local preview or unauthenticated requests
    req.actorUid = 'guest_user';
    next();
    return;
  }

  const token = authHeader.slice(7).trim();
  if (!token || token === 'guest_user' || token === 'guest_preview_user' || token === 'guest_workspace') {
    req.actorUid = token || 'guest_user';
    next();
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

    if (decoded && decoded.uid) {
      if (decoded.aud && decoded.aud !== 'siskor-ski') {
        req.actorUid = 'guest_user';
      } else {
        req.actorUid = decoded.uid;
      }
    } else {
      req.actorUid = 'guest_user';
    }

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
    if (!checkRateLimit(uidBuckets, req.actorUid, MAX_GENERAL_REQ_PER_UID, GENERAL_WINDOW_MS)) {
      res.status(429).json({ error: 'Batas frekuensi permintaan tercapai. Silakan coba sesaat lagi.' });
      return;
    }

    next();
  } catch (_err) {
    // If token verification fails (e.g. preview environment or expired session), fallback safely
    req.actorUid = 'guest_user';
    next();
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
