import crypto from 'node:crypto';
import { getAdminFirestore } from './firebaseAdmin.ts';

export type DurableQueueStatus = 'queued' | 'running' | 'completed' | 'dead_letter';

export interface DurableQueueJob {
  jobId: string;
  uid: string;
  requestId: string;
  payloadHash: string;
  payload: Record<string, unknown>;
  status: DurableQueueStatus;
  attempt: number;
  maxAttempts: number;
  createdAtMs: number;
  updatedAtMs: number;
  leaseOwner?: string;
  leaseUntilMs?: number;
  nextAttemptAtMs?: number;
  resultHash?: string;
  lastError?: string;
}

export class DurableQueueError extends Error {
  constructor(message: string, readonly statusCode: number) {
    super(message);
    this.name = 'DurableQueueError';
  }
}

function assertSegment(value: string, label: string): void {
  if (!/^[A-Za-z0-9_-]{8,128}$/.test(value)) {
    throw new DurableQueueError(label + ' tidak valid.', 400);
  }
}

function assertHash(value: string): void {
  if (!/^[a-f0-9]{64}$/i.test(value)) {
    throw new DurableQueueError('Hash payload harus SHA-256 hexadecimal.', 400);
  }
}

function refs(uid: string, requestId: string) {
  assertSegment(uid, 'UID');
  assertSegment(requestId, 'Request ID');
  const db = getAdminFirestore();
  return {
    job: db.collection(`workspaces/${uid}/durableGradingQueue`).doc(requestId),
    request: db.collection(`workspaces/${uid}/durableQueueRequests`).doc(requestId),
  };
}

/** Persist an idempotent queue receipt. A repeated requestId cannot create another job. */
export async function enqueueDurableJob(input: {
  uid: string;
  requestId: string;
  payloadHash: string;
  payload: Record<string, unknown>;
  maxAttempts?: number;
  nowMs?: number;
}): Promise<{ job: DurableQueueJob; duplicate: boolean }> {
  assertHash(input.payloadHash);
  if (!input.payload || typeof input.payload !== 'object' || Array.isArray(input.payload)) {
    throw new DurableQueueError('Payload harus berupa objek.', 400);
  }
  const computedPayloadHash = sha256QueuePayload(input.payload);
  if (computedPayloadHash !== input.payloadHash.toLowerCase()) {
    throw new DurableQueueError('Hash payload tidak cocok dengan isi payload.', 400);
  }
  const maxAttempts = input.maxAttempts ?? 5;
  if (!Number.isInteger(maxAttempts) || maxAttempts < 1 || maxAttempts > 20) {
    throw new DurableQueueError('maxAttempts harus antara 1 dan 20.', 400);
  }
  const { job, request } = refs(input.uid, input.requestId);
  const now = input.nowMs ?? Date.now();
  return getAdminFirestore().runTransaction(async (tx) => {
    const [requestSnap, jobSnap] = await Promise.all([tx.get(request), tx.get(job)]);
    if (requestSnap.exists || jobSnap.exists) {
      if (!requestSnap.exists || !jobSnap.exists) {
        throw new DurableQueueError('Catatan idempotensi dan job tidak sinkron; perlu pemeriksaan operator.', 500);
      }
      const prior = jobSnap.data() as DurableQueueJob;
      const priorHash = String(requestSnap.data()?.payloadHash || '');
      if (priorHash !== input.payloadHash.toLowerCase() || prior.payloadHash !== input.payloadHash.toLowerCase()) {
        throw new DurableQueueError('Request ID sudah dipakai untuk payload berbeda.', 409);
      }
      return { job: prior, duplicate: true };
    }
    const created: DurableQueueJob = {
      jobId: input.requestId,
      uid: input.uid,
      requestId: input.requestId,
      payloadHash: input.payloadHash.toLowerCase(),
      payload: input.payload,
      status: 'queued',
      attempt: 0,
      maxAttempts,
      createdAtMs: now,
      updatedAtMs: now,
    };
    tx.create(job, created);
    tx.create(request, { requestId: input.requestId, payloadHash: created.payloadHash, jobId: created.jobId, createdAtMs: now });
    return { job: created, duplicate: false };
  });
}

/** Atomic single-worker claim; expired leases may be reclaimed after a crashed worker. */
export async function claimDurableJob(input: {
  uid: string; jobId: string; workerId: string; leaseMs?: number; nowMs?: number;
}): Promise<DurableQueueJob | null> {
  assertSegment(input.workerId, 'Worker ID');
  const { job } = refs(input.uid, input.jobId);
  const now = input.nowMs ?? Date.now();
  const leaseMs = input.leaseMs ?? 60_000;
  if (!Number.isInteger(leaseMs) || leaseMs < 5_000 || leaseMs > 15 * 60_000) {
    throw new DurableQueueError('Durasi lease harus 5 detik hingga 15 menit.', 400);
  }
  return getAdminFirestore().runTransaction(async (tx) => {
    const snap = await tx.get(job);
    if (!snap.exists) return null;
    const current = snap.data() as DurableQueueJob;
    const leaseExpired = current.status === 'running' && Number(current.leaseUntilMs || 0) <= now;
    const ready = current.status === 'queued' && Number(current.nextAttemptAtMs || 0) <= now;
    if (!ready && !leaseExpired) return null;
    if (current.attempt >= current.maxAttempts) {
      tx.update(job, { status: 'dead_letter', updatedAtMs: now, lastError: current.lastError || 'Batas percobaan habis.' });
      return null;
    }
    const claimed: DurableQueueJob = {
      ...current, status: 'running', attempt: current.attempt + 1,
      leaseOwner: input.workerId, leaseUntilMs: now + leaseMs, updatedAtMs: now,
    };
    tx.set(job, claimed);
    return claimed;
  });
}

