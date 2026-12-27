import type { ClassAssessment, ExportVersion, StudentGradeRow } from '../shared/types.ts';
import {
  computeAtsFromInfographics,
  computeMainRaportAverage,
  formatTimestampWIB,
  inferEffectiveTimestampClassification,
} from './deadlineEngine.ts';

export type LeafColumnKind =
  | 'no'
  | 'name'
  | 'link_asli'
  | 'jenis_tugas'
  | 'tgl_upload'
  | 'inf1_orig'
  | 'inf1_theme'
  | 'inf2_orig'
  | 'inf2_theme'
  | 'inf3_orig'
  | 'inf3_theme'
  | 'inf_desc'
  | 'inf_avg'
  | 'lks_blank'
  | 'ats'
  | 'asas'
  | 'raport';

export interface TopHeaderGroupDef {
  titleLines: string[];
  colSpan: number;
  rowSpan: number;
  leafKind?: LeafColumnKind;
}

export interface MainTableColumnDef {
  key: string;
  lines: string[];
  subLabel?: string;
  /** Exact width proportion for F4 Landscape (330mm x 215mm, 310mm printable) */
  widthRatio: number;
  kind: LeafColumnKind;
}

export interface BuiltAssessmentExportModel {
  includeRaport: boolean;
  titleLines: string[];
  className: string;
  homeroomTeacher?: string;
  versionLabel: string;
  topGroups: TopHeaderGroupDef[];
  columns: MainTableColumnDef[];
  infFirstColIdx: number;
  infLastColIdx: number;
  infAvgColIdx: number;
  atsColIdx: number;
  asasColIdx: number;
  raportColIdx: number | null;
  rows: Array<{
    no: number;
    name: string;
    linkAsli: string;
    jenisTugas: string;
    tglUpload: string;
    inf1Orig: number | null;
    inf1Theme: number | null;
    inf2Orig: number | null;
    inf2Theme: number | null;
    inf3Orig: number | null;
    inf3Theme: number | null;
    infDesc: string;
    infAvg: number | null;
    ats: number | null;
    asas: number | null;
    raport: number | null;
  }>;
  footerAverages: {
    inf1Orig: number | null;
    inf1Theme: number | null;
    inf2Orig: number | null;
    inf2Theme: number | null;
    inf3Orig: number | null;
    inf3Theme: number | null;
    infAvg: number | null;
    ats: number | null;
    asas: number | null;
    raport: number | null;
  };
  notes: string[];
}

export function colIndexToLetter(zeroBasedIndex: number): string {
  let n = zeroBasedIndex + 1;
  let result = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    result = String.fromCharCode(65 + rem) + result;
    n = Math.floor((n - 1) / 26);
  }
  return result;
}

export function formatScoreDisplay(val: number | null): string {
  if (typeof val !== 'number' || !Number.isFinite(val)) return '';
  return Number.isInteger(val) ? String(val) : val.toFixed(2).replace(/\.?0+$/, '');
}

function avgNumeric(values: Array<number | null>): number | null {
  const nums = values.filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
  if (nums.length === 0) return null;
  return Math.round((nums.reduce((a, b) => a + b, 0) / nums.length) * 100) / 100;
}

export function getOrderedMiddleColumns(assessment: ClassAssessment): {
  lksCols: string[];
  atsLabel: string;
} {
  const rawOtherCols = (assessment.templateMeta?.otherTaskColumns ?? []).filter(
    (c) => !/\brata/i.test(c)
  );
  const atsCol = rawOtherCols.find((c) => /\bats\b/i.test(c)) ?? 'Nilai ATS';
  const lksCols = rawOtherCols.filter((c) => !/\bats\b/i.test(c)).slice(0, 2);
  if (lksCols.length === 0) {
    lksCols.push('Nilai LKS + Buku Paket / Resume');
  }
  return { lksCols, atsLabel: atsCol };
}

