import type {
  EligibilityStatus,
  SubmissionItem,
  TimestampCandidate,
  TimestampClassification,
} from '../shared/types.ts';

// Deadlines strictly in Asia/Jakarta (WIB, UTC+7)
export const INF1_DEADLINE_MS = new Date('2026-09-10T23:00:00+07:00').getTime();
export const INF23_DEADLINE_MS = new Date('2026-11-30T23:00:00+07:00').getTime();

const CONFLICT_TOLERANCE_MS = 15 * 60 * 1000;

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

export function toIsoWIB(
  year: number,
  month: number,
  day: number,
  hour = 0,
  minute = 0,
  second = 0
): string {
  return `${year}-${pad2(month)}-${pad2(day)}T${pad2(hour)}:${pad2(minute)}:${pad2(second)}+07:00`;
}

export interface ParsedTimestampDetail {
  originalRaw: string | null;
  originalTimezone: string | null;
  normalizedWib: string | null;
  hasTime: boolean;
}

function parseTimezoneOffsetMinutes(tzToken: string | undefined): {
  offsetMinutes: number;
  label: string;
} {
  if (!tzToken) {
    return { offsetMinutes: 7 * 60, label: 'WIB (+07:00)' };
  }
  const upper = tzToken.trim().toUpperCase();
  if (upper === 'WIB') return { offsetMinutes: 7 * 60, label: 'WIB (+07:00)' };
  if (upper === 'WITA') return { offsetMinutes: 8 * 60, label: 'WITA (+08:00)' };
  if (upper === 'WIT') return { offsetMinutes: 9 * 60, label: 'WIT (+09:00)' };
  if (upper === 'Z' || upper === 'UTC' || upper === 'GMT') {
    return { offsetMinutes: 0, label: upper === 'Z' ? 'UTC (Z)' : upper };
  }
  const namedOffset = upper.match(/^(?:UTC|GMT)\s*([+-])\s*(\d{1,2})(?::?(\d{2}))?$/);
  if (namedOffset) {
    const sign = namedOffset[1] === '-' ? -1 : 1;
    const h = Number(namedOffset[2]);
    const m = namedOffset[3] ? Number(namedOffset[3]) : 0;
    return { offsetMinutes: sign * (h * 60 + m), label: upper };
  }
  const numericOffset = upper.match(/^([+-])(\d{2}):?(\d{2})$/);
  if (numericOffset) {
    const sign = numericOffset[1] === '-' ? -1 : 1;
    const h = Number(numericOffset[2]);
    const m = Number(numericOffset[3]);
    return { offsetMinutes: sign * (h * 60 + m), label: tzToken.trim() };
  }
  return { offsetMinutes: 7 * 60, label: tzToken.trim() };
}

function convertComponentsToWibIso(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  second: number,
  tzToken: string | undefined
): { normalizedWib: string; originalTimezone: string } | null {
  if (
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > 31 ||
    hour < 0 ||
    hour > 23 ||
    minute < 0 ||
    minute > 59 ||
    second < 0 ||
    second > 59
  ) {
    return null;
  }
  const checkUtc = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
  if (
    checkUtc.getUTCFullYear() !== year ||
    checkUtc.getUTCMonth() + 1 !== month ||
    checkUtc.getUTCDate() !== day
  ) {
    return null;
  }
  const { offsetMinutes, label } = parseTimezoneOffsetMinutes(tzToken);
  const utcMs = checkUtc.getTime() - offsetMinutes * 60 * 1000;
  const wibDate = new Date(utcMs + 7 * 60 * 60 * 1000);
  return {
    normalizedWib: toIsoWIB(
      wibDate.getUTCFullYear(),
      wibDate.getUTCMonth() + 1,
      wibDate.getUTCDate(),
      wibDate.getUTCHours(),
      wibDate.getUTCMinutes(),
      wibDate.getUTCSeconds()
    ),
    originalTimezone: label,
  };
}

