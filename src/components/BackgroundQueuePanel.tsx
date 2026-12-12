import React, { useEffect, useState } from 'react';
import {
  Activity,
  CheckCircle2,
  Clock,
  Eye,
  KeyRound,
  Loader2,
  PauseCircle,
  Timer,
  Trash2,
  XCircle,
} from 'lucide-react';
import type {
  GeminiRotationStats,
  GlobalQueueBenchmark,
  GradingJobStatus,
  GradingJobSummary,
} from '../../shared/types.ts';

interface BackgroundQueuePanelProps {
  jobs: GradingJobSummary[];
  benchmark: GlobalQueueBenchmark | null;
  geminiRotation?: GeminiRotationStats;
  onCancelJob: (jobId: string) => Promise<void>;
  onClearCompleted: () => Promise<void>;
  onSelectClass: (className: string) => void;
}

function formatDurationMs(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const hours = Math.floor(totalSec / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;
  if (hours > 0) {
    return `${hours}j ${String(mins).padStart(2, '0')}m ${String(secs).padStart(2, '0')}d`;
  }
  if (mins > 0) {
    return `${mins}m ${String(secs).padStart(2, '0')}d`;
  }
  return `${secs} dtk`;
}

function formatTimeShortWIB(epochMs: number | null): string {
  if (!epochMs) return '-';
  try {
    return (
      new Intl.DateTimeFormat('id-ID', {
        timeZone: 'Asia/Jakarta',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hour12: false,
      }).format(new Date(epochMs)) + ' WIB'
    );
  } catch {
    return '-';
  }
}

function liveJobNetDuration(job: GradingJobSummary, nowMs: number): {
  netMs: number;
  pausedMs: number;
  grossMs: number;
} {
  if (!job.startedAtMs) {
    return { netMs: 0, pausedMs: job.totalPausedMs, grossMs: 0 };
  }
  const end = job.completedAtMs ?? nowMs;
  const isLocallyPaused = job.status === 'waiting_quota_reset' && job.pausedAtMs !== null;
  const elapsedSinceFetch =
    !job.completedAtMs && job.lastUpdatedEpochMs > 0
      ? Math.max(0, nowMs - job.lastUpdatedEpochMs)
      : 0;
  const grossMs = Math.max(job.grossDurationMs, end - job.startedAtMs);
  const pausedMs = job.totalPausedMs + (isLocallyPaused ? elapsedSinceFetch : 0);
  const netMs = isLocallyPaused
    ? job.netDurationMs
    : Math.max(0, grossMs - pausedMs);
  return { netMs, pausedMs, grossMs };
}

function StatusBadge({ status }: { status: GradingJobStatus }) {
  switch (status) {
    case 'running':
      return (
        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg text-[11px] font-semibold bg-teal-100/85 dark:bg-teal-950/75 text-teal-900 dark:text-teal-200 border border-teal-200/80 dark:border-teal-700/60">
          <Loader2 className="w-3 h-3 animate-spin" />
          Berjalan
        </span>
      );
    case 'queued':
      return (
        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg text-[11px] font-semibold bg-sky-100/85 dark:bg-sky-950/75 text-sky-900 dark:text-sky-200 border border-sky-200/80 dark:border-sky-700/60">
          <Clock className="w-3 h-3" />
          Mengantre
        </span>
      );
    case 'waiting_quota_reset':
      return (
        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg text-[11px] font-semibold bg-amber-100/90 dark:bg-amber-950/75 text-amber-950 dark:text-amber-200 border border-amber-300/80 dark:border-amber-700/60">
          <PauseCircle className="w-3 h-3" />
          Menunggu Reset Kuota
        </span>
      );
    case 'completed':
      return (
        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg text-[11px] font-semibold bg-emerald-100/85 dark:bg-emerald-950/75 text-emerald-900 dark:text-emerald-200 border border-emerald-200/80 dark:border-emerald-700/60">
          <CheckCircle2 className="w-3 h-3" />
          Selesai
        </span>
      );
    case 'cancelled':
      return (
        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg text-[11px] font-semibold bg-slate-200/85 dark:bg-slate-800 text-slate-700 dark:text-slate-300 border border-slate-300/80 dark:border-slate-700">
          <XCircle className="w-3 h-3" />
          Dibatalkan
        </span>
      );
  }
}

export const BackgroundQueuePanel: React.FC<BackgroundQueuePanelProps> = ({
  jobs,
  benchmark,
  geminiRotation,
  onCancelJob,
  onClearCompleted,
  onSelectClass,
}) => {
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const [cancellingId, setCancellingId] = useState<string | null>(null);
  const [clearingCompleted, setClearingCompleted] = useState(false);

  const hasActiveOrPaused = jobs.some(
    (j) =>
      j.status === 'running' ||
      j.status === 'queued' ||
      j.status === 'waiting_quota_reset'
  );

  useEffect(() => {
    if (!hasActiveOrPaused) return;
    setNowMs(Date.now());
    const timer = window.setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => window.clearInterval(timer);
  }, [hasActiveOrPaused]);

  if (jobs.length === 0) {
    return null;
  }

  const totalItems = benchmark?.totalItems ?? jobs.reduce((s, j) => s + j.totalItems, 0);
  const completedItems =
    benchmark?.completedItems ?? jobs.reduce((s, j) => s + j.completedItems, 0);
  const globalPct =
    totalItems > 0 ? Math.min(100, Math.round((completedItems / totalItems) * 100)) : 100;

  const isGlobalPaused = benchmark?.overallStatus === 'waiting_quota_reset';
  const isGlobalRunning = benchmark?.overallStatus === 'running';
  const nextAutoResumeSec =
    benchmark?.nextAutoResumeAtMs !== null && benchmark?.nextAutoResumeAtMs !== undefined
      ? Math.max(1, Math.ceil((benchmark.nextAutoResumeAtMs - nowMs) / 1000))
      : null;

  const globalEndMs =
    benchmark?.completedAtMs ?? (hasActiveOrPaused ? nowMs : Date.now());
  const globalGrossMs =
    benchmark?.startedAtMs !== null && benchmark?.startedAtMs !== undefined
      ? Math.max(benchmark.grossDurationMs, globalEndMs - benchmark.startedAtMs)
      : benchmark?.grossDurationMs ?? 0;
  const globalPausedMs = benchmark?.totalPausedMs ?? 0;
  const globalNetMs = Math.max(0, globalGrossMs - globalPausedMs);

  const hasCompletedJobs = jobs.some(
    (j) => j.status === 'completed' || j.status === 'cancelled'
  );

  return (
    <section
      aria-label="Antrean Penilaian Latar Belakang & Benchmarking"
      className="crystal-panel rounded-2xl p-4 sm:p-5 space-y-4"
    >
      {/* Top Global Progress & Benchmark Summary */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3.5">
        <div className="space-y-1 min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <Activity className="w-4 h-4 text-teal-700 dark:text-teal-400 shrink-0" />
            <h2 className="text-sm sm:text-base font-bold text-slate-900 dark:text-white">
              Antrean Penilaian Latar Belakang (Multi-Kelas)
            </h2>
            {isGlobalPaused ? (
              <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-lg text-[11px] font-bold bg-amber-100/90 dark:bg-amber-950/80 text-amber-950 dark:text-amber-200 border border-amber-300/80 dark:border-amber-700/70">
                <PauseCircle className="w-3.5 h-3.5" />
                Menunggu Reset Kuota (Auto-Resume
                {nextAutoResumeSec ? ` · ${nextAutoResumeSec} dtk` : ''})
              </span>
            ) : isGlobalRunning ? (
              <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-lg text-[11px] font-bold bg-teal-100/90 dark:bg-teal-950/80 text-teal-900 dark:text-teal-200 border border-teal-300/80 dark:border-teal-700/70">
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                Berjalan di Server
              </span>
            ) : (
              <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-lg text-[11px] font-bold bg-emerald-100/90 dark:bg-emerald-950/80 text-emerald-900 dark:text-emerald-200 border border-emerald-300/80 dark:border-emerald-700/70">
                <CheckCircle2 className="w-3.5 h-3.5" />
                Semua Antrean Selesai
              </span>
            )}
          </div>
          <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
            {isGlobalPaused
              ? 'Seluruh API Key sedang mencapai batas kuota sementara. Antrean TIDAK gagal—server otomatis mengecek pemulihan setiap 60 detik dan melanjutkan dari siswa terakhir.'
              : isGlobalRunning
              ? 'Penilaian berjalan paralel di server dan setiap hasil siswa langsung tersimpan ke database kelas secara real-time. Anda bebas membuka kelas lain atau menambah kelas baru.'
              : 'Seluruh tugas dalam antrean telah diproses dan tersimpan otomatis ke tabel nilai masing-masing kelas.'}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {hasCompletedJobs && (
            <button
              type="button"
              disabled={clearingCompleted}
              onClick={async () => {
                setClearingCompleted(true);
                try {
                  await onClearCompleted();
                } finally {
                  setClearingCompleted(false);
                }
              }}
              className="crystal-card px-3 py-1.5 min-h-[34px] rounded-xl text-xs font-semibold text-slate-700 dark:text-slate-200 hover:text-rose-700 dark:hover:text-rose-300 inline-flex items-center gap-1.5 cursor-pointer"
            >
              {clearingCompleted ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Trash2 className="w-3.5 h-3.5" />
              )}
              <span>Bersihkan Selesai</span>
            </button>
          )}
        </div>
      </div>

      {/* Global Progress Bar + Benchmarking Metrics */}
      <div className="crystal-card rounded-2xl p-3.5 space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
          <span className="font-semibold text-slate-900 dark:text-white tabular-nums">
            Progres Global: {completedItems} / {totalItems} siswa ({globalPct}%) · {jobs.length} kelas
          </span>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-slate-700 dark:text-slate-300 tabular-nums">
            <span className="inline-flex items-center gap-1">
              <Clock className="w-3 h-3 text-slate-500 dark:text-slate-400" />
              Mulai: <strong className="text-slate-900 dark:text-white">{formatTimeShortWIB(benchmark?.startedAtMs ?? null)}</strong>
            </span>
            <span className="inline-flex items-center gap-1">
              <Timer className="w-3 h-3 text-teal-700 dark:text-teal-400" />
              Durasi Bersih:{' '}
              <strong className="text-teal-800 dark:text-teal-300 font-mono">
                {formatDurationMs(globalNetMs)}
              </strong>
            </span>
            {globalPausedMs > 0 && (
              <span>
                Jeda Kuota:{' '}
                <strong className="text-amber-800 dark:text-amber-300 font-mono">
                  {formatDurationMs(globalPausedMs)}
                </strong>
              </span>
            )}
            <span>
              Selesai:{' '}
              <strong className="text-slate-900 dark:text-white">
                {benchmark?.completedAtMs ? formatTimeShortWIB(benchmark.completedAtMs) : 'Berlangsung'}
              </strong>
            </span>
          </div>
        </div>
        <div className="crystal-progress-track h-2 w-full rounded-full overflow-hidden">
          <div
            className={`h-full rounded-full transition-all duration-300 ${
              isGlobalPaused
                ? 'bg-amber-500'
                : 'bg-gradient-to-r from-teal-600 to-sky-600'
            }`}
            style={{ width: `${Math.max(globalPct, totalItems > 0 ? 3 : 100)}%` }}
          />
        </div>
      </div>

      {/* 10 API Key Pool Status Strip */}
      {geminiRotation && geminiRotation.keys && geminiRotation.keys.length > 0 && (
        <div className="space-y-1.5">
          <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] font-semibold text-slate-700 dark:text-slate-300">
            <span className="inline-flex items-center gap-1.5">
              <KeyRound className="w-3.5 h-3.5 text-teal-700 dark:text-teal-400" />
              Status Pool {geminiRotation.totalKeys} API Key Gemini ({geminiRotation.availableKeys} siap ·{' '}
              {geminiRotation.coolingKeys} cooldown · {geminiRotation.dailyExhaustedKeys} limit harian)
            </span>
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-5 lg:grid-cols-10 gap-1.5">
            {geminiRotation.keys.map((k) => {
              const badgeColor =
                k.status === 'ready'
                  ? 'border-emerald-300/80 dark:border-emerald-700/60 bg-emerald-50/75 dark:bg-emerald-950/45 text-emerald-900 dark:text-emerald-200'
                  : k.status === 'cooldown_minute'
                  ? 'border-amber-300/80 dark:border-amber-700/60 bg-amber-50/80 dark:bg-amber-950/45 text-amber-900 dark:text-amber-200'
                  : k.status === 'daily_exhausted'
                  ? 'border-orange-300/80 dark:border-orange-700/60 bg-orange-50/80 dark:bg-orange-950/45 text-orange-900 dark:text-orange-200'
                  : 'border-rose-300/80 dark:border-rose-700/60 bg-rose-50/80 dark:bg-rose-950/45 text-rose-900 dark:text-rose-200';
              const statusText =
                k.status === 'ready'
                  ? 'Siap'
                  : k.status === 'cooldown_minute'
                  ? `Jeda ${k.remainingCooldownSec ?? 60}d`
                  : k.status === 'daily_exhausted'
                  ? 'Limit Harian'
                  : 'Nonaktif';

              return (
                <div
                  key={k.index}
                  title={k.lastErrorReason || `${k.label}: ${statusText} (${k.successCount} sukses)`}
                  className={`rounded-xl border px-2 py-1.5 text-[11px] flex flex-col justify-between gap-0.5 ${badgeColor}`}
                >
                  <div className="flex items-center justify-between gap-1 font-bold tabular-nums">
                    <span>{k.label}</span>
                    <span className="text-[10px] opacity-80">{k.successCount}x</span>
                  </div>
                  <div className="text-[10px] font-semibold truncate">{statusText}</div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Per-Class Job Cards */}
      <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3">
        {jobs.map((job) => {
          const pct =
            job.totalItems > 0
              ? Math.min(100, Math.round((job.completedItems / job.totalItems) * 100))
              : 100;
          const { netMs, pausedMs } = liveJobNetDuration(job, nowMs);
          const isCanCancel =
            job.status === 'queued' ||
            job.status === 'running' ||
            job.status === 'waiting_quota_reset';

          return (
            <div
              key={job.jobId}
              className="crystal-card rounded-2xl p-3.5 space-y-2.5 flex flex-col justify-between"
            >
              <div className="space-y-2">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <span className="text-xs sm:text-sm font-bold text-slate-900 dark:text-white">
                        Kelas {job.className}
                      </span>
                      {job.isSupplemental && (
                        <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-sky-100/80 dark:bg-sky-950/70 text-sky-900 dark:text-sky-200">
                          Menyusul
                        </span>
                      )}
                    </div>
                    <p
                      className="text-[11px] text-slate-500 dark:text-slate-400 truncate mt-0.5"
                      title={job.fileNames.join(', ')}
                    >
                      {job.fileNames.join(', ')}
                    </p>
                  </div>
                  <StatusBadge status={job.status} />
                </div>

                <div className="space-y-1">
                  <div className="flex items-center justify-between text-[11px] tabular-nums">
                    <span className="text-slate-700 dark:text-slate-300 font-medium truncate">
                      {job.completedItems}/{job.totalItems} siswa ({pct}%)
                    </span>
                    <span className="font-mono font-semibold text-teal-800 dark:text-teal-300 shrink-0">
                      {formatDurationMs(netMs)}
                    </span>
                  </div>
                  <div className="crystal-progress-track h-1.5 w-full rounded-full overflow-hidden">
                    <div
                      className={`h-full rounded-full transition-all duration-300 ${
                        job.status === 'waiting_quota_reset'
                          ? 'bg-amber-500'
                          : job.status === 'completed'
                          ? 'bg-emerald-600'
                          : 'bg-gradient-to-r from-teal-600 to-sky-600'
                      }`}
                      style={{ width: `${Math.max(pct, job.totalItems > 0 ? 4 : 100)}%` }}
                    />
                  </div>
                </div>

                <p className="text-[11px] text-slate-600 dark:text-slate-300 line-clamp-2 leading-relaxed">
                  {job.statusMessage}
                </p>

                <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[10px] text-slate-500 dark:text-slate-400 tabular-nums">
                  <span>Dinilai: <strong className="text-emerald-700 dark:text-emerald-400">{job.successCount}</strong></span>
                  <span>Perlu Periksa: <strong className="text-amber-700 dark:text-amber-400">{job.needReviewCount}</strong></span>
                  <span>Nilai 0: <strong className="text-rose-700 dark:text-rose-400">{job.zeroCount}</strong></span>
                  {pausedMs > 0 && (
                    <span>Jeda: <strong className="text-amber-700 dark:text-amber-400">{formatDurationMs(pausedMs)}</strong></span>
                  )}
                </div>
              </div>

              <div className="flex items-center justify-between gap-2 pt-2 border-t border-slate-200/60 dark:border-slate-700/60">
                <button
                  type="button"
                  onClick={() => {
                    onSelectClass(job.className);
                    const el = document.getElementById('hasil-penilaian');
                    el?.scrollIntoView({ behavior: 'smooth' });
                  }}
                  className="crystal-card px-2.5 py-1 rounded-lg text-[11px] font-semibold text-teal-800 dark:text-teal-300 hover:text-teal-950 dark:hover:text-white inline-flex items-center gap-1 cursor-pointer"
                >
                  <Eye className="w-3 h-3" />
                  <span>Lihat Nilai</span>
                </button>

                {isCanCancel && (
                  <button
                    type="button"
                    disabled={cancellingId === job.jobId}
                    onClick={async () => {
                      setCancellingId(job.jobId);
                      try {
                        await onCancelJob(job.jobId);
                      } finally {
                        setCancellingId(null);
                      }
                    }}
                    className="px-2.5 py-1 rounded-lg text-[11px] font-semibold text-rose-700 dark:text-rose-300 hover:bg-rose-50 dark:hover:bg-rose-950/60 inline-flex items-center gap-1 cursor-pointer"
                  >
                    {cancellingId === job.jobId ? (
                      <Loader2 className="w-3 h-3 animate-spin" />
                    ) : (
                      <XCircle className="w-3 h-3" />
                    )}
                    <span>Batalkan</span>
                  </button>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
};
