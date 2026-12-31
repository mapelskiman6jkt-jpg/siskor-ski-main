import crypto from 'node:crypto';
import { Timestamp } from 'firebase-admin/firestore';
import { getAdminFirestore } from './firebaseAdmin.ts';
import { previewSchoolRosterImport, type SchoolRosterPreviewResult } from './schoolRosterImportPreview.ts';
import { isRosterPreviewApprovable } from './schoolRosterReviewRules.ts';

const MAX_PREVIEW_BYTES = 700 * 1024;
const IMPORT_ID_PATTERN = /^[a-f0-9]{64}$/i;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export class RosterImportRequestError extends Error {
  constructor(message: string, public statusCode: number) {
    super(message);
    this.name = 'RosterImportRequestError';
  }
}

export interface PendingRosterImportResult {
  importId: string;
  status: 'pending_review' | 'approved' | 'rejected';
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
      if ((old.sourcePayloadHash || old.payloadHash) !== payloadHash || old.createdByUid !== input.actorUid) {
        throw new RosterImportRequestError('Kunci permintaan ini sudah digunakan untuk data impor yang berbeda.', 409);
      }
      const createdAt = typeof old.createdAt?.toDate === 'function'
        ? old.createdAt.toDate().toISOString()
        : now.toDate().toISOString();
      return {
        importId,
        status: old.status === 'approved' || old.status === 'rejected' ? old.status : 'pending_review',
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
      sourcePayloadHash: payloadHash,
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
  });
}

export async function listPendingRosterImports(schoolId: string) {
  const snap = await getAdminFirestore()
    .collection('schools').doc(schoolId).collection('rosterImports')
    .where('status', 'in', ['pending_review', 'approved', 'published', 'rejected'])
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
  }).sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || ''))).slice(0, 50);
}

export async function getRosterImportDetail(schoolId: string, importId: string) {
  if (!IMPORT_ID_PATTERN.test(importId)) {
    throw new RosterImportRequestError('ID impor tidak valid.', 400);
  }
  const snap = await getAdminFirestore()
    .collection('schools').doc(schoolId).collection('rosterImports').doc(importId).get();
  if (!snap.exists) throw new RosterImportRequestError('Paket impor tidak ditemukan pada sekolah ini.', 404);
  const data = snap.data()!;
  const historySnap = await snap.ref.collection('correctionHistory').orderBy('revision', 'desc').limit(50).get();
  const correctionHistory = historySnap.docs
    .map((doc) => ({ id: doc.id, ...doc.data() }))
    .filter((entry: any) => entry.kind === 'corrected_preview')
    .map((entry: any) => ({
      revision: entry.revision,
      correctedByUid: entry.correctedByUid,
      correctedAt: typeof entry.correctedAt?.toDate === 'function' ? entry.correctedAt.toDate().toISOString() : null,
      payloadHash: entry.payloadHash,
    }))
    .sort((a: any, b: any) => a.revision - b.revision);
  return {
    importId: snap.id,
    status: data.status,
    createdAt: typeof data.createdAt?.toDate === 'function' ? data.createdAt.toDate().toISOString() : null,
    createdByUid: data.createdByUid,
    summary: data.summary,
    preview: data.preview,
    correctionRevision: Number.isSafeInteger(data.correctionRevision) ? data.correctionRevision : 0,
    sourcePreviewAvailable: true,
    correctionHistory,
    approval: data.approval || null,
    rejection: data.rejection || null,
    published: data.published || null,
  };
}


/**
 * Revalidates School Admin corrections and updates only the pending review snapshot.
 * The original source preview is retained on the first correction; canonical roster
 * records, legacy workspaces, memberships and activation credentials are untouched.
 */