export function parseTimestampDetailed(
  raw: string | Date | null | undefined
): ParsedTimestampDetail {
  if (!raw) {
    return { originalRaw: null, originalTimezone: null, normalizedWib: null, hasTime: false };
  }
  if (raw instanceof Date) {
    if (Number.isNaN(raw.getTime())) {
      return { originalRaw: null, originalTimezone: null, normalizedWib: null, hasTime: false };
    }
    const wibMs = raw.getTime() + 7 * 60 * 60 * 1000;
    const w = new Date(wibMs);
    return {
      originalRaw: raw.toISOString(),
      originalTimezone: 'UTC',
      normalizedWib: toIsoWIB(
        w.getUTCFullYear(),
        w.getUTCMonth() + 1,
        w.getUTCDate(),
        w.getUTCHours(),
        w.getUTCMinutes(),
        w.getUTCSeconds()
      ),
      hasTime: true,
    };
  }

  const text = raw.trim();
  if (!text) {
    return { originalRaw: null, originalTimezone: null, normalizedWib: null, hasTime: false };
  }

  // 1. ISO / YMD format (date-only returns hasTime: false and normalizedWib: null)
  const isoMatch = text.match(
    /^(\d{4})-(\d{1,2})-(\d{1,2})(?:[T\s]+(\d{1,2})[:.](\d{2})(?:[:.](\d{2}))?(?:\s*(Z|[+-]\d{2}:?\d{2}|WITA|WIT|WIB|UTC(?:[+-]\d{1,2}(?::?\d{2})?)?|GMT(?:[+-]\d{1,2}(?::?\d{2})?)?))?)?$/i
  );
  if (isoMatch) {
    const year = Number(isoMatch[1]);
    const month = Number(isoMatch[2]);
    const day = Number(isoMatch[3]);
    if (isoMatch[4] === undefined || isoMatch[5] === undefined) {
      return {
        originalRaw: text,
        originalTimezone: null,
        normalizedWib: null,
        hasTime: false,
      };
    }
    const hour = Number(isoMatch[4]);
    const min = Number(isoMatch[5]);
    const sec = isoMatch[6] ? Number(isoMatch[6]) : 0;
    const conv = convertComponentsToWibIso(year, month, day, hour, min, sec, isoMatch[7]);
    if (conv) {
      return {
        originalRaw: text,
        originalTimezone: conv.originalTimezone,
        normalizedWib: conv.normalizedWib,
        hasTime: true,
      };
    }
  }

  // 2. Indonesian month name format ("10 September 2026 23.00 WIB" / "10 Sep 2026 23:30 WITA" / date-only)
  const indoMatch = text.match(
    /(\d{1,2})\s+([A-Za-z]+)\s+(\d{4})(?:[^\n\r]{0,20}?\b(\d{1,2})[:.](\d{2})(?:[:.](\d{2}))?(?:\s*(WITA|WIT|WIB|UTC(?:[+-]\d{1,2}(?::?\d{2})?)?|GMT(?:[+-]\d{1,2}(?::?\d{2})?)?|Z|[+-]\d{2}:?\d{2}))?)?/i
  );
  if (indoMatch) {
    const day = Number(indoMatch[1]);
    const month = INDONESIAN_MONTHS[indoMatch[2].toLowerCase()];
    const year = Number(indoMatch[3]);
    if (month && day >= 1 && day <= 31 && year >= 2020 && year <= 2035) {
      if (indoMatch[4] === undefined || indoMatch[5] === undefined) {
        return {
          originalRaw: text,
          originalTimezone: null,
          normalizedWib: null,
          hasTime: false,
        };
      }
      const hour = Number(indoMatch[4]);
      const min = Number(indoMatch[5]);
      const sec = indoMatch[6] ? Number(indoMatch[6]) : 0;
      const conv = convertComponentsToWibIso(year, month, day, hour, min, sec, indoMatch[7]);
      if (conv) {
        return {
          originalRaw: text,
          originalTimezone: conv.originalTimezone,
          normalizedWib: conv.normalizedWib,
          hasTime: true,
        };
      }
    }
  }

  // 3. DMY numeric format ("10/09/2026 23:00 WIB" / "10-09-2026" / with optional tz)
  const dmyMatch = text.match(
    /(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{2,4})(?:[,\sT]+(\d{1,2})[:.](\d{2})(?:[:.](\d{2}))?(?:\s*(WITA|WIT|WIB|UTC(?:[+-]\d{1,2}(?::?\d{2})?)?|GMT(?:[+-]\d{1,2}(?::?\d{2})?)?|Z|[+-]\d{2}:?\d{2}))?)?/i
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
    if (month >= 1 && month <= 12 && day >= 1 && day <= 31 && year >= 2020 && year <= 2035) {
      if (dmyMatch[4] === undefined || dmyMatch[5] === undefined) {
        return {
          originalRaw: text,
          originalTimezone: null,
          normalizedWib: null,
          hasTime: false,
        };
      }
      const hour = Number(dmyMatch[4]);
      const min = Number(dmyMatch[5]);
      const sec = dmyMatch[6] ? Number(dmyMatch[6]) : 0;
      const conv = convertComponentsToWibIso(year, month, day, hour, min, sec, dmyMatch[7]);
      if (conv) {
        return {
          originalRaw: text,
          originalTimezone: conv.originalTimezone,
          normalizedWib: conv.normalizedWib,
          hasTime: true,
        };
      }
    }
  }

  return { originalRaw: text, originalTimezone: null, normalizedWib: null, hasTime: false };
}

export function parseWibTimestamp(raw: string | Date | null | undefined): string | null {
  const detail = parseTimestampDetailed(raw);
  return detail.hasTime ? detail.normalizedWib : null;
}

const TEXT_TIMESTAMP_PATTERNS: RegExp[] = [
  /\d{4}-\d{1,2}-\d{1,2}(?:[T\s]+\d{1,2}[:.]\d{2}(?:[:.]\d{2})?(?:\s*(?:Z|[+-]\d{2}:?\d{2}|WITA|WIT|WIB|UTC(?:[+-]\d{1,2}(?::?\d{2})?)?|GMT(?:[+-]\d{1,2}(?::?\d{2})?)?))?)?/gi,
  /\d{1,2}\s+(?:Januari|Jan|Februari|Feb|Pebruari|Maret|Mar|April|Apr|Mei|May|Juni|Jun|Juli|Jul|Agustus|Agu|Agt|Aug|September|Sep|Sept|Oktober|Okt|Oct|November|Nov|Nopember|Nop|Desember|Des|Dec)\s+\d{4}(?:[^\n\r]{0,20}?\d{1,2}[:.]\d{2}(?:[:.]\d{2})?(?:\s*(?:WITA|WIT|WIB|UTC(?:[+-]\d{1,2}(?::?\d{2})?)?|GMT(?:[+-]\d{1,2}(?::?\d{2})?)?|Z|[+-]\d{2}:?\d{2}))?)?/gi,
  /\d{1,2}[\/\-]\d{1,2}[\/\-]20\d{2}(?:[,\sT]+\d{1,2}[:.]\d{2}(?:[:.]\d{2})?(?:\s*(?:WITA|WIT|WIB|UTC(?:[+-]\d{1,2}(?::?\d{2})?)?|GMT(?:[+-]\d{1,2}(?::?\d{2})?)?|Z|[+-]\d{2}:?\d{2}))?)?/gi,
];