function fallbackDescriptionFromScores(st: StudentGradeRow): string {
  const baseParts: string[] = [];
  if (st.infographicDescription && st.infographicDescription.trim().length > 0) {
    baseParts.push(st.infographicDescription.trim());
  } else {
    const slots: Array<{ idx: number; orig: number | null; theme: number | null }> = [
      { idx: 1, orig: st.inf1Orig, theme: st.inf1Theme },
      { idx: 2, orig: st.inf2Orig, theme: st.inf2Theme },
      { idx: 3, orig: st.inf3Orig, theme: st.inf3Theme },
    ];
    for (const s of slots) {
      if (s.orig === 0 && s.theme === 0) {
        baseParts.push(
          `Tugas Terstruktur Dan Tidak Terstruktur ${s.idx}: Nilai 0 — tautan terkunci/rusak/duplikat atau tanpa waktu kumpul yang valid.`
        );
      } else if (s.orig === 0 || s.theme === 0) {
        const zeroPart = s.orig === 0 ? 'Orisinalitas' : 'Kesesuaian Tema';
        baseParts.push(
          `Tugas Terstruktur Dan Tidak Terstruktur ${s.idx}: Komponen ${zeroPart} bernilai 0 — perlu pengecekan tautan/bukti.`
        );
      } else if (typeof s.orig === 'number' && typeof s.theme === 'number') {
        const oTxt =
          s.orig >= 90
            ? `sangat orisinal & kreatif (${s.orig})`
            : s.orig >= 85
            ? `baik & kreatif (${s.orig})`
            : `orisinalitas standar (${s.orig})`;
        const tTxt =
          s.theme >= 90
            ? `kesesuaian tema SKI sangat tepat (${s.theme})`
            : s.theme >= 85
            ? `kesesuaian tema SKI baik (${s.theme})`
            : `kesesuaian tema SKI cukup sesuai (${s.theme})`;
        baseParts.push(`Tugas Terstruktur Dan Tidak Terstruktur ${s.idx}: Karya ${oTxt}, ${tTxt}.`);
      }
    }
  }

  let result = baseParts.join(' | ');
  if (
    st.zeroReasonSummary &&
    st.zeroReasonSummary.trim().length > 0 &&
    !result.toLowerCase().includes(st.zeroReasonSummary.trim().toLowerCase().slice(0, 18))
  ) {
    result = result
      ? `${result} | Ket. Kosong/Nol: ${st.zeroReasonSummary.trim()}`
      : `Ket. Kosong/Nol: ${st.zeroReasonSummary.trim()}`;
  }
  if (
    st.verificationNoteSummary &&
    st.verificationNoteSummary.trim().length > 0 &&
    !result.toLowerCase().includes(st.verificationNoteSummary.trim().toLowerCase().slice(0, 18))
  ) {
    result = result
      ? `${result} | Ket. Perlu Pemeriksaan: ${st.verificationNoteSummary.trim()}`
      : `Ket. Perlu Pemeriksaan: ${st.verificationNoteSummary.trim()}`;
  }
  return result;
}

