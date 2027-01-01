import crypto from 'node:crypto';
import { getAdminFirestore } from './firebaseAdmin.ts';
import type { Transaction } from 'firebase-admin/firestore';
import type { TenantContext } from './tenantContext.ts';
import { formatNowWIB } from './deadlineEngine.ts';

export type BankQuestionType = 'multiple_choice' | 'true_false' | 'short_answer' | 'essay';
export type BankDifficulty = 'mudah' | 'sedang' | 'sulit';
export type BankQuestionStatus = 'active' | 'inactive';
export interface BankQuestion {
  questionId: string; questionText: string; subject: string; className: string;
  chapter: string; topic: string; semester: 'ganjil' | 'genap';
  questionType: BankQuestionType; difficulty: BankDifficulty; year: number;
  creator: string; status: BankQuestionStatus; options: string[];
  answerKey: string; explanation: string; points: number;
  createdAtWIB: string; updatedAtWIB: string; version: number;
  schoolId?: string; ownerUid?: string; visibility?: 'private' | 'shared';
}
type StoredQuestion = BankQuestion & { schoolId: string; ownerUid: string; visibility: 'private' | 'shared' };
export class SchoolQuestionBankBadRequestError extends Error { statusCode = 400; }
export class SchoolQuestionBankForbiddenError extends Error { statusCode = 403; }
export class SchoolQuestionBankNotFoundError extends Error { statusCode = 404; }
export class SchoolQuestionBankConflictError extends Error { statusCode = 409; }

