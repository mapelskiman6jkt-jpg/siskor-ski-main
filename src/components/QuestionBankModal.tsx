import { useEffect, useMemo, useState } from 'react';
import { BookOpen, Plus, Search, Trash2, X, Save, Loader2, Pencil, RefreshCw } from 'lucide-react';
import { apiDeleteJson, apiGetJson, apiPostFormData, apiPostJson, apiPutJson } from '../lib/apiClient';

type QType = 'multiple_choice' | 'true_false' | 'short_answer' | 'essay';
type Question = {
  questionId: string; questionText: string; subject: string; className: string;
  chapter: string; topic: string; semester: 'ganjil' | 'genap'; questionType: QType;
  difficulty: 'mudah' | 'sedang' | 'sulit'; year: number; creator: string;
  status: 'active' | 'inactive'; options: string[]; answerKey: string;
  explanation: string; points: number; version: number; updatedAtWIB: string;
};
type Draft = Omit<Question, 'questionId' | 'version' | 'updatedAtWIB'>;
const blankDraft = (): Draft => ({
  questionText: '', subject: 'Sejarah Kebudayaan Islam', className: '', chapter: '', topic: '',
  semester: 'ganjil', questionType: 'multiple_choice', difficulty: 'sedang',
  year: new Date().getFullYear(), creator: '', status: 'active',
  options: ['', '', '', ''], answerKey: '', explanation: '', points: 1,
});

