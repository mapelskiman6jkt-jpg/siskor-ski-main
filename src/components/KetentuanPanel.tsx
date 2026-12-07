import { useState } from 'react';
import { ChevronDown, ChevronUp, Clock, Scale } from 'lucide-react';

export function KetentuanPanel() {
  const [expanded, setExpanded] = useState(false);

  return (
    <section
      id="ketentuan"
      className="bg-white border border-slate-200 rounded-xl px-6 py-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex flex-wrap items-center gap-x-6 gap-y-2 text-sm text-slate-700">
          <span className="inline-flex items-center gap-2 font-semibold text-slate-900">
            <Scale className="w-4 h-4 text-teal-700" />
            Aturan Mengikat SKI (80–95)
          </span>
          <span className="text-slate-400" aria-hidden="true">·</span>
          <span className="inline-flex items-center gap-1.5 text-slate-600">
            <Clock className="w-3.5 h-3.5 text-slate-500" />
            Infografis 1: <strong className="font-medium text-slate-900 tabular-nums">10 Sep 2026 23.00 WIB</strong>
          </span>
          <span className="text-slate-400" aria-hidden="true">·</span>
          <span className="text-slate-600">
            Infografis 2 &amp; 3: <strong className="font-medium text-slate-900 tabular-nums">30 Nov 2026 23.00 WIB</strong>
          </span>
        </div>

        <button
          type="button"
          onClick={() => setExpanded((prev) => !prev)}
          className="inline-flex items-center gap-1.5 text-xs font-medium text-teal-700 hover:text-teal-900 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
        >
          {expanded ? 'Sembunyikan Rincian Aturan' : 'Lihat Aturan Mengikat WIB & Penilaian'}
          {expanded ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
        </button>
      </div>

      {expanded && (
        <div className="mt-4 pt-4 border-t border-slate-100 grid grid-cols-1 md:grid-cols-2 gap-6 text-xs leading-relaxed text-slate-600">
          <div className="space-y-1.5">
            <h3 className="text-sm font-semibold text-slate-900">Komponen Nilai Tugas (6 Komponen + Deskripsi)</h3>
            <p>
              Di bawah masing-masing kolom Infografis 1, 2, dan 3 terdapat 2 kolom nilai:{' '}
              <strong className="text-slate-800">Orisinalitas (80–95)</strong> (keaslian, kreativitas, karakter karya)
              dan <strong className="text-slate-800">Kesesuaian Tema (80–95)</strong> (ketepatan isi, relevansi
              materi SKI, dan kesesuaian tugas), diikuti kolom{' '}
              <strong className="text-slate-800">Deskripsi &amp; Alasan Nilai Kosong/Nol</strong>.
            </p>
            <p>
              Nilai bersifat objektif berdasarkan pemeriksaan karya nyata (gambar/infografis maupun dokumen teks).
              Kolom <strong className="text-slate-800">Nilai Rata2 (Infografis)</strong> sebelum kolom LKS menghitung
              rata-rata seluruh komponen yang dinilai dan langsung mengisi{' '}
              <strong className="text-slate-800">Nilai ATS</strong>. Unduhan tersedia dalam format{' '}
              <strong className="text-slate-800">Word, Excel, &amp; PDF (F4 Landscape)</strong>.
            </p>
          </div>

          <div className="space-y-1.5">
            <h3 className="text-sm font-semibold text-slate-900">Aturan Mengikat Batas Waktu (WIB) &amp; Nilai Nol</h3>
            <ul className="space-y-1 list-disc pl-4">
              <li>Ketiga infografis ≤ 10 Sep 2026 23.00 WIB: ketiganya dinilai (kewajiban 30 Nov gugur).</li>
              <li>Minimal 1 infografis ≤ 10 Sep 2026 dan lainnya ≤ 30 Nov 2026 23.00 WIB: ketiganya dinilai.</li>
              <li>Ketiganya &gt; 10 Sep namun ≤ 30 Nov 2026 23.00 WIB: hanya Infografis 2 &amp; 3 dinilai; Infografis 1 dikosongkan.</li>
              <li>Melewati 30 Nov 2026 23.00 WIB: dikosongkan (bukan nol) beserta keterangannya.</li>
              <li>
                Entri tanpa link pengumpulan, tanpa waktu pengumpulan yang dapat dibaca, tautan terkunci (403), file
                terhapus (404), link rusak, atau tautan duplikat antar siswa diberi{' '}
                <strong className="text-slate-800">nilai 0</strong> beserta alasan spesifiknya.
              </li>
            </ul>
          </div>
        </div>
      )}
    </section>
  );
}
