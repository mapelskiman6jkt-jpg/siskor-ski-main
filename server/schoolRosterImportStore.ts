import crypto from 'node:crypto';
import { Timestamp } from 'firebase-admin/firestore';
import { getAdminFirestore } from './firebaseAdmin.ts';
import type { SchoolRosterPreviewResult } from './schoolRosterImportPreview.ts';

const MAX_PREVIEW_BYTES = 700 * 1024;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export class RosterImportRequestError extends Error {
  constructor(message: string, public statusCode: number) {
    super(message);
    this.name = 'RosterImportRequestError';
  }
}

export interface PendingRosterImportResult {
  importId: string;
  status: 'pending_review';
  alreadyCreated: boolean;
  createdAt: string;
  summary: SchoolRosterPreviewResult['summary'];
}

function hash(value: string): string {
  return crypto.createHash('sha256').update(value).digest('hex');
}

/**
 * Persists a validated preview as a school-scoped review snapshot.
 * This never changes canonical classes/students, legacy workspaces, or memberships.
 */
export async function createPendingRosterImport(input: {
  schoolId: string;
  actorUid: string;
  idempotencyKey: string;
  preview: SchoolRosterPreviewResult;
}): Promise<PendingRosterImportResult> {
  if (!UUID_PATTERN.test(input.idempotencyKey)) {
    throw new RosterImportRequestError('Kunci permintaan impor tidak valid. Silakan ulangi dari halaman pratinjau.', 400);
  }
  if (!input.preview || input.preview.mode !== 'read_only_preview' || !Array.isArray(input.preview.classes)) {
    throw new RosterImportRequestError('Data pratinjau roster tidak valid.', 400);
  }

  const serialized = JSON.stringify(input.preview);
  const bytes = Buffer.byteLength(serialized, 'utf8');
  if (bytes > MAX_PREVIEW_BYTES) {
    throw new RosterImportRequestError('Ukuran hasil pratinjau terlalu besar untuk satu paket pemeriksaan. Pecah roster menjadi beberapa berkas/kelompok kelas.', 413);
  }

  const db = getAdminFirestore();
  const importId = hash(input.idempotencyKey);
  const ref = db.collection('schools').doc(input.schoolId).collection('rosterImports').doc(importId);
  const payloadHash = hash(serialized);
  const now = Timestamp.now();

  return db.runTransaction(async (tx) => {
    const existing = await tx.get(ref);
    if (existing.exists) {
      const old = existing.data()!;
      if (old.payloadHash !== payloadHash || old.createdByUid !== input.actorUid) {
        throw new RosterImportRequestError('Kunci permintaan ini sudah digunakan untuk data impor yang berbeda.', 409);
      }
      const createdAt = typeof old.createdAt?.toDate === 'function'
        ? old.createdAt.toDate().toISOString()
        : now.toDate().toISOString();
      return {
        importId,
        status: 'pending_review',
        alreadyCreated: true,
        createdAt,
        summary: old.summary as SchoolRosterPreviewResult['summary'],
      };
    }

    tx.create(ref, {
      schoolId: input.schoolId,
      status: 'pending_review',
      createdByUid: input.actorUid,
      createdAt: now,
      updatedAt: now,
      idempotencyKeyHash: hash(input.idempotencyKey),
      payloadHash,
      preview: input.preview,
      summary: input.preview.summary,
      rowCount: input.preview.summary.studentCount,
      classCount: input.preview.summary.classCount,
      approval: null,
      rejection: null,
      schemaVersion: 1,
    });

    return {
      importId,
      status: 'pending_review',
      alreadyCreated: false,
      createdAt: now.toDate().toISOString(),
      summary: input.preview.summary,
    };
  }).sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || ''))).slice(0, 50);
}

export async function listPendingRosterImports(schoolId: string) {
  const snap = await getAdminFirestore()
    .collection('schools').doc(schoolId).collection('rosterImports')
    .where('status', '==', 'pending_review')
    .limit(100)
    .get();

  return snap.docs.map((doc) => {
    const data = doc.data();
    return {
      importId: doc.id,
      status: data.status,
      createdAt: typeof data.createdAt?.toDate === 'function' ? data.createdAt.toDate().toISOString() : null,
      createdByUid: data.createdByUid,
      classCount: data.classCount || 0,
      rowCount: data.rowCount || 0,
      summary: data.summary || null,
    };
  });
}
