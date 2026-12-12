import React, { useEffect, useState } from 'react';
import {
  AlertCircle,
  CheckCircle,
  Copy,
  Edit2,
  FileText,
  Layers,
  Plus,
  RefreshCw,
  Save,
  Trash2,
  X,
} from 'lucide-react';
import { RubricCriterion, RubricDefinition, RubricLevel } from '../../shared/rubricTypes.ts';
import { ApiError, apiFetch, apiGetJson, apiPostJson, apiPutJson } from '../lib/apiClient.ts';

interface RubricManagerModalProps {
  isOpen: boolean;
  onClose: () => void;
  onRubricsChanged?: () => void;
}

function defaultLevelsForScale(scaleMin: number, scaleMax: number): RubricLevel[] {
  const mid = Number(((scaleMin + scaleMax) / 2).toFixed(2));
  const high = Number((scaleMin + (scaleMax - scaleMin) * 0.85).toFixed(2));
  return [
    {
      score: scaleMax,
      label: 'Sangat Baik',
      description: 'Memenuhi seluruh indikator kriteria dengan bukti lengkap dan akurat.',
    },
    {
      score: high,
      label: 'Baik',
      description: 'Memenuhi sebagian besar indikator kriteria dengan bukti yang jelas.',
    },
    {
      score: mid,
      label: 'Cukup',
      description: 'Memenuhi indikator dasar namun masih perlu pendalaman.',
    },
    {
      score: scaleMin,
      label: 'Kurang',
      description: 'Belum memenuhi indikator atau bukti tidak memadai.',
    },
  ];
}

