import { EligibilityStatus, SubmissionItem } from '../shared/types.ts';

// Deadlines strictly in Asia/Jakarta (WIB, UTC+7)
export const INF1_DEADLINE_MS = new Date('2026-09-10T23:00:00+07:00').getTime();
export const INF23_DEADLINE_MS = new Date('2026-11-30T23:00:00+07:00').getTime();

const INDONESIAN_MONTHS: Record<string, number> = {
  januari: 1,
  jan: 1,
  februari: 2,
  feb: 2,
  pebruari: 2,
  maret: 3,
  mar: 3,
  april: 4,
  apr: 4,
  mei: 5,
  may: 5,
  juni: 6,
  jun: 6,
  juli: 7,
  jul: 7,
  agustus: 8,
  agu: 8,
  agt: 8,
  aug: 8,
  september: 9,
  sep: 9,
  sept: 9,
  oktober: 10,
  okt: 10,
  oct: 10,
  november: 11,
  nov: 11,
  nopember: 11,
  nop: 11,
  desember: 12,
  des: 12,
  dec: 12,
};

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

export function formatNowWIB(): string {
  return formatTimestampWIB(new Date());
}

export function formatTimestampWIB(input: Date | string | number | null | undefined): string {
  if (!input) return 'Tidak tercantum';
  const d = input instanceof Date ? input : new Date(input);
  if (Number.isNaN(d.getTime())) return 'Tidak tercantum';

  const parts = new Intl.DateTimeFormat('id-ID', {
    timeZone: 'Asia/Jakarta',
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(d);

  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
  return `${get('day')} ${get('month')} ${get('year')} ${get('hour')}.${get('minute')} WIB`;
}

export function toIsoWIB(year: number, month: number, day: number, hour = 12, minute = 0): string {
  return `${year}-${pad2(month)}-${pad2(day)}T${pad2(hour)}:${pad2(minute)}:00+07:00`;
}

export function parseWibTimestamp(raw: string | Date | null | undefined): string | null {
  if (!raw) return null;
  if (raw instanceof Date) {
    if (Number.isNaN(raw.getTime())) return null;
    const wibMs = raw.getTime() + 7 * 60 * 60 * 1000;
    const w = new Date(wibMs);
    return toIsoWIB(
      w.getUTCFullYear(),
      w.getUTCMonth() + 1,
      w.getUTCDate(),
      w.getUTCHours(),
      w.getUTCMinutes()
    );
  }

  const text = raw.trim();
  if (!text) return null;

  const isoMatch = text.match(
    /^(\d{4})-(\d{1,2})-(\d{1,2})(?:[T\s](\d{1,2})[:.](\d{2})(?:[:.](\d{2}))?(?:\s*(Z|[+-]\d{2}:?\d{2}|WIB))?)?/i
  );
  if (isoMatch) {
    const year = Number(isoMatch[1]);
    const month = Number(isoMatch[2]);
    const day = Number(isoMatch[3]);
    const hour = isoMatch[4] ? Number(isoMatch[4]) : 12;
    const min = isoMatch[5] ? Number(isoMatch[5]) : 0;
    const tz = isoMatch[7];
    if (tz && tz.toUpperCase() !== 'WIB') {
      const parsed = new Date(text);
      if (!Number.isNaN(parsed.getTime())) {
        return parseWibTimestamp(parsed);
      }
    }
    if (month >= 1 && month <= 12 && day >= 1 && day <= 31) {
      return toIsoWIB(year, month, day, hour, min);
    }
  }

  const indoMatch = text.match(
    /(\d{1,2})\s+([A-Za-z]+)\s+(\d{4})(?:.*?\b(\d{1,2})[:.](\d{2}))?/i
  );
  if (indoMatch) {
    const day = Number(indoMatch[1]);
    const monthName = indoMatch[2].toLowerCase();
    const month = INDONESIAN_MONTHS[monthName];
    const year = Number(indoMatch[3]);
    const hour = indoMatch[4] ? Number(indoMatch[4]) : 12;
    const min = indoMatch[5] ? Number(indoMatch[5]) : 0;
    if (month && day >= 1 && day <= 31 && year >= 2020 && year <= 2035) {
      return toIsoWIB(year, month, day, hour, min);
    }
  }

  const dmyMatch = text.match(
    /(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{2,4})(?:[,\sT]+(\d{1,2})[:.](\d{2}))?/
  );
  if (dmyMatch) {
    let day = Number(dmyMatch[1]);
    let month = Number(dmyMatch[2]);
    let year = Number(dmyMatch[3]);
    if (year < 100) year += 2000;
    if (month > 12 && day <= 12) {
      const tmp = day;
      day = month;
      month = tmp;
    }
    const hour = dmyMatch[4] ? Number(dmyMatch[4]) : 12;
    const min = dmyMatch[5] ? Number(dmyMatch[5]) : 0;
    if (month >= 1 && month <= 12 && day >= 1 && day <= 31 && year >= 2020 && year <= 2035) {
      return toIsoWIB(year, month, day, hour, min);
    }
  }

  return null;
}

export function extractTimestampFromText(text: string): string | null {
  if (!text) return null;
  const patterns = [
    /\d{4}-\d{1,2}-\d{1,2}(?:[T\s]\d{1,2}[:.]\d{2}(?::\d{2})?(?:\s*(?:WIB|Z|[+-]\d{2}:?\d{2}))?)?/i,
    /\d{1,2}\s+(?:Januari|Jan|Februari|Feb|Pebruari|Maret|Mar|April|Apr|Mei|May|Juni|Jun|Juli|Jul|Agustus|Agu|Agt|Aug|September|Sep|Sept|Oktober|Okt|Oct|November|Nov|Nopember|Nop|Desember|Des|Dec)\s+\d{4}(?:[^\n\r]{0,20}?\d{1,2}[:.]\d{2})?/i,
    /\d{1,2}[\/\-]\d{1,2}[\/\-]20\d{2}(?:[,\s]+\d{1,2}[:.]\d{2})?/,
  ];

  for (const regex of patterns) {
    const m = text.match(regex);
    if (m) {
      const parsed = parseWibTimestamp(m[0]);
      if (parsed) return parsed;
    }
  }
  return null;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function combineInfographicScore(orig: number | null, theme: number | null): number | null {
  if (typeof orig === 'number' && typeof theme === 'number') {
    return round2((orig + theme) / 2);
  }
  if (typeof orig === 'number') return orig;
  if (typeof theme === 'number') return theme;
  return null;
}

export function computeAtsFromInfographics(
  inf1Score: number | null,
  inf2Score: number | null,
  inf3Score: number | null
): number | null {
  const vals = [inf1Score, inf2Score, inf3Score].filter(
    (v): v is number => typeof v === 'number' && Number.isFinite(v)
  );
  if (vals.length === 0) return null;
  return round2(vals.reduce((acc, n) => acc + n, 0) / vals.length);
}

export function computeMainRaportAverage(params: {
  atsScore: number | null;
  asasScore: number | null;
}): number | null {
  const vals = [params.atsScore, params.asasScore].filter(
    (v): v is number => typeof v === 'number' && Number.isFinite(v)
  );
  if (vals.length === 0) return null;
  return round2(vals.reduce((acc, n) => acc + n, 0) / vals.length);
}

function describeOriginalityLevel(score: number): string {
  if (score >= 88) return `sangat orisinal dan kreatif (${score})`;
  if (score >= 84) return `cukup orisinal dengan karakter desain mandiri (${score})`;
  return `orisinalitas dasar yang masih dapat dikembangkan (${score})`;
}

function describeThemeLevel(score: number): string {
  if (score >= 88) return `kesesuaian tema SKI sangat tinggi (${score})`;
  if (score >= 84) return `kesesuaian tema SKI baik dan relevan (${score})`;
  return `kesesuaian tema SKI cukup sesuai (${score})`;
}

function buildInfographicDescription(items: Array<SubmissionItem | undefined>): string {
  const parts: string[] = [];
  for (const item of items) {
    if (!item) continue;
    if (
      item.eligibilityStatus === 'graded' &&
      typeof item.originalityScore === 'number' &&
      typeof item.themeRelevanceScore === 'number' &&
      item.originalityScore > 0
    ) {
      const origTxt = describeOriginalityLevel(item.originalityScore);
      const themeTxt = describeThemeLevel(item.themeRelevanceScore);
      const cleanFeedback = (item.aiFeedback ?? '').trim();
      const shortFeedback =
        cleanFeedback.length > 160 ? `${cleanFeedback.slice(0, 157)}...` : cleanFeedback;
      parts.push(
        `Tugas ${item.infographicIndex}: Karya ${origTxt}, ${themeTxt}.${
          shortFeedback ? ` ${shortFeedback}` : ''
        }`
      );
    } else if (item.zeroReason) {
      parts.push(`Tugas ${item.infographicIndex}: Nilai 0 — ${item.zeroReason}`);
    } else if (item.eligibilityStatus === 'zero_no_link_or_timestamp') {
      parts.push(`Tugas ${item.infographicIndex}: Nilai 0 — ${item.deadlineNote}`);
    } else if (item.eligibilityStatus === 'empty_deadline_missed') {
      parts.push(`Tugas ${item.infographicIndex}: Dikosongkan — ${item.deadlineNote}`);
    } else if (item.eligibilityStatus === 'empty_not_verified') {
      parts.push(`Tugas ${item.infographicIndex}: Nilai 0 — ${item.accessibilityNote}`);
    }
  }
  return parts.join(' | ');
}

export interface EvaluatedStudentSubmissions {
  updatedSubmissions: SubmissionItem[];
  inf1Orig: number | null;
  inf1Theme: number | null;
  inf2Orig: number | null;
  inf2Theme: number | null;
  inf3Orig: number | null;
  inf3Theme: number | null;
  inf1Score: number | null;
  inf2Score: number | null;
  inf3Score: number | null;
  atsScore: number | null;
  raportAverage: number | null;
  infographicDescription: string;
  deadlineSummary: string;
  primaryLink?: string;
  workTypeSummary: 'Infografis' | 'Dokumen' | 'Campuran' | 'Tidak Ada';
  latestUploadDateWIB?: string;
  zeroReasonSummary?: string;
}

function getEffectiveMs(item: SubmissionItem | undefined): number | null {
  if (!item || !item.submissionTimestampWIB) return null;
  const t = new Date(item.submissionTimestampWIB).getTime();
  return Number.isNaN(t) ? null : t;
}

function deriveAccessZeroReason(item: SubmissionItem): string {
  if (item.zeroReason) return item.zeroReason;
  if (item.accessStatus === 'locked_private' || item.accessibilityStatus === 'restricted') {
    return item.accessibilityNote || 'Link terkunci / privat (perlu izin akses / 403).';
  }
  if (item.accessStatus === 'not_found_404') {
    return item.accessibilityNote || 'File tidak ditemukan / dihapus (404).';
  }
  if (item.accessStatus === 'broken_empty' || item.accessibilityStatus === 'broken') {
    return item.accessibilityNote || 'Link rusak atau kosong.';
  }
  return item.accessibilityNote || 'Karya pada tautan tidak terbaca atau tidak valid.';
}

export function evaluateStudentDeadlineRules(
  submissions: SubmissionItem[],
  asasScore: number | null = null
): EvaluatedStudentSubmissions {
  const byIndex: Partial<Record<1 | 2 | 3, SubmissionItem>> = {};
  for (const sub of submissions) {
    const existing = byIndex[sub.infographicIndex];
    if (!existing) {
      byIndex[sub.infographicIndex] = { ...sub };
    } else {
      const existingVerified = existing.accessibilityStatus === 'verified' && !existing.isDuplicateLink;
      const subVerified = sub.accessibilityStatus === 'verified' && !sub.isDuplicateLink;
      if (!existingVerified && subVerified) {
        byIndex[sub.infographicIndex] = { ...sub };
      } else if (existingVerified && subVerified) {
        const tA = getEffectiveMs(existing);
        const tB = getEffectiveMs(sub);
        if (tB !== null && (tA === null || tB < tA)) {
          byIndex[sub.infographicIndex] = { ...sub };
        }
      }
    }
  }

  const s1 = byIndex[1];
  const s2 = byIndex[2];
  const s3 = byIndex[3];

  const verifiedTimedItems = [s1, s2, s3].filter(
    (s): s is SubmissionItem =>
      Boolean(s && s.accessibilityStatus === 'verified' && !s.isDuplicateLink && getEffectiveMs(s) !== null)
  );

  // Interconnected rules between Infografis 1, 2, & 3:
  // - If >= 1 verified infographic was submitted <= 10 Sep 2026 23:00 WIB,
  //   all other infographics <= 30 Nov 2026 23:00 WIB (including Infografis 1 if uploaded later) are graded.
  // - If all were submitted > 10 Sep 2026 23:00 WIB (no early submission) and <= 30 Nov 2026 23:00 WIB,
  //   only Infografis 2 & 3 are graded; Infografis 1 is left empty (not 0).
  const hasEarlyTimed = verifiedTimedItems.some(
    (s) => (getEffectiveMs(s) as number) <= INF1_DEADLINE_MS
  );
  const allEarlyTimed =
    verifiedTimedItems.length === 3 &&
    verifiedTimedItems.every((s) => (getEffectiveMs(s) as number) <= INF1_DEADLINE_MS);

  const applyForSlot = (
    item: SubmissionItem | undefined,
    index: 1 | 2 | 3
  ): SubmissionItem | undefined => {
    if (!item) return undefined;

    const t = getEffectiveMs(item);

    // 1. Duplicate / plagiarized link across students -> Score 0
    if (item.isDuplicateLink) {
      const reason =
        item.zeroReason ||
        `Link duplikat dengan siswa lain${
          item.duplicateWithStudent ? ` (${item.duplicateWithStudent})` : ''
        }`;
      return {
        ...item,
        originalityScore: 0,
        themeRelevanceScore: 0,
        eligibilityStatus: 'zero_no_link_or_timestamp',
        zeroReason: reason,
        deadlineNote: reason,
      };
    }

    // 2. Entry read in assignment document, but NO link/file attached -> Score 0
    if (item.contentType === 'no_link') {
      const note = 'Tugas terbaca namun tidak ada link pengumpulan.';
      return {
        ...item,
        originalityScore: 0,
        themeRelevanceScore: 0,
        eligibilityStatus: 'zero_no_link_or_timestamp',
        zeroReason: note,
        deadlineNote: note,
      };
    }

    // 3. Locked private (403), deleted (404), broken, or unreadable work -> Score 0 with specific reason
    if (item.accessibilityStatus !== 'verified') {
      const reason = deriveAccessZeroReason(item);
      return {
        ...item,
        originalityScore: 0,
        themeRelevanceScore: 0,
        eligibilityStatus: 'zero_no_link_or_timestamp',
        zeroReason: reason,
        deadlineNote: reason,
      };
    }

    // 4. Verified link/work, but submission timestamp cannot be traced -> Score 0
    if (t === null) {
      const note = 'Tugas terbaca namun waktu pengumpulan tidak dapat dibaca.';
      return {
        ...item,
        originalityScore: 0,
        themeRelevanceScore: 0,
        eligibilityStatus: 'zero_no_link_or_timestamp',
        zeroReason: note,
        deadlineNote: note,
      };
    }

    // 5. Binding Rule: Past final deadline 30 November 2026 23:00 WIB -> Empty (null, NOT 0)
    if (t > INF23_DEADLINE_MS) {
      const note = `Dikosongkan: melewati batas akhir 30 Nov 2026 23.00 WIB (${formatTimestampWIB(
        item.submissionTimestampWIB
      )}).`;
      return {
        ...item,
        originalityScore: null,
        themeRelevanceScore: null,
        eligibilityStatus: 'empty_deadline_missed',
        zeroReason: note,
        deadlineNote: note,
      };
    }

    // 6. Binding Interconnected Rule: If NO infographic was submitted <= 10 Sep 2026 23:00 WIB,
    // Infografis 1 (> 10 Sep) is left empty while Infografis 2 & 3 (<= 30 Nov) are graded.
    if (index === 1 && t > INF1_DEADLINE_MS && !hasEarlyTimed) {
      const note =
        'Dikosongkan: Infografis 1 melewati 10 Sep 2026 23.00 WIB & tidak ada karya ≤ 10 Sep 2026 (hanya Infografis 2 & 3 dinilai).';
      return {
        ...item,
        originalityScore: null,
        themeRelevanceScore: null,
        eligibilityStatus: 'empty_deadline_missed',
        zeroReason: note,
        deadlineNote: note,
      };
    }

    // 7. Eligible & Verified -> Apply real AI scores (80–95)
    let passNote = `Memenuhi batas waktu (${formatTimestampWIB(item.submissionTimestampWIB)}).`;
    if (allEarlyTimed) {
      passNote = `Ketiga infografis ≤ 10 Sep 2026 23.00 WIB — dinilai penuh (${formatTimestampWIB(
        item.submissionTimestampWIB
      )}).`;
    } else if (index === 1 && t > INF1_DEADLINE_MS && hasEarlyTimed) {
      passNote = `Dinilai: ada karya lain ≤ 10 Sep 2026 & karya ini ≤ 30 Nov 2026 (${formatTimestampWIB(
        item.submissionTimestampWIB
      )}).`;
    }

    return {
      ...item,
      originalityScore: item.rawAiOriginalityScore ?? item.originalityScore,
      themeRelevanceScore: item.rawAiThemeRelevanceScore ?? item.themeRelevanceScore,
      eligibilityStatus: 'graded',
      zeroReason: undefined,
      deadlineNote: passNote,
    };
  };

  const r1 = applyForSlot(s1, 1);
  const r2 = applyForSlot(s2, 2);
  const r3 = applyForSlot(s3, 3);

  const updatedSubmissions = submissions.map((orig) => {
    if (r1 && orig.id === r1.id) return r1;
    if (r2 && orig.id === r2.id) return r2;
    if (r3 && orig.id === r3.id) return r3;
    return orig;
  });

  const extractSlotScores = (r: SubmissionItem | undefined) => {
    if (!r) return { orig: null, theme: null };
    if (r.eligibilityStatus === 'graded' || r.eligibilityStatus === 'zero_no_link_or_timestamp') {
      return { orig: r.originalityScore, theme: r.themeRelevanceScore };
    }
    return { orig: null, theme: null };
  };

  const g1 = extractSlotScores(r1);
  const g2 = extractSlotScores(r2);
  const g3 = extractSlotScores(r3);

  const inf1Score = combineInfographicScore(g1.orig, g1.theme);
  const inf2Score = combineInfographicScore(g2.orig, g2.theme);
  const inf3Score = combineInfographicScore(g3.orig, g3.theme);

  // Nilai Rata2 (Infografis) = rata-rata komponen yang dinilai = langsung mengisi Nilai ATS
  const atsScore = computeAtsFromInfographics(inf1Score, inf2Score, inf3Score);

  const raportAverage = computeMainRaportAverage({
    atsScore,
    asasScore,
  });

  const infographicDescription = buildInfographicDescription([r1, r2, r3]);

  // Derive student summary fields for rekap columns
  const activeSlots = [r1, r2, r3].filter((s): s is SubmissionItem => Boolean(s));
  const primaryLink = activeSlots.find((s) => s.sourceUrl)?.sourceUrl;

  const workTypes = new Set(
    activeSlots
      .filter((s) => s.contentType !== 'no_link')
      .map((s) => (s.workType === 'document' ? 'Dokumen' : 'Infografis'))
  );
  const workTypeSummary: EvaluatedStudentSubmissions['workTypeSummary'] =
    workTypes.size === 0
      ? 'Tidak Ada'
      : workTypes.size > 1
      ? 'Campuran'
      : (Array.from(workTypes)[0] as 'Infografis' | 'Dokumen');

  const latestDateItem = activeSlots.find((s) => s.submissionTimestampWIB);
  const latestUploadDateWIB = latestDateItem
    ? formatTimestampWIB(latestDateItem.submissionTimestampWIB)
    : undefined;

  const reasons = activeSlots
    .map((s) => s.zeroReason)
    .filter((z): z is string => Boolean(z && z.trim().length > 0));
  const zeroReasonSummary = reasons.length > 0 ? Array.from(new Set(reasons)).join(' | ') : undefined;

  let overallSummary =
    asasScore !== null
      ? 'Nilai ASAS tercatat; belum ada tugas.'
      : 'Belum ada pengumpulan tugas.';
  if (activeSlots.length > 0) {
    if (zeroReasonSummary) {
      overallSummary = zeroReasonSummary;
    } else if (atsScore !== null) {
      overallSummary = `${activeSlots.length} tugas dinilai (Rata-rata ${atsScore}).`;
    }
  }

  return {
    updatedSubmissions,
    inf1Orig: g1.orig,
    inf1Theme: g1.theme,
    inf2Orig: g2.orig,
    inf2Theme: g2.theme,
    inf3Orig: g3.orig,
    inf3Theme: g3.theme,
    inf1Score,
    inf2Score,
    inf3Score,
    atsScore,
    raportAverage,
    infographicDescription,
    deadlineSummary: overallSummary,
    primaryLink,
    workTypeSummary,
    latestUploadDateWIB,
    zeroReasonSummary,
  };
}