export function extractAllTimestampDetailsFromText(text: string): ParsedTimestampDetail[] {
  if (!text) return [];
  const results: ParsedTimestampDetail[] = [];
  const seenSpans: Array<{ start: number; end: number }> = [];
  const seenRaw = new Set<string>();

  for (const baseRegex of TEXT_TIMESTAMP_PATTERNS) {
    const regex = new RegExp(baseRegex.source, baseRegex.flags);
    let m: RegExpExecArray | null;
    while ((m = regex.exec(text)) !== null) {
      const start = m.index;
      const end = start + m[0].length;
      const overlaps = seenSpans.some((s) => !(end <= s.start || start >= s.end));
      if (overlaps) continue;
      const detail = parseTimestampDetailed(m[0]);
      if (detail.originalRaw && !seenRaw.has(detail.originalRaw)) {
        seenRaw.add(detail.originalRaw);
        seenSpans.push({ start, end });
        results.push(detail);
      }
    }
  }
  return results;
}

export function extractTimestampDetailFromText(text: string): ParsedTimestampDetail | null {
  const all = extractAllTimestampDetailsFromText(text);
  return all.length > 0 ? all[0] : null;
}

export function extractTimestampFromText(text: string): string | null {
  const detail = extractTimestampDetailFromText(text);
  return detail && detail.hasTime ? detail.normalizedWib : null;
}

function toMs(iso: string | null | undefined): number | null {
  if (!iso) return null;
  const t = new Date(iso).getTime();
  return Number.isFinite(t) ? t : null;
}

function crossesDeadline(msA: number, msB: number): boolean {
  if ((msA <= INF1_DEADLINE_MS) !== (msB <= INF1_DEADLINE_MS)) return true;
  if ((msA <= INF23_DEADLINE_MS) !== (msB <= INF23_DEADLINE_MS)) return true;
  return false;
}

function timestampsConflict(a: TimestampCandidate, b: TimestampCandidate): boolean {
  const msA = toMs(a.normalizedWib);
  const msB = toMs(b.normalizedWib);
  if (msA === null || msB === null) return false;
  if (Math.abs(msA - msB) > CONFLICT_TOLERANCE_MS) return true;
  if (crossesDeadline(msA, msB)) return true;
  return false;
}

export interface ResolvedTimestampEvidence {
  submissionTimestampWIB: string | null;
  timestampDisplayWIB: string;
  timestampSource: SubmissionItem['timestampSource'];
  timestampClassification: TimestampClassification;
  timestampConfidence: NonNullable<SubmissionItem['timestampConfidence']>;
  timestampOriginalRaw: string | null;
  timestampOriginalTimezone: string | null;
  timestampEvidence: string;
  timestampStatusReason: string;
  timestampCandidates: TimestampCandidate[];
}

function mapSourceKind(sourceLabel: string): SubmissionItem['timestampSource'] {
  if (sourceLabel === 'manual') return 'manual';
  if (sourceLabel.startsWith('gdrive')) return 'gdrive_api';
  if (sourceLabel.startsWith('document_') || sourceLabel.startsWith('text_')) return 'document_text';
  if (sourceLabel === 'missing') return 'missing';
  return 'file_metadata';
}