export function buildAssessmentExportModel(
  assessment: ClassAssessment,
  version: ExportVersion
): BuiltAssessmentExportModel {
  const includeRaport = version === 'guru';
  const { lksCols, atsLabel } = getOrderedMiddleColumns(assessment);

  const columns: MainTableColumnDef[] = [
    { key: 'no', lines: ['Nomor'], widthRatio: 8, kind: 'no' },
    { key: 'name', lines: ['Nama'], widthRatio: includeRaport ? 36 : 40, kind: 'name' },
    {
      key: 'link_asli',
      lines: ['Link Asli'],
      widthRatio: includeRaport ? 32 : 35,
      kind: 'link_asli',
    },
    {
      key: 'jenis_tugas',
      lines: ['Jenis', 'Tugas'],
      widthRatio: 14,
      kind: 'jenis_tugas',
    },
    {
      key: 'tgl_upload',
      lines: ['Tanggal', 'Upload'],
      widthRatio: 20,
      kind: 'tgl_upload',
    },
    {
      key: 'inf1_orig',
      lines: ['Tugas Terstruktur Dan Tidak Terstruktur 1', 'Orisinalitas'],
      subLabel: 'Orisinalitas',
      widthRatio: 11,
      kind: 'inf1_orig',
    },
    {
      key: 'inf1_theme',
      lines: ['Tugas Terstruktur Dan Tidak Terstruktur 1', 'Kesesuaian Tema'],
      subLabel: 'Kesesuaian',
      widthRatio: 11,
      kind: 'inf1_theme',
    },
    {
      key: 'inf2_orig',
      lines: ['Tugas Terstruktur Dan Tidak Terstruktur 2', 'Orisinalitas'],
      subLabel: 'Orisinalitas',
      widthRatio: 11,
      kind: 'inf2_orig',
    },
    {
      key: 'inf2_theme',
      lines: ['Tugas Terstruktur Dan Tidak Terstruktur 2', 'Kesesuaian Tema'],
      subLabel: 'Kesesuaian',
      widthRatio: 11,
      kind: 'inf2_theme',
    },
    {
      key: 'inf3_orig',
      lines: ['Tugas Terstruktur Dan Tidak Terstruktur 3', 'Orisinalitas'],
      subLabel: 'Orisinalitas',
      widthRatio: 11,
      kind: 'inf3_orig',
    },
    {
      key: 'inf3_theme',
      lines: ['Tugas Terstruktur Dan Tidak Terstruktur 3', 'Kesesuaian Tema'],
      subLabel: 'Kesesuaian',
      widthRatio: 11,
      kind: 'inf3_theme',
    },
    {
      key: 'inf_desc',
      lines: ['Deskripsi & Alasan', 'Nilai Kosong/Nol'],
      widthRatio: includeRaport ? 58 : 66,
      kind: 'inf_desc',
    },
    {
      key: 'inf_avg',
      lines: ['Nilai Rata2', '(Tugas Terstruktur Dan Tidak Terstruktur)'],
      widthRatio: 15,
      kind: 'inf_avg',
    },
    ...lksCols.map((lbl, idx): MainTableColumnDef => ({
      key: `lks_${idx}`,
      lines: [lbl],
      widthRatio: lksCols.length === 1 ? 18 : 13,
      kind: 'lks_blank',
    })),
    { key: 'ats', lines: [atsLabel], widthRatio: 13, kind: 'ats' },
    { key: 'asas', lines: ['Nilai ASAS'], widthRatio: includeRaport ? 13 : 15, kind: 'asas' },
  ];

  if (includeRaport) {
    columns.push({
      key: 'raport',
      lines: ['Nilai Rata2', '(Raport)'],
      widthRatio: 16,
      kind: 'raport',
    });
  }

  const topGroups: TopHeaderGroupDef[] = [
    { titleLines: ['Nomor'], colSpan: 1, rowSpan: 2, leafKind: 'no' },
    { titleLines: ['Nama'], colSpan: 1, rowSpan: 2, leafKind: 'name' },
    { titleLines: ['Link Asli'], colSpan: 1, rowSpan: 2, leafKind: 'link_asli' },
    { titleLines: ['Jenis', 'Tugas'], colSpan: 1, rowSpan: 2, leafKind: 'jenis_tugas' },
    { titleLines: ['Tanggal', 'Upload'], colSpan: 1, rowSpan: 2, leafKind: 'tgl_upload' },
    { titleLines: ['Tugas Terstruktur Dan Tidak Terstruktur 1'], colSpan: 2, rowSpan: 1 },
    { titleLines: ['Tugas Terstruktur Dan Tidak Terstruktur 2'], colSpan: 2, rowSpan: 1 },
    { titleLines: ['Tugas Terstruktur Dan Tidak Terstruktur 3'], colSpan: 2, rowSpan: 1 },
    {
      titleLines: ['Deskripsi & Alasan', 'Nilai Kosong/Nol'],
      colSpan: 1,
      rowSpan: 2,
      leafKind: 'inf_desc',
    },
    {
      titleLines: ['Nilai Rata2', '(Tugas Terstruktur Dan Tidak Terstruktur)'],
      colSpan: 1,
      rowSpan: 2,
      leafKind: 'inf_avg',
    },
    ...lksCols.map(
      (lbl): TopHeaderGroupDef => ({
        titleLines: [lbl],
        colSpan: 1,
        rowSpan: 2,
        leafKind: 'lks_blank',
      })
    ),
    { titleLines: [atsLabel], colSpan: 1, rowSpan: 2, leafKind: 'ats' },
    { titleLines: ['Nilai ASAS'], colSpan: 1, rowSpan: 2, leafKind: 'asas' },
    ...(includeRaport
      ? [
          {
            titleLines: ['Nilai Rata2', '(Raport)'],
            colSpan: 1,
            rowSpan: 2,
            leafKind: 'raport' as LeafColumnKind,
          },
        ]
      : []),
  ];

  const infFirstColIdx = columns.findIndex((c) => c.kind === 'inf1_orig');
  const infLastColIdx = columns.findIndex((c) => c.kind === 'inf3_theme');
  const infAvgColIdx = columns.findIndex((c) => c.kind === 'inf_avg');
  const atsColIdx = columns.findIndex((c) => c.kind === 'ats');
  const asasColIdx = columns.findIndex((c) => c.kind === 'asas');
  const raportColIdx = includeRaport ? columns.findIndex((c) => c.kind === 'raport') : null;

  const rows = assessment.students.map((st, idx) => {
    const infAvg =
      st.atsScore ?? computeAtsFromInfographics(st.inf1Score, st.inf2Score, st.inf3Score);
    const raport = computeMainRaportAverage({ atsScore: infAvg, asasScore: st.asasScore });

    const linkAsli =
      st.primaryLink ||
      st.submissions
        .map((s) => s.sourceUrl)
        .filter((u): u is string => Boolean(u))
        .join(' | ') ||
      '';

    const jenisTugas =
      st.workTypeSummary && st.workTypeSummary !== 'Tidak Ada'
        ? st.workTypeSummary
        : st.submissions.length > 0
        ? st.submissions.some((s) => s.workType === 'document')
          ? 'Dokumen'
          : 'Tugas Terstruktur Dan Tidak Terstruktur'
        : '';

    const verifiedSub = st.submissions.find(
      (s) =>
        inferEffectiveTimestampClassification(s) === 'VERIFIED_SUBMISSION_TIME' &&
        Boolean(s.submissionTimestampWIB)
    );
    const hasUnverifiedSlot = st.submissions.some(
      (s) => s.eligibilityStatus === 'empty_not_verified'
    );
    const tglUpload =
      st.latestUploadDateWIB ||
      (verifiedSub
        ? formatTimestampWIB(verifiedSub.submissionTimestampWIB)
        : hasUnverifiedSlot
        ? 'Perlu Verifikasi'
        : '');

    return {
      no: st.no || idx + 1,
      name: st.name,
      linkAsli,
      jenisTugas,
      tglUpload,
      inf1Orig: st.inf1Orig,
      inf1Theme: st.inf1Theme,
      inf2Orig: st.inf2Orig,
      inf2Theme: st.inf2Theme,
      inf3Orig: st.inf3Orig,
      inf3Theme: st.inf3Theme,
      infDesc: fallbackDescriptionFromScores(st),
      infAvg,
      ats: infAvg,
      asas: st.asasScore,
      raport,
    };
  });

  const footerAverages = {
    inf1Orig: avgNumeric(rows.map((r) => r.inf1Orig)),
    inf1Theme: avgNumeric(rows.map((r) => r.inf1Theme)),
    inf2Orig: avgNumeric(rows.map((r) => r.inf2Orig)),
    inf2Theme: avgNumeric(rows.map((r) => r.inf2Theme)),
    inf3Orig: avgNumeric(rows.map((r) => r.inf3Orig)),
    inf3Theme: avgNumeric(rows.map((r) => r.inf3Theme)),
    infAvg: avgNumeric(rows.map((r) => r.infAvg)),
    ats: avgNumeric(rows.map((r) => r.ats)),
    asas: avgNumeric(rows.map((r) => r.asas)),
    raport: avgNumeric(rows.map((r) => r.raport)),
  };

  const rawTitleLines =
    assessment.templateMeta?.titleLines && assessment.templateMeta.titleLines.length > 0
      ? assessment.templateMeta.titleLines.filter((l) => !/^kelas\b/i.test(l))
      : [
          'DAFTAR NAMA DAN NILAI MURID',
          'MADRASAH ALIYAH NEGERI 6 JAKARTA',
          'TAHUN AJARAN 2026/2027',
        ];

  const notes = [
    'Ketentuan Penilaian & Rumus:',
    '1. Setiap tugas yang valid (Tugas Terstruktur Dan Tidak Terstruktur maupun Dokumen) dinilai pada rentang 80–95 untuk komponen Orisinalitas dan Kesesuaian Tema/Materi SKI.',
    '2. Aturan batas waktu mengikat (WIB): Tugas Terstruktur Dan Tidak Terstruktur 1 maks. 10 September 2026 23.00 WIB, Tugas Terstruktur Dan Tidak Terstruktur 2 & 3 maks. 30 November 2026 23.00 WIB (pengecualian Tugas Terstruktur Dan Tidak Terstruktur 1 berlaku jika minimal 1 karya memiliki bukti waktu pengumpulan sah <= 10 Sep 2026 23.00 WIB; keterlambatan yang terbukti memperoleh nilai 0).',
    '3. Entri tanpa link pengumpulan, tautan terkunci/private (403), file terhapus (404), link rusak, atau tautan duplikat antar siswa diberi nilai 0 beserta alasannya. Waktu yang tidak tersedia, tanpa jam, hanya berupa waktu buat/modifikasi, atau saling bertentangan berstatus PERLU VERIFIKASI (nilai dikosongkan sementara).',
    '4. Kolom Nilai Rata2 (Tugas Terstruktur Dan Tidak Terstruktur) sebelum LKS menghitung rata-rata seluruh komponen Tugas Terstruktur Dan Tidak Terstruktur 1–3 yang dinilai dan langsung mengisi kolom Nilai ATS; kolom LKS dibiarkan kosong.',
    ...(includeRaport
      ? [
          '5. Kolom Nilai Rata2 (Raport) memuat rumus rata-rata (=AVERAGE) dari Nilai Rata2 (Tugas Terstruktur Dan Tidak Terstruktur) serta Nilai ASAS.',
        ]
      : []),
    ...(assessment.templateMeta?.extraCriteriaNotes ?? []).map(
      (n, i) => `${(includeRaport ? 6 : 5) + i}. ${n}`
    ),
  ];

  return {
    includeRaport,
    titleLines: rawTitleLines,
    className: assessment.className,
    homeroomTeacher: assessment.homeroomTeacher ?? assessment.templateMeta?.homeroomTeacher,
    versionLabel: includeRaport ? 'Versi Guru' : 'Versi Siswa',
    topGroups,
    columns,
    infFirstColIdx,
    infLastColIdx,
    infAvgColIdx,
    atsColIdx,
    asasColIdx,
    raportColIdx,
    rows,
    footerAverages,
    notes,
  };
}