export function QuestionBankModal({ isOpen, onClose, classNames = [] }: {
  isOpen: boolean; onClose: () => void; classNames?: string[];
}) {
  const [rows, setRows] = useState<Question[]>([]);
  const [draft, setDraft] = useState<Draft>(blankDraft());
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingVersion, setEditingVersion] = useState(1);
  const [search, setSearch] = useState('');
  const [classFilter, setClassFilter] = useState('');
  const [chapterFilter, setChapterFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const [driveUrl, setDriveUrl] = useState('');
  const [importing, setImporting] = useState(false);
  const [importReport, setImportReport] = useState<any>(null);


  const load = async () => {
    setLoading(true); setError('');
    try { setRows(await apiGetJson<Question[]>('/api/question-bank')); }
    catch (e: any) { setError(e?.message || 'Gagal memuat bank soal.'); }
    finally { setLoading(false); }
  };
  useEffect(() => { if (isOpen) void load(); }, [isOpen]);

  const filtered = useMemo(() => rows.filter(q =>
    (!search || [q.questionText, q.topic, q.chapter].join(' ').toLowerCase().includes(search.toLowerCase())) &&
    (!classFilter || q.className === classFilter) &&
    (!chapterFilter || q.chapter === chapterFilter) &&
    (!statusFilter || q.status === statusFilter)
  ), [rows, search, classFilter, chapterFilter, statusFilter]);
  const chapters = Array.from(new Set(rows.map(q => q.chapter))).sort();
  const setField = <K extends keyof Draft>(key: K, value: Draft[K]) => setDraft(prev => ({ ...prev, [key]: value }));

  const beginNew = () => { setEditingId(null); setEditingVersion(1); setDraft(blankDraft()); setError(''); setSuccess(''); };
  const beginEdit = (q: Question) => {
    const { questionId, version, updatedAtWIB, ...data } = q;
    setEditingId(questionId); setEditingVersion(version); setDraft({ ...data, options: [...(data.options || [])] }); setError(''); setSuccess('');
  };
  const save = async (e: React.FormEvent) => {
    e.preventDefault(); setSaving(true); setError(''); setSuccess('');
    try {
      const payload = { ...draft, options: draft.questionType === 'multiple_choice' ? draft.options.filter(Boolean) : draft.questionType === 'true_false' ? ['Benar','Salah'] : [], version: editingVersion };
      if (editingId) await apiPutJson<Question>(`/api/question-bank/${encodeURIComponent(editingId)}`, payload);
      else await apiPostJson<Question>('/api/question-bank', payload);
      setSuccess(editingId ? 'Soal berhasil diperbarui.' : 'Soal berhasil disimpan ke Bank Soal.');
      beginNew(); await load();
    } catch (e: any) { setError(e?.message || 'Gagal menyimpan soal.'); }
    finally { setSaving(false); }
  };
  const runImport = async (file?: File) => {
    setImporting(true); setError(''); setSuccess(''); setImportReport(null);
    try {
      const fd = new FormData();
      if (file) fd.append('file', file);
      else fd.append('sourceUrl', driveUrl.trim());
      const report = await apiPostFormData<any>('/api/question-bank/import', fd);
      setImportReport(report);
      setSuccess(report.message || 'Impor selesai.');
      setDriveUrl('');
      await load();
    } catch (e: any) { setError(e?.message || 'Impor soal gagal.'); }
    finally { setImporting(false); }
  };
  const downloadTemplate = () => {
    const headers = ['Soal','Kelas','Bab','Materi','Semester','Jenis Soal','Kesulitan','Tahun','Pilihan Jawaban','Kunci Jawaban','Pembahasan','Bobot','Pembuat','Status'];
    const example = ['Jelaskan peran Dinasti Abbasiyah.','X','Bab 1','Berdirinya Dinasti Abbasiyah','Ganjil','Esai','Sedang',String(new Date().getFullYear()),'','Pedoman jawaban memuat latar belakang dan tokoh penting.','Jawaban memuat latar belakang dan tokoh penting.','10','Guru SKI','Aktif'];
    const csv = [headers,example].map(row=>row.map(v=>'"'+String(v).replace(/"/g,'""')+'"').join(',')).join('\r\n');
    const blob = new Blob(['\\ufeff'+csv],{type:'text/csv;charset=utf-8;'});
    const url = URL.createObjectURL(blob); const a=document.createElement('a'); a.href=url; a.download='Template_Bank_Soal_SISKOR.csv'; a.click(); URL.revokeObjectURL(url);
  };
  const remove = async (q: Question) => {
    if (!window.confirm('Hapus soal ini dari Bank Soal? Tindakan ini tidak dapat dibatalkan.')) return;
    try { await apiDeleteJson(`/api/question-bank/${encodeURIComponent(q.questionId)}`); setSuccess('Soal dihapus.'); if (editingId === q.questionId) beginNew(); await load(); }
    catch (e: any) { setError(e?.message || 'Gagal menghapus soal.'); }
  };

  if (!isOpen) return null;
  return <div role="dialog" aria-modal="true" aria-label="Bank Soal SKI" className="fixed inset-0 z-[60] bg-slate-950/60 backdrop-blur-sm p-2 sm:p-4 flex items-center justify-center">
    <div className="crystal-modal w-full max-w-6xl max-h-[96vh] rounded-2xl overflow-hidden flex flex-col">
      <div className="flex items-center justify-between gap-3 px-4 sm:px-6 py-3 border-b border-slate-200 dark:border-slate-700">
        <div className="flex items-center gap-3"><span className="w-9 h-9 rounded-xl bg-teal-700 text-white flex items-center justify-center"><BookOpen className="w-5 h-5"/></span><div><h2 className="font-bold text-sm sm:text-base">Bank Soal Terpusat SKI</h2><p className="text-[11px] text-slate-500">Soal tersimpan per ruang kerja dan dapat digunakan kembali.</p></div></div>
        <button type="button" onClick={onClose} className="p-2 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800" aria-label="Tutup"><X className="w-5 h-5"/></button>
      </div>
      <div className="overflow-y-auto p-3 sm:p-5 grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_minmax(320px,0.9fr)] gap-4">
        <section className="space-y-3 min-w-0">
          <div className="flex flex-wrap gap-2 items-center justify-between"><h3 className="font-bold text-sm">Koleksi Soal ({filtered.length})</h3><button type="button" onClick={beginNew} className="px-3 py-2 rounded-xl bg-teal-700 text-white text-xs font-semibold inline-flex gap-1.5 items-center"><Plus className="w-4 h-4"/>Soal Baru</button></div>
          <div className="rounded-xl border border-teal-200 dark:border-teal-900 bg-teal-50/70 dark:bg-teal-950/20 p-3 space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2"><p className="text-xs font-bold text-teal-900 dark:text-teal-200">Impor soal dari file atau Google Drive</p><button type="button" onClick={downloadTemplate} className="text-[11px] underline text-teal-800 dark:text-teal-300">Unduh template CSV</button></div>
            <input type="url" value={driveUrl} onChange={e=>setDriveUrl(e.target.value)} placeholder="Tempel tautan file Google Drive milik akun yang sudah terhubung" className="w-full p-2.5 rounded-lg border bg-white dark:bg-slate-900 text-xs"/>
            <div className="flex flex-wrap gap-2 items-center">
              <button type="button" disabled={importing||!driveUrl.trim()} onClick={()=>void runImport()} className="px-3 py-2 rounded-lg bg-teal-700 text-white text-xs font-semibold disabled:opacity-40">{importing?'Mengimpor...':'Impor dari tautan'}</button>
              <label className="px-3 py-2 rounded-lg border border-teal-700 text-teal-800 dark:text-teal-300 text-xs font-semibold cursor-pointer">{importing?'Memproses...':'Pilih file XLSX / XLS / CSV / DOCX'}<input type="file" accept=".xlsx,.xls,.csv,.docx" className="hidden" disabled={importing} onChange={e=>{const f=e.target.files?.[0];if(f)void runImport(f);e.currentTarget.value='';}}/></label>
            </div>
            <p className="text-[10px] text-slate-500">Akun Google harus sudah terhubung melalui tombol Hubungkan Google. File dapat bersifat pribadi selama akun tersebut memiliki akses. File maksimal 20 MB dan 1.000 soal per impor. Untuk DOCX, soal harus disusun dalam tabel dengan baris pertama sebagai judul kolom.</p>
            {importReport&&<div className="rounded-lg bg-white dark:bg-slate-900 p-2 text-[11px] space-y-1"><p className="font-semibold">{importReport.message}</p>{importReport.rejected?.length>0&&<details><summary className="cursor-pointer text-rose-700">Lihat {importReport.rejected.length} baris yang ditolak</summary><ul className="list-disc pl-5 mt-1 space-y-1">{importReport.rejected.map((x:any,i:number)=><li key={i}>Baris {x.sourceRow}: {x.reason}</li>)}</ul></details>}</div>}
          </div>
          <div className="relative"><Search className="absolute left-3 top-2.5 w-4 h-4 text-slate-400"/><input value={search} onChange={e=>setSearch(e.target.value)} placeholder="Cari teks soal, bab, atau materi..." className="w-full pl-9 pr-3 py-2.5 rounded-xl border bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-700 text-sm"/></div>
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
            <select value={classFilter} onChange={e=>setClassFilter(e.target.value)} className="p-2 rounded-lg border bg-white dark:bg-slate-900 text-xs"><option value="">Semua kelas</option>{Array.from(new Set([...classNames,...rows.map(q=>q.className)])).sort().map(v=><option key={v}>{v}</option>)}</select>
            <select value={chapterFilter} onChange={e=>setChapterFilter(e.target.value)} className="p-2 rounded-lg border bg-white dark:bg-slate-900 text-xs"><option value="">Semua bab</option>{chapters.map(v=><option key={v}>{v}</option>)}</select>
            <select value={statusFilter} onChange={e=>setStatusFilter(e.target.value)} className="p-2 rounded-lg border bg-white dark:bg-slate-900 text-xs"><option value="">Semua status</option><option value="active">Aktif</option><option value="inactive">Nonaktif</option></select>
          </div>
          {loading ? <div className="py-10 text-center text-sm text-slate-500"><Loader2 className="w-5 h-5 animate-spin inline mr-2"/>Memuat soal...</div> : <div className="space-y-2 max-h-[58vh] overflow-y-auto pr-1">
            {filtered.map(q=><article key={q.questionId} className="rounded-xl border border-slate-200 dark:border-slate-700 p-3 space-y-2">
              <div className="flex items-start justify-between gap-2"><p className="text-sm font-semibold whitespace-pre-wrap break-words">{q.questionText}</p><span className={`text-[10px] px-2 py-1 rounded-full shrink-0 ${q.status==='active'?'bg-emerald-100 text-emerald-800':'bg-slate-200 text-slate-600'}`}>{q.status==='active'?'Aktif':'Nonaktif'}</span></div>
              <p className="text-[11px] text-slate-500">{q.className} · {q.chapter} · {q.topic} · {q.semester} · {q.difficulty} · {q.year}</p>
              <div className="flex gap-2"><button type="button" onClick={()=>beginEdit(q)} className="px-2.5 py-1.5 rounded-lg bg-sky-50 text-sky-800 text-xs inline-flex items-center gap-1"><Pencil className="w-3 h-3"/>Edit</button><button type="button" onClick={()=>void remove(q)} className="px-2.5 py-1.5 rounded-lg bg-rose-50 text-rose-800 text-xs inline-flex items-center gap-1"><Trash2 className="w-3 h-3"/>Hapus</button></div>
            </article>)}
            {filtered.length===0 && <div className="py-10 text-center text-xs text-slate-500">Belum ada soal yang cocok. Tambahkan soal baru melalui formulir.</div>}
          </div>}
        </section>
        <form onSubmit={save} className="rounded-2xl border border-slate-200 dark:border-slate-700 p-3 sm:p-4 space-y-3 min-w-0">
          <div className="flex items-center justify-between"><h3 className="font-bold text-sm">{editingId?'Edit Soal':'Tambah Soal'}</h3>{editingId&&<button type="button" onClick={beginNew} className="text-xs text-teal-700">Batal edit</button>}</div>
          {error&&<p className="p-2 rounded-lg bg-rose-50 text-rose-800 text-xs">{error}</p>}{success&&<p className="p-2 rounded-lg bg-emerald-50 text-emerald-800 text-xs">{success}</p>}
          <label className="block text-xs font-semibold">Teks soal<textarea required rows={4} value={draft.questionText} onChange={e=>setField('questionText',e.target.value)} className="mt-1 w-full p-2.5 rounded-xl border bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-700 text-sm"/></label>
          <div className="grid grid-cols-2 gap-2">
            <label className="text-xs font-semibold">Kelas<input required value={draft.className} onChange={e=>setField('className',e.target.value)} list="siskor-question-classes" className="mt-1 w-full p-2 rounded-lg border bg-white dark:bg-slate-900 text-xs"/><datalist id="siskor-question-classes">{classNames.map(v=><option key={v} value={v}/>)}</datalist></label>
            <label className="text-xs font-semibold">Semester<select value={draft.semester} onChange={e=>setField('semester',e.target.value as Draft['semester'])} className="mt-1 w-full p-2 rounded-lg border bg-white dark:bg-slate-900 text-xs"><option value="ganjil">Ganjil</option><option value="genap">Genap</option></select></label>
            <label className="text-xs font-semibold">Bab<input required value={draft.chapter} onChange={e=>setField('chapter',e.target.value)} className="mt-1 w-full p-2 rounded-lg border bg-white dark:bg-slate-900 text-xs"/></label>
            <label className="text-xs font-semibold">Materi/Subbab<input required value={draft.topic} onChange={e=>setField('topic',e.target.value)} className="mt-1 w-full p-2 rounded-lg border bg-white dark:bg-slate-900 text-xs"/></label>
            <label className="text-xs font-semibold">Jenis soal<select value={draft.questionType} onChange={e=>setField('questionType',e.target.value as QType)} className="mt-1 w-full p-2 rounded-lg border bg-white dark:bg-slate-900 text-xs"><option value="multiple_choice">Pilihan ganda</option><option value="true_false">Benar/Salah</option><option value="short_answer">Jawaban singkat</option><option value="essay">Uraian/Esai</option></select></label>
            <label className="text-xs font-semibold">Kesulitan<select value={draft.difficulty} onChange={e=>setField('difficulty',e.target.value as Draft['difficulty'])} className="mt-1 w-full p-2 rounded-lg border bg-white dark:bg-slate-900 text-xs"><option value="mudah">Mudah</option><option value="sedang">Sedang</option><option value="sulit">Sulit</option></select></label>
            <label className="text-xs font-semibold">Tahun<input type="number" min="2000" max="2100" value={draft.year} onChange={e=>setField('year',Number(e.target.value))} className="mt-1 w-full p-2 rounded-lg border bg-white dark:bg-slate-900 text-xs"/></label>
            <label className="text-xs font-semibold">Bobot nilai<input type="number" min="0.1" max="100" step="0.1" value={draft.points} onChange={e=>setField('points',Number(e.target.value))} className="mt-1 w-full p-2 rounded-lg border bg-white dark:bg-slate-900 text-xs"/></label>
          </div>
          {draft.questionType==='multiple_choice'&&<label className="block text-xs font-semibold">Pilihan jawaban (satu opsi per baris)<textarea rows={4} value={draft.options.join('\n')} onChange={e=>setField('options',e.target.value.split('\n'))} placeholder={'A. ...\nB. ...\nC. ...\nD. ...'} className="mt-1 w-full p-2.5 rounded-xl border bg-white dark:bg-slate-900 text-xs"/></label>}
          {draft.questionType==='true_false'&&<p className="text-xs text-slate-500">Pilihan otomatis: Benar atau Salah.</p>}
          <label className="block text-xs font-semibold">Kunci jawaban / pedoman penilaian<textarea required rows={2} value={draft.answerKey} onChange={e=>setField('answerKey',e.target.value)} placeholder={draft.questionType==='essay'?'Pedoman jawaban dan unsur yang harus ada...':'Kunci jawaban...'} className="mt-1 w-full p-2.5 rounded-xl border bg-white dark:bg-slate-900 text-sm"/></label>
          <label className="block text-xs font-semibold">Pembahasan (opsional)<textarea rows={2} value={draft.explanation} onChange={e=>setField('explanation',e.target.value)} className="mt-1 w-full p-2.5 rounded-xl border bg-white dark:bg-slate-900 text-xs"/></label>
          <div className="grid grid-cols-2 gap-2">
            <label className="text-xs font-semibold">Pembuat<input required value={draft.creator} onChange={e=>setField('creator',e.target.value)} className="mt-1 w-full p-2 rounded-lg border bg-white dark:bg-slate-900 text-xs"/></label>
            <label className="text-xs font-semibold">Status<select value={draft.status} onChange={e=>setField('status',e.target.value as Draft['status'])} className="mt-1 w-full p-2 rounded-lg border bg-white dark:bg-slate-900 text-xs"><option value="active">Aktif</option><option value="inactive">Nonaktif</option></select></label>
          </div>
          <button disabled={saving} type="submit" className="w-full py-2.5 rounded-xl bg-teal-700 hover:bg-teal-800 disabled:opacity-50 text-white text-xs font-bold inline-flex items-center justify-center gap-2">{saving?<Loader2 className="w-4 h-4 animate-spin"/>:<Save className="w-4 h-4"/>}{saving?'Menyimpan...':'Simpan ke Bank Soal'}</button>
        </form>
      </div>
    </div>
  </div>;
}
