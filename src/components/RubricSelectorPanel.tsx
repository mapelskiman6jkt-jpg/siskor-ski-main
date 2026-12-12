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
      className="crystal-panel rounded-2xl px-4 sm:px-5 py-3.5 space-y-2.5"
    >
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div className="flex items-start gap-2.5 min-w-0">
          <div className="w-8 h-8 rounded-xl bg-teal-50/90 dark:bg-teal-950/60 border border-teal-200/80 dark:border-teal-700/60 text-teal-700 dark:text-teal-300 flex items-center justify-center shrink-0 mt-0.5 shadow-2xs">
            <Layers className="w-4 h-4" />
          </div>
          <div className="min-w-0">
            <h2 className="text-sm font-bold text-slate-900 dark:text-white">
              Rubrik Penilaian Tugas
            </h2>
            <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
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
            className="crystal-input flex-1 min-w-0 px-3 py-1.5 min-h-[38px] text-xs sm:text-[13px] font-medium rounded-xl focus:outline-none disabled:opacity-60"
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
              className="crystal-card px-3 py-1.5 min-h-[38px] text-xs font-semibold text-slate-700 dark:text-slate-200 hover:text-slate-950 dark:hover:text-white rounded-xl inline-flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50 whitespace-nowrap"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              <span>Segarkan</span>
            </button>

            <button
              type="button"
              onClick={onOpenManager}
              className="flex-1 sm:flex-none px-3.5 py-1.5 min-h-[38px] text-xs font-semibold text-white bg-teal-700 hover:bg-teal-800 dark:bg-teal-600 dark:hover:bg-teal-500 rounded-xl inline-flex items-center justify-center gap-1.5 whitespace-nowrap cursor-pointer shadow-xs transition-colors"
            >
              <Settings2 className="w-3.5 h-3.5" />
              <span>Kelola / Buat Rubrik</span>
            </button>
          </div>
        </div>
      </div>

      {error && (
        <div className="flex items-center gap-2 text-xs text-rose-800 dark:text-rose-200 bg-rose-50/85 dark:bg-rose-950/60 border border-rose-200 dark:border-rose-800/70 rounded-xl px-3 py-2">
          <AlertCircle className="w-3.5 h-3.5 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {activeRubric ? (
        <div className="border-t border-slate-200/60 dark:border-slate-700/60 pt-2.5 text-xs text-slate-700 dark:text-slate-300 space-y-1.5">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-bold text-teal-800 dark:text-teal-300">
              Mode Rubrik Kustom Aktif: {activeRubric.title}
            </span>
            <span aria-hidden="true" className="text-slate-400 dark:text-slate-500">·</span>
            <span className="text-slate-600 dark:text-slate-300 tabular-nums">
              Versi {activeRubric.version || 1}
            </span>
            <span aria-hidden="true" className="text-slate-400 dark:text-slate-500">·</span>
            <span className="text-slate-600 dark:text-slate-300 tabular-nums">
              {activeRubric.criteria.length} Kriteria
            </span>
          </div>
          <div className="flex flex-wrap gap-x-3 gap-y-1 text-[11px] text-slate-600 dark:text-slate-300 tabular-nums">
            {activeRubric.criteria.map((c, idx) => (
              <span key={c.id}>
                {idx + 1}. {c.name} ({c.weight}% · skala {c.scaleMin}–{c.scaleMax}
                {Array.isArray(c.levels) && c.levels.length > 0 ? ` · ${c.levels.length} level` : ''})
              </span>
            ))}
          </div>
        </div>
      ) : (
        <p className="text-[11px] text-slate-600 dark:text-slate-400 border-t border-slate-200/60 dark:border-slate-700/60 pt-2">
          Mode bawaan menilai Orisinalitas dan Kesesuaian Tema SKI tanpa rincian kriteria kustom.
        </p>
      )}
    </section>
  );
}