export const RubricManagerModal: React.FC<RubricManagerModalProps> = ({
  isOpen,
  onClose,
  onRubricsChanged,
}) => {
  const [rubrics, setRubrics] = useState<RubricDefinition[]>([]);
  const [loading, setLoading] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  const [editingRubric, setEditingRubric] = useState<RubricDefinition | null>(null);
  const [isFormOpen, setIsFormOpen] = useState<boolean>(false);
  const [saving, setSaving] = useState<boolean>(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [versionConflictId, setVersionConflictId] = useState<string | null>(null);

  const fetchRubrics = async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await apiGetJson<RubricDefinition[]>('/api/rubrics');
      setRubrics(Array.isArray(data) ? data : []);
    } catch (err: any) {
      setError(err?.message || 'Gagal memuat daftar rubrik.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (isOpen) {
      void fetchRubrics();
      setConfirmDeleteId(null);
      setVersionConflictId(null);
    }
  }, [isOpen]);

  const handleNewRubric = () => {
    const now = Date.now();
    setEditingRubric({
      rubricId: `rubric_${now}`,
      title: '',
      description: '',
      createdAtWIB: '',
      updatedAtWIB: '',
      version: 1,
      criteria: [
        {
          id: `crit_${now}_1`,
          name: 'Ketepatan Materi SKI',
          description: 'Ketepatan fakta sejarah, tokoh, waktu, dan konsep pada karya siswa.',
          weight: 50,
          scaleMin: 0,
          scaleMax: 100,
          levels: defaultLevelsForScale(0, 100),
        },
        {
          id: `crit_${now}_2`,
          name: 'Kreativitas & Penyajian',
          description: 'Kejelasan alur informasi, kerapian visual, dan struktur penyampaian.',
          weight: 50,
          scaleMin: 0,
          scaleMax: 100,
          levels: defaultLevelsForScale(0, 100),
        },
      ],
    });
    setIsFormOpen(true);
    setError(null);
    setSuccessMsg(null);
    setVersionConflictId(null);
  };

  const handleEditRubric = (r: RubricDefinition) => {
    const copy: RubricDefinition = JSON.parse(JSON.stringify(r));
    copy.criteria = (copy.criteria || []).map((c) => ({
      ...c,
      scaleMin: Number.isFinite(Number(c.scaleMin)) ? Number(c.scaleMin) : 0,
      scaleMax: Number.isFinite(Number(c.scaleMax)) ? Number(c.scaleMax) : 100,
      levels: Array.isArray(c.levels) ? c.levels : [],
    }));
    setEditingRubric(copy);
    setIsFormOpen(true);
    setError(null);
    setSuccessMsg(null);
    setVersionConflictId(null);
  };

  const handleDuplicateRubric = (r: RubricDefinition) => {
    const copy: RubricDefinition = JSON.parse(JSON.stringify(r));
    copy.rubricId = `rubric_${Date.now()}`;
    copy.title = `${copy.title} (Salinan)`;
    copy.version = 1;
    setEditingRubric(copy);
    setIsFormOpen(true);
    setError(null);
    setSuccessMsg(null);
    setVersionConflictId(null);
  };

  const handleDeleteRubric = async (rubricId: string, title: string) => {
    setError(null);
    setSuccessMsg(null);
    setDeletingId(rubricId);
    try {
      const res = await apiFetch(`/api/rubrics/${encodeURIComponent(rubricId)}`, {
        method: 'DELETE',
      });
      if (!res.ok) {
        const d = await res.json().catch(() => ({}));
        throw new Error(d.error || 'Gagal menghapus rubrik.');
      }
      setConfirmDeleteId(null);
      setSuccessMsg(`Rubrik "${title}" berhasil dihapus.`);
      await fetchRubrics();
      onRubricsChanged?.();
    } catch (err: any) {
      setError(err?.message || 'Gagal menghapus rubrik.');
    } finally {
      setDeletingId(null);
    }
  };

  const handleAddCriterion = () => {
    const newCrit: RubricCriterion = {
      id: `crit_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      name: '',
      description: '',
      weight: 10,
      scaleMin: 0,
      scaleMax: 100,
      levels: [],
    };
    setEditingRubric((prev) =>
      prev ? { ...prev, criteria: [...prev.criteria, newCrit] } : prev
    );
  };

  const handleRemoveCriterion = (idx: number) => {
    setEditingRubric((prev) => {
      if (!prev) return prev;
      if (prev.criteria.length <= 1) {
        setError('Rubrik harus memiliki minimal 1 kriteria.');
        return prev;
      }
      setError(null);
      return {
        ...prev,
        criteria: prev.criteria.filter((_, i) => i !== idx),
      };
    });
  };

  const handleMoveCriterion = (idx: number, direction: 'up' | 'down') => {
    setEditingRubric((prev) => {
      if (!prev) return prev;
      const targetIdx = direction === 'up' ? idx - 1 : idx + 1;
      if (targetIdx < 0 || targetIdx >= prev.criteria.length) return prev;
      const criteria = [...prev.criteria];
      const temp = criteria[idx];
      criteria[idx] = criteria[targetIdx];
      criteria[targetIdx] = temp;
      return { ...prev, criteria };
    });
  };

  const handleCriterionChange = <K extends keyof RubricCriterion>(
    idx: number,
    field: K,
    val: RubricCriterion[K]
  ) => {
    setEditingRubric((prev) => {
      if (!prev) return prev;
      const criteria = [...prev.criteria];
      if (!criteria[idx]) return prev;
      criteria[idx] = { ...criteria[idx], [field]: val };
      return { ...prev, criteria };
    });
  };

  const handleAddLevel = (critIdx: number) => {
    setEditingRubric((prev) => {
      if (!prev) return prev;
      const criteria = [...prev.criteria];
      const target = criteria[critIdx];
      if (!target) return prev;
      const currentLevels = Array.isArray(target.levels) ? target.levels : [];
      const defaultScore = Number.isFinite(target.scaleMax) ? target.scaleMax : 100;
      criteria[critIdx] = {
        ...target,
        levels: [
          ...currentLevels,
          {
            score: defaultScore,
            label: `Level ${currentLevels.length + 1}`,
            description: '',
          },
        ],
      };
      return { ...prev, criteria };
    });
  };

  const handleLevelChange = (
    critIdx: number,
    lvIdx: number,
    field: keyof RubricLevel,
    val: string | number
  ) => {
    setEditingRubric((prev) => {
      if (!prev) return prev;
      const criteria = [...prev.criteria];
      const target = criteria[critIdx];
      if (!target) return prev;
      const levels = [...(target.levels || [])];
      if (!levels[lvIdx]) return prev;
      levels[lvIdx] = { ...levels[lvIdx], [field]: val };
      criteria[critIdx] = { ...target, levels };
      return { ...prev, criteria };
    });
  };

  const handleRemoveLevel = (critIdx: number, lvIdx: number) => {
    setEditingRubric((prev) => {
      if (!prev) return prev;
      const criteria = [...prev.criteria];
      const target = criteria[critIdx];
      if (!target) return prev;
      const levels = (target.levels || []).filter((_, i) => i !== lvIdx);
      criteria[critIdx] = { ...target, levels };
      return { ...prev, criteria };
    });
  };

  const handleReloadConflict = async () => {
    if (!versionConflictId) return;
    setError(null);
    try {
      const latest = await apiGetJson<RubricDefinition>(
        `/api/rubrics/${encodeURIComponent(versionConflictId)}`
      );
      setEditingRubric(latest);
      setVersionConflictId(null);
      await fetchRubrics();
      setSuccessMsg(`Rubrik dimuat ulang ke versi terbaru (v${latest.version}).`);
    } catch (err: any) {
      setError(err?.message || 'Gagal memuat ulang versi terbaru rubrik.');
    }
  };

  const totalWeight = editingRubric
    ? editingRubric.criteria.reduce((sum, c) => sum + (Number(c.weight) || 0), 0)
    : 0;
  const roundedWeight = Number(totalWeight.toFixed(2));
  const isWeightValid = Math.abs(totalWeight - 100) <= 0.01;

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingRubric) return;

    if (!editingRubric.title.trim()) {
      setError('Nama rubrik wajib diisi.');
      return;
    }

    if (editingRubric.criteria.length === 0) {
      setError('Minimal harus ada 1 kriteria penilaian.');
      return;
    }

    for (let i = 0; i < editingRubric.criteria.length; i++) {
      const c = editingRubric.criteria[i];
      if (!c.name.trim()) {
        setError(`Kriteria ke-${i + 1} wajib memiliki nama.`);
        return;
      }
      if (!Number.isFinite(Number(c.weight)) || Number(c.weight) <= 0) {
        setError(`Bobot kriteria "${c.name}" harus lebih besar dari 0%.`);
        return;
      }
      const sMin = Number(c.scaleMin);
      const sMax = Number(c.scaleMax);
      if (!Number.isFinite(sMin) || !Number.isFinite(sMax) || sMin >= sMax) {
        setError(
          `Skala kriteria "${c.name}" tidak valid (${c.scaleMin} s.d. ${c.scaleMax}). Skor minimal harus lebih kecil dari skor maksimal.`
        );
        return;
      }
      if (Array.isArray(c.levels)) {
        for (let lvIdx = 0; lvIdx < c.levels.length; lvIdx++) {
          const lv = c.levels[lvIdx];
          if (!lv.label.trim()) {
            setError(`Label level ke-${lvIdx + 1} pada kriteria "${c.name}" wajib diisi.`);
            return;
          }
          const lvScore = Number(lv.score);
          if (!Number.isFinite(lvScore) || lvScore < sMin || lvScore > sMax) {
            setError(
              `Skor level "${lv.label}" (${lv.score}) pada kriteria "${c.name}" harus berada di antara ${sMin} dan ${sMax}.`
            );
            return;
          }
        }
      }
    }

    if (!isWeightValid) {
      setError(`Total bobot seluruh kriteria wajib tepat 100% (saat ini ${roundedWeight}%).`);
      return;
    }

    setSaving(true);
    setError(null);
    setSuccessMsg(null);
    setVersionConflictId(null);

    try {
      const isExisting = rubrics.some((r) => r.rubricId === editingRubric.rubricId);
      let resData: RubricDefinition;

      if (isExisting) {
        try {
          resData = await apiPutJson<RubricDefinition>(
            `/api/rubrics/${encodeURIComponent(editingRubric.rubricId)}`,
            { ...editingRubric, expectedVersion: editingRubric.version }
          );
        } catch (err: any) {
          if (err instanceof ApiError && err.status === 409) {
            setVersionConflictId(editingRubric.rubricId);
            setError(
              'Konflik Versi (409): Rubrik ini telah diperbarui di sesi lain. Klik "Muat Ulang Versi Terbaru" untuk menyinkronkan sebelum menyimpan ulang.'
            );
            setSaving(false);
            return;
          }
          throw err;
        }
      } else {
        resData = await apiPostJson<RubricDefinition>('/api/rubrics', editingRubric);
      }

      setSuccessMsg(`Rubrik "${resData.title}" (v${resData.version}) berhasil disimpan.`);
      setIsFormOpen(false);
      setEditingRubric(null);
      await fetchRubrics();
      onRubricsChanged?.();
    } catch (err: any) {
      setError(err?.message || 'Gagal menyimpan rubrik.');
    } finally {
      setSaving(false);
    }
  };

  if (!isOpen) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Manajemen Rubrik Dinamis Kustom"
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-2 sm:p-4 backdrop-blur-xs"
    >
      <div className="crystal-modal flex flex-col max-h-[92vh] w-full max-w-4xl rounded-2xl overflow-hidden">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-slate-200/70 dark:border-slate-700/70 bg-white/70 dark:bg-slate-900/60 px-4 sm:px-6 py-3.5 text-slate-900 dark:text-white gap-3">
          <div className="flex items-center gap-2.5 sm:gap-3 min-w-0">
            <div className="w-9 h-9 rounded-xl bg-teal-600 text-white flex items-center justify-center shrink-0 shadow-xs">
              <Layers className="h-5 w-5" />
            </div>
            <div className="min-w-0">
              <h2 className="text-sm sm:text-base font-bold truncate text-slate-900 dark:text-white">
                Manajemen Rubrik Kustom Guru
              </h2>
              <p className="text-[11px] sm:text-xs text-slate-600 dark:text-slate-300 truncate">
                Atur kriteria tanpa batas jumlah, skala nilai, level skor, dan bobot (total 100%).
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Tutup manajemen rubrik"
            className="crystal-card rounded-xl p-2 min-h-[38px] min-w-[38px] flex items-center justify-center text-slate-600 dark:text-slate-300 hover:text-slate-950 dark:hover:text-white transition cursor-pointer shrink-0"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Content Body */}
        <div className="flex-1 overflow-y-auto p-3.5 sm:p-5 bg-slate-50/40 dark:bg-slate-950/35 space-y-4">
          {error && (
            <div className="crystal-card flex flex-col sm:flex-row sm:items-center justify-between gap-3 rounded-2xl border-rose-200 dark:border-rose-800/70 bg-rose-50/85 dark:bg-rose-950/60 p-3.5 text-rose-900 dark:text-rose-200 text-xs sm:text-sm">
              <div className="flex items-start gap-2.5">
                <AlertCircle className="h-4 w-4 sm:h-5 sm:w-5 shrink-0 text-rose-700 dark:text-rose-400 mt-0.5" />
                <span>{error}</span>
              </div>
              {versionConflictId && (
                <button
                  type="button"
                  onClick={() => void handleReloadConflict()}
                  className="px-3 py-2 min-h-[36px] text-xs font-semibold text-white bg-rose-700 hover:bg-rose-800 rounded-xl whitespace-nowrap shrink-0 cursor-pointer"
                >
                  Muat Ulang Versi Terbaru
                </button>
              )}
            </div>
          )}

          {successMsg && (
            <div className="crystal-card flex items-center gap-2.5 rounded-2xl border-emerald-200 dark:border-emerald-800/70 bg-emerald-50/85 dark:bg-emerald-950/60 p-3.5 text-emerald-900 dark:text-emerald-200 text-xs sm:text-sm">
              <CheckCircle className="h-4 w-4 sm:h-5 sm:w-5 shrink-0 text-emerald-700 dark:text-emerald-400" />
              <span>{successMsg}</span>
            </div>
          )}

          {isFormOpen && editingRubric ? (
            <form
              onSubmit={handleSave}
              className="crystal-panel space-y-5 rounded-2xl p-4 sm:p-5"
            >
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-slate-200/60 dark:border-slate-700/60 pb-3.5">
                <h3 className="text-sm sm:text-base font-bold text-slate-900 dark:text-white">
                  {rubrics.some((r) => r.rubricId === editingRubric.rubricId)
                    ? `Edit Rubrik (v${editingRubric.version})`
                    : 'Buat Rubrik Baru'}
                </h3>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      setIsFormOpen(false);
                      setError(null);
                      setVersionConflictId(null);
                    }}
                    className="crystal-card flex-1 sm:flex-none rounded-xl px-4 py-2 min-h-[38px] text-xs sm:text-sm font-medium text-slate-700 dark:text-slate-200 hover:text-slate-950 dark:hover:text-white transition cursor-pointer"
                  >
                    Batal
                  </button>
                  <button
                    type="submit"
                    disabled={saving}
                    className="flex-1 sm:flex-none flex items-center justify-center gap-2 rounded-xl bg-teal-700 hover:bg-teal-800 dark:bg-teal-600 dark:hover:bg-teal-500 px-5 py-2 min-h-[38px] text-xs sm:text-sm font-semibold text-white disabled:opacity-50 transition shadow-xs cursor-pointer"
                  >
                    {saving ? (
                      <RefreshCw className="h-4 w-4 animate-spin" />
                    ) : (
                      <Save className="h-4 w-4" />
                    )}
                    Simpan Rubrik
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-200 mb-1">
                    Nama Rubrik <span className="text-rose-600 dark:text-rose-400">*</span>
                  </label>
                  <input
                    type="text"
                    required
                    value={editingRubric.title}
                    onChange={(e) =>
                      setEditingRubric((prev) =>
                        prev ? { ...prev, title: e.target.value } : prev
                      )
                    }
                    placeholder="Contoh: Rubrik Poster Sejarah Kebudayaan Islam"
                    className="crystal-input w-full rounded-xl px-3 py-2 text-xs sm:text-sm focus:outline-hidden"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-200 mb-1">
                    Deskripsi / Catatan Rubrik
                  </label>
                  <input
                    type="text"
                    value={editingRubric.description}
                    onChange={(e) =>
                      setEditingRubric((prev) =>
                        prev ? { ...prev, description: e.target.value } : prev
                      )
                    }
                    placeholder="Contoh: Digunakan untuk penilaian tugas bab Khulafaur Rasyidin."
                    className="crystal-input w-full rounded-xl px-3 py-2 text-xs sm:text-sm focus:outline-hidden"
                  />
                </div>
              </div>

              {/* Criteria Section */}
              <div className="space-y-4 pt-2">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
                  <div>
                    <h4 className="text-sm font-bold text-slate-900 dark:text-white">
                      Kriteria Penilaian ({editingRubric.criteria.length} Kriteria)
                    </h4>
                    <p className="text-xs text-slate-600 dark:text-slate-300 tabular-nums">
                      Total Bobot:{' '}
                      <span
                        className={
                          isWeightValid
                            ? 'font-bold text-emerald-700 dark:text-emerald-400'
                            : 'font-bold text-rose-700 dark:text-rose-400'
                        }
                      >
                        {roundedWeight}%
                      </span>{' '}
                      {isWeightValid ? '· Tepat 100% (Siap disimpan)' : '· Wajib tepat 100%'}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={handleAddCriterion}
                    className="crystal-card flex items-center justify-center gap-1.5 rounded-xl border-emerald-300/80 dark:border-teal-700/60 bg-emerald-50/75 dark:bg-teal-950/60 px-3.5 py-2 min-h-[38px] text-xs font-semibold text-emerald-800 dark:text-teal-200 hover:bg-emerald-100/80 dark:hover:bg-teal-900/60 transition cursor-pointer"
                  >
                    <Plus className="h-4 w-4" /> Tambah Kriteria
                  </button>
                </div>

                <div className="space-y-3.5">
                  {editingRubric.criteria.map((c, idx) => (
                    <div
                      key={c.id}
                      className="crystal-card rounded-2xl p-3.5 sm:p-4 space-y-3"
                    >
                      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
                        <div className="flex items-center gap-2 flex-1 min-w-0">
                          <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-slate-200 dark:bg-slate-700 text-xs font-bold text-slate-700 dark:text-slate-200 tabular-nums">
                            {idx + 1}
                          </span>
                          <input
                            type="text"
                            required
                            aria-label={`Nama kriteria ${idx + 1}`}
                            value={c.name}
                            onChange={(e) => handleCriterionChange(idx, 'name', e.target.value)}
                            placeholder="Nama kriteria (misal: Ketepatan Fakta Sejarah)"
                            className="crystal-input flex-1 min-w-0 rounded-xl px-3 py-2 text-xs font-semibold focus:outline-hidden"
                          />
                        </div>

                        <div className="flex items-center justify-between sm:justify-end gap-2">
                          <div className="flex items-center gap-1">
                            <span className="text-xs text-slate-600 dark:text-slate-300">Bobot:</span>
                            <input
                              type="number"
                              min="0.1"
                              max="100"
                              step="0.1"
                              aria-label={`Bobot kriteria ${idx + 1}`}
                              value={c.weight}
                              onChange={(e) =>
                                handleCriterionChange(idx, 'weight', parseFloat(e.target.value) || 0)
                              }
                              className="crystal-input w-16 rounded-xl px-2 py-1.5 text-xs font-semibold text-center tabular-nums focus:outline-hidden"
                            />
                            <span className="text-xs text-slate-600 dark:text-slate-300">%</span>
                          </div>

                          <div className="flex items-center gap-1 border-l border-slate-200 dark:border-slate-700 pl-2">
                            <button
                              type="button"
                              disabled={idx === 0}
                              onClick={() => handleMoveCriterion(idx, 'up')}
                              className="rounded-lg p-1.5 min-h-[34px] min-w-[34px] text-slate-500 dark:text-slate-400 hover:bg-slate-200 dark:hover:bg-slate-700 disabled:opacity-30 cursor-pointer"
                              aria-label="Pindah ke atas"
                              title="Pindah Ke Atas"
                            >
                              ▲
                            </button>
                            <button
                              type="button"
                              disabled={idx === editingRubric.criteria.length - 1}
                              onClick={() => handleMoveCriterion(idx, 'down')}
                              className="rounded-lg p-1.5 min-h-[34px] min-w-[34px] text-slate-500 dark:text-slate-400 hover:bg-slate-200 dark:hover:bg-slate-700 disabled:opacity-30 cursor-pointer"
                              aria-label="Pindah ke bawah"
                              title="Pindah Ke Bawah"
                            >
                              ▼
                            </button>
                            <button
                              type="button"
                              onClick={() => handleRemoveCriterion(idx)}
                              className="rounded-lg p-1.5 min-h-[34px] min-w-[34px] text-rose-600 dark:text-rose-400 hover:bg-rose-100 dark:hover:bg-rose-950/60 transition cursor-pointer flex items-center justify-center"
                              aria-label="Hapus kriteria"
                              title="Hapus Kriteria"
                            >
                              <Trash2 className="h-4 w-4" />
                            </button>
                          </div>
                        </div>
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                        <div className="sm:col-span-2">
                          <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-300 mb-1">
                            Deskripsi / Indikator Penilaian
                          </label>
                          <textarea
                            rows={2}
                            aria-label={`Deskripsi kriteria ${idx + 1}`}
                            value={c.description}
                            onChange={(e) =>
                              handleCriterionChange(idx, 'description', e.target.value)
                            }
                            placeholder="Jelaskan indikator konkret yang harus tampak pada karya siswa..."
                            className="crystal-input w-full rounded-xl p-2.5 text-xs focus:outline-hidden"
                          />
                        </div>

                        <div className="grid grid-cols-2 gap-2">
                          <div>
                            <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-300 mb-1">
                              Skala Min
                            </label>
                            <input
                              type="number"
                              step="0.5"
                              aria-label={`Skala min kriteria ${idx + 1}`}
                              value={c.scaleMin}
                              onChange={(e) =>
                                handleCriterionChange(
                                  idx,
                                  'scaleMin',
                                  e.target.value === '' ? 0 : Number(e.target.value)
                                )
                              }
                              className="crystal-input w-full rounded-xl px-2.5 py-2 text-xs font-mono tabular-nums focus:outline-hidden"
                            />
                          </div>
                          <div>
                            <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-300 mb-1">
                              Skala Max
                            </label>
                            <input
                              type="number"
                              step="0.5"
                              aria-label={`Skala max kriteria ${idx + 1}`}
                              value={c.scaleMax}
                              onChange={(e) =>
                                handleCriterionChange(
                                  idx,
                                  'scaleMax',
                                  e.target.value === '' ? 100 : Number(e.target.value)
                                )
                              }
                              className="crystal-input w-full rounded-xl px-2.5 py-2 text-xs font-mono tabular-nums focus:outline-hidden"
                            />
                          </div>
                        </div>
                      </div>

                      {/* Aturan Skor / Levels */}
                      <div className="border-t border-slate-200/80 dark:border-slate-700/60 pt-3 space-y-2">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-[11px] font-semibold text-slate-700 dark:text-slate-200">
                            Aturan Skor / Level ({c.levels?.length || 0})
                          </span>
                          <button
                            type="button"
                            onClick={() => handleAddLevel(idx)}
                            className="inline-flex items-center gap-1 text-[11px] font-semibold text-teal-700 dark:text-teal-300 hover:text-teal-900 dark:hover:text-teal-200 px-2 py-1 rounded-md hover:bg-teal-50 dark:hover:bg-teal-950/60 cursor-pointer"
                          >
                            <Plus className="w-3.5 h-3.5" /> Tambah Aturan Skor
                          </button>
                        </div>

                        {Array.isArray(c.levels) && c.levels.length > 0 && (
                          <div className="space-y-2">
                            {c.levels.map((lv, lvIdx) => (
                              <div
                                key={`${c.id}-lv-${lvIdx}`}
                                className="grid grid-cols-1 sm:grid-cols-12 gap-2 items-center bg-white/80 dark:bg-slate-900/60 border border-slate-200 dark:border-slate-700/70 rounded-xl p-2"
                              >
                                <div className="sm:col-span-2">
                                  <input
                                    type="number"
                                    step="0.5"
                                    aria-label={`Skor level ${lvIdx + 1} kriteria ${idx + 1}`}
                                    value={lv.score}
                                    onChange={(e) =>
                                      handleLevelChange(
                                        idx,
                                        lvIdx,
                                        'score',
                                        e.target.value === '' ? 0 : Number(e.target.value)
                                      )
                                    }
                                    placeholder="Skor"
                                    className="crystal-input w-full rounded-lg px-2 py-1.5 text-xs font-mono tabular-nums"
                                  />
                                </div>
                                <div className="sm:col-span-3">
                                  <input
                                    type="text"
                                    aria-label={`Label level ${lvIdx + 1} kriteria ${idx + 1}`}
                                    value={lv.label}
                                    onChange={(e) =>
                                      handleLevelChange(idx, lvIdx, 'label', e.target.value)
                                    }
                                    placeholder="Label (mis. Sangat Baik)"
                                    className="crystal-input w-full rounded-lg px-2.5 py-1.5 text-xs font-medium"
                                  />
                                </div>
                                <div className="sm:col-span-6">
                                  <input
                                    type="text"
                                    aria-label={`Deskripsi level ${lvIdx + 1} kriteria ${idx + 1}`}
                                    value={lv.description}
                                    onChange={(e) =>
                                      handleLevelChange(idx, lvIdx, 'description', e.target.value)
                                    }
                                    placeholder="Ketentuan / bukti untuk level skor ini..."
                                    className="crystal-input w-full rounded-lg px-2.5 py-1.5 text-xs"
                                  />
                                </div>
                                <div className="sm:col-span-1 flex justify-end">
                                  <button
                                    type="button"
                                    onClick={() => handleRemoveLevel(idx, lvIdx)}
                                    aria-label={`Hapus level ${lvIdx + 1}`}
                                    className="p-1.5 text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/60 rounded-md cursor-pointer"
                                  >
                                    <Trash2 className="w-3.5 h-3.5" />
                                  </button>
                                </div>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            </form>
          ) : (
            <div className="space-y-4">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div>
                  <h3 className="text-sm font-bold text-slate-900 dark:text-white">
                    Daftar Rubrik Tersimpan
                  </h3>
                  <p className="text-xs text-slate-600 dark:text-slate-300">
                    Pilih rubrik yang ingin diedit atau buat rubrik kustom baru untuk kelas Anda.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={handleNewRubric}
                  className="flex items-center justify-center gap-2 rounded-xl bg-teal-700 hover:bg-teal-800 dark:bg-teal-600 dark:hover:bg-teal-500 px-4 py-2 min-h-[38px] text-xs font-semibold text-white transition shadow-xs cursor-pointer"
                >
                  <Plus className="h-4 w-4" /> Buat Rubrik Baru
                </button>
              </div>

              {loading ? (
                <div className="flex items-center justify-center py-12 text-slate-500 dark:text-slate-400 text-sm">
                  <RefreshCw className="h-5 w-5 animate-spin mr-2" /> Memuat daftar rubrik...
                </div>
              ) : rubrics.length === 0 ? (
                <div className="crystal-panel flex flex-col items-center justify-center rounded-2xl p-8 sm:p-10 text-center">
                  <FileText className="h-10 w-10 text-slate-300 dark:text-slate-600 mb-2" />
                  <h4 className="text-sm font-bold text-slate-900 dark:text-white">
                    Belum Ada Rubrik Kustom
                  </h4>
                  <p className="text-xs text-slate-600 dark:text-slate-300 max-w-md mt-1 mb-4">
                    Buat rubrik penilaian kustom pertama Anda untuk menentukan kriteria, skala,
                    level skor, dan bobot sendiri.
                  </p>
                  <button
                    type="button"
                    onClick={handleNewRubric}
                    className="rounded-xl bg-teal-700 hover:bg-teal-800 dark:bg-teal-600 dark:hover:bg-teal-500 px-4 py-2 min-h-[38px] text-xs font-semibold text-white transition cursor-pointer shadow-xs"
                  >
                    Buat Rubrik Sekarang
                  </button>
                </div>
              ) : (
                <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                  {rubrics.map((r) => {
                    const totalW = r.criteria.reduce((s, c) => s + (Number(c.weight) || 0), 0);
                    const isConfirming = confirmDeleteId === r.rubricId;
                    return (
                      <div
                        key={r.rubricId}
                        className="crystal-card flex flex-col justify-between rounded-2xl p-4"
                      >
                        <div className="space-y-2">
                          <div className="flex items-start justify-between gap-3">
                            <h4 className="text-sm font-bold text-slate-900 dark:text-white leading-snug">
                              {r.title}
                            </h4>
                            <span className="shrink-0 text-[11px] font-mono font-semibold text-slate-500 dark:text-slate-400 tabular-nums">
                              v{r.version || 1}
                            </span>
                          </div>
                          <p className="text-xs text-slate-600 dark:text-slate-300 line-clamp-2">
                            {r.description || 'Tidak ada deskripsi.'}
                          </p>
                          <div className="flex flex-wrap items-center gap-2 pt-1 text-[11px] text-slate-600 dark:text-slate-300 font-medium tabular-nums">
                            <span>{r.criteria.length} Kriteria</span>
                            <span aria-hidden="true">·</span>
                            <span>Total Bobot {Number(totalW.toFixed(2))}%</span>
                            <span aria-hidden="true">·</span>
                            <span className="truncate max-w-full">
                              Skala{' '}
                              {r.criteria.map((c) => `${c.scaleMin}-${c.scaleMax}`).join(', ')}
                            </span>
                          </div>
                        </div>

                        <div className="mt-4 border-t border-slate-200/60 dark:border-slate-700/60 pt-3">
                          {isConfirming ? (
                            <div className="flex flex-wrap items-center justify-between gap-2 bg-rose-50 dark:bg-rose-950/60 border border-rose-200 dark:border-rose-800/70 rounded-xl p-2.5 text-xs">
                              <span className="text-rose-800 dark:text-rose-200 font-medium">
                                Hapus rubrik master ini?
                              </span>
                              <div className="flex items-center gap-1.5">
                                <button
                                  type="button"
                                  onClick={() => setConfirmDeleteId(null)}
                                  className="crystal-card px-2.5 py-1.5 min-h-[34px] rounded-lg text-slate-700 dark:text-slate-200 font-medium cursor-pointer"
                                >
                                  Batal
                                </button>
                                <button
                                  type="button"
                                  disabled={deletingId === r.rubricId}
                                  onClick={() => void handleDeleteRubric(r.rubricId, r.title)}
                                  className="px-2.5 py-1.5 min-h-[34px] rounded-lg bg-rose-700 text-white font-semibold hover:bg-rose-800 disabled:opacity-60 cursor-pointer"
                                >
                                  {deletingId === r.rubricId ? 'Menghapus...' : 'Ya, Hapus'}
                                </button>
                              </div>
                            </div>
                          ) : (
                            <div className="flex flex-wrap items-center justify-end gap-1.5">
                              <button
                                type="button"
                                onClick={() => handleDuplicateRubric(r)}
                                className="crystal-card flex items-center gap-1 rounded-xl px-2.5 py-1.5 min-h-[34px] text-xs font-medium text-slate-700 dark:text-slate-200 hover:text-slate-950 dark:hover:text-white transition cursor-pointer"
                                title="Salin Rubrik"
                              >
                                <Copy className="h-3.5 w-3.5" /> Salin
                              </button>
                              <button
                                type="button"
                                onClick={() => handleEditRubric(r)}
                                className="crystal-card flex items-center gap-1 rounded-xl px-2.5 py-1.5 min-h-[34px] text-xs font-medium text-slate-700 dark:text-slate-200 hover:text-slate-950 dark:hover:text-white transition cursor-pointer"
                                title="Edit Rubrik"
                              >
                                <Edit2 className="h-3.5 w-3.5" /> Edit
                              </button>
                              <button
                                type="button"
                                onClick={() => setConfirmDeleteId(r.rubricId)}
                                className="flex items-center gap-1 rounded-xl border border-rose-200 dark:border-rose-800/70 bg-rose-50/70 dark:bg-rose-950/50 px-2.5 py-1.5 min-h-[34px] text-xs font-medium text-rose-700 dark:text-rose-300 hover:bg-rose-100 dark:hover:bg-rose-900/60 transition cursor-pointer"
                                title="Hapus Rubrik"
                              >
                                <Trash2 className="h-3.5 w-3.5" /> Hapus
                              </button>
                            </div>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="border-t border-slate-200/70 dark:border-slate-700/70 bg-white/70 dark:bg-slate-900/60 px-4 sm:px-6 py-3 flex items-center justify-between gap-3 text-xs text-slate-600 dark:text-slate-300">
          <span className="truncate">Snapshot historis penilaian tidak berubah saat rubrik diedit</span>
          <button
            type="button"
            onClick={onClose}
            className="rounded-xl bg-slate-900 hover:bg-slate-800 dark:bg-teal-600 dark:hover:bg-teal-500 px-4 py-2 min-h-[36px] text-white font-semibold transition shrink-0 cursor-pointer shadow-xs"
          >
            Tutup
          </button>
        </div>
      </div>
    </div>
  );
};
