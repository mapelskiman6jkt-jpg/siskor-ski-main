import { useState } from 'react';
import { ChevronDown, ChevronUp, Clock, Scale } from 'lucide-react';

export function KetentuanPanel() {
  const [expanded, setExpanded] = useState(false);

  return (
    <section
      id="ketentuan"
      className="crystal-panel rounded-2xl px-4 sm:px-5 py-3.5 transition-all"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-xs sm:text-[13px] text-slate-700 dark:text-slate-300">
          <span className="inline-flex items-center gap-2 font-bold text-slate-900 dark:text-white">
            <span className="w-7 h-7 rounded-xl bg-teal-50/90 dark:bg-teal-950/60 border border-teal-200/80 dark:border-teal-700/60 text-teal-700 dark:text-teal-300 inline-flex items-center justify-center shrink-0">
              <Scale className="w-3.5 h-3.5" />
            </span>
            Aturan Mengikat SKI (80–95)
          </span>
          <span className="text-slate-400 dark:text-slate-500" aria-hidden="true">·</span>
          <span className="inline-flex items-center gap-1.5 text-slate-700 dark:text-slate-300">
            <Clock className="w-3.5 h-3.5 text-teal-700 dark:text-teal-400" />
            Infografis 1:{' '}
            <strong className="font-semibold text-slate-900 dark:text-white tabular-nums">
              10 Sep 2026 23.00 WIB
            </strong>
          </span>
          <span className="text-slate-400 dark:text-slate-500" aria-hidden="true">·</span>
          <span className="text-slate-700 dark:text-slate-300">
            Infografis 2 &amp; 3:{' '}
            <strong className="font-semibold text-slate-900 dark:text-white tabular-nums">
              30 Nov 2026 23.00 WIB
            </strong>
          </span>
        </div>

        <button
          type="button"
          onClick={() => setExpanded((prev) => !prev)}
          className="crystal-card px-3 py-1.5 rounded-xl inline-flex items-center gap-1.5 text-xs font-semibold text-teal-800 dark:text-teal-300 hover:text-teal-950 dark:hover:text-teal-200 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
        >
          {expanded ? 'Sembunyikan Rincian Aturan' : 'Lihat Aturan Mengikat WIB & Penilaian'}
          {expanded ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
        </button>
      </div>

      {expanded && (
        <div className="mt-3.5 pt-3.5 border-t border-slate-200/60 dark:border-slate-700/60 grid grid-cols-1 md:grid-cols-2 gap-4 text-xs leading-relaxed text-slate-700 dark:text-slate-300">
          <div className="crystal-card rounded-2xl p-3.5 space-y-1.5">
            <h3 className="text-sm font-bold text-slate-900 dark:text-white">
              Komponen Nilai Tugas (6 Komponen + Deskripsi)
            </h3>
            <p>
              Di bawah masing-masing kolom Infografis 1, 2, dan 3 terdapat 2 kolom nilai:{' '}
              <strong className="text-slate-900 dark:text-white">Orisinalitas (80–95)</strong> (keaslian, kreativitas, karakter karya)
              dan <strong className="text-slate-900 dark:text-white">Kesesuaian Tema (80–95)</strong> (ketepatan isi, relevansi
              materi SKI, dan kesesuaian tugas), diikuti kolom{' '}
              <strong className="text-slate-900 dark:text-white">Deskripsi &amp; Alasan Nilai Kosong/Nol</strong>.
            </p>
            <p>
              Nilai bersifat objektif berdasarkan pemeriksaan karya nyata (gambar/infografis maupun dokumen teks).
              Kolom <strong className="text-slate-900 dark:text-white">Nilai Rata2 (Infografis)</strong> sebelum kolom LKS menghitung
              rata-rata seluruh komponen yang dinilai dan langsung mengisi{' '}
              <strong className="text-slate-900 dark:text-white">Nilai ATS</strong>. Unduhan tersedia dalam format{' '}
              <strong className="text-slate-900 dark:text-white">Word, Excel, &amp; PDF (F4 Landscape)</strong>.
            </p>
          </div>

          <div className="crystal-card rounded-2xl p-3.5 space-y-1.5">
            <h3 className="text-sm font-bold text-slate-900 dark:text-white">
              Aturan Mengikat Batas Waktu (WIB) &amp; Nilai Nol
            </h3>
            <ul className="space-y-1 list-disc pl-4">
              <li>
                Minimal 1 infografis memiliki bukti waktu pengumpulan sah (<code>VERIFIED_SUBMISSION_TIME</code>) ≤ 10
                Sep 2026 23.00 WIB dan lainnya ≤ 30 Nov 2026 23.00 WIB: ketiganya dinilai penuh.
              </li>
              <li>
                Keterlambatan yang terbukti (Infografis 1 &gt; 10 Sep tanpa pengecualian sah, atau Infografis 2/3 &gt;
                30 Nov 2026 23.00 WIB): memperoleh <strong className="text-slate-900 dark:text-white">nilai 0</strong> beserta bukti
                waktunya.
              </li>
              <li>
                Tanggal tanpa jam, waktu kosong/bertentangan, atau hanya waktu pembuatan/modifikasi dokumen berstatus{' '}
                <strong className="text-slate-900 dark:text-white">PERLU VERIFIKASI</strong> (nilai dikosongkan sementara hingga
                diverifikasi guru).
              </li>
              <li>
                Entri tanpa link pengumpulan, tautan terkunci (403), file terhapus (404), link rusak, atau tautan
                duplikat antar siswa diberi <strong className="text-slate-900 dark:text-white">nilai 0</strong> beserta alasan
                spesifiknya.
              </li>
            </ul>
          </div>
        </div>
      )}
    </section>
  );
}
