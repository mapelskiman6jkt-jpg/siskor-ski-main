import { getAdminFirestore } from './firebaseAdmin.ts';
import type { QueryDocumentSnapshot, Transaction } from 'firebase-admin/firestore';
import type { RubricDefinition, RubricCriterion, RubricLevel } from '../shared/rubricTypes.ts';
import { formatNowWIB } from './deadlineEngine.ts';

export class ConflictError extends Error {
  statusCode = 409;
  constructor(message: string) {
    super(message);
    this.name = 'ConflictError';
  }
}

export class NotFoundError extends Error {
  statusCode = 404;
  constructor(message: string) {
    super(message);
    this.name = 'NotFoundError';
  }
}

export class BadRequestError extends Error {
  statusCode = 400;
  constructor(message: string) {
    super(message);
    this.name = 'BadRequestError';
  }
}

function sanitizeId(val: string): string {
  return val.trim().replace(/[\/\s#\?\[\]]+/g, '_').slice(0, 100) || 'rubric_' + Date.now();
}

export function validateRubricInput(input: any): RubricDefinition {
  if (!input || typeof input !== 'object') {
    throw new BadRequestError('Payload rubrik tidak valid.');
  }

  const title = typeof input.title === 'string' ? input.title.trim() : '';
  if (!title) {
    throw new BadRequestError('Nama rubrik wajib diisi.');
  }

  const description = typeof input.description === 'string' ? input.description.trim() : '';
  const rawCriteria = Array.isArray(input.criteria) ? input.criteria : [];
  if (rawCriteria.length === 0) {
    throw new BadRequestError('Rubrik harus memiliki minimal satu kriteria penilaian.');
  }

  let totalWeight = 0;

  const criteria: RubricCriterion[] = rawCriteria.map((c: any, idx: number) => {
    const cName = typeof c?.name === 'string' ? c.name.trim() : '';
    if (!cName) {
      throw new BadRequestError(`Kriteria ke-${idx + 1} wajib memiliki nama.`);
    }
    const cDesc = typeof c?.description === 'string' ? c.description.trim() : '';
    const weight = Number(c?.weight);
    if (!Number.isFinite(weight) || weight <= 0) {
      throw new BadRequestError(`Bobot untuk kriteria '${cName}' harus berupa angka positif.`);
    }
    totalWeight += weight;

    const scaleMin = Number(c?.scaleMin ?? 0);
    const scaleMax = Number(c?.scaleMax ?? 100);
    if (!Number.isFinite(scaleMin) || !Number.isFinite(scaleMax)) {
      throw new BadRequestError(`Skala skor untuk kriteria '${cName}' harus berupa angka valid.`);
    }
    if (scaleMin >= scaleMax) {
      throw new BadRequestError(
        `Skor minimum (${scaleMin}) harus lebih kecil dari skor maksimum (${scaleMax}) untuk kriteria '${cName}'.`
      );
    }

    let levels: RubricLevel[] | undefined = undefined;
    if (Array.isArray(c?.levels)) {
      levels = c.levels.map((lv: any, lvIdx: number) => {
        const label = typeof lv?.label === 'string' ? lv.label.trim() : '';
        if (!label) {
          throw new BadRequestError(
            `Label level ke-${lvIdx + 1} pada kriteria '${cName}' wajib diisi.`
          );
        }
        const score = Number(lv?.score);
        if (!Number.isFinite(score)) {
          throw new BadRequestError(
            `Skor level '${label}' pada kriteria '${cName}' harus berupa angka valid.`
          );
        }
        if (score < scaleMin || score > scaleMax) {
          throw new BadRequestError(
            `Skor level '${label}' (${score}) pada kriteria '${cName}' harus berada dalam rentang ${scaleMin}–${scaleMax}.`
          );
        }
        return {
          score,
          label,
          description: typeof lv?.description === 'string' ? lv.description.trim() : '',
        };
      });
    }

    return {
      id: sanitizeId(c?.id || `crit_${idx + 1}_${Date.now()}`),
      name: cName,
      description: cDesc,
      weight,
      scaleMin,
      scaleMax,
      ...(levels !== undefined ? { levels } : {}),
    };
  });

  if (Math.abs(totalWeight - 100) > 0.01) {
    throw new BadRequestError(
      `Total bobot seluruh kriteria harus tepat 100% (saat ini ${Number(totalWeight.toFixed(2))}%).`
    );
  }

  const rubricId = input.rubricId ? sanitizeId(String(input.rubricId)) : 'rubric_' + Date.now();

  return {
    rubricId,
    title,
    description,
    createdAtWIB: input.createdAtWIB ? String(input.createdAtWIB) : formatNowWIB(),
    updatedAtWIB: formatNowWIB(),
    criteria,
    version: Number(input.version || 1),
  };
}

export async function saveRubricWithVersionCheck(
  actorUid: string,
  input: any,
  expectedVersion?: number
): Promise<RubricDefinition> {
  const db = getAdminFirestore();
  const validated = validateRubricInput(input);
  const rubricRef = db.collection(`workspaces/${actorUid}/rubrics`).doc(validated.rubricId);

  const now = formatNowWIB();

  const savedRubric = await db.runTransaction(async (tx: Transaction) => {
    const snap = await tx.get(rubricRef);
    let currentVersion = 1;
    let createdAt = now;

    if (snap.exists) {
      const data = snap.data();
      currentVersion = Number(data?.version || 1);
      createdAt = String(data?.createdAtWIB || now);

      if (expectedVersion !== undefined && currentVersion !== expectedVersion) {
        throw new ConflictError(
          `Konflik versi rubrik: Rubrik telah diubah di sesi lain (versi server: ${currentVersion}, versi diminta: ${expectedVersion}). Silakan muat ulang.`
        );
      }
    }

    const nextVersion = snap.exists ? currentVersion + 1 : 1;
    const finalPayload: RubricDefinition = JSON.parse(
      JSON.stringify({
        ...validated,
        createdAtWIB: createdAt,
        updatedAtWIB: now,
        version: nextVersion,
      })
    );

    tx.set(rubricRef, finalPayload);

    const logId = 'audit_rubric_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6);
    const logRef = db
      .collection(`workspaces/${actorUid}/assessments`)
      .doc('global_audit')
      .collection('verificationAuditLogs')
      .doc(logId);
    tx.set(logRef, {
      logId,
      actionType: snap.exists ? 'rubric_updated' : 'rubric_created',
      rubricId: finalPayload.rubricId,
      rubricTitle: finalPayload.title,
      version: nextVersion,
      verifiedByUid: actorUid,
      verifiedAtWIB: now,
      reason: `Rubrik '${finalPayload.title}' ${snap.exists ? 'diperbarui' : 'dibuat'} oleh guru (versi ${nextVersion}).`,
    });

    return finalPayload;
  });

  return savedRubric;
}

export async function loadRubrics(actorUid: string): Promise<RubricDefinition[]> {
  const db = getAdminFirestore();
  const snap = await db.collection(`workspaces/${actorUid}/rubrics`).get();
  if (snap.empty) {
    return [];
  }
  return snap.docs.map((d: QueryDocumentSnapshot) => d.data() as RubricDefinition);
}

export async function loadSingleRubric(
  actorUid: string,
  rubricId: string
): Promise<RubricDefinition> {
  const db = getAdminFirestore();
  const docRef = db.collection(`workspaces/${actorUid}/rubrics`).doc(rubricId);
  const snap = await docRef.get();
  if (!snap.exists) {
    throw new NotFoundError(`Rubrik dengan ID '${rubricId}' tidak ditemukan.`);
  }
  return snap.data() as RubricDefinition;
}

export async function deleteRubricMaster(actorUid: string, rubricId: string): Promise<void> {
  const db = getAdminFirestore();
  const docRef = db.collection(`workspaces/${actorUid}/rubrics`).doc(rubricId);
  const snap = await docRef.get();
  if (!snap.exists) {
    throw new NotFoundError(`Rubrik dengan ID '${rubricId}' tidak ditemukan.`);
  }

  const data = snap.data();
  const now = formatNowWIB();

  await db.runTransaction(async (tx) => {
    tx.delete(docRef);

    const logId = 'audit_rubric_del_' + Date.now();
    const logRef = db
      .collection(`workspaces/${actorUid}/assessments`)
      .doc('global_audit')
      .collection('verificationAuditLogs')
      .doc(logId);
    tx.set(logRef, {
      logId,
      actionType: 'rubric_deleted',
      rubricId,
      rubricTitle: data?.title || rubricId,
      verifiedByUid: actorUid,
      verifiedAtWIB: now,
      reason: `Rubrik master '${data?.title || rubricId}' dihapus (snapshot historis siswa tetap utuh).`,
    });
  });
}
