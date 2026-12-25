import crypto from 'node:crypto';
import { getAdminFirestore } from './firebaseAdmin.ts';
import type { QueryDocumentSnapshot, Transaction } from 'firebase-admin/firestore';
import { formatNowWIB } from './deadlineEngine.ts';

export type BankQuestionType = 'multiple_choice' | 'true_false' | 'short_answer' | 'essay';
export type BankDifficulty = 'mudah' | 'sedang' | 'sulit';
export type BankQuestionStatus = 'active' | 'inactive';

export interface BankQuestion {
  questionId: string;
  questionText: string;
  subject: string;
  className: string;
  chapter: string;
  topic: string;
  semester: 'ganjil' | 'genap';
  questionType: BankQuestionType;
  difficulty: BankDifficulty;
  year: number;
  creator: string;
  status: BankQuestionStatus;
  options: string[];
  answerKey: string;
  explanation: string;
  points: number;
  createdAtWIB: string;
  updatedAtWIB: string;
  version: number;
}

export class QuestionBankBadRequestError extends Error {
  statusCode = 400;
}
export class QuestionBankNotFoundError extends Error {
  statusCode = 404;
}

const collectionFor = (uid: string) => getAdminFirestore().collection(`workspaces/${uid}/questionBank`);

function normalizeInput(input: Partial<BankQuestion>, existing?: BankQuestion): Omit<BankQuestion, 'questionId' | 'createdAtWIB' | 'updatedAtWIB' | 'version'> {
  const questionText = String(input.questionText ?? existing?.questionText ?? '').trim();
  const subject = String(input.subject ?? existing?.subject ?? 'Sejarah Kebudayaan Islam').trim();
  const className = String(input.className ?? existing?.className ?? '').trim();
  const chapter = String(input.chapter ?? existing?.chapter ?? '').trim();
  const topic = String(input.topic ?? existing?.topic ?? '').trim();
  const semester = (input.semester ?? existing?.semester ?? 'ganjil') as BankQuestion['semester'];
  const questionType = (input.questionType ?? existing?.questionType ?? 'multiple_choice') as BankQuestionType;
  const difficulty = (input.difficulty ?? existing?.difficulty ?? 'sedang') as BankDifficulty;
  const year = Number(input.year ?? existing?.year ?? new Date().getFullYear());
  const creator = String(input.creator ?? existing?.creator ?? '').trim();
  const status = (input.status ?? existing?.status ?? 'active') as BankQuestionStatus;
  const options = Array.isArray(input.options) ? input.options.map(v => String(v).trim()).filter(Boolean) : (existing?.options ?? []);
  const answerKey = String(input.answerKey ?? existing?.answerKey ?? '').trim();
  const explanation = String(input.explanation ?? existing?.explanation ?? '').trim();
  const points = Number(input.points ?? existing?.points ?? 1);

  if (!questionText || !className || !chapter || !topic || !creator) {
    throw new QuestionBankBadRequestError('Soal, kelas, bab, materi, dan nama pembuat wajib diisi.');
  }
  if (!['ganjil', 'genap'].includes(semester)) throw new QuestionBankBadRequestError('Semester tidak valid.');
  if (!['multiple_choice', 'true_false', 'short_answer', 'essay'].includes(questionType)) throw new QuestionBankBadRequestError('Jenis soal tidak valid.');
  if (!['mudah', 'sedang', 'sulit'].includes(difficulty)) throw new QuestionBankBadRequestError('Tingkat kesulitan tidak valid.');
  if (!['active', 'inactive'].includes(status)) throw new QuestionBankBadRequestError('Status soal tidak valid.');
  if (!Number.isInteger(year) || year < 2000 || year > 2100) throw new QuestionBankBadRequestError('Tahun soal tidak valid.');
  if (!Number.isFinite(points) || points <= 0 || points > 100) throw new QuestionBankBadRequestError('Bobot soal harus lebih dari 0 dan maksimal 100.');
  if (questionType === 'multiple_choice' && options.length < 2) throw new QuestionBankBadRequestError('Soal pilihan ganda minimal memiliki dua opsi jawaban.');
  if (questionType === 'multiple_choice' && !answerKey) throw new QuestionBankBadRequestError('Kunci jawaban wajib diisi.');
  if (questionType === 'multiple_choice' && !options.includes(answerKey)) throw new QuestionBankBadRequestError('Kunci jawaban harus sama dengan salah satu opsi.');
  if (questionType === 'true_false' && !['Benar', 'Salah'].includes(answerKey)) throw new QuestionBankBadRequestError('Kunci soal benar/salah harus Benar atau Salah.');
  if (['short_answer', 'essay'].includes(questionType) && !answerKey) throw new QuestionBankBadRequestError('Pedoman/kunci jawaban wajib diisi.');

  return { questionText, subject, className, chapter, topic, semester, questionType, difficulty, year, creator, status, options, answerKey, explanation, points };
}

export async function listBankQuestions(uid: string, filters: Record<string, string> = {}): Promise<BankQuestion[]> {
  const snap = await collectionFor(uid).orderBy('updatedAtWIB', 'desc').limit(500).get();
  let rows = snap.docs.map((d: QueryDocumentSnapshot) => d.data() as BankQuestion);
  for (const [key, value] of Object.entries(filters)) {
    if (value) rows = rows.filter((row: BankQuestion) => String((row as any)[key] ?? '').toLowerCase().includes(value.toLowerCase()));
  }
  return rows;
}

export async function getBankQuestion(uid: string, questionId: string): Promise<BankQuestion> {
  const snap = await collectionFor(uid).doc(questionId).get();
  if (!snap.exists) throw new QuestionBankNotFoundError('Soal tidak ditemukan.');
  return snap.data() as BankQuestion;
}

export async function createBankQuestion(uid: string, input: Partial<BankQuestion>): Promise<BankQuestion> {
  const now = formatNowWIB();
  const questionId = `q_${crypto.randomUUID()}`;
  const row: BankQuestion = { ...normalizeInput(input), questionId, createdAtWIB: now, updatedAtWIB: now, version: 1 };
  await collectionFor(uid).doc(questionId).create(row);
  return row;
}

export async function updateBankQuestion(uid: string, questionId: string, input: Partial<BankQuestion>): Promise<BankQuestion> {
  const ref = collectionFor(uid).doc(questionId);
  return getAdminFirestore().runTransaction(async (tx: Transaction) => {
    const snap = await tx.get(ref);
    if (!snap.exists) throw new QuestionBankNotFoundError('Soal tidak ditemukan.');
    const old = snap.data() as BankQuestion;
    const expectedVersion = Number(input.version);
    if (Number.isFinite(expectedVersion) && expectedVersion !== old.version) {
      throw new QuestionBankBadRequestError('Versi soal berubah di sesi lain. Muat ulang sebelum menyimpan kembali.');
    }
    const next: BankQuestion = { ...normalizeInput(input, old), questionId, createdAtWIB: old.createdAtWIB, updatedAtWIB: formatNowWIB(), version: old.version + 1 };
    tx.set(ref, next);
    return next;
  });
}

export async function deleteBankQuestion(uid: string, questionId: string): Promise<void> {
  const ref = collectionFor(uid).doc(questionId);
  const snap = await ref.get();
  if (!snap.exists) throw new QuestionBankNotFoundError('Soal tidak ditemukan.');
  await ref.delete();
}
