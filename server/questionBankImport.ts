import * as XLSX from 'xlsx';
import { parseDocxDetailed } from './parsers.ts';
import type { BankQuestion, BankQuestionType } from './questionBankStore.ts';

const aliases: Record<string, string[]> = {
  questionText: ['soal','pertanyaan','teks soal','question','question text','butir soal'],
  className: ['kelas','class','class name'],
  chapter: ['bab','chapter'],
  topic: ['materi','subbab','sub bab','topik','topic','sub materi'],
  semester: ['semester'],
  questionType: ['jenis soal','jenis','tipe soal','question type','type'],
  difficulty: ['tingkat kesulitan','kesulitan','difficulty'],
  year: ['tahun','year'],
  creator: ['pembuat','penyusun','guru','creator','author'],
  options: ['opsi','pilihan jawaban','options'],
  answerKey: ['kunci jawaban','kunci','jawaban','answer key','answer'],
  explanation: ['pembahasan','penjelasan','explanation'],
  points: ['bobot','poin','nilai','points'],
  status: ['status'],
  subject: ['mapel','mata pelajaran','subject'],
};
const normalizeHeader = (v: unknown) => String(v ?? '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g,'').replace(/[_-]+/g,' ').replace(/\s+/g,' ').trim();
const findColumn = (headers: string[], field: string) => headers.findIndex(h => aliases[field].includes(normalizeHeader(h)));
const asText = (v: unknown) => String(v ?? '').trim();
const normalizeType = (v: unknown): BankQuestionType => {
  const s=asText(v).toLowerCase();
  if (/benar|salah|true|false/.test(s)) return 'true_false';
  if (/esai|essay|uraian/.test(s)) return 'essay';
  if (/singkat|short/.test(s)) return 'short_answer';
  return 'multiple_choice';
};
const normalizeDifficulty = (v: unknown): 'mudah'|'sedang'|'sulit' => {
  const s=asText(v).toLowerCase(); return /sulit|hard/.test(s)?'sulit':/mudah|easy/.test(s)?'mudah':'sedang';
};
const normalizeSemester = (v: unknown): 'ganjil'|'genap' => /genap|2|ii/i.test(asText(v))?'genap':'ganjil';

function rowsToQuestions(rows: unknown[][], sourceName: string): Array<Partial<BankQuestion> & { sourceRow: number; importError?: string }> {
  if (!rows.length) throw new Error('File tidak berisi baris soal.');
  const headers = (rows[0] || []).map(asText);
  const columns: Record<string,number> = {};
  for (const key of Object.keys(aliases)) columns[key] = findColumn(headers,key);
  if (columns.questionText < 0) throw new Error('Kolom wajib "Soal/Pertanyaan" tidak ditemukan. Gunakan template Bank Soal SISKOR.');
  const out: Array<Partial<BankQuestion> & {sourceRow:number;importError?:string}> = [];
  rows.slice(1).forEach((row,index) => {
    if (!row.some(v => asText(v))) return;
    const get=(key:string)=>columns[key]>=0?row[columns[key]]:'';
    const type=normalizeType(get('questionType'));
    const rawOptions=asText(get('options'));
    const options=rawOptions ? rawOptions.split(/\s*\|\s*|\n/).map(s=>s.trim()).filter(Boolean) : ['A','B','C','D'].map(k=>asText(get(k))).filter(Boolean);
    const question: any = {
      questionText:asText(get('questionText')), subject:asText(get('subject'))||'Sejarah Kebudayaan Islam',
      className:asText(get('className')), chapter:asText(get('chapter')), topic:asText(get('topic')),
      semester:normalizeSemester(get('semester')), questionType:type,
      difficulty:normalizeDifficulty(get('difficulty')), year:Number(get('year'))||new Date().getFullYear(),
      creator:asText(get('creator'))||'Import Bank Soal', status:/nonaktif|inactive/i.test(asText(get('status')))?'inactive':'active',
      options:type==='multiple_choice'?options:type==='true_false'?['Benar','Salah']:[],
      answerKey:asText(get('answerKey')), explanation:asText(get('explanation')), points:Number(get('points'))||1,
      sourceRow:index+2,
    };
    if(type==='multiple_choice'&&!question.answerKey&&options.length) question.answerKey='';
    if(type==='true_false'&&/benar/i.test(question.answerKey)) question.answerKey='Benar';
    if(type==='true_false'&&/salah/i.test(question.answerKey)) question.answerKey='Salah';
    out.push(question);
  });
  if(!out.length) throw new Error('Tidak ditemukan baris data soal setelah baris judul.');
  return out;
}

export async function parseQuestionBankImport(buffer: Buffer, fileName: string) {
  const ext=fileName.toLowerCase().split('.').pop();
  let rows: unknown[][];
  if(['xlsx','xls','csv'].includes(ext||'')) {
    const wb=XLSX.read(buffer,{type:'buffer',cellDates:false});
    const sheet=wb.Sheets[wb.SheetNames[0]];
    rows=XLSX.utils.sheet_to_json(sheet,{header:1,raw:false,defval:''}) as unknown[][];
  } else if(ext==='docx') {
    const parsed=await parseDocxDetailed(buffer,fileName);
    const table=parsed.tables.find(t=>t.rows.length>1);
    if(!table) throw new Error('Dokumen Word tidak memiliki tabel soal. Susun soal dalam tabel dengan baris pertama sebagai judul kolom.');
    rows=table.rows;
  } else {
    throw new Error('Format belum didukung. Gunakan XLSX, XLS, CSV, atau DOCX.');
  }
  return rowsToQuestions(rows,fileName);
}

export function getQuestionImportTemplate() {
  return {
    columns:['Soal','Kelas','Bab','Materi','Semester','Jenis Soal','Kesulitan','Tahun','Pilihan Jawaban','Kunci Jawaban','Pembahasan','Bobot','Pembuat','Status'],
    example:['Jelaskan peran Dinasti Abbasiyah.','X','Bab 1','Berdirinya Dinasti Abbasiyah','Ganjil','Esai','Sedang',new Date().getFullYear(),'','','Jawaban memuat latar belakang dan tokoh penting.',10,'Guru SKI','Aktif'],
  };
}