export async function heartbeatDurableJob(input: {
  uid: string; jobId: string; workerId: string; leaseMs?: number; nowMs?: number;
}): Promise<boolean> {
  const { job } = refs(input.uid, input.jobId);
  const now = input.nowMs ?? Date.now();
  const leaseMs = input.leaseMs ?? 60_000;
  return getAdminFirestore().runTransaction(async (tx) => {
    const snap = await tx.get(job);
    if (!snap.exists) return false;
    const current = snap.data() as DurableQueueJob;
    if (current.status !== 'running' || current.leaseOwner !== input.workerId || Number(current.leaseUntilMs || 0) <= now) return false;
    tx.update(job, { leaseUntilMs: now + leaseMs, updatedAtMs: now });
    return true;
  });
}

export async function completeDurableJob(input: {
  uid: string; jobId: string; workerId: string; resultHash: string; nowMs?: number;
}): Promise<boolean> {
  assertHash(input.resultHash);
  const { job } = refs(input.uid, input.jobId);
  const now = input.nowMs ?? Date.now();
  return getAdminFirestore().runTransaction(async (tx) => {
    const snap = await tx.get(job);
    if (!snap.exists) return false;
    const current = snap.data() as DurableQueueJob;
    if (current.status === 'completed') {
      if (current.resultHash === input.resultHash) return true;
      throw new DurableQueueError('Job sudah selesai dengan hasil berbeda.', 409);
    }
    if (current.status !== 'running' || current.leaseOwner !== input.workerId || Number(current.leaseUntilMs || 0) <= now) return false;
    tx.update(job, { status: 'completed', resultHash: input.resultHash.toLowerCase(), updatedAtMs: now, leaseOwner: null, leaseUntilMs: null });
    return true;
  });
}

export async function failDurableJob(input: {
  uid: string; jobId: string; workerId: string; error: string;
  nowMs?: number; baseDelayMs?: number; maxDelayMs?: number; jitter?: number;
}): Promise<DurableQueueStatus | null> {
  const { job } = refs(input.uid, input.jobId);
  const now = input.nowMs ?? Date.now();
  const jitter = input.jitter ?? Math.random();
  if (!Number.isFinite(jitter) || jitter < 0 || jitter > 1) throw new DurableQueueError('Nilai jitter tidak valid.', 400);
  return getAdminFirestore().runTransaction(async (tx) => {
    const snap = await tx.get(job);
    if (!snap.exists) return null;
    const current = snap.data() as DurableQueueJob;
    if (current.status !== 'running' || current.leaseOwner !== input.workerId || Number(current.leaseUntilMs || 0) <= now) return null;
    const error = String(input.error || 'Kesalahan worker').slice(0, 1000);
    if (current.attempt >= current.maxAttempts) {
      tx.update(job, { status: 'dead_letter', lastError: error, updatedAtMs: now, leaseOwner: null, leaseUntilMs: null });
      return 'dead_letter';
    }
    const base = Math.max(1_000, input.baseDelayMs ?? 2_000);
    const cap = Math.max(base, input.maxDelayMs ?? 5 * 60_000);
    const ceiling = Math.min(cap, base * 2 ** Math.max(0, current.attempt - 1));
    const delay = Math.round(ceiling * (0.5 + jitter * 0.5));
    tx.update(job, { status: 'queued', lastError: error, nextAttemptAtMs: now + delay, updatedAtMs: now, leaseOwner: null, leaseUntilMs: null });
    return 'queued';
  });
}

function canonicalJson(value: unknown): string {
  if (value === null) return 'null';
  if (typeof value === 'string' || typeof value === 'boolean') return JSON.stringify(value);
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new DurableQueueError('Payload hanya boleh berisi angka JSON yang valid.', 400);
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) return '[' + value.map(canonicalJson).join(',') + ']';
  if (typeof value === 'object') {
    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) {
      throw new DurableQueueError('Payload harus berupa objek JSON biasa.', 400);
    }
    const record = value as Record<string, unknown>;
    return '{' + Object.keys(record).sort().map((key) =>
      JSON.stringify(key) + ':' + canonicalJson(record[key])
    ).join(',') + '}';
  }
  throw new DurableQueueError('Payload hanya boleh berisi nilai JSON.', 400);
}

export function sha256QueuePayload(value: unknown): string {
  return crypto.createHash('sha256').update(canonicalJson(value)).digest('hex');
}