export function resolveSubmissionTimestampEvidence(
  rawCandidates: TimestampCandidate[]
): ResolvedTimestampEvidence {
  const deduped: TimestampCandidate[] = [];
  const seen = new Set<string>();
  for (const c of rawCandidates) {
    const key = `${c.classification}|${c.source}|${c.rawValue}`;
    if (!seen.has(key)) {
      seen.add(key);
      deduped.push(c);
    }
  }

  if (deduped.length === 0) {
    return {
      submissionTimestampWIB: null,
      timestampDisplayWIB: 'Tidak tercantum',
      timestampSource: 'missing',
      timestampClassification: 'UNKNOWN_OR_AMBIGUOUS_TIME',
      timestampConfidence: 'missing',
      timestampOriginalRaw: null,
      timestampOriginalTimezone: null,
      timestampEvidence: 'Tidak ada bukti waktu pengumpulan.',
      timestampStatusReason:
        'Waktu pengumpulan tidak tersedia pada dokumen maupun tautan (PERLU VERIFIKASI).',
      timestampCandidates: [],
    };
  }

  // 1. Explicit teacher manual verification always preserves earlier history while certifying time
  const manualVerified = deduped.find(
    (c) =>
      c.classification === 'VERIFIED_SUBMISSION_TIME' &&
      c.source === 'manual' &&
      c.hasTime &&
      c.normalizedWib
  );
  if (manualVerified && manualVerified.normalizedWib) {
    return {
      submissionTimestampWIB: manualVerified.normalizedWib,
      timestampDisplayWIB: formatTimestampWIB(manualVerified.normalizedWib),
      timestampSource: 'manual',
      timestampClassification: 'VERIFIED_SUBMISSION_TIME',
      timestampConfidence: 'high',
      timestampOriginalRaw: manualVerified.rawValue,
      timestampOriginalTimezone: manualVerified.timezone ?? 'WIB (+07:00)',
      timestampEvidence: `Verifikasi manual guru (${formatTimestampWIB(manualVerified.normalizedWib)})`,
      timestampStatusReason: 'Waktu pengumpulan diverifikasi secara manual oleh guru.',
      timestampCandidates: deduped,
    };
  }

  // 2. Any submission timestamp candidate without hour/minute -> strictly UNKNOWN_OR_AMBIGUOUS_TIME (null)
  const dateOnlyCandidate = deduped.find(
    (c) =>
      !c.hasTime &&
      (c.classification === 'VERIFIED_SUBMISSION_TIME' ||
        c.classification === 'DECLARED_SUBMISSION_TIME' ||
        c.classification === 'UNKNOWN_OR_AMBIGUOUS_TIME')
  );

  const verifiedList = deduped.filter(
    (c) => c.classification === 'VERIFIED_SUBMISSION_TIME' && c.hasTime && c.normalizedWib
  );

  if (dateOnlyCandidate && verifiedList.length === 0) {
    return {
      submissionTimestampWIB: null,
      timestampDisplayWIB: `Perlu Verifikasi (${dateOnlyCandidate.rawValue})`,
      timestampSource: mapSourceKind(dateOnlyCandidate.source),
      timestampClassification: 'UNKNOWN_OR_AMBIGUOUS_TIME',
      timestampConfidence: 'low',
      timestampOriginalRaw: dateOnlyCandidate.rawValue,
      timestampOriginalTimezone: dateOnlyCandidate.timezone ?? null,
      timestampEvidence: `${dateOnlyCandidate.source}: ${dateOnlyCandidate.rawValue}`,
      timestampStatusReason: `Timestamp hanya berupa tanggal tanpa jam ("${dateOnlyCandidate.rawValue}") sehingga berstatus PERLU VERIFIKASI.`,
      timestampCandidates: deduped,
    };
  }

  // 3. Verified submission evidence (e.g. structured spreadsheet / DOCX submission log)
  if (verifiedList.length > 0) {
    const primary = verifiedList[0];

    // Check conflicts among verified submission candidates
    for (let i = 1; i < verifiedList.length; i++) {
      if (timestampsConflict(primary, verifiedList[i])) {
        return {
          submissionTimestampWIB: null,
          timestampDisplayWIB: 'Perlu Verifikasi (Konflik Waktu)',
          timestampSource: mapSourceKind(primary.source),
          timestampClassification: 'UNKNOWN_OR_AMBIGUOUS_TIME',
          timestampConfidence: 'conflict',
          timestampOriginalRaw: primary.rawValue,
          timestampOriginalTimezone: primary.timezone ?? null,
          timestampEvidence: deduped.map((d) => `${d.source}: ${d.rawValue}`).join(' vs '),
          timestampStatusReason: `Ditemukan sumber waktu pengumpulan yang saling bertentangan (${primary.source}: "${primary.rawValue}" vs ${verifiedList[i].source}: "${verifiedList[i].rawValue}") -> PERLU VERIFIKASI.`,
          timestampCandidates: deduped,
        };
      }
    }

    // Check conflicts between verified submission time and conflicting submission/declared/same-file metadata
    const primaryMs = toMs(primary.normalizedWib) ?? 0;
    const otherTimed = deduped.filter(
      (c) =>
        c !== primary &&
        c.hasTime &&
        c.normalizedWib &&
        c.classification !== 'ACCESS_TIME'
    );
    for (const other of otherTimed) {
      const isDirectConflictSource =
        other.classification === 'VERIFIED_SUBMISSION_TIME' ||
        other.classification === 'DECLARED_SUBMISSION_TIME' ||
        other.source.startsWith('docx_core_') ||
        other.source === 'zip_entry_date';
      const otherMs = toMs(other.normalizedWib);
      const impossibleCreatedAfterSubmit =
        other.source === 'gdrive_api_createdTime' &&
        otherMs !== null &&
        otherMs > primaryMs + CONFLICT_TOLERANCE_MS;

      if ((isDirectConflictSource && timestampsConflict(primary, other)) || impossibleCreatedAfterSubmit) {
        return {
          submissionTimestampWIB: null,
          timestampDisplayWIB: 'Perlu Verifikasi (Konflik Dokumen & Metadata)',
          timestampSource: mapSourceKind(primary.source),
          timestampClassification: 'UNKNOWN_OR_AMBIGUOUS_TIME',
          timestampConfidence: 'conflict',
          timestampOriginalRaw: primary.rawValue,
          timestampOriginalTimezone: primary.timezone ?? null,
          timestampEvidence: deduped.map((d) => `${d.source}: ${d.rawValue}`).join(' vs '),
          timestampStatusReason: `Tanggal pada isi/daftar pengumpulan (${primary.rawValue}) bertentangan dengan ${other.source} (${other.rawValue}) -> PERLU VERIFIKASI guru.`,
          timestampCandidates: deduped,
        };
      }
    }

    if (dateOnlyCandidate) {
      return {
        submissionTimestampWIB: null,
        timestampDisplayWIB: `Perlu Verifikasi (${dateOnlyCandidate.rawValue})`,
        timestampSource: mapSourceKind(dateOnlyCandidate.source),
        timestampClassification: 'UNKNOWN_OR_AMBIGUOUS_TIME',
        timestampConfidence: 'low',
        timestampOriginalRaw: dateOnlyCandidate.rawValue,
        timestampOriginalTimezone: dateOnlyCandidate.timezone ?? null,
        timestampEvidence: deduped.map((d) => `${d.source}: ${d.rawValue}`).join(' | '),
        timestampStatusReason: `Terdapat tanggal tanpa jam ("${dateOnlyCandidate.rawValue}") -> PERLU VERIFIKASI.`,
        timestampCandidates: deduped,
      };
    }

    return {
      submissionTimestampWIB: primary.normalizedWib,
      timestampDisplayWIB: formatTimestampWIB(primary.normalizedWib),
      timestampSource: mapSourceKind(primary.source),
      timestampClassification: 'VERIFIED_SUBMISSION_TIME',
      timestampConfidence: 'high',
      timestampOriginalRaw: primary.rawValue,
      timestampOriginalTimezone: primary.timezone ?? 'WIB (+07:00)',
      timestampEvidence: `${primary.source}: ${primary.rawValue} -> ${formatTimestampWIB(primary.normalizedWib)}`,
      timestampStatusReason: 'Bukti waktu pengumpulan sah dan terverifikasi.',
      timestampCandidates: deduped,
    };
  }

  // 4. Declared submission time inside artifact/filename (needs teacher corroboration if no submission sheet)
  const declaredList = deduped.filter(
    (c) => c.classification === 'DECLARED_SUBMISSION_TIME' && c.hasTime && c.normalizedWib
  );
  if (declaredList.length > 0) {
    const primary = declaredList[0];
    const hasConflict = deduped.some(
      (other) =>
        other !== primary &&
        other.hasTime &&
        other.normalizedWib &&
        other.classification !== 'ACCESS_TIME' &&
        timestampsConflict(primary, other)
    );
    if (hasConflict) {
      return {
        submissionTimestampWIB: null,
        timestampDisplayWIB: 'Perlu Verifikasi (Konflik Bukti Waktu)',
        timestampSource: mapSourceKind(primary.source),
        timestampClassification: 'UNKNOWN_OR_AMBIGUOUS_TIME',
        timestampConfidence: 'conflict',
        timestampOriginalRaw: primary.rawValue,
        timestampOriginalTimezone: primary.timezone ?? null,
        timestampEvidence: deduped.map((d) => `${d.source}: ${d.rawValue}`).join(' vs '),
        timestampStatusReason: `Tanggal tertulis pada karya (${primary.rawValue}) bertentangan dengan metadata lain -> PERLU VERIFIKASI.`,
        timestampCandidates: deduped,
      };
    }
    return {
      submissionTimestampWIB: primary.normalizedWib,
      timestampDisplayWIB: `Perlu Verifikasi (Tercantum: ${formatTimestampWIB(primary.normalizedWib)})`,
      timestampSource: mapSourceKind(primary.source),
      timestampClassification: 'DECLARED_SUBMISSION_TIME',
      timestampConfidence: 'medium',
      timestampOriginalRaw: primary.rawValue,
      timestampOriginalTimezone: primary.timezone ?? 'WIB (+07:00)',
      timestampEvidence: `${primary.source}: ${primary.rawValue}`,
      timestampStatusReason:
        'Tanggal tertulis pada nama file/teks karya belum diperkuat daftar pengumpulan resmi (PERLU VERIFIKASI).',
      timestampCandidates: deduped,
    };
  }

  // 5. DOCUMENT_CREATED_TIME (e.g. Google Drive createdTime, DOCX dcterms:created) — supporting evidence ONLY!
  const createdList = deduped.filter(
    (c) => c.classification === 'DOCUMENT_CREATED_TIME' && c.hasTime && c.normalizedWib
  );
  if (createdList.length > 0) {
    const created = createdList[0];
    const modifiedDiff = deduped.find(
      (c) =>
        c.classification === 'DOCUMENT_MODIFIED_TIME' &&
        c.hasTime &&
        c.normalizedWib &&
        timestampsConflict(created, c)
    );
    const reason = modifiedDiff
      ? `Hanya tersedia waktu pembuatan (${created.source}: ${formatTimestampWIB(
          created.normalizedWib
        )}) yang berbeda dengan waktu modifikasi (${modifiedDiff.source}: ${formatTimestampWIB(
          modifiedDiff.normalizedWib
        )}); bukan bukti waktu pengumpulan sah (PERLU VERIFIKASI).`
      : `Hanya tersedia waktu pembuatan dokumen (${created.source}: ${formatTimestampWIB(
          created.normalizedWib
        )}), belum ada bukti waktu pengumpulan sah (PERLU VERIFIKASI).`;

    return {
      submissionTimestampWIB: created.normalizedWib,
      timestampDisplayWIB: `Perlu Verifikasi (Dibuat: ${formatTimestampWIB(created.normalizedWib)})`,
      timestampSource: mapSourceKind(created.source),
      timestampClassification: 'DOCUMENT_CREATED_TIME',
      timestampConfidence: modifiedDiff ? 'conflict' : 'low',
      timestampOriginalRaw: created.rawValue,
      timestampOriginalTimezone: created.timezone ?? null,
      timestampEvidence: deduped.map((d) => `${d.source}: ${d.rawValue}`).join(' | '),
      timestampStatusReason: reason,
      timestampCandidates: deduped,
    };
  }

  // 6. DOCUMENT_MODIFIED_TIME only (Drive modifiedTime, HTTP Last-Modified, ZIP entry.date, DOCX dcterms:modified)
  const modifiedList = deduped.filter(
    (c) => c.classification === 'DOCUMENT_MODIFIED_TIME' && c.hasTime && c.normalizedWib
  );
  if (modifiedList.length > 0) {
    const mod = modifiedList[0];
    return {
      submissionTimestampWIB: mod.normalizedWib,
      timestampDisplayWIB: `Perlu Verifikasi (Modifikasi: ${formatTimestampWIB(mod.normalizedWib)})`,
      timestampSource: mapSourceKind(mod.source),
      timestampClassification: 'DOCUMENT_MODIFIED_TIME',
      timestampConfidence: 'low',
      timestampOriginalRaw: mod.rawValue,
      timestampOriginalTimezone: mod.timezone ?? null,
      timestampEvidence: deduped.map((d) => `${d.source}: ${d.rawValue}`).join(' | '),
      timestampStatusReason: `Hanya tersedia waktu modifikasi (${mod.source}: ${formatTimestampWIB(
        mod.normalizedWib
      )}), bukan bukti waktu pengumpulan sah (PERLU VERIFIKASI).`,
      timestampCandidates: deduped,
    };
  }

  return {
    submissionTimestampWIB: null,
    timestampDisplayWIB: 'Perlu Verifikasi',
    timestampSource: 'missing',
    timestampClassification: 'UNKNOWN_OR_AMBIGUOUS_TIME',
    timestampConfidence: 'missing',
    timestampOriginalRaw: deduped[0]?.rawValue ?? null,
    timestampOriginalTimezone: deduped[0]?.timezone ?? null,
    timestampEvidence: deduped.map((d) => `${d.source}: ${d.rawValue}`).join(' | '),
    timestampStatusReason:
      'Waktu pengumpulan tidak lengkap atau tidak terbukti (PERLU VERIFIKASI).',
    timestampCandidates: deduped,
  };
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
      Number.isFinite(item.originalityScore) &&
      Number.isFinite(item.themeRelevanceScore)
    ) {
      if (item.originalityScore === 0 && item.themeRelevanceScore === 0) {
        const reasonText = item.zeroReason || item.deadlineNote || 'Nilai 0 sesuai ketentuan.';
        parts.push(`Tugas ${item.infographicIndex}: Nilai 0 — ${reasonText}`);
      } else {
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
      }
    } else if (item.eligibilityStatus === 'zero_deadline_late') {
      const reason = item.zeroReason || item.deadlineNote || 'Melewati batas waktu resmi.';
      const proof = item.timestampEvidence ? ` [Bukti: ${item.timestampEvidence}]` : '';
      parts.push(`Tugas ${item.infographicIndex}: Nilai 0 (Terlambat) — ${reason}${proof}`);
    } else if (item.eligibilityStatus === 'empty_not_verified') {
      const note =
        item.verificationNote ||
        item.timestampStatusReason ||
        item.accessibilityNote ||
        item.deadlineNote ||
        'Belum dinilai / perlu pemeriksaan guru.';
      const statusPrefix =
        item.aiStatus === 'unreadable' ||
        item.aiStatus === 'invalid_response' ||
        item.aiStatus === 'api_error'
          ? 'Perlu Pemeriksaan'
          : 'PERLU VERIFIKASI';
      parts.push(`Tugas ${item.infographicIndex}: ${statusPrefix} — ${note}`);
    } else if (item.eligibilityStatus === 'empty_deadline_missed') {
      parts.push(`Tugas ${item.infographicIndex}: Dikosongkan — ${item.deadlineNote}`);
    } else if (item.zeroReason) {
      parts.push(`Tugas ${item.infographicIndex}: Nilai 0 — ${item.zeroReason}`);
    } else if (item.eligibilityStatus === 'zero_no_link_or_timestamp') {
      parts.push(`Tugas ${item.infographicIndex}: Nilai 0 — ${item.deadlineNote}`);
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
  verificationNoteSummary?: string;
}