const db = () => getAdminFirestore();
const schoolCollection = (schoolId: string) => db().collection('schools').doc(schoolId).collection('questionBanks');
const legacyCollection = (uid: string) => db().collection('workspaces').doc(uid).collection('questionBank');
const auditCollection = (schoolId: string) => db().collection('schools').doc(schoolId).collection('questionBankAuditLogs');
const cleanId = (value: string) => value.trim().replace(/[\\/\\s#?\\[\\]]+/g, '_').slice(0, 120);
const canRead = (ctx: TenantContext, row: any) => ctx.role === 'school_admin' || row.ownerUid === ctx.uid || row.visibility === 'shared';
const canManage = (ctx: TenantContext, row: any) => ctx.role === 'school_admin' || row.ownerUid === ctx.uid;

function normalize(input: Partial<BankQuestion>, old?: BankQuestion): Omit<BankQuestion, 'questionId'|'createdAtWIB'|'updatedAtWIB'|'version'> {
  const value = (key: keyof BankQuestion, fallback: any = '') => (input as any)[key] ?? (old as any)?.[key] ?? fallback;
  const questionText = String(value('questionText')).trim();
  const subject = String(value('subject', 'Sejarah Kebudayaan Islam')).trim();
  const className = String(value('className')).trim();
  const chapter = String(value('chapter')).trim();
  const topic = String(value('topic')).trim();
  const semester = value('semester', 'ganjil') as BankQuestion['semester'];
  const questionType = value('questionType', 'multiple_choice') as BankQuestionType;
  const difficulty = value('difficulty', 'sedang') as BankDifficulty;
  const year = Number(value('year', new Date().getFullYear()));
  const creator = String(value('creator')).trim();
  const status = value('status', 'active') as BankQuestionStatus;
  const options = Array.isArray(input.options) ? input.options.map(v => String(v).trim()).filter(Boolean) : (old?.options || []);
  const answerKey = String(value('answerKey')).trim();
  const explanation = String(value('explanation')).trim();
  const points = Number(value('points', 1));
  if (!questionText || !className || !chapter || !topic || !creator) throw new SchoolQuestionBankBadRequestError('Soal, kelas, bab, materi, dan nama pembuat wajib diisi.');
  if (!['ganjil','genap'].includes(semester)) throw new SchoolQuestionBankBadRequestError('Semester tidak valid.');
  if (!['multiple_choice','true_false','short_answer','essay'].includes(questionType)) throw new SchoolQuestionBankBadRequestError('Jenis soal tidak valid.');
  if (!['mudah','sedang','sulit'].includes(difficulty)) throw new SchoolQuestionBankBadRequestError('Tingkat kesulitan tidak valid.');
  if (!['active','inactive'].includes(status)) throw new SchoolQuestionBankBadRequestError('Status soal tidak valid.');
  if (!Number.isInteger(year) || year < 2000 || year > 2100) throw new SchoolQuestionBankBadRequestError('Tahun soal tidak valid.');
  if (!Number.isFinite(points) || points <= 0 || points > 100) throw new SchoolQuestionBankBadRequestError('Bobot soal harus lebih dari 0 dan maksimal 100.');
  if (questionType === 'multiple_choice' && (options.length < 2 || !answerKey || !options.includes(answerKey))) throw new SchoolQuestionBankBadRequestError('Soal pilihan ganda wajib memiliki minimal dua opsi dan kunci yang cocok dengan salah satu opsi.');
  if (questionType === 'true_false' && !['Benar','Salah'].includes(answerKey)) throw new SchoolQuestionBankBadRequestError('Kunci soal benar/salah harus Benar atau Salah.');
  if (['short_answer','essay'].includes(questionType) && !answerKey) throw new SchoolQuestionBankBadRequestError('Pedoman/kunci jawaban wajib diisi.');
  return { questionText, subject, className, chapter, topic, semester, questionType, difficulty, year, creator, status, options, answerKey, explanation, points };
}

async function legacyOwner(ctx: TenantContext, id: string): Promise<string | null> {
  if (ctx.role !== 'school_admin') return (await legacyCollection(ctx.uid).doc(id).get()).exists ? ctx.uid : null;
  const members = await db().collection('schoolMemberships').where('schoolId','==',ctx.schoolId).limit(1000).get();
  for (const member of members.docs) {
    if (member.get('status') !== 'active') continue;
    if ((await legacyCollection(member.id).doc(id).get()).exists) return member.id;
  }
  return null;
}
function audit(ctx: TenantContext, id: string, action: string, ownerUid: string, version: number, extra: Record<string,unknown> = {}) {
  return auditCollection(ctx.schoolId).doc('qb_' + crypto.randomUUID()).set({
    action, questionId: id, schoolId: ctx.schoolId, ownerUid,
    actorUid: ctx.uid, actorRole: ctx.role, version, createdAtWIB: formatNowWIB(), ...extra,
  });
}
export async function listSchoolBankQuestions(ctx: TenantContext, filters: Record<string,string> = {}): Promise<BankQuestion[]> {
  const snap = await schoolCollection(ctx.schoolId).get();
  const byId = new Map<string, BankQuestion>();
  for (const doc of snap.docs) if (canRead(ctx, doc.data())) byId.set(doc.id, { ...doc.data(), questionId: doc.id } as BankQuestion);
  const owners = ctx.role === 'school_admin'
    ? (await db().collection('schoolMemberships').where('schoolId','==',ctx.schoolId).limit(1000).get()).docs.filter(d => d.get('status') === 'active').map(d => d.id)
    : [ctx.uid];
  for (const uid of owners) {
    const legacy = await legacyCollection(uid).get();
    for (const doc of legacy.docs) if (!byId.has(doc.id)) byId.set(doc.id, { ...doc.data(), questionId: doc.id, ownerUid: uid } as BankQuestion);
  }
  let rows = [...byId.values()];
  for (const [key, value] of Object.entries(filters)) if (value) rows = rows.filter(row => String((row as any)[key] ?? '').toLowerCase().includes(value.toLowerCase()));
  return rows.sort((a,b) => String(b.updatedAtWIB).localeCompare(String(a.updatedAtWIB))).slice(0,500);
}
export async function getSchoolBankQuestion(ctx: TenantContext, rawId: string): Promise<BankQuestion> {
  const id = cleanId(rawId), school = await schoolCollection(ctx.schoolId).doc(id).get();
  if (school.exists) { if (!canRead(ctx, school.data())) throw new SchoolQuestionBankForbiddenError('Bank soal privat milik guru lain tidak dapat dibaca.'); return { ...school.data(), questionId:id } as BankQuestion; }
  const owner = await legacyOwner(ctx,id);
  if (!owner) throw new SchoolQuestionBankForbiddenError('Soal tidak tersedia dalam ruang lingkup sekolah Anda.');
  const old = await legacyCollection(owner).doc(id).get();
  return { ...old.data(), questionId:id, ownerUid:owner } as BankQuestion;
}
export async function createSchoolBankQuestion(ctx: TenantContext, input: Partial<BankQuestion> & { visibility?: string }): Promise<BankQuestion> {
  const now = formatNowWIB(), id = 'q_' + crypto.randomUUID();
  const row = { ...normalize(input), questionId:id, schoolId:ctx.schoolId, ownerUid:ctx.uid, visibility:(ctx.role === 'school_admin' && input.visibility === 'shared' ? 'shared' : 'private') as 'private'|'shared', createdAtWIB:now, updatedAtWIB:now, version:1 };
  await schoolCollection(ctx.schoolId).doc(id).create(row);
  await audit(ctx,id,'question_created',ctx.uid,1);
  return row;
}
export async function updateSchoolBankQuestion(ctx: TenantContext, rawId: string, input: Partial<BankQuestion> & { visibility?: string }): Promise<BankQuestion> {
  const id = cleanId(rawId), schoolRef = schoolCollection(ctx.schoolId).doc(id), owner = await legacyOwner(ctx,id);
  const oldRef = owner ? legacyCollection(owner).doc(id) : null;
  return db().runTransaction(async (tx: Transaction) => {
    const schoolSnap = await tx.get(schoolRef);
    const legacySnap = !schoolSnap.exists && oldRef ? await tx.get(oldRef) : null;
    const existing = schoolSnap.exists ? schoolSnap.data() : legacySnap?.data();
    if (!existing) throw new SchoolQuestionBankForbiddenError('Soal tidak ditemukan dalam sekolah aktif Anda.');
    if (schoolSnap.exists && !canManage(ctx,existing)) throw new SchoolQuestionBankForbiddenError('Guru hanya boleh mengubah soal miliknya sendiri.');
    if (legacySnap?.exists && owner !== ctx.uid && ctx.role !== 'school_admin') throw new SchoolQuestionBankForbiddenError();
    const currentVersion = Number(existing.version || 1);
    if (input.version !== undefined && Number(input.version) !== currentVersion) throw new SchoolQuestionBankConflictError('Versi soal berubah. Muat ulang sebelum menyimpan.');
    const row: StoredQuestion = {
      ...normalize(input, existing as BankQuestion), questionId:id, schoolId:ctx.schoolId,
      ownerUid:String(existing.ownerUid || owner || ctx.uid),
      visibility: ctx.role === 'school_admin' && input.visibility !== undefined
        ? (input.visibility === 'shared' ? 'shared' : 'private')
        : (existing.visibility || 'private'),
      createdAtWIB:String(existing.createdAtWIB || formatNowWIB()), updatedAtWIB:formatNowWIB(), version:currentVersion+1,
    };
    tx.set(schoolRef,row);
    tx.set(auditCollection(ctx.schoolId).doc('qb_' + crypto.randomUUID()), {
      action: legacySnap?.exists ? 'legacy_question_migrated' : 'question_updated', questionId:id,
      schoolId:ctx.schoolId, ownerUid:row.ownerUid, actorUid:ctx.uid, actorRole:ctx.role,
      visibility:row.visibility, version:row.version, createdAtWIB:formatNowWIB(),
    });
    return row;
  });
}
export async function deleteSchoolBankQuestion(ctx: TenantContext, rawId: string): Promise<void> {
  const id = cleanId(rawId), ref = schoolCollection(ctx.schoolId).doc(id);
  await db().runTransaction(async tx => {
    const snap = await tx.get(ref);
    if (snap.exists) {
      const row = snap.data() || {};
      if (!canManage(ctx,row)) throw new SchoolQuestionBankForbiddenError('Guru hanya boleh menghapus soal miliknya sendiri.');
      tx.delete(ref);
      tx.set(auditCollection(ctx.schoolId).doc('qb_' + crypto.randomUUID()), {
        action:'question_deleted', questionId:id, schoolId:ctx.schoolId, ownerUid:row.ownerUid || null,
        actorUid:ctx.uid, actorRole:ctx.role, version:Number(row.version || 1), createdAtWIB:formatNowWIB(),
      });
      return;
    }
    // Legacy source is retained unchanged; a school-scoped tombstone hides it from tenant reads.
    const owner = await legacyOwner(ctx,id);
    if (!owner) throw new SchoolQuestionBankForbiddenError('Soal tidak tersedia dalam ruang lingkup sekolah Anda.');
    if (owner !== ctx.uid && ctx.role !== 'school_admin') throw new SchoolQuestionBankForbiddenError();
    const oldRef = legacyCollection(owner).doc(id), legacy = await tx.get(oldRef);
    if (!legacy.exists) throw new SchoolQuestionBankForbiddenError();
    const old = legacy.data() || {};
    tx.set(ref,{ ...old, questionId:id, schoolId:ctx.schoolId, ownerUid:owner, visibility:'private', status:'inactive', tenantDeleted:true, updatedAtWIB:formatNowWIB(), version:Number(old.version || 1)+1 });
    tx.set(auditCollection(ctx.schoolId).doc('qb_' + crypto.randomUUID()), {
      action:'legacy_question_tombstoned', questionId:id, schoolId:ctx.schoolId, ownerUid:owner,
      actorUid:ctx.uid, actorRole:ctx.role, version:Number(old.version || 1)+1, createdAtWIB:formatNowWIB(),
    });
  });
}
