import { AlertCircle, Layers, RefreshCw, Settings2 } from 'lucide-react';
import { RubricDefinition } from '../../shared/rubricTypes.ts';

interface RubricSelectorPanelProps {
  rubrics: RubricDefinition[];
  loading: boolean;
  error: string | null;
  selectedRubricId: string;
  onSelectRubric: (rubricId: string) => void;
  onOpenManager: () => void;
  onRefresh: () => void;
  disabled?: boolean;
}

export function RubricSelectorPanel({
  rubrics,
  loading,
  error,
  selectedRubricId,
  onSelectRubric,
  onOpenManager,
  onRefresh,
  disabled = false,
}: RubricSelectorPanelProps) {
  const activeRubric = rubrics.find((r) => r.rubricId === selectedRubricId) || null;

  return (
    <section
      aria-label="Pemilihan Rubrik Penilaian"
      className="bg-white border border-slate-200 rounded-xl px-4 sm:px-6 py-4 space-y-3"
    >
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div className="flex items-start gap-2.5 min-w-0">
          <div className="w-8 h-8 rounded-lg bg-emerald-50 border border-emerald-200 text-emerald-700 flex items-center justify-center shrink-0 mt-0.5">
            <Layers className="w-4 h-4" />
          </div>
          <div className="min-w-0">
            <h2 className="text-sm font-semibold text-slate-900">
              Rubrik Penilaian Tugas
            </h2>
            <p className="text-xs text-slate-600 leading-relaxed">
              Pilih rubrik kustom untuk menilai tiap kriteria secara terperinci, atau biarkan pada mode bawaan sistem.
            </p>
          </div>
        </div>

        <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2 lg:min-w-[460px]">
          <select
            id="rubric-selector-dropdown"
            aria-label="Pilih rubrik penilaian tugas"
            disabled={disabled || loading}
            value={selectedRubricId}
            onChange={(e) => onSelectRubric(e.target.value)}
            className="flex-1 min-w-0 px-3 py-2 min-h-[40px] text-xs sm:text-sm font-medium border border-slate-300 rounded-lg bg-white text-slate-900 focus:outline-none focus:border-emerald-600 disabled:opacity-60"
          >
            <option value="">
              Rubrik Bawaan Sistem (Standar Infografis: Orisinalitas &amp; Kesesuaian Tema)
            </option>
            {rubrics.map((r) => (
              <option key={r.rubricId} value={r.rubricId}>
                {r.title} ({r.criteria.length} kriteria · v{r.version || 1})
              </option>
            ))}
          </select>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={onRefresh}
              disabled={loading}
              aria-label="Segarkan daftar rubrik"
              className="px-3 py-2 min-h-[40px] text-xs font-medium text-slate-700 bg-slate-50 hover:bg-slate-100 border border-slate-300 rounded-lg inline-flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              <span>Segarkan</span>
            </button>

            <button
              type="button"
              onClick={onOpenManager}
              className="flex-1 sm:flex-none px-3.5 py-2 min-h-[40px] text-xs font-semibold text-white bg-emerald-700 hover:bg-emerald-800 rounded-lg inline-flex items-center justify-center gap-1.5 whitespace-nowrap cursor-pointer"
            >
              <Settings2 className="w-3.5 h-3.5" />
              <span>Kelola / Buat Rubrik</span>
            </button>
          </div>
        </div>
      </div>

      {error && (
        <div className="flex items-center gap-2 text-xs text-rose-700 bg-rose-50 border border-rose-200 rounded-lg px-3 py-2">
          <AlertCircle className="w-3.5 h-3.5 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {activeRubric ? (
        <div className="border-t border-slate-100 pt-2.5 text-xs text-slate-700 space-y-1.5">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-semibold text-emerald-800">
              Mode Rubrik Kustom Aktif: {activeRubric.title}
            </span>
            <span aria-hidden="true" className="text-slate-400">·</span>
            <span className="text-slate-600 tabular-nums">
              Versi {activeRubric.version || 1}
            </span>
            <span aria-hidden="true" className="text-slate-400">·</span>
            <span className="text-slate-600 tabular-nums">
              {activeRubric.criteria.length} Kriteria
            </span>
          </div>
          <div className="flex flex-wrap gap-x-3 gap-y-1 text-[11px] text-slate-600 tabular-nums">
            {activeRubric.criteria.map((c, idx) => (
              <span key={c.id}>
                {idx + 1}. {c.name} ({c.weight}% · skala {c.scaleMin}–{c.scaleMax}
                {Array.isArray(c.levels) && c.levels.length > 0 ? ` · ${c.levels.length} level` : ''})
              </span>
            ))}
          </div>
        </div>
      ) : (
        <p className="text-[11px] text-slate-500 border-t border-slate-100 pt-2">
          Mode bawaan menilai Orisinalitas dan Kesesuaian Tema SKI tanpa rincian kriteria kustom.
        </p>
      )}
    </section>
  );
}
