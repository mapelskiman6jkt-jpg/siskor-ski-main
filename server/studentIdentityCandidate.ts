export interface LegacyRosterIdentityRow {
  no: number;
  name: string;
  nis?: string;
}

export type RosterIdentityCandidateStatus =
  | 'unique_nis_candidate'
  | 'missing_nis'
  | 'duplicate_nis'
  | 'invalid_roster';

export interface RosterIdentityCandidateAnalysis {
  status: RosterIdentityCandidateStatus;
  selectedIndex: number | null;
  matchingIndexes: number[];
  canIssueActivationCode: false;
  requiresSchoolReconciliation: true;
}

/**
 * Normalize NIS only for duplicate detection inside the supplied roster.
 * This does not prove that the roster belongs to a school tenant.
 */
export function normalizeNisForRosterCheck(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const normalized = value.normalize('NFKC').trim().replace(/\s+/g, '').toUpperCase();
  return normalized.length > 0 ? normalized : null;
}

/**
 * Performs a conservative, read-only candidate check against one roster.
 * Even a unique NIS is not sufficient to issue an activation code: the caller
 * must separately establish school ownership and complete human reconciliation.
 */
export function analyzeRosterIdentityCandidate(
  roster: unknown,
  selectedIndex: number
): RosterIdentityCandidateAnalysis {
  const denied = (
    status: RosterIdentityCandidateStatus,
    index: number | null = null,
    matches: number[] = []
  ): RosterIdentityCandidateAnalysis => ({
    status,
    selectedIndex: index,
    matchingIndexes: matches,
    canIssueActivationCode: false,
    requiresSchoolReconciliation: true,
  });

  if (
    !Array.isArray(roster) ||
    !Number.isInteger(selectedIndex) ||
    selectedIndex < 0 ||
    selectedIndex >= roster.length
  ) {
    return denied('invalid_roster');
  }

  const selected = roster[selectedIndex] as Partial<LegacyRosterIdentityRow> | null;
  if (
    !selected ||
    typeof selected !== 'object' ||
    typeof selected.name !== 'string' ||
    selected.name.trim().length === 0 ||
    typeof selected.no !== 'number' ||
    !Number.isFinite(selected.no)
  ) {
    return denied('invalid_roster');
  }

  const nis = normalizeNisForRosterCheck(selected.nis);
  if (!nis) return denied('missing_nis', selectedIndex);

  const matchingIndexes: number[] = [];
  for (let index = 0; index < roster.length; index += 1) {
    const row = roster[index] as Partial<LegacyRosterIdentityRow> | null;
    if (
      !row ||
      typeof row !== 'object' ||
      typeof row.name !== 'string' ||
      row.name.trim().length === 0 ||
      typeof row.no !== 'number' ||
      !Number.isFinite(row.no)
    ) {
      return denied('invalid_roster');
    }
    if (normalizeNisForRosterCheck(row.nis) === nis) matchingIndexes.push(index);
  }

  if (matchingIndexes.length !== 1 || matchingIndexes[0] !== selectedIndex) {
    return denied('duplicate_nis', selectedIndex, matchingIndexes);
  }

  return denied('unique_nis_candidate', selectedIndex, matchingIndexes);
}
