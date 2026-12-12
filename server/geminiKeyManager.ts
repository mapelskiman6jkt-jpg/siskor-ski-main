import { GoogleGenAI } from '@google/genai';
import type {
  GeminiKeyPoolEntry,
  GeminiKeyStatus,
  GeminiRotationStats,
} from '../shared/types.ts';

const DEFAULT_MINUTE_COOLDOWN_MS = 60_000;
const DEFAULT_DAILY_COOLDOWN_MS = 15 * 60_000; // Re-probed every 60s by auto-resume monitor
const DEFAULT_INVALID_KEY_COOLDOWN_MS = 15 * 60_000;
const DEFAULT_TRANSIENT_COOLDOWN_MS = 8_000;
const PROBE_MODEL = 'gemini-3.5-flash-lite';

export class AllKeysExhaustedError extends Error {
  public readonly nextRetryAtMs: number;
  public readonly allDailyExhausted: boolean;

  constructor(message: string, nextRetryAtMs: number, allDailyExhausted: boolean) {
    super(message);
    this.name = 'AllKeysExhaustedError';
    this.nextRetryAtMs = nextRetryAtMs;
    this.allDailyExhausted = allDailyExhausted;
  }
}

interface KeyState {
  status: GeminiKeyStatus;
  cooldownUntil: number;
  consecutiveRateLimits: number;
  consecutiveDailyHits: number;
  lastRateLimitAt: number;
  successCount: number;
  lastUsedAt: number;
  lastErrorReason?: string;
}

const clientCache = new Map<string, GoogleGenAI>();
const keyStateMap = new Map<string, KeyState>();
let roundRobinCursor = 0;

