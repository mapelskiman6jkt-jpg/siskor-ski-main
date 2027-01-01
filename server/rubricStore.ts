import { getAdminFirestore } from './firebaseAdmin.ts';
import type { QueryDocumentSnapshot, Transaction } from 'firebase-admin/firestore';
import type { RubricDefinition, RubricCriterion, RubricLevel } from '../shared/rubricTypes.ts';
import type { TenantContext } from './tenantContext.ts';
import { resolveTenantContext } from './tenantContext.ts';
import { formatNowWIB } from './deadlineEngine.ts';

export class ConflictError extends Error {
  statusCode = 409;
  constructor(message: string) { super(message); this.name = 'ConflictError'; }
}
export class NotFoundError extends Error {
  statusCode = 404;
  constructor(message: string) { super(message); this.name = 'NotFoundError'; }
}
export class ForbiddenError extends Error {
  statusCode = 403;
  constructor(message = 'Anda tidak memiliki izin untuk mengelola rubrik ini.') { super(message); this.name = 'ForbiddenError'; }
}
export class BadRequestError extends Error {
  statusCode = 400;
  constructor(message: string) { super(message); this.name = 'BadRequestError'; }
}

function sanitizeId(val: string): string {
  return val.trim().replace(/[\\/\\s#\\?\\[\\]]+/g, '_').slice(0, 100) || 'rubric_' + Date.now();
}

export function validateRubricInput(input: any): RubricDefinition {
  if (!input || typeof input !== 'object') throw new BadRequestError('Payload rubrik tidak valid.');
  const title = typeof input.title === 'string' ? input.title.trim() : '';
  if (!title) throw new BadRequestError('Nama rubrik wajib diisi.');
  const description = typeof input.description === 'string' ? input.description.trim() : '';
  const rawCriteria = Array.isArray(input.criteria) ? input.criteria : [];
  if (rawCriteria.length === 0) throw new BadRequestError('Rubrik harus memiliki minimal satu kriteria penilaian.');
  let totalWeight = 0;
  const criteria: RubricCriterion[] = rawCriteria.map((c: any, idx: number) => {
    const cName = typeof c?.name === 'string' ? c.name.trim() : '';
    if (!cName) throw new BadRequestError(`Kriteria ke-${idx + 1} wajib memiliki nama.`);
    const cDesc = typeof c?.description === 'string' ? c.description.trim() : '';
    const weight = Number(c?.weight);
    if (!Number.isFinite(weight) || weight <= 0) throw new BadRequestError(`Bobot untuk kriteria '${cName}' harus berupa angka positif.`);
    totalWeight += weight;
    const scaleMin = Number(c?.scaleMin ?? 0);
    const scaleMax = Number(c?.scaleMax ?? 100);
    if (!Number.isFinite(scaleMin) || !Number.isFinite(scaleMax)) throw new BadRequestError(`Skala skor untuk kriteria '${cName}' harus berupa angka valid.`);
    if (scaleMin >= scaleMax) throw new BadRequestError(`Skor minimum (${scaleMin}) harus lebih kecil dari skor maksimum (${scaleMax}) untuk kriteria '${cName}'.`);
    let levels: RubricLevel[] | undefined;
    if (Array.isArray(c?.levels)) {
      levels = c.levels.map((lv: any, lvIdx: number) => {
        const label = typeof lv?.label === 'string' ? lv.label.trim() : '';
        if (!label) throw new BadRequestError(`Label level ke-${lvIdx + 1} pada kriteria '${cName}' wajib diisi.`);
        const score = Number(lv?.score);
        if (!Number.isFinite(score)) throw new BadRequestError(`Skor level '${label}' pada kriteria '${cName}' harus berupa angka valid.`);
        if (score < scaleMin || score > scaleMax) throw new BadRequestError(`Skor level '${label}' (${score}) pada kriteria '${cName}' harus berada dalam rentang ${scaleMin}–${scaleMax}.`);
        return { score, label, description: typeof lv?.description === 'string' ? lv.description.trim() : '' };
      });
    }
    return {
      id: sanitizeId(c?.id || `crit_${idx + 1}_${Date.now()}`),
      name: cName, description: cDesc, weight, scaleMin, scaleMax,
      ...(levels !== undefined ? { levels } : {}),
    };
  });
  if (Math.abs(totalWeight - 100) > 0.01) throw new BadRequestError(`Total bobot seluruh kriteria harus tepat 100% (saat ini ${Number(totalWeight.toFixed(2))}%).`);
  return {
    rubricId: input.rubricId ? sanitizeId(String(input.rubricId)) : 'rubric_' + Date.now(),
    title, description,
    createdAtWIB: input.createdAtWIB ? String(input.createdAtWIB) : formatNowWIB(),
    updatedAtWIB: formatNowWIB(), criteria,
    version: Number(input.version || 1),
  };
}

function schoolRubrics(context: TenantContext) {
  return getAdminFirestore().collection('schools').doc(context.schoolId).collection('rubrics');
}
function legacyRubricRef(ownerUid: string, rubricId: string) {
  return getAdminFirestore().doc(`workspaces/${ownerUid}/rubrics/${rubricId}`);
}
function canRead(context: TenantContext, data: any): boolean {
  return context.role === 'school_admin' || data.ownerUid === context.uid || data.visibility === 'school';
}
function canManage(context: TenantContext, data: any): boolean {
  return context.role === 'school_admin' || data.ownerUid === context.uid;
}
function auditRef(context: TenantContext) {
  return getAdminFirestore().collection('schools').doc(context.schoolId).collection('rubricAuditLogs');
}

async function findLegacyRubricOwner(context: TenantContext, rubricId: string): Promise<string | null> {
  if (context.role !== 'school_admin') {
    const own = await legacyRubricRef(context.uid, rubricId).get();
    return own.exists ? context.uid : null;
  }
  const members = await getAdminFirestore().collection('schoolMemberships')
    .where('schoolId', '==', context.schoolId).limit(1000).get();
  for (const member of members.docs) {
    if (member.get('status') !== 'active') continue;
    const uid = member.id;
    const legacy = await legacyRubricRef(uid, rubricId).get();
    if (legacy.exists) return uid;
  }
  return null;
}

export async function loadRubricsForTenant(context: TenantContext): Promise<RubricDefinition[]> {
  const snap = await schoolRubrics(context).get();
  const byId = new Map<string, RubricDefinition>();
  for (const doc of snap.docs) {
    const data = doc.data();
    if (canRead(context, data)) byId.set(doc.id, { ...data, rubricId: doc.id } as RubricDefinition);
  }
  // During transition, legacy UID rubrics are read-only until their owner/admin edits them.
  const ownerUids = context.role === 'school_admin'
    ? (await getAdminFirestore().collection('schoolMemberships')
        .where('schoolId', '==', context.schoolId).limit(1000).get()).docs.filter(doc => doc.get('status') === 'active').map(doc => doc.id)
    : [context.uid];
  for (const uid of ownerUids) {
    const legacy = await getAdminFirestore().collection(`workspaces/${uid}/rubrics`).get();
    for (const doc of legacy.docs) {
      if (!byId.has(doc.id)) byId.set(doc.id, { ...doc.data(), rubricId: doc.id } as RubricDefinition);
    }
  }
  return [...byId.values()];
}

export async function loadSingleRubricForTenant(context: TenantContext, rubricId: string): Promise<RubricDefinition> {
  const id = sanitizeId(rubricId);
  const schoolSnap = await schoolRubrics(context).doc(id).get();
  if (schoolSnap.exists) {
    const data = schoolSnap.data() || {};
    if (!canRead(context, data)) throw new ForbiddenError();
    return { ...data, rubricId: id } as RubricDefinition;
  }
  // Compatibility fallback is deliberately limited to the authenticated UID.
  const legacyOwnerUid = await findLegacyRubricOwner(context, id);
  if (!legacyOwnerUid) throw new ForbiddenError('Rubrik tidak tersedia dalam ruang lingkup sekolah Anda.');
  const legacySnap = await legacyRubricRef(legacyOwnerUid, id).get();
  return { ...legacySnap.data(), rubricId: id, ownerUid: legacyOwnerUid } as unknown as RubricDefinition;
}

export async function saveSchoolRubricWithVersionCheck(
  context: TenantContext,
  input: any,
  expectedVersion?: number,
): Promise<RubricDefinition> {
  const db = getAdminFirestore();
  const validated = validateRubricInput(input);
  const rubricRef = schoolRubrics(context).doc(validated.rubricId);
  const legacyOwnerUid = await findLegacyRubricOwner(context, validated.rubricId);
  const legacyRef = legacyOwnerUid ? legacyRubricRef(legacyOwnerUid, validated.rubricId) : null;
  const now = formatNowWIB();

  return db.runTransaction(async (tx: Transaction) => {
    const schoolSnap = await tx.get(rubricRef);
    const legacySnap = schoolSnap.exists || !legacyRef ? null : await tx.get(legacyRef);
    const existing = schoolSnap.exists ? schoolSnap.data() : legacySnap?.data();
    if (!existing && expectedVersion !== undefined) throw new ForbiddenError('Rubrik tidak ditemukan dalam sekolah aktif Anda.');
    if (schoolSnap.exists && !canManage(context, existing)) throw new ForbiddenError();
    if (schoolSnap.exists && !existing?.ownerUid && context.role !== 'school_admin') throw new ForbiddenError();

    const currentVersion = Number(existing?.version || 1);
    if (existing && expectedVersion !== undefined && currentVersion !== expectedVersion) {
      throw new ConflictError(`Konflik versi rubrik: versi server ${currentVersion}, versi diminta ${expectedVersion}. Silakan muat ulang.`);
    }
    const ownerUid = schoolSnap.exists ? String(existing?.ownerUid || context.uid) : (legacyOwnerUid || context.uid);
    const visibility = context.role === 'school_admin' && input?.visibility === 'school' ? 'school' : 'private';
    const nextVersion = existing ? currentVersion + 1 : 1;
    const finalPayload = JSON.parse(JSON.stringify({
      ...validated,
      ownerUid,
      schoolId: context.schoolId,
      visibility: schoolSnap.exists && context.role !== 'school_admin'
        ? (existing?.visibility || 'private')
        : visibility,
      createdAtWIB: String(existing?.createdAtWIB || now),
      updatedAtWIB: now,
      version: nextVersion,
    })) as RubricDefinition & { ownerUid: string; schoolId: string; visibility: string };
    tx.set(rubricRef, finalPayload);
    tx.set(auditRef(context).doc('rubric_' + Date.now() + '_' + Math.random().toString(36).slice(2, 8)), {
      actionType: existing ? (schoolSnap.exists ? 'rubric_updated' : 'legacy_rubric_migrated') : 'rubric_created',
      rubricId: finalPayload.rubricId, rubricTitle: finalPayload.title,
      ownerUid, actorUid: context.uid, actorRole: context.role,
      schoolId: context.schoolId, visibility: finalPayload.visibility,
      version: nextVersion, createdAtWIB: now,
    });
    return finalPayload;
  });
}

export async function loadRubricForGrading(actorUid: string, rubricId: string): Promise<RubricDefinition> {
  const id = sanitizeId(rubricId);
  // Resolve school membership from server-owned records, never from job/request payload.
  const context = await resolveTenantContext(actorUid);
  if (context) {
    const schoolSnap = await schoolRubrics(context).doc(id).get();
    if (schoolSnap.exists) {
      const data = schoolSnap.data() || {};
      if (context.role !== 'school_admin' && data.ownerUid !== actorUid && data.visibility !== 'school') {
        throw new ForbiddenError('Rubrik sekolah ini tidak dibagikan kepada guru tersebut.');
      }
      return { ...data, rubricId: id } as RubricDefinition;
    }
  }
  // Backward compatibility for jobs created before school membership/rubric migration.
  return loadSingleRubric(actorUid, id);
}

export async function deleteSchoolRubric(context: TenantContext, rubricId: string): Promise<void> {
  const id = sanitizeId(rubricId);
  const db = getAdminFirestore();
  const ref = schoolRubrics(context).doc(id);
  await db.runTransaction(async tx => {
    const snap = await tx.get(ref);
    if (snap.exists) {
      const data = snap.data() || {};
      if (!canManage(context, data)) throw new ForbiddenError();
      tx.delete(ref);
      tx.set(auditRef(context).doc('rubric_delete_' + Date.now() + '_' + Math.random().toString(36).slice(2, 8)), {
        actionType: 'rubric_deleted', rubricId: id, rubricTitle: data.title || id,
        ownerUid: data.ownerUid || null, actorUid: context.uid, actorRole: context.role,
        schoolId: context.schoolId, deletedAtWIB: formatNowWIB(),
      });
      return;
    }
    // A legacy rubric can only be deleted by its original UID owner.
    const legacyOwnerUid = await findLegacyRubricOwner(context, id);
    if (!legacyOwnerUid) throw new ForbiddenError('Rubrik tidak tersedia dalam ruang lingkup sekolah Anda.');
    const legacyRef = legacyRubricRef(legacyOwnerUid, id);
    const legacySnap = await tx.get(legacyRef);
    if (!legacySnap.exists) throw new ForbiddenError('Rubrik tidak tersedia dalam ruang lingkup sekolah Anda.');
    tx.delete(legacyRef);
    tx.set(auditRef(context).doc('rubric_legacy_delete_' + Date.now()), {
      actionType: 'legacy_rubric_deleted', rubricId: id, ownerUid: legacyOwnerUid,
      actorUid: context.uid, schoolId: context.schoolId, deletedAtWIB: formatNowWIB(),
    });
  });
}

// Backward-compatible workspace functions retained for legacy internal callers/tests.
export async function saveRubricWithVersionCheck(actorUid: string, input: any, expectedVersion?: number): Promise<RubricDefinition> {
  const db = getAdminFirestore();
  const validated = validateRubricInput(input);
  const rubricRef = db.collection(`workspaces/${actorUid}/rubrics`).doc(validated.rubricId);
  const now = formatNowWIB();
  return db.runTransaction(async tx => {
    const snap = await tx.get(rubricRef);
    const currentVersion = Number(snap.data()?.version || 1);
    if (snap.exists && expectedVersion !== undefined && currentVersion !== expectedVersion) throw new ConflictError('Konflik versi rubrik. Silakan muat ulang.');
    const finalPayload = { ...validated, createdAtWIB: String(snap.data()?.createdAtWIB || now), updatedAtWIB: now, version: snap.exists ? currentVersion + 1 : 1 };
    tx.set(rubricRef, finalPayload);
    return finalPayload;
  });
}
export async function loadRubrics(actorUid: string): Promise<RubricDefinition[]> {
  const snap = await getAdminFirestore().collection(`workspaces/${actorUid}/rubrics`).get();
  return snap.docs.map((d: QueryDocumentSnapshot) => d.data() as RubricDefinition);
}
export async function loadSingleRubric(actorUid: string, rubricId: string): Promise<RubricDefinition> {
  const snap = await legacyRubricRef(actorUid, rubricId).get();
  if (!snap.exists) throw new NotFoundError(`Rubrik dengan ID '${rubricId}' tidak ditemukan.`);
  return snap.data() as RubricDefinition;
}
export async function deleteRubricMaster(actorUid: string, rubricId: string): Promise<void> {
  const ref = legacyRubricRef(actorUid, rubricId);
  const snap = await ref.get();
  if (!snap.exists) throw new NotFoundError(`Rubrik dengan ID '${rubricId}' tidak ditemukan.`);
  await ref.delete();
}