export async function correctPendingRosterImport(input: {
  schoolId: string;
  actorUid: string;
  importId: string;
  expectedRevision: number;
  rosters: unknown;
}) {
  if (!IMPORT_ID_PATTERN.test(input.importId)) {
    throw new RosterImportRequestError('ID impor tidak valid.', 400);
  }
  if (!Array.isArray(input.rosters) || input.rosters.length === 0 || input.rosters.length > 100) {
    throw new RosterImportRequestError('Data koreksi harus berisi 1 sampai 100 kelas.', 400);
  }
  const preview = previewSchoolRosterImport(input.rosters);
  if (preview.errors.length > 0) {
    throw new RosterImportRequestError(preview.errors.join(' '), 400);
  }
  const serialized = JSON.stringify(preview);
  if (Buffer.byteLength(serialized, 'utf8') > MAX_PREVIEW_BYTES) {
    throw new RosterImportRequestError('Hasil koreksi terlalu besar. Pecah roster menjadi beberapa paket.', 413);
  }

  const db = getAdminFirestore();
  const importRef = db.collection('schools').doc(input.schoolId)
    .collection('rosterImports').doc(input.importId);
  const auditRef = db.collection('schools').doc(input.schoolId)
    .collection('auditLogs').doc();
  const history = importRef.collection('correctionHistory');
  const sourceHistoryRef = history.doc('source');
  const payloadHash = hash(serialized);
  const now = Timestamp.now();

  return db.runTransaction(async (tx) => {
    const snap = await tx.get(importRef);
    if (!snap.exists) throw new RosterImportRequestError('Paket impor tidak ditemukan pada sekolah ini.', 404);
    const data = snap.data()!;
    if (data.status !== 'pending_review') {
      throw new RosterImportRequestError('Koreksi hanya dapat dilakukan selama paket masih menunggu pemeriksaan.', 409);
    }
    const currentRevision = Number.isSafeInteger(data.correctionRevision) ? data.correctionRevision : 0;
    if (input.expectedRevision !== currentRevision) {
      throw new RosterImportRequestError('Paket telah dikoreksi oleh pemeriksa lain. Muat ulang data terbaru sebelum menyimpan.', 409);
    }
    const revision = currentRevision + 1;
    const revisionRef = history.doc('revision_' + String(revision).padStart(6, '0'));
    const sourceSnap = await tx.get(sourceHistoryRef);
    const revisionSnap = await tx.get(revisionRef);
    if (revisionSnap.exists) {
      throw new RosterImportRequestError('Nomor revisi sudah digunakan. Muat ulang detail paket sebelum mencoba lagi.', 409);
    }
    if (!sourceSnap.exists) {
      tx.create(sourceHistoryRef, {
        kind: 'original_source_preview',
        preview: data.preview,
        payloadHash: data.payloadHash || null,
        capturedAt: now,
      });
    }
    tx.create(revisionRef, {
      kind: 'corrected_preview',
      revision,
      preview,
      summary: preview.summary,
      payloadHash,
      correctedByUid: input.actorUid,
      correctedAt: now,
    });
    tx.update(importRef, {
      preview,
      summary: preview.summary,
      payloadHash,
      rowCount: preview.summary.studentCount,
      classCount: preview.summary.classCount,
      correctionRevision: revision,
      lastCorrection: { correctedByUid: input.actorUid, correctedAt: now },
      updatedAt: now,
    });
    tx.create(auditRef, {
      eventType: 'school_roster_import_corrected',
      actorUid: input.actorUid,
      targetImportId: input.importId,
      correctionRevision: revision,
      beforePayloadHash: data.payloadHash || null,
      afterPayloadHash: payloadHash,
      createdAt: now,
      effect: 'review_snapshot_only_no_canonical_roster_write',
    });
    return { importId: input.importId, status: 'pending_review', correctionRevision: revision, summary: preview.summary };
  });
}

export async function decideRosterImport(input: {
  schoolId: string;
  actorUid: string;
  importId: string;
  decision: 'approved' | 'rejected';
  reason?: string;
}) {
  if (!IMPORT_ID_PATTERN.test(input.importId)) {
    throw new RosterImportRequestError('ID impor tidak valid.', 400);
  }
  const reason = (input.reason || '').normalize('NFKC').trim().slice(0, 500);
  if (input.decision === 'rejected' && reason.length < 5) {
    throw new RosterImportRequestError('Alasan penolakan wajib diisi minimal 5 karakter.', 400);
  }

  const db = getAdminFirestore();
  const importRef = db.collection('schools').doc(input.schoolId)
    .collection('rosterImports').doc(input.importId);
  const auditRef = db.collection('schools').doc(input.schoolId)
    .collection('auditLogs').doc();
  const now = Timestamp.now();

  return db.runTransaction(async (tx) => {
    const snap = await tx.get(importRef);
    if (!snap.exists) throw new RosterImportRequestError('Paket impor tidak ditemukan pada sekolah ini.', 404);
    const data = snap.data()!;
    if (data.status !== 'pending_review') {
      throw new RosterImportRequestError('Paket ini sudah diproses; keputusan tidak dapat diubah melalui tindakan ini.', 409);
    }
    if (input.decision === 'approved') {
      const preview = data.preview as SchoolRosterPreviewResult | undefined;
      if (!isRosterPreviewApprovable(preview)) {
        throw new RosterImportRequestError('Roster masih memiliki data tidak valid atau perlu verifikasi manual. Perbaiki sebelum menyetujui.', 409);
      }
    }

    const decisionData = input.decision === 'approved'
      ? { status: 'approved', approval: { approvedByUid: input.actorUid, approvedAt: now }, rejection: null }
      : { status: 'rejected', rejection: { rejectedByUid: input.actorUid, rejectedAt: now, reason }, approval: null };

    tx.update(importRef, { ...decisionData, updatedAt: now });
    tx.create(auditRef, {
      eventType: input.decision === 'approved' ? 'school_roster_import_approved' : 'school_roster_import_rejected',
      actorUid: input.actorUid,
      targetImportId: input.importId,
      reason: input.decision === 'rejected' ? reason : null,
      createdAt: now,
      effect: 'review_status_only_no_canonical_roster_write',
    });
    return { importId: input.importId, status: input.decision, decidedAt: now.toDate().toISOString() };
  });
}