function getEffectiveMs(item: SubmissionItem | undefined): number | null {
  if (!item || !item.submissionTimestampWIB) return null;
  const parsed = parseTimestampDetailed(item.submissionTimestampWIB);
  if (!parsed.hasTime || !parsed.normalizedWib) return null;
  const t = new Date(parsed.normalizedWib).getTime();
  return Number.isNaN(t) ? null : t;
}

export function inferEffectiveTimestampClassification(
  item: SubmissionItem
): TimestampClassification {
  if (item.timestampClassification) {
    return item.timestampClassification;
  }
  if (item.timestampSource === 'manual') {
    const parsed = parseTimestampDetailed(item.submissionTimestampWIB);
    return parsed.hasTime && parsed.normalizedWib
      ? 'VERIFIED_SUBMISSION_TIME'
      : 'UNKNOWN_OR_AMBIGUOUS_TIME';
  }
  if (item.timestampSource === 'document_text') {
    const parsed = parseTimestampDetailed(item.submissionTimestampWIB);
    return parsed.hasTime && parsed.normalizedWib
      ? 'VERIFIED_SUBMISSION_TIME'
      : 'UNKNOWN_OR_AMBIGUOUS_TIME';
  }
  if (item.timestampSource === 'gdrive_api') {
    return 'DOCUMENT_CREATED_TIME';
  }
  if (item.timestampSource === 'file_metadata') {
    return 'DOCUMENT_MODIFIED_TIME';
  }
  return 'UNKNOWN_OR_AMBIGUOUS_TIME';
}