function cleanKeyToken(raw: string): string {
  return raw.trim().replace(/^["']+|["']+$/g, '').trim();
}

function sanitizeErrorReason(raw: string): string {
  return raw
    .replace(/AIza[0-9A-Za-z\-_]{20,}/g, '[API_KEY_REDACTED]')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 140);
}

export function parseGeminiApiKeysFromEnv(): string[] {
  const candidates: string[] = [];

  const pushSplit = (rawValue: string | undefined) => {
    if (!rawValue) return;
    const parts = rawValue.split(/[,;\r\n\s]+/);
    for (const part of parts) {
      const cleaned = cleanKeyToken(part);
      if (cleaned) {
        candidates.push(cleaned);
      }
    }
  };

  pushSplit(process.env.GEMINI_API_KEY);
  pushSplit(process.env.GEMINI_API_KEYS);

  for (let i = 1; i <= 20; i++) {
    pushSplit(process.env[`GEMINI_API_KEY_${i}`]);
  }

  return Array.from(new Set(candidates));
}

export function getConfiguredGeminiKeys(): string[] {
  return parseGeminiApiKeysFromEnv();
}

export function hasConfiguredGeminiKeys(): boolean {
  return getConfiguredGeminiKeys().length > 0;
}

function getKeyState(apiKey: string): KeyState {
  let state = keyStateMap.get(apiKey);
  if (!state) {
    state = {
      status: 'ready',
      cooldownUntil: 0,
      consecutiveRateLimits: 0,
      consecutiveDailyHits: 0,
      lastRateLimitAt: 0,
      successCount: 0,
      lastUsedAt: 0,
    };
    keyStateMap.set(apiKey, state);
  }
  return state;
}

function refreshKeyStateIfExpired(state: KeyState, now: number): void {
  if (state.status === 'ready') return;
  if (state.status === 'cooldown_minute' && now >= state.cooldownUntil) {
    state.status = 'ready';
    state.cooldownUntil = 0;
    state.lastErrorReason = undefined;
  } else if (state.status === 'invalid' && now >= state.cooldownUntil) {
    state.status = 'ready';
    state.cooldownUntil = 0;
    state.lastErrorReason = undefined;
  } else if (state.status === 'daily_exhausted' && now >= state.cooldownUntil + 12 * 60 * 60_000) {
    // Allow eventual natural recovery after half-day if no probe ran
    state.status = 'ready';
    state.cooldownUntil = 0;
    state.lastErrorReason = undefined;
  }
}

export function getReadyGeminiKeys(): string[] {
  const keys = getConfiguredGeminiKeys();
  const now = Date.now();
  const ready: string[] = [];

  for (const key of keys) {
    const state = getKeyState(key);
    refreshKeyStateIfExpired(state, now);
    if (state.status === 'ready') {
      ready.push(key);
    }
  }
  return ready;
}

export function getReadyGeminiKeyCount(): number {
  return getReadyGeminiKeys().length;
}

export function hasAnyReadyGeminiKey(): boolean {
  return getReadyGeminiKeyCount() > 0;
}

export function getGeminiRotationStats(): GeminiRotationStats {
  const keys = getConfiguredGeminiKeys();
  const now = Date.now();
  let availableKeys = 0;
  let coolingKeys = 0;
  let dailyExhaustedKeys = 0;
  let invalidKeys = 0;
  let earliestRecoveryMs: number | null = null;
  const entries: GeminiKeyPoolEntry[] = [];

  keys.forEach((key, idx) => {
    const state = getKeyState(key);
    refreshKeyStateIfExpired(state, now);

    let remainingSec: number | null = null;
    if (state.status === 'ready') {
      availableKeys += 1;
    } else if (state.status === 'cooldown_minute') {
      coolingKeys += 1;
      remainingSec = Math.max(1, Math.ceil((state.cooldownUntil - now) / 1000));
      if (earliestRecoveryMs === null || state.cooldownUntil < earliestRecoveryMs) {
        earliestRecoveryMs = state.cooldownUntil;
      }
    } else if (state.status === 'daily_exhausted') {
      dailyExhaustedKeys += 1;
      remainingSec = 60; // Auto-checked every 60s
      if (earliestRecoveryMs === null || now + 60_000 < earliestRecoveryMs) {
        earliestRecoveryMs = now + 60_000;
      }
    } else if (state.status === 'invalid') {
      invalidKeys += 1;
      remainingSec = Math.max(1, Math.ceil((state.cooldownUntil - now) / 1000));
    }

    entries.push({
      index: idx + 1,
      label: `Key #${idx + 1}`,
      status: state.status,
      remainingCooldownSec: remainingSec,
      successCount: state.successCount,
      consecutiveRateLimits: state.consecutiveRateLimits,
      lastErrorReason: state.lastErrorReason,
    });
  });

  return {
    totalKeys: keys.length,
    availableKeys,
    coolingKeys,
    dailyExhaustedKeys,
    invalidKeys,
    nextRecoverySec:
      earliestRecoveryMs !== null ? Math.max(1, Math.ceil((earliestRecoveryMs - now) / 1000)) : null,
    keys: entries,
  };
}

export function getAiClientForKey(apiKey: string): GoogleGenAI {
  let client = clientCache.get(apiKey);
  if (!client) {
    client = new GoogleGenAI({
      apiKey,
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    });
    clientCache.set(apiKey, client);
  }
  return client;
}

export function markGeminiKeySuccess(apiKey: string): void {
  const state = getKeyState(apiKey);
  state.status = 'ready';
  state.cooldownUntil = 0;
  state.consecutiveRateLimits = 0;
  state.consecutiveDailyHits = 0;
  state.successCount += 1;
  state.lastUsedAt = Date.now();
  state.lastErrorReason = undefined;
}

function extractRetryDelayMs(rawMsg: string): number | null {
  const match =
    rawMsg.match(/retryDelay["']?\s*[:=]\s*["']?(\d+)(?:\.\d+)?s/i) ||
    rawMsg.match(/retry\s+(?:in|after)\s+(\d+)(?:\.\d+)?\s*(?:s|sec|seconds|detik)/i);
  if (!match) return null;
  const seconds = Number(match[1]);
  if (!Number.isFinite(seconds) || seconds <= 0) return null;
  return Math.min(180_000, Math.max(10_000, Math.ceil(seconds * 1000) + 1500));
}

export function markGeminiKeyRateLimited(
  apiKey: string,
  reason = 'rate_limit',
  isDailyQuotaHint = false
): void {
  const now = Date.now();
  const state = getKeyState(apiKey);
  const withinWindow = now - state.lastRateLimitAt < 5 * 60_000;
  state.consecutiveRateLimits = withinWindow ? state.consecutiveRateLimits + 1 : 1;
  state.lastRateLimitAt = now;
  state.lastUsedAt = now;
  state.lastErrorReason = sanitizeErrorReason(reason);

  const parsedDelayMs = extractRetryDelayMs(reason);
  const isDaily = isDailyQuotaHint || state.consecutiveRateLimits >= 3;

  if (isDaily) {
    state.status = 'daily_exhausted';
    state.consecutiveDailyHits += 1;
    state.cooldownUntil = now + DEFAULT_DAILY_COOLDOWN_MS;
  } else {
    state.status = 'cooldown_minute';
    state.cooldownUntil = now + (parsedDelayMs ?? DEFAULT_MINUTE_COOLDOWN_MS);
  }
}

export function markGeminiKeyInvalid(
  apiKey: string,
  cooldownMs = DEFAULT_INVALID_KEY_COOLDOWN_MS,
  reason = 'invalid_key'
): void {
  const state = getKeyState(apiKey);
  state.status = 'invalid';
  state.cooldownUntil = Date.now() + cooldownMs;
  state.lastUsedAt = Date.now();
  state.lastErrorReason = sanitizeErrorReason(reason);
}

export function markGeminiKeyTransientError(
  apiKey: string,
  cooldownMs = DEFAULT_TRANSIENT_COOLDOWN_MS,
  reason = 'transient_error'
): void {
  const state = getKeyState(apiKey);
  state.status = 'cooldown_minute';
  state.cooldownUntil = Date.now() + cooldownMs;
  state.lastUsedAt = Date.now();
  state.lastErrorReason = sanitizeErrorReason(reason);
}

/**
 * Returns currently ready API keys in round-robin rotated order.
 */
export function getRotatedReadyGeminiKeys(): string[] {
  const allKeys = getConfiguredGeminiKeys();
  if (allKeys.length === 0) return [];

  const now = Date.now();
  const startIdx = roundRobinCursor % allKeys.length;
  roundRobinCursor = (roundRobinCursor + 1) % allKeys.length;

  const ready: string[] = [];
  for (let i = 0; i < allKeys.length; i++) {
    const key = allKeys[(startIdx + i) % allKeys.length];
    const state = getKeyState(key);
    refreshKeyStateIfExpired(state, now);
    if (state.status === 'ready') {
      ready.push(key);
    }
  }
  return ready;
}

export function classifyGeminiError(err: unknown): {
  kind: 'rate_limit' | 'invalid_key' | 'transient' | 'bad_request' | 'fatal';
  isDailyQuota: boolean;
  message: string;
} {
  const rawMsg =
    err instanceof Error
      ? err.message
      : typeof err === 'object' && err !== null && 'message' in err
      ? String((err as any).message)
      : String(err ?? '');
  const status = (err as any)?.status ?? (err as any)?.code ?? (err as any)?.statusCode;
  const upper = rawMsg.toUpperCase();

  if (
    upper.includes('API_KEY_INVALID') ||
    upper.includes('API KEY NOT VALID') ||
    upper.includes('KEY_INVALID') ||
    upper.includes('KEY_EXPIRED') ||
    upper.includes('API_KEY_EXPIRED') ||
    upper.includes('API_KEY_SERVICE_BLOCKED') ||
    upper.includes('PERMISSION_DENIED') ||
    status === 401 ||
    status === 403
  ) {
    return { kind: 'invalid_key', isDailyQuota: false, message: sanitizeErrorReason(rawMsg) };
  }

  if (
    status === 429 ||
    upper.includes('429') ||
    upper.includes('RESOURCE_EXHAUSTED') ||
    upper.includes('QUOTA') ||
    upper.includes('RATE_LIMIT') ||
    upper.includes('RATE LIMIT') ||
    upper.includes('TOO MANY REQUESTS')
  ) {
    const isDailyQuota =
      upper.includes('PER_DAY') ||
      upper.includes('REQUESTS_PER_DAY') ||
      upper.includes('DAILY') ||
      upper.includes('RPD') ||
      (upper.includes('QUOTA EXCEEDED FOR QUOTA METRIC') && upper.includes('DAY'));
    return { kind: 'rate_limit', isDailyQuota, message: sanitizeErrorReason(rawMsg) };
  }


  if (
    status === 500 ||
    status === 502 ||
    status === 503 ||
    status === 504 ||
    /500|502|503|504|UNAVAILABLE|OVERLOADED|ECONNRESET|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|FETCH FAILED|SOCKET/i.test(
      rawMsg
    )
  ) {
    return { kind: 'transient', isDailyQuota: false, message: sanitizeErrorReason(rawMsg) };
  }

  if (status === 400 || status === 404 || upper.includes('NOT_FOUND')) {
    return { kind: 'bad_request', isDailyQuota: false, message: sanitizeErrorReason(rawMsg) };
  }

  return { kind: 'fatal', isDailyQuota: false, message: sanitizeErrorReason(rawMsg) };
}

function buildExhaustedError(): AllKeysExhaustedError {
  const stats = getGeminiRotationStats();
  const nextSec = stats.nextRecoverySec ?? 60;
  const nextRetryAtMs = Date.now() + nextSec * 1000;
  const allDaily =
    stats.totalKeys > 0 &&
    stats.availableKeys === 0 &&
    stats.coolingKeys === 0 &&
    stats.dailyExhaustedKeys > 0;
  const msg = allDaily
    ? 'Seluruh API Key Gemini sedang mencapai batas kuota harian. Sistem otomatis mengecek pemulihan setiap 60 detik.'
    : `Seluruh API Key Gemini sedang cooldown limit sementara. Menunggu reset kuota (cek otomatis dalam ${nextSec} detik).`;
  return new AllKeysExhaustedError(msg, nextRetryAtMs, allDaily);
}

export async function executeGeminiWithRotation<T>(
  operation: (client: GoogleGenAI, apiKey: string) => Promise<T>,
  options?: { maxAttempts?: number; baseDelayMs?: number }
): Promise<T> {
  const allKeys = getConfiguredGeminiKeys();
  if (allKeys.length === 0) {
    throw new Error(
      'GEMINI_API_KEY belum tersedia di server. Silakan periksa konfigurasi API key pada panel Settings > Secrets.'
    );
  }

  const readyAtStart = getRotatedReadyGeminiKeys();
  if (readyAtStart.length === 0) {
    throw buildExhaustedError();
  }

  const maxAttempts = Math.min(Math.max(options?.maxAttempts ?? allKeys.length, allKeys.length), 14);
  const triedKeys = new Set<string>();
  let lastError: unknown;
  let sawQuotaOrRateLimit = false;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const readyNow = getRotatedReadyGeminiKeys();
    const candidateKey = readyNow.find((k) => !triedKeys.has(k));

    if (!candidateKey) {
      if (readyNow.length === 0 || sawQuotaOrRateLimit) {
        throw buildExhaustedError();
      }
      break;
    }

    triedKeys.add(candidateKey);
    const client = getAiClientForKey(candidateKey);

    try {
      const result = await operation(client, candidateKey);
      markGeminiKeySuccess(candidateKey);
      return result;
    } catch (err) {
      lastError = err;
      const classified = classifyGeminiError(err);

      if (classified.kind === 'bad_request' || classified.kind === 'fatal') {
        throw err;
      }

      if (classified.kind === 'rate_limit') {
        sawQuotaOrRateLimit = true;
        markGeminiKeyRateLimited(candidateKey, classified.message, classified.isDailyQuota);
      } else if (classified.kind === 'invalid_key') {
        markGeminiKeyInvalid(candidateKey, DEFAULT_INVALID_KEY_COOLDOWN_MS, classified.message);
      } else if (classified.kind === 'transient') {
        markGeminiKeyTransientError(candidateKey, DEFAULT_TRANSIENT_COOLDOWN_MS, classified.message);
      }
    }
  }

  if (getReadyGeminiKeyCount() === 0 || sawQuotaOrRateLimit) {
    throw buildExhaustedError();
  }

  throw lastError;
}

/**
 * Lightweight 60-second recovery probe used by the Background Job Queue
 * when all API keys were exhausted. Restores recovered keys back to 'ready'.
 */
export async function probeAndRecoverGeminiKeys(): Promise<{
  readyCount: number;
  recoveredCount: number;
}> {
  const allKeys = getConfiguredGeminiKeys();
  const now = Date.now();
  let recoveredCount = 0;

  // First promote any expired cooldown_minute keys
  for (const key of allKeys) {
    const state = getKeyState(key);
    const prevStatus = state.status;
    refreshKeyStateIfExpired(state, now);
    if (prevStatus !== 'ready' && state.status === 'ready') {
      recoveredCount += 1;
    }
  }

  // Also test daily_exhausted or remaining cooldown keys with a tiny 1-token probe
  const candidatesToProbe = allKeys.filter((key) => {
    const state = getKeyState(key);
    return state.status === 'cooldown_minute' || state.status === 'daily_exhausted';
  });

  if (candidatesToProbe.length > 0) {
    const probeResults = await Promise.all(
      candidatesToProbe.slice(0, 10).map(async (key) => {
        try {
          const client = getAiClientForKey(key);
          await client.models.generateContent({
            model: PROBE_MODEL,
            contents: 'OK',
            config: { maxOutputTokens: 4, temperature: 0 },
          });
          markGeminiKeySuccess(key);
          return true;
        } catch (err) {
          const classified = classifyGeminiError(err);
          if (classified.kind === 'rate_limit') {
            markGeminiKeyRateLimited(key, classified.message, classified.isDailyQuota);
          } else if (classified.kind === 'invalid_key') {
            markGeminiKeyInvalid(key, DEFAULT_INVALID_KEY_COOLDOWN_MS, classified.message);
          } else if (classified.kind === 'transient') {
            markGeminiKeyTransientError(key, DEFAULT_TRANSIENT_COOLDOWN_MS, classified.message);
          }
          return false;
        }
      })
    );
    recoveredCount += probeResults.filter(Boolean).length;
  }

  return {
    readyCount: getReadyGeminiKeyCount(),
    recoveredCount,
  };
}

export function isRateLimitOrQuotaError(err: unknown): boolean {
  if (err instanceof AllKeysExhaustedError) return true;
  const rawMsg =
    err instanceof Error
      ? err.message
      : typeof err === 'object' && err !== null && 'message' in err
      ? String((err as any).message)
      : String(err ?? '');
  const status = (err as any)?.status ?? (err as any)?.code ?? (err as any)?.statusCode;
  const upper = rawMsg.toUpperCase();
  return (
    status === 429 ||
    upper.includes('429') ||
    upper.includes('RESOURCE_EXHAUSTED') ||
    upper.includes('QUOTA') ||
    upper.includes('RATE_LIMIT') ||
    upper.includes('RATE LIMIT') ||
    upper.includes('TOO MANY REQUESTS') ||
    upper.includes('EXHAUSTED')
  );
}