export function isVerifiedSubmissionTimestamp(item: SubmissionItem): boolean {
  return (
    inferEffectiveTimestampClassification(item) === 'VERIFIED_SUBMISSION_TIME' &&
    getEffectiveMs(item) !== null
  );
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

function deriveTimestampVerificationReason(
  item: SubmissionItem,
  classification: TimestampClassification
): string {
  if (item.timestampStatusReason) return item.timestampStatusReason;
  if (classification === 'DOCUMENT_CREATED_TIME') {
    return 'Hanya tersedia waktu pembuatan dokumen (DOCUMENT_CREATED_TIME), bukan bukti waktu pengumpulan sah -> PERLU VERIFIKASI.';
  }
  if (classification === 'DOCUMENT_MODIFIED_TIME') {
    return 'Hanya tersedia waktu modifikasi file/metadata (DOCUMENT_MODIFIED_TIME), bukan bukti waktu pengumpulan sah -> PERLU VERIFIKASI.';
  }
  if (classification === 'DECLARED_SUBMISSION_TIME') {
    return 'Tanggal tertulis pada karya belum diperkuat bukti daftar pengumpulan resmi -> PERLU VERIFIKASI.';
  }
  if (classification === 'ACCESS_TIME') {
    return 'Hanya tersedia waktu akses pemeriksaan file (ACCESS_TIME), bukan waktu pengumpulan -> PERLU VERIFIKASI.';
  }
  return 'Waktu pengumpulan tidak tersedia, tanpa jam, atau saling bertentangan -> PERLU VERIFIKASI.';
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
        const existingTsVerified = isVerifiedSubmissionTimestamp(existing);
        const subTsVerified = isVerifiedSubmissionTimestamp(sub);
        if (!existingTsVerified && subTsVerified) {
          byIndex[sub.infographicIndex] = { ...sub };
        } else if (existingTsVerified === subTsVerified) {
          const tA = getEffectiveMs(existing);
          const tB = getEffectiveMs(sub);
          if (tB !== null && (tA === null || tB < tA)) {
            byIndex[sub.infographicIndex] = { ...sub };
          }
        }
      }
    }
  }

  const s1 = byIndex[1];
  const s2 = byIndex[2];
  const s3 = byIndex[3];

  // Decision #2: Exception ONLY triggered by submissions with VERIFIED_SUBMISSION_TIME <= 10 Sep 2026 23:00 WIB.
  // modifiedTime, ZIP metadata, HTTP Last-Modified, DOCUMENT_CREATED_TIME, and ambiguous timestamps NEVER qualify.
  const verifiedTimedItems = [s1, s2, s3].filter(
    (s): s is SubmissionItem =>
      Boolean(
        s &&
          s.accessibilityStatus === 'verified' &&
          !s.isDuplicateLink &&
          isVerifiedSubmissionTimestamp(s)
      )
  );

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

    const classification = inferEffectiveTimestampClassification(item);
    const t = getEffectiveMs(item);
    const evidenceLabel =
      item.timestampEvidence ||
      `${item.timestampSource}${item.timestampOriginalRaw ? `: ${item.timestampOriginalRaw}` : ''}`;

    // 1. Duplicate / plagiarized link across students -> Score 0
    if (item.isDuplicateLink) {
      const reason =
        item.zeroReason ||
        `Link duplikat dengan siswa lain${
          item.duplicateWithStudent ? ` (${item.duplicateWithStudent})` : ''
        }`;
      return {
        ...item,
        timestampClassification: classification,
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
        timestampClassification: classification,
        originalityScore: 0,
        themeRelevanceScore: 0,
        eligibilityStatus: 'zero_no_link_or_timestamp',
        zeroReason: note,
        deadlineNote: note,
      };
    }

    // 3a. Preserve unverified / AI technical error / unreadable items as null (never force score 0)
    if (
      item.aiStatus === 'unreadable' ||
      item.aiStatus === 'invalid_response' ||
      item.aiStatus === 'api_error' ||
      item.accessibilityStatus === 'unverified'
    ) {
      const note =
        item.verificationNote ||
        item.accessibilityNote ||
        'Karya belum terverifikasi atau perlu pemeriksaan guru.';
      return {
        ...item,
        timestampClassification: classification,
        originalityScore: null,
        themeRelevanceScore: null,
        eligibilityStatus: 'empty_not_verified',
        zeroReason: undefined,
        verificationNote: note,
        deadlineNote: item.deadlineNote || note,
      };
    }

    // 3b. Restricted private (403), deleted (404), broken, or invalid URL -> Score 0 with specific reason
    if (item.accessibilityStatus !== 'verified') {
      const reason = deriveAccessZeroReason(item);
      return {
        ...item,
        timestampClassification: classification,
        originalityScore: 0,
        themeRelevanceScore: 0,
        eligibilityStatus: 'zero_no_link_or_timestamp',
        zeroReason: reason,
        deadlineNote: reason,
      };
    }

    // 4. Decisions #3, #4, #5: Missing, date-only, modifiedTime-only, createdTime-only, or conflicting time
    //    -> PERLU VERIFIKASI (null, NEVER score 0 as late and NEVER auto-finalize AI score!)
    if (classification !== 'VERIFIED_SUBMISSION_TIME' || t === null) {
      const tsReason = deriveTimestampVerificationReason(item, classification);
      const displayFallback =
        item.timestampDisplayWIB && item.timestampDisplayWIB !== 'Tidak tercantum'
          ? item.timestampDisplayWIB
          : 'Perlu Verifikasi';
      return {
        ...item,
        timestampClassification: classification,
        timestampDisplayWIB: displayFallback,
        timestampStatusReason: tsReason,
        originalityScore: null,
        themeRelevanceScore: null,
        eligibilityStatus: 'empty_not_verified',
        zeroReason: undefined,
        verificationNote: tsReason,
        deadlineNote: tsReason,
      };
    }

    // 5. Decision #1: VERIFIED_SUBMISSION_TIME past 30 November 2026 23:00 WIB -> Score 0
    if (t > INF23_DEADLINE_MS) {
      const reason = `Terlambat: dikumpulkan ${formatTimestampWIB(
        item.submissionTimestampWIB
      )}, melewati batas akhir 30 Nov 2026 23.00 WIB.`;
      return {
        ...item,
        timestampClassification: 'VERIFIED_SUBMISSION_TIME',
        timestampDisplayWIB: formatTimestampWIB(item.submissionTimestampWIB),
        originalityScore: 0,
        themeRelevanceScore: 0,
        eligibilityStatus: 'zero_deadline_late',
        zeroReason: reason,
        verificationNote: undefined,
        deadlineNote: `${reason} [Bukti waktu: ${evidenceLabel}]`,
      };
    }

    // 6. Decisions #1 & #2: Infografis 1 with VERIFIED_SUBMISSION_TIME > 10 Sep 2026 23:00 WIB
    //    and NO verified early submission <= 10 Sep 2026 23:00 WIB -> Score 0
    if (index === 1 && t > INF1_DEADLINE_MS && !hasEarlyTimed) {
      const reason = `Terlambat: Infografis 1 dikumpulkan ${formatTimestampWIB(
        item.submissionTimestampWIB
      )}, melewati batas 10 Sep 2026 23.00 WIB & tidak ada karya terverifikasi ≤ 10 Sep 2026.`;
      return {
        ...item,
        timestampClassification: 'VERIFIED_SUBMISSION_TIME',
        timestampDisplayWIB: formatTimestampWIB(item.submissionTimestampWIB),
        originalityScore: 0,
        themeRelevanceScore: 0,
        eligibilityStatus: 'zero_deadline_late',
        zeroReason: reason,
        verificationNote: undefined,
        deadlineNote: `${reason} [Bukti waktu: ${evidenceLabel}]`,
      };
    }

    // 7. Eligible & Verified -> Apply real AI scores only if strictly numeric
    const finalOrig = item.rawAiOriginalityScore ?? item.originalityScore;
    const finalTheme = item.rawAiThemeRelevanceScore ?? item.themeRelevanceScore;

    if (
      typeof finalOrig !== 'number' ||
      !Number.isFinite(finalOrig) ||
      typeof finalTheme !== 'number' ||
      !Number.isFinite(finalTheme)
    ) {
      const note =
        item.verificationNote ||
        'Skor AI belum tersedia atau tidak valid sehingga perlu pemeriksaan guru.';
      return {
        ...item,
        timestampClassification: 'VERIFIED_SUBMISSION_TIME',
        timestampDisplayWIB: formatTimestampWIB(item.submissionTimestampWIB),
        aiStatus: item.aiStatus && item.aiStatus !== 'graded' ? item.aiStatus : 'invalid_response',
        originalityScore: null,
        themeRelevanceScore: null,
        eligibilityStatus: 'empty_not_verified',
        zeroReason: undefined,
        verificationNote: note,
        deadlineNote: note,
      };
    }

    let passNote = `Memenuhi batas waktu (${formatTimestampWIB(item.submissionTimestampWIB)}).`;
    if (allEarlyTimed) {
      passNote = `Ketiga infografis ≤ 10 Sep 2026 23.00 WIB — dinilai penuh (${formatTimestampWIB(
        item.submissionTimestampWIB
      )}).`;
    } else if (index === 1 && t > INF1_DEADLINE_MS && hasEarlyTimed) {
      passNote = `Memenuhi pengecualian keterkaitan: ada karya terverifikasi ≤ 10 Sep 2026 & Infografis 1 ≤ 30 Nov 2026 (${formatTimestampWIB(
        item.submissionTimestampWIB
      )}).`;
    }

    return {
      ...item,
      timestampClassification: 'VERIFIED_SUBMISSION_TIME',
      timestampDisplayWIB: formatTimestampWIB(item.submissionTimestampWIB),
      aiStatus: 'graded',
      originalityScore: finalOrig,
      themeRelevanceScore: finalTheme,
      eligibilityStatus: 'graded',
      zeroReason: undefined,
      verificationNote: undefined,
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
    if (
      r.eligibilityStatus === 'graded' ||
      r.eligibilityStatus === 'zero_no_link_or_timestamp' ||
      r.eligibilityStatus === 'zero_deadline_late'
    ) {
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

  const atsScore = computeAtsFromInfographics(inf1Score, inf2Score, inf3Score);

  const raportAverage = computeMainRaportAverage({
    atsScore,
    asasScore,
  });

  const infographicDescription = buildInfographicDescription([r1, r2, r3]);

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

  const unverifiedSlotCount = activeSlots.filter(
    (s) => s.eligibilityStatus === 'empty_not_verified'
  ).length;
  const verifiedDateSlot = activeSlots.find(
    (s) =>
      inferEffectiveTimestampClassification(s) === 'VERIFIED_SUBMISSION_TIME' &&
      Boolean(s.submissionTimestampWIB)
  );
  const latestUploadDateWIB = verifiedDateSlot
    ? unverifiedSlotCount > 0
      ? `${formatTimestampWIB(verifiedDateSlot.submissionTimestampWIB)} · (${unverifiedSlotCount} perlu verifikasi)`
      : formatTimestampWIB(verifiedDateSlot.submissionTimestampWIB)
    : unverifiedSlotCount > 0
    ? 'Perlu Verifikasi'
    : undefined;

  const reasons = activeSlots
    .filter((s) => s.eligibilityStatus !== 'empty_not_verified')
    .map((s) => s.zeroReason)
    .filter((z): z is string => Boolean(z && z.trim().length > 0));
  const zeroReasonSummary = reasons.length > 0 ? Array.from(new Set(reasons)).join(' | ') : undefined;

  const verificationNotes = activeSlots
    .filter((s) => s.eligibilityStatus === 'empty_not_verified')
    .map((s) => s.verificationNote || s.timestampStatusReason || s.accessibilityNote)
    .filter((n): n is string => Boolean(n && n.trim().length > 0));
  const verificationNoteSummary =
    verificationNotes.length > 0 ? Array.from(new Set(verificationNotes)).join(' | ') : undefined;

  const gradedSlotCount = activeSlots.filter((s) => s.eligibilityStatus === 'graded').length;

  let overallSummary =
    asasScore !== null
      ? 'Nilai ASAS tercatat; belum ada tugas.'
      : 'Belum ada pengumpulan tugas.';
  if (activeSlots.length > 0) {
    if (gradedSlotCount > 0 && atsScore !== null) {
      overallSummary = `${gradedSlotCount} tugas dinilai (Rata-rata ${atsScore})${
        unverifiedSlotCount > 0 ? ` · ${unverifiedSlotCount} perlu pemeriksaan` : ''
      }.`;
    } else if (zeroReasonSummary) {
      overallSummary =
        unverifiedSlotCount > 0
          ? `${zeroReasonSummary} · ${unverifiedSlotCount} perlu pemeriksaan.`
          : zeroReasonSummary;
    } else if (verificationNoteSummary) {
      overallSummary = `${unverifiedSlotCount} tugas perlu pemeriksaan / belum terverifikasi.`;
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
    verificationNoteSummary,
  };
}
