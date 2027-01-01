import crypto from 'node:crypto';
import type { RubricDefinition } from '../shared/rubricTypes.ts';
import type {
  ClassAssessment,
  ClassRoster,
  StudentGradeRow,
  SubmissionItem,
  TemplateSchema,
  TimestampCandidate,
  UploadedFileReport,
} from '../shared/types.ts';
import {
  evaluateStudentDeadlineRules,
  extractAllTimestampDetailsFromText,
  formatNowWIB,
  formatTimestampWIB,
  INF23_DEADLINE_MS,
  parseTimestampDetailed,
  type ResolvedTimestampEvidence,
  resolveSubmissionTimestampEvidence,
} from './deadlineEngine.ts';
import {
  inspectUrlWithUrlContext,
  resolveAmbiguousDocxMappings,
  runWithConcurrency,
} from './geminiGrader.ts';
import {
  createLinkFetchCache,
  fetchExternalLinkCached,
  getCanonicalLinkKey,
} from './linkFetcher.ts';
import {
  canonicalClassKey,
  type ExtractedAssignmentUnit,
  extractClassFromText,
  inferInfographicNumber,
  isStudentNameMatch,
  matchStudentInRoster,
  unpackAssignmentFiles,
} from './parsers.ts';
import { gradeSubmissionWithCustomRubric } from './customRubricGrader.ts';
import { AllKeysExhaustedError } from './geminiKeyManager.ts';
import { loadRubricForGrading, validateRubricInput } from './rubricStore.ts';
import type { BatchProgressInfo } from './assessmentEngine.ts';

function toDataUrl(buf: Buffer, mime: string): string | undefined {
  const cleanMime = mime.split(';')[0].trim().toLowerCase();
  const normalizedMime = cleanMime === 'image/jpg' ? 'image/jpeg' : cleanMime;
  if (!normalizedMime.startsWith('image/')) return undefined;
  if (buf.length > 200 * 1024) return undefined;
  return `data:${normalizedMime};base64,${buf.toString('base64')}`;
}

function isDocxEmbeddedSource(sourceFileName: string): boolean {
  return /\[[^\]]+\.(?:png|jpe?g|jfif|webp|gif|bmp)\]$/i.test(sourceFileName);
}

function collectUnitCandidates(
  unit: ExtractedAssignmentUnit,
  fetched?: Awaited<ReturnType<typeof fetchExternalLinkCached>>
): TimestampCandidate[] {
  const candidates: TimestampCandidate[] = [...(unit.timestampCandidates ?? [])];
  if (candidates.length === 0 && unit.timestampWIB) {
    const parsed = parseTimestampDetailed(unit.timestampWIB);
    candidates.push({
      source: unit.timestampSource === 'file_metadata' ? 'file_metadata' : 'document_text',
      classification:
        unit.timestampSource === 'file_metadata'
          ? 'DOCUMENT_MODIFIED_TIME'
          : parsed.hasTime
          ? 'VERIFIED_SUBMISSION_TIME'
          : 'UNKNOWN_OR_AMBIGUOUS_TIME',
      rawValue: parsed.originalRaw ?? unit.timestampWIB,
      normalizedWib: parsed.hasTime ? parsed.normalizedWib : null,
      timezone: parsed.originalTimezone,
      hasTime: parsed.hasTime,
    });
  }
  if (fetched?.createdTimeWIB) {
    const raw = fetched.createdTimeRaw ?? fetched.createdTimeWIB;
    const parsed = parseTimestampDetailed(raw);
    candidates.push({
      source: 'gdrive_api_createdTime',
      classification: 'DOCUMENT_CREATED_TIME',
      rawValue: raw,
      normalizedWib: parsed.hasTime ? parsed.normalizedWib : fetched.createdTimeWIB,
      timezone: parsed.originalTimezone ?? 'UTC',
      hasTime: true,
    });
  }
  if (fetched?.lastModifiedWIB) {
    const raw = fetched.lastModifiedRaw ?? fetched.lastModifiedWIB;
    const parsed = parseTimestampDetailed(raw);
    candidates.push({
      source: fetched.gdriveFileId ? 'gdrive_api_modifiedTime' : 'http_last_modified',
      classification: 'DOCUMENT_MODIFIED_TIME',
      rawValue: raw,
      normalizedWib: parsed.hasTime ? parsed.normalizedWib : fetched.lastModifiedWIB,
      timezone: parsed.originalTimezone ?? 'UTC',
      hasTime: true,
    });
  }
  return candidates;
}

function timestampFieldsFromResolved(resolved: ResolvedTimestampEvidence) {
  return {
    submissionTimestampWIB: resolved.submissionTimestampWIB,
    timestampDisplayWIB: resolved.timestampDisplayWIB,
    timestampSource: resolved.timestampSource,
    timestampClassification: resolved.timestampClassification,
    timestampConfidence: resolved.timestampConfidence,
    timestampOriginalRaw: resolved.timestampOriginalRaw,
    timestampOriginalTimezone: resolved.timestampOriginalTimezone,
    timestampEvidence: resolved.timestampEvidence,
    timestampStatusReason: resolved.timestampStatusReason,
    timestampCandidates: resolved.timestampCandidates,
  };
}

function buildSnapshot(rubric: RubricDefinition): RubricDefinition {
  return JSON.parse(JSON.stringify(rubric)) as RubricDefinition;
}

export async function processSubmissionWithOptionalCustomRubric(params: {
  actorUid: string;
  studentName: string;
  className: string;
  sourceDescription: string;
  mediaBuffer?: Buffer;
  mediaMimeType?: string;
  extractedText?: string;
  rubricId?: string;
  defaultFallbackGradeFn: () => Promise<Partial<SubmissionItem>>;
}): Promise<Partial<SubmissionItem>> {
  if (!params.rubricId) {
    return await params.defaultFallbackGradeFn();
  }

  const rawRubric = await loadRubricForGrading(params.actorUid, params.rubricId);
  const validatedRubric = validateRubricInput(rawRubric);
  const snapshot = buildSnapshot(validatedRubric);
  const gradedAt = formatNowWIB();

  const rubricResult = await gradeSubmissionWithCustomRubric({
    studentName: params.studentName,
    className: params.className,
    sourceDescription: params.sourceDescription,
    mediaBuffer: params.mediaBuffer,
    mediaMimeType: params.mediaMimeType,
    extractedText: params.extractedText,
    rubric: snapshot,
  });

  if (!rubricResult.isReadableWork) {
    return {
      actorUid: params.actorUid,
      aiStatus: 'unreadable',
      originalityScore: null,
      themeRelevanceScore: null,
      rawAiOriginalityScore: null,
      rawAiThemeRelevanceScore: null,
      aiFeedback: rubricResult.overallFeedback,
      verificationNote: rubricResult.unreadableReason || 'Karya tidak terbaca oleh AI.',
      rubricId: snapshot.rubricId,
      rubricVersion: snapshot.version,
      rubricSnapshot: snapshot,
      criterionScores: [],
      reasoning: rubricResult.overallFeedback,
      evidence: rubricResult.evidenceSummary,
      weightedTotal: 0,
      finalScore: null,
      gradedAt,
    };
  }

  return {
    actorUid: params.actorUid,
    aiStatus: 'graded',
    originalityScore: rubricResult.finalScore,
    themeRelevanceScore: rubricResult.finalScore,
    rawAiOriginalityScore: rubricResult.finalScore,
    rawAiThemeRelevanceScore: rubricResult.finalScore,
    eligibilityStatus: 'graded',
    aiFeedback: rubricResult.overallFeedback,
    rubricId: snapshot.rubricId,
    rubricVersion: snapshot.version,
    rubricSnapshot: snapshot,
    criterionScores: rubricResult.criterionScores,
    reasoning: rubricResult.overallFeedback,
    evidence: rubricResult.evidenceSummary,
    weightedTotal: rubricResult.weightedTotal,
    finalScore: rubricResult.finalScore,
    gradedAt,
  };
}

export async function processAssignmentsWithCustomRubric(params: {
  actorUid: string;
  rubricId: string;
  files: Array<{ originalname: string; buffer: Buffer; mimetype: string }>;
  rosters: ClassRoster[];
  templateMeta: TemplateSchema | null;
  existingAssessments?: Record<string, ClassAssessment>;
  isSupplemental?: boolean;
  targetClassName?: string;
  onProgress?: (info: BatchProgressInfo) => void;
}): Promise<{
  assessments: Record<string, ClassAssessment>;
  fileReports: UploadedFileReport[];
  unmatchedSubmissions: SubmissionItem[];
}> {
  // 1. Load & validate authoritative rubric strictly from verified actorUid workspace
  const rawRubric = await loadRubricForGrading(params.actorUid, params.rubricId);
  const validatedRubric = validateRubricInput(rawRubric);
  const rubricSnapshot = buildSnapshot(validatedRubric);

  params.onProgress?.({
    phase: 'parsing',
    done: 0,
    total: params.files.length,
    message: `Membuka ${params.files.length} dokumen tugas untuk penilaian rubrik '${rubricSnapshot.title}'...`,
  });

  const knownClasses = params.rosters.map((r) => r.className);
  const {
    units,
    pdfCandidates,
    docxSummaries,
    fileParseReports,
  } = await unpackAssignmentFiles(params.files, knownClasses, params.rosters, params.targetClassName);

  for (const cand of pdfCandidates) {
    const classFromName = extractClassFromText(cand.fileName, knownClasses);
    const baseName = cand.fileName.split('/').pop()?.replace(/\.[^.]+$/, '') ?? cand.fileName;
    const matched = matchStudentInRoster(
      baseName.replace(/[_-]+/g, ' '),
      params.rosters,
      classFromName
    );
    const nameDetails = extractAllTimestampDetailsFromText(cand.fileName);
    const candTimestamps: TimestampCandidate[] = nameDetails
      .filter((d) => Boolean(d.originalRaw))
      .map((d) => ({
        source: 'text_filename',
        classification: d.hasTime ? 'DECLARED_SUBMISSION_TIME' : 'UNKNOWN_OR_AMBIGUOUS_TIME',
        rawValue: d.originalRaw ?? '',
        normalizedWib: d.hasTime ? d.normalizedWib : null,
        timezone: d.originalTimezone,
        hasTime: d.hasTime,
      }));
    if (cand.zipMetaCandidate) {
      candTimestamps.push(cand.zipMetaCandidate);
    }
    const firstTimed = candTimestamps.find((c) => c.hasTime && c.normalizedWib);
    units.push({
      sourceFileName: cand.fileName,
      studentNameHint: matched?.studentName ?? baseName.replace(/[_-]+/g, ' '),
      classNameHint: matched?.className ?? classFromName ?? params.targetClassName ?? 'Kelas Umum',
      infographicIndexHint: inferInfographicNumber(cand.fileName),
      timestampWIB: firstTimed?.normalizedWib ?? null,
      timestampSource:
        nameDetails.length > 0 ? 'document_text' : cand.zipMetaCandidate ? 'file_metadata' : 'missing',
      timestampCandidates: candTimestamps,
      kind: 'buffer',
      buffer: cand.buffer,
      mimeType: cand.mimeType,
      contextText: `File PDF: ${cand.fileName}`,
    });
  }

  if (docxSummaries.length > 0 && params.rosters.length > 0) {
    const combinedRawText = docxSummaries.map((d) => d.rawText).join('\n\n');
    try {
      const resolved = await resolveAmbiguousDocxMappings(combinedRawText, units, params.rosters);
      for (const item of resolved) {
        const target = units[item.index];
        if (!target) continue;
        if (item.studentName) target.studentNameHint = item.studentName;
        if (item.className && (!params.targetClassName || target.classNameHint === 'Kelas Umum')) {
          target.classNameHint = item.className;
        }
        if (item.infographicIndex) target.infographicIndexHint = item.infographicIndex;
        if (item.timestampText && !target.timestampWIB) {
          const parsedDetail = parseTimestampDetailed(item.timestampText);
          if (parsedDetail.originalRaw) {
            target.timestampCandidates = [
              ...(target.timestampCandidates ?? []),
              {
                source: 'document_text (ekstraksi DOCX)',
                classification: parsedDetail.hasTime
                  ? 'DECLARED_SUBMISSION_TIME'
                  : 'UNKNOWN_OR_AMBIGUOUS_TIME',
                rawValue: parsedDetail.originalRaw,
                normalizedWib: parsedDetail.hasTime ? parsedDetail.normalizedWib : null,
                timezone: parsedDetail.originalTimezone,
                hasTime: parsedDetail.hasTime,
              },
            ];
            if (parsedDetail.hasTime && parsedDetail.normalizedWib) {
              target.timestampWIB = parsedDetail.normalizedWib;
              target.timestampSource = 'document_text';
            }
          }
        }
      }
    } catch {
      // Non-fatal
    }
  }

  const expandedUnits: Array<
    ExtractedAssignmentUnit & {
      preFetched?: Awaited<ReturnType<typeof fetchExternalLinkCached>>;
    }
  > = [];
  const linkCache = createLinkFetchCache();
  const urlUnitsTotal = units.filter((u) => u.kind === 'url' && u.url).length;
  let urlFetchedDone = 0;

  if (urlUnitsTotal > 0) {
    params.onProgress?.({
      phase: 'fetching',
      done: 0,
      total: urlUnitsTotal,
      message: `Membuka ${urlUnitsTotal} tautan Google Drive / Canva / PDF eksternal...`,
    });
  }

  await runWithConcurrency(units, 12, async (unit) => {
    if (unit.kind === 'url' && unit.url) {
      let fetched: Awaited<ReturnType<typeof fetchExternalLinkCached>>;
      try {
        fetched = await fetchExternalLinkCached(unit.url, linkCache);
      } catch (err) {
        fetched = {
          status: 'unverified',
          note: `Kendala jaringan saat membuka tautan: ${
            err instanceof Error ? err.message : 'Kesalahan jaringan'
          }`,
          contentType: 'url',
          finalUrl: unit.url,
        };
      }
      urlFetchedDone++;
      if (urlFetchedDone % 5 === 0 || urlFetchedDone === urlUnitsTotal) {
        params.onProgress?.({
          phase: 'fetching',
          done: urlFetchedDone,
          total: urlUnitsTotal,
          message: `Membuka tautan eksternal (${urlFetchedDone}/${urlUnitsTotal})...`,
        });
      }
      if (fetched.status === 'verified' && fetched.nestedFiles && fetched.nestedFiles.length > 0) {
        const parentCandidates = collectUnitCandidates(unit, fetched);
        for (const nf of fetched.nestedFiles) {
          const nfClass = extractClassFromText(nf.name, knownClasses) ?? unit.classNameHint;
          const nfInf = inferInfographicNumber(nf.name) ?? unit.infographicIndexHint;
          const nfMatch = matchStudentInRoster(
            nf.name.replace(/[_-]+/g, ' '),
            params.rosters,
            nfClass
          );
          const nfCandidates = [...parentCandidates];
          if (nf.date && nf.date.getFullYear() >= 2020) {
            const parsedNfDate = parseTimestampDetailed(nf.date);
            if (parsedNfDate.hasTime && parsedNfDate.normalizedWib) {
              nfCandidates.push({
                source: 'zip_entry_date',
                classification: 'DOCUMENT_MODIFIED_TIME',
                rawValue: parsedNfDate.originalRaw ?? nf.date.toISOString(),
                normalizedWib: parsedNfDate.normalizedWib,
                timezone: parsedNfDate.originalTimezone ?? 'UTC',
                hasTime: true,
              });
            }
          }
          expandedUnits.push({
            sourceFileName: `${unit.sourceFileName} → ${nf.name}`,
            studentNameHint: nfMatch?.studentName ?? unit.studentNameHint,
            classNameHint: nfMatch?.className ?? nfClass,
            infographicIndexHint: nfInf,
            timestampWIB: unit.timestampWIB,
            timestampSource: unit.timestampSource,
            timestampCandidates: nfCandidates,
            kind: 'buffer',
            buffer: nf.buffer,
            mimeType: nf.mimeType,
            contextText: `${unit.contextText} | ZIP entry: ${nf.name}`,
          });
        }
        return;
      }
      expandedUnits.push({ ...unit, preFetched: fetched });
    } else {
      expandedUnits.push(unit);
    }
  });

  const studentsByCanonicalUrl = new Map<string, Set<string>>();
  for (const unit of expandedUnits) {
    if (unit.kind === 'url' && unit.url) {
      const key = getCanonicalLinkKey(unit.url);
      const rosterMatch = matchStudentInRoster(
        unit.studentNameHint,
        params.rosters,
        unit.classNameHint
      );
      const stName = (rosterMatch?.studentName ?? unit.studentNameHint).trim().toLowerCase();
      if (!stName) continue;
      const set = studentsByCanonicalUrl.get(key) ?? new Set<string>();
      set.add(stName);
      studentsByCanonicalUrl.set(key, set);
    }
  }

  if (params.existingAssessments) {
    for (const cAss of Object.values(params.existingAssessments)) {
      for (const st of cAss.students) {
        const stLower = st.name.trim().toLowerCase();
        for (const sub of st.submissions) {
          if (sub.sourceUrl) {
            const key = getCanonicalLinkKey(sub.sourceUrl);
            const set = studentsByCanonicalUrl.get(key) ?? new Set<string>();
            set.add(stLower);
            studentsByCanonicalUrl.set(key, set);
          }
        }
      }
    }
  }

  const totalToGrade = expandedUnits.length;
  let gradedDone = 0;
  params.onProgress?.({
    phase: 'grading',
    done: 0,
    total: totalToGrade,
    message: `Menilai ${totalToGrade} karya dengan rubrik '${rubricSnapshot.title}'...`,
  });

  const gradedItems: SubmissionItem[] = await runWithConcurrency(
    expandedUnits,
    8,
    async (unit): Promise<SubmissionItem> => {
      let progressReported = false;
      const reportProgress = () => {
        if (progressReported) return;
        progressReported = true;
        gradedDone++;
        if (gradedDone % 4 === 0 || gradedDone === totalToGrade) {
          params.onProgress?.({
            phase: 'grading',
            done: gradedDone,
            total: totalToGrade,
            message: `Menilai karya rubrik kustom (${gradedDone}/${totalToGrade})...`,
          });
        }
      };

      let rosterMatch: { className: string; studentName: string } | null = null;
      let resolvedClass = unit.classNameHint || params.targetClassName || 'Kelas Umum';
      const infIndex: 1 | 2 | 3 = unit.infographicIndexHint ?? 1;
      const subId = crypto.randomUUID();
      const gradedAt = formatNowWIB();

      const baseRubricMeta = {
        submissionId: subId,
        actorUid: params.actorUid,
        rubricId: rubricSnapshot.rubricId,
        rubricVersion: rubricSnapshot.version,
        rubricSnapshot: buildSnapshot(rubricSnapshot),
        gradedAt,
      };

      try {
        const effectiveClassHint =
          params.targetClassName && unit.classNameHint === 'Kelas Umum'
            ? params.targetClassName
            : unit.classNameHint;

        rosterMatch = matchStudentInRoster(
          unit.studentNameHint,
          params.rosters,
          effectiveClassHint
        );

        resolvedClass = rosterMatch?.className ?? effectiveClassHint ?? 'Kelas Umum';
        if (params.targetClassName && !rosterMatch) {
          resolvedClass = params.targetClassName;
        }

        const studentDisplay = rosterMatch?.studentName ?? unit.studentNameHint;

        if (unit.kind === 'no_link') {
          reportProgress();
          const resolvedTs = resolveSubmissionTimestampEvidence(collectUnitCandidates(unit));
          const reason = 'Tidak ada link pengumpulan pada dokumen tugas.';
          return {
            id: subId,
            ...baseRubricMeta,
            sourceFileName: unit.sourceFileName,
            studentNameRaw: unit.studentNameHint,
            matchedStudentName: rosterMatch?.studentName ?? null,
            className: resolvedClass,
            infographicIndex: infIndex,
            ...timestampFieldsFromResolved(resolvedTs),
            contentType: 'no_link',
            accessibilityStatus: 'broken',
            accessStatus: 'no_link',
            accessibilityNote: reason,
            originalityScore: 0,
            themeRelevanceScore: 0,
            weightedTotal: 0,
            finalScore: 0,
            criterionScores: [],
            reasoning: reason,
            evidence: reason,
            eligibilityStatus: 'zero_no_link_or_timestamp',
            zeroReason: reason,
            deadlineNote: reason,
            aiFeedback: reason,
          };
        }

        if (unit.kind === 'url' && unit.url) {
          const canonicalKey = getCanonicalLinkKey(unit.url);
          const dupStudents = studentsByCanonicalUrl.get(canonicalKey);
          const studentKey = studentDisplay.trim().toLowerCase();
          const isDuplicate = Boolean(dupStudents && dupStudents.size > 1);
          const otherStudents = dupStudents
            ? Array.from(dupStudents).filter((s) => s !== studentKey)
            : [];

          const fetched = unit.preFetched ?? (await fetchExternalLinkCached(unit.url, linkCache));
          const resolvedTs = resolveSubmissionTimestampEvidence(
            collectUnitCandidates(unit, fetched)
          );

          if (isDuplicate) {
            reportProgress();
            const dupMsg = `Link duplikat dengan siswa lain${
              otherStudents.length > 0 ? ` (${otherStudents.slice(0, 3).join(', ')})` : ''
            }`;
            return {
              id: subId,
              ...baseRubricMeta,
              sourceFileName: unit.sourceFileName,
              studentNameRaw: unit.studentNameHint,
              matchedStudentName: rosterMatch?.studentName ?? null,
              className: resolvedClass,
              infographicIndex: infIndex,
              ...timestampFieldsFromResolved(resolvedTs),
              contentType: fetched.contentType,
              sourceUrl: unit.url,
              cleanCanonicalUrl: canonicalKey,
              gdriveFileId: fetched.gdriveFileId,
              isDuplicateLink: true,
              duplicateWithStudent: otherStudents.slice(0, 3).join(', '),
              accessibilityStatus: fetched.status,
              accessStatus: fetched.accessStatus,
              accessibilityNote: dupMsg,
              originalityScore: 0,
              themeRelevanceScore: 0,
              weightedTotal: 0,
              finalScore: 0,
              criterionScores: [],
              reasoning: dupMsg,
              evidence: dupMsg,
              eligibilityStatus: 'zero_no_link_or_timestamp',
              zeroReason: dupMsg,
              deadlineNote: dupMsg,
              aiFeedback: dupMsg,
            };
          }

          if (fetched.status === 'unverified') {
            reportProgress();
            return {
              id: subId,
              ...baseRubricMeta,
              sourceFileName: unit.sourceFileName,
              studentNameRaw: unit.studentNameHint,
              matchedStudentName: rosterMatch?.studentName ?? null,
              className: resolvedClass,
              infographicIndex: infIndex,
              ...timestampFieldsFromResolved(resolvedTs),
              contentType: fetched.contentType,
              sourceUrl: unit.url,
              cleanCanonicalUrl: canonicalKey,
              gdriveFileId: fetched.gdriveFileId,
              accessibilityStatus: 'unverified',
              accessibilityNote: fetched.note,
              aiStatus: 'api_error',
              originalityScore: null,
              themeRelevanceScore: null,
              rawAiOriginalityScore: null,
              rawAiThemeRelevanceScore: null,
              weightedTotal: 0,
              finalScore: null,
              criterionScores: [],
              reasoning: fetched.note,
              evidence: fetched.note,
              eligibilityStatus: 'empty_not_verified',
              verificationNote: fetched.note,
              deadlineNote: 'Perlu pemeriksaan: terjadi kendala jaringan/server saat membuka tautan.',
              aiFeedback: fetched.note,
            };
          }

          if (fetched.status !== 'verified') {
            reportProgress();
            return {
              id: subId,
              ...baseRubricMeta,
              sourceFileName: unit.sourceFileName,
              studentNameRaw: unit.studentNameHint,
              matchedStudentName: rosterMatch?.studentName ?? null,
              className: resolvedClass,
              infographicIndex: infIndex,
              ...timestampFieldsFromResolved(resolvedTs),
              contentType: fetched.contentType,
              sourceUrl: unit.url,
              cleanCanonicalUrl: canonicalKey,
              gdriveFileId: fetched.gdriveFileId,
              accessibilityStatus: fetched.status,
              accessStatus: fetched.accessStatus,
              accessibilityNote: fetched.note,
              originalityScore: 0,
              themeRelevanceScore: 0,
              weightedTotal: 0,
              finalScore: 0,
              criterionScores: [],
              reasoning: fetched.note,
              evidence: fetched.note,
              eligibilityStatus: 'zero_no_link_or_timestamp',
              zeroReason: fetched.note,
              deadlineNote: fetched.note,
              aiFeedback: fetched.note,
            };
          }

          const tsMs = resolvedTs.submissionTimestampWIB
            ? new Date(resolvedTs.submissionTimestampWIB).getTime()
            : NaN;
          if (
            resolvedTs.timestampClassification === 'VERIFIED_SUBMISSION_TIME' &&
            Number.isFinite(tsMs) &&
            tsMs > INF23_DEADLINE_MS
          ) {
            reportProgress();
            const lateReason = `Terlambat: dikumpulkan ${formatTimestampWIB(
              resolvedTs.submissionTimestampWIB
            )}, melewati batas akhir 30 Nov 2026 23.00 WIB.`;
            return {
              id: subId,
              ...baseRubricMeta,
              sourceFileName: unit.sourceFileName,
              studentNameRaw: unit.studentNameHint,
              matchedStudentName: rosterMatch?.studentName ?? null,
              className: resolvedClass,
              infographicIndex: infIndex,
              ...timestampFieldsFromResolved(resolvedTs),
              contentType: fetched.contentType,
              sourceUrl: unit.url,
              cleanCanonicalUrl: canonicalKey,
              gdriveFileId: fetched.gdriveFileId,
              accessibilityStatus: 'verified',
              accessStatus: 'verified',
              accessibilityNote: fetched.note,
              originalityScore: 0,
              themeRelevanceScore: 0,
              weightedTotal: 0,
              finalScore: 0,
              criterionScores: [],
              reasoning: lateReason,
              evidence: resolvedTs.timestampEvidence,
              eligibilityStatus: 'zero_deadline_late',
              zeroReason: lateReason,
              deadlineNote: `${lateReason} [Bukti waktu: ${resolvedTs.timestampEvidence}]`,
              aiFeedback: lateReason,
            };
          }

          let extraUrlText = fetched.extractedText ?? '';
          const mediaBuf = fetched.buffer ?? fetched.previewImageBuffer;
          const mediaMime = fetched.mimeType ?? fetched.previewImageMimeType;
          let urlContextError: string | null = null;

          if (!mediaBuf && fetched.needsUrlContextFallback) {
            try {
              const ctxSummary = await inspectUrlWithUrlContext(unit.url);
              if (ctxSummary) {
                extraUrlText = `${extraUrlText}\n\nRingkasan URL Context:\n${ctxSummary}`.trim();
              } else {
                urlContextError =
                  'Respons URL Context dari AI kosong sehingga isi tautan tidak dapat diverifikasi.';
              }
            } catch (err) {
              urlContextError =
                err instanceof Error
                  ? `Gagal memeriksa isi tautan via AI URL Context: ${err.message}`
                  : 'Gagal memeriksa isi tautan via AI URL Context.';
            }
          }

          if (!mediaBuf && extraUrlText.trim().length < 80 && urlContextError) {
            reportProgress();
            return {
              id: subId,
              ...baseRubricMeta,
              sourceFileName: unit.sourceFileName,
              studentNameRaw: unit.studentNameHint,
              matchedStudentName: rosterMatch?.studentName ?? null,
              className: resolvedClass,
              infographicIndex: infIndex,
              ...timestampFieldsFromResolved(resolvedTs),
              contentType: fetched.contentType,
              sourceUrl: unit.url,
              cleanCanonicalUrl: canonicalKey,
              gdriveFileId: fetched.gdriveFileId,
              accessibilityStatus: 'unverified',
              accessStatus: fetched.accessStatus,
              accessibilityNote: urlContextError,
              aiStatus: 'api_error',
              originalityScore: null,
              themeRelevanceScore: null,
              rawAiOriginalityScore: null,
              rawAiThemeRelevanceScore: null,
              weightedTotal: 0,
              finalScore: null,
              criterionScores: [],
              reasoning: urlContextError,
              evidence: urlContextError,
              eligibilityStatus: 'empty_not_verified',
              verificationNote: urlContextError,
              deadlineNote: 'Perlu pemeriksaan: gagal memeriksa isi tautan melalui API AI.',
              aiFeedback: urlContextError,
            };
          }

          let rubricRes;
          try {
            rubricRes = await gradeSubmissionWithCustomRubric({
              studentName: studentDisplay,
              className: resolvedClass,
              sourceDescription: `Tautan eksternal (${unit.url}) dari file ${unit.sourceFileName}`,
              mediaBuffer: mediaBuf,
              mediaMimeType: mediaMime,
              extractedText: extraUrlText,
              rubric: rubricSnapshot,
            });
          } catch (err: any) {
            if (err instanceof AllKeysExhaustedError) throw err;
            reportProgress();
            const errNote = `Gagal menilai tautan dengan rubrik kustom: ${err?.message || 'Error AI'}`;
            return {
              id: subId,
              ...baseRubricMeta,
              sourceFileName: unit.sourceFileName,
              studentNameRaw: unit.studentNameHint,
              matchedStudentName: rosterMatch?.studentName ?? null,
              className: resolvedClass,
              infographicIndex: infIndex,
              ...timestampFieldsFromResolved(resolvedTs),
              contentType: fetched.contentType,
              sourceUrl: unit.url,
              cleanCanonicalUrl: canonicalKey,
              gdriveFileId: fetched.gdriveFileId,
              accessibilityStatus: 'unverified',
              accessStatus: fetched.accessStatus,
              accessibilityNote: errNote,
              aiStatus: 'api_error',
              originalityScore: null,
              themeRelevanceScore: null,
              rawAiOriginalityScore: null,
              rawAiThemeRelevanceScore: null,
              weightedTotal: 0,
              finalScore: null,
              criterionScores: [],
              reasoning: errNote,
              evidence: errNote,
              eligibilityStatus: 'empty_not_verified',
              verificationNote: errNote,
              deadlineNote: 'Perlu pemeriksaan: kegagalan teknis API AI.',
              aiFeedback: errNote,
            };
          }

          reportProgress();

          if (!rubricRes.isReadableWork) {
            const note =
              rubricRes.unreadableReason ||
              rubricRes.overallFeedback ||
              'Karya pada tautan tidak terbaca atau kosong.';
            return {
              id: subId,
              ...baseRubricMeta,
              sourceFileName: unit.sourceFileName,
              studentNameRaw: unit.studentNameHint,
              matchedStudentName: rosterMatch?.studentName ?? null,
              className: resolvedClass,
              infographicIndex: infIndex,
              ...timestampFieldsFromResolved(resolvedTs),
              contentType: fetched.contentType,
              sourceUrl: unit.url,
              cleanCanonicalUrl: canonicalKey,
              gdriveFileId: fetched.gdriveFileId,
              accessibilityStatus: 'unverified',
              accessStatus: 'broken_empty',
              accessibilityNote: note,
              aiStatus: 'unreadable',
              originalityScore: null,
              themeRelevanceScore: null,
              rawAiOriginalityScore: null,
              rawAiThemeRelevanceScore: null,
              weightedTotal: 0,
              finalScore: null,
              criterionScores: [],
              reasoning: rubricRes.overallFeedback || note,
              evidence: rubricRes.evidenceSummary || note,
              eligibilityStatus: 'empty_not_verified',
              verificationNote: note,
              deadlineNote: 'Perlu pemeriksaan: karya pada tautan tidak terbaca.',
              aiFeedback: rubricRes.overallFeedback || note,
            };
          }

          return {
            id: subId,
            ...baseRubricMeta,
            sourceFileName: unit.sourceFileName,
            studentNameRaw: unit.studentNameHint,
            matchedStudentName: rosterMatch?.studentName ?? null,
            className: resolvedClass,
            infographicIndex: infIndex,
            ...timestampFieldsFromResolved(resolvedTs),
            contentType: fetched.contentType,
            workType: 'infographic',
            sourceUrl: unit.url,
            cleanCanonicalUrl: canonicalKey,
            gdriveFileId: fetched.gdriveFileId,
            accessibilityStatus: 'verified',
            accessStatus: 'verified',
            accessibilityNote: fetched.note,
            aiStatus: 'graded',
            originalityScore: rubricRes.finalScore,
            themeRelevanceScore: rubricRes.finalScore,
            rawAiOriginalityScore: rubricRes.finalScore,
            rawAiThemeRelevanceScore: rubricRes.finalScore,
            weightedTotal: rubricRes.weightedTotal,
            finalScore: rubricRes.finalScore,
            criterionScores: rubricRes.criterionScores,
            reasoning: rubricRes.overallFeedback,
            evidence: rubricRes.evidenceSummary,
            eligibilityStatus: 'graded',
            deadlineNote: 'Karya valid dan dinilai menggunakan rubrik kustom.',
            aiFeedback: rubricRes.overallFeedback,
            observedVisualElements: rubricRes.evidenceSummary,
            visualPreviewDataUrl: mediaBuf && mediaMime ? toDataUrl(mediaBuf, mediaMime) : undefined,
          };
        }

        // Direct file buffer (image JPG/PNG/WEBP / pdf / docx_embedded)
        const bufContentType: SubmissionItem['contentType'] =
          unit.mimeType === 'application/pdf'
            ? 'pdf'
            : isDocxEmbeddedSource(unit.sourceFileName)
            ? 'docx_embedded'
            : 'image';

        const resolvedTs = resolveSubmissionTimestampEvidence(collectUnitCandidates(unit));
        const bufTsMs = resolvedTs.submissionTimestampWIB
          ? new Date(resolvedTs.submissionTimestampWIB).getTime()
          : NaN;
        if (
          resolvedTs.timestampClassification === 'VERIFIED_SUBMISSION_TIME' &&
          Number.isFinite(bufTsMs) &&
          bufTsMs > INF23_DEADLINE_MS
        ) {
          reportProgress();
          const lateReason = `Terlambat: dikumpulkan ${formatTimestampWIB(
            resolvedTs.submissionTimestampWIB
          )}, melewati batas akhir 30 Nov 2026 23.00 WIB.`;
          return {
            id: subId,
            ...baseRubricMeta,
            sourceFileName: unit.sourceFileName,
            studentNameRaw: unit.studentNameHint,
            matchedStudentName: rosterMatch?.studentName ?? null,
            className: resolvedClass,
            infographicIndex: infIndex,
            ...timestampFieldsFromResolved(resolvedTs),
            contentType: bufContentType,
            accessibilityStatus: 'verified',
            accessStatus: 'verified',
            accessibilityNote: 'File terbaca; melewati batas waktu 30 November 2026 23.00 WIB.',
            originalityScore: 0,
            themeRelevanceScore: 0,
            weightedTotal: 0,
            finalScore: 0,
            criterionScores: [],
            reasoning: lateReason,
            evidence: resolvedTs.timestampEvidence,
            eligibilityStatus: 'zero_deadline_late',
            zeroReason: lateReason,
            deadlineNote: `${lateReason} [Bukti waktu: ${resolvedTs.timestampEvidence}]`,
            aiFeedback: lateReason,
          };
        }

        let rubricRes;
        try {
          rubricRes = await gradeSubmissionWithCustomRubric({
            studentName: studentDisplay,
            className: resolvedClass,
            sourceDescription: `Lampiran langsung (${unit.sourceFileName})`,
            mediaBuffer: unit.buffer,
            mediaMimeType: unit.mimeType,
            extractedText: unit.contextText,
            rubric: rubricSnapshot,
          });
        } catch (err: any) {
          if (err instanceof AllKeysExhaustedError) throw err;
          reportProgress();
          const errNote = `Gagal menilai lampiran dengan rubrik kustom: ${err?.message || 'Error AI'}`;
          return {
            id: subId,
            ...baseRubricMeta,
            sourceFileName: unit.sourceFileName,
            studentNameRaw: unit.studentNameHint,
            matchedStudentName: rosterMatch?.studentName ?? null,
            className: resolvedClass,
            infographicIndex: infIndex,
            ...timestampFieldsFromResolved(resolvedTs),
            contentType: bufContentType,
            accessibilityStatus: 'unverified',
            accessStatus: 'verified',
            accessibilityNote: errNote,
            aiStatus: 'api_error',
            originalityScore: null,
            themeRelevanceScore: null,
            rawAiOriginalityScore: null,
            rawAiThemeRelevanceScore: null,
            weightedTotal: 0,
            finalScore: null,
            criterionScores: [],
            reasoning: errNote,
            evidence: errNote,
            eligibilityStatus: 'empty_not_verified',
            verificationNote: errNote,
            deadlineNote: 'Perlu pemeriksaan: kegagalan teknis API AI.',
            aiFeedback: errNote,
          };
        }

        reportProgress();

        if (!rubricRes.isReadableWork) {
          const note =
            rubricRes.unreadableReason ||
            rubricRes.overallFeedback ||
            'Karya tidak terbaca atau kosong.';
          return {
            id: subId,
            ...baseRubricMeta,
            sourceFileName: unit.sourceFileName,
            studentNameRaw: unit.studentNameHint,
            matchedStudentName: rosterMatch?.studentName ?? null,
            className: resolvedClass,
            infographicIndex: infIndex,
            ...timestampFieldsFromResolved(resolvedTs),
            contentType: bufContentType,
            workType: unit.mimeType === 'application/pdf' ? 'document' : 'infographic',
            accessibilityStatus: 'unverified',
            accessStatus: 'broken_empty',
            accessibilityNote: note,
            aiStatus: 'unreadable',
            originalityScore: null,
            themeRelevanceScore: null,
            rawAiOriginalityScore: null,
            rawAiThemeRelevanceScore: null,
            weightedTotal: 0,
            finalScore: null,
            criterionScores: [],
            reasoning: rubricRes.overallFeedback || note,
            evidence: rubricRes.evidenceSummary || note,
            eligibilityStatus: 'empty_not_verified',
            verificationNote: note,
            deadlineNote: 'Perlu pemeriksaan: karya tidak terbaca.',
            aiFeedback: rubricRes.overallFeedback || note,
          };
        }

        return {
          id: subId,
          ...baseRubricMeta,
          sourceFileName: unit.sourceFileName,
          studentNameRaw: unit.studentNameHint,
          matchedStudentName: rosterMatch?.studentName ?? null,
          className: resolvedClass,
          infographicIndex: infIndex,
          ...timestampFieldsFromResolved(resolvedTs),
          contentType: bufContentType,
          workType: unit.mimeType === 'application/pdf' ? 'document' : 'infographic',
          accessibilityStatus: 'verified',
          accessStatus: 'verified',
          accessibilityNote: 'File karya berhasil diperiksa dengan rubrik kustom.',
          aiStatus: 'graded',
          originalityScore: rubricRes.finalScore,
          themeRelevanceScore: rubricRes.finalScore,
          rawAiOriginalityScore: rubricRes.finalScore,
          rawAiThemeRelevanceScore: rubricRes.finalScore,
          weightedTotal: rubricRes.weightedTotal,
          finalScore: rubricRes.finalScore,
          criterionScores: rubricRes.criterionScores,
          reasoning: rubricRes.overallFeedback,
          evidence: rubricRes.evidenceSummary,
          eligibilityStatus: 'graded',
          deadlineNote: 'Karya valid dan telah dinilai menggunakan rubrik kustom.',
          aiFeedback: rubricRes.overallFeedback,
          observedVisualElements: rubricRes.evidenceSummary,
          visualPreviewDataUrl:
            unit.buffer && unit.mimeType ? toDataUrl(unit.buffer, unit.mimeType) : undefined,
        };
      } catch (err) {
        if (err instanceof AllKeysExhaustedError) throw err;
        reportProgress();
        const errMsg =
          err instanceof Error
            ? `Kegagalan pemrosesan item siswa: ${err.message}`
            : 'Kegagalan teknis pemrosesan item siswa.';
        const resolvedTs = resolveSubmissionTimestampEvidence(collectUnitCandidates(unit));
        return {
          id: subId,
          ...baseRubricMeta,
          sourceFileName: unit.sourceFileName,
          studentNameRaw: unit.studentNameHint,
          matchedStudentName: rosterMatch?.studentName ?? null,
          className: resolvedClass,
          infographicIndex: infIndex,
          ...timestampFieldsFromResolved(resolvedTs),
          contentType:
            unit.kind === 'url'
              ? 'url'
              : unit.mimeType === 'application/pdf'
              ? 'pdf'
              : isDocxEmbeddedSource(unit.sourceFileName)
              ? 'docx_embedded'
              : 'image',
          sourceUrl: unit.url,
          accessibilityStatus: 'unverified',
          accessibilityNote: errMsg,
          aiStatus: 'api_error',
          originalityScore: null,
          themeRelevanceScore: null,
          rawAiOriginalityScore: null,
          rawAiThemeRelevanceScore: null,
          weightedTotal: 0,
          finalScore: null,
          criterionScores: [],
          reasoning: errMsg,
          evidence: errMsg,
          eligibilityStatus: 'empty_not_verified',
          verificationNote: errMsg,
          deadlineNote: 'Perlu pemeriksaan: terjadi error teknis pada item siswa ini.',
          aiFeedback: errMsg,
        };
      }
    }
  );

  // Merge gradedItems into ClassAssessments cleanly preserving all existing data
  const assessments: Record<string, ClassAssessment> = {};
  if (params.existingAssessments) {
    for (const [k, v] of Object.entries(params.existingAssessments)) {
      assessments[k] = {
        ...v,
        students: v.students.map((s) => ({
          ...s,
          submissions: [...s.submissions],
          isSupplementalUpdated: false,
        })),
        sourceDocs: [...v.sourceDocs],
      };
    }
  }

  for (const roster of params.rosters) {
    if (!assessments[roster.className]) {
      assessments[roster.className] = {
        className: roster.className,
        homeroomTeacher: roster.homeroomTeacher ?? params.templateMeta?.homeroomTeacher,
        students: roster.students.map((st) => ({
          no: st.no,
          name: st.name,
          nis: st.nis,
          inf1Orig: null,
          inf1Theme: null,
          inf2Orig: null,
          inf2Theme: null,
          inf3Orig: null,
          inf3Theme: null,
          inf1Score: null,
          inf2Score: null,
          inf3Score: null,
          atsScore: null,
          asasScore: st.initialAsasScore ?? null,
          raportAverage: st.initialAsasScore ?? null,
          submissions: [],
          deadlineSummary: 'Belum ada pengumpulan.',
        })),
        templateMeta: params.templateMeta ?? roster.templateMeta,
        updatedAtWIB: formatNowWIB(),
        sourceDocs: [],
      };
    }
  }

  const findAssessmentKey = (clsName: string): string | undefined => {
    if (assessments[clsName]) return clsName;
    const targetKey = canonicalClassKey(clsName);
    return Object.keys(assessments).find((k) => canonicalClassKey(k) === targetKey);
  };

  const unmatchedSubmissions: SubmissionItem[] = [];
  const updatedStudentKeys = new Set<string>();

  for (const item of gradedItems) {
    let targetClass = item.className || 'Kelas Umum';
    if (params.targetClassName && findAssessmentKey(params.targetClassName)) {
      targetClass = findAssessmentKey(params.targetClassName)!;
    }

    let studentTargetName = item.matchedStudentName;
    if (!studentTargetName || studentTargetName === 'Siswa Tanpa Nama') {
      const reMatch = matchStudentInRoster(
        item.studentNameRaw || item.sourceFileName,
        params.rosters,
        targetClass
      );
      if (reMatch) {
        studentTargetName = reMatch.studentName;
        item.matchedStudentName = reMatch.studentName;
        if (!targetClass || targetClass === 'Kelas Umum') {
          targetClass = reMatch.className;
          item.className = reMatch.className;
        }
      } else {
        studentTargetName = item.studentNameRaw?.trim() || 'Siswa';
      }
    }

    let resolvedAssessmentKey = findAssessmentKey(targetClass);
    if (!resolvedAssessmentKey || targetClass === 'Kelas Umum') {
      for (const [k, cAss] of Object.entries(assessments)) {
        if (cAss.students.some((s) => isStudentNameMatch(s.name, studentTargetName))) {
          resolvedAssessmentKey = k;
          break;
        }
      }
    }

    if (!resolvedAssessmentKey && Object.keys(assessments).length === 1) {
      resolvedAssessmentKey = Object.keys(assessments)[0];
    }

    if (!resolvedAssessmentKey && params.targetClassName && findAssessmentKey(params.targetClassName)) {
      resolvedAssessmentKey = findAssessmentKey(params.targetClassName);
    }

    if (!resolvedAssessmentKey) {
      const newClsName = targetClass && targetClass !== 'Kelas Umum' ? targetClass : 'Kelas Umum';
      assessments[newClsName] = {
        className: newClsName,
        students: [],
        templateMeta: params.templateMeta ?? undefined,
        updatedAtWIB: formatNowWIB(),
        sourceDocs: [],
      };
      resolvedAssessmentKey = newClsName;
    }

    const clsAssessment = assessments[resolvedAssessmentKey];
    item.className = clsAssessment.className;

    let row = clsAssessment.students.find((s) => isStudentNameMatch(s.name, studentTargetName));
    if (!row) {
      row = {
        no: clsAssessment.students.length + 1,
        name: studentTargetName,
        nis: undefined,
        inf1Orig: null,
        inf1Theme: null,
        inf2Orig: null,
        inf2Theme: null,
        inf3Orig: null,
        inf3Theme: null,
        inf1Score: null,
        inf2Score: null,
        inf3Score: null,
        atsScore: null,
        asasScore: null,
        raportAverage: null,
        infographicDescription: '',
        submissions: [],
        deadlineSummary: '',
      };
      clsAssessment.students.push(row);
    }

    row.submissions.push(item);
    updatedStudentKeys.add(`${clsAssessment.className}::${row.name}`);
  }

  const nowWib = formatNowWIB();
  params.onProgress?.({
    phase: 'finalizing',
    done: totalToGrade,
    total: totalToGrade,
    message: `Menghitung batas waktu WIB & rata-rata ${Object.keys(assessments).length} kelas...`,
  });

  const evaluatedSubmissionsById = new Map<string, SubmissionItem>();
  for (const [clsName, clsAssessment] of Object.entries(assessments)) {
    clsAssessment.updatedAtWIB = nowWib;
    clsAssessment.templateMeta = params.templateMeta ?? clsAssessment.templateMeta;
    clsAssessment.homeroomTeacher =
      clsAssessment.homeroomTeacher ?? params.templateMeta?.homeroomTeacher;

    clsAssessment.students = clsAssessment.students.map((st): StudentGradeRow => {
      const evalResult = evaluateStudentDeadlineRules(st.submissions, st.asasScore);
      const syncedSubs = evalResult.updatedSubmissions.map((s) => {
        if (!s.rubricId) return s;
        if (
          s.eligibilityStatus === 'zero_deadline_late' ||
          s.eligibilityStatus === 'zero_no_link_or_timestamp'
        ) {
          return { ...s, finalScore: 0, weightedTotal: 0 };
        }
        if (s.eligibilityStatus === 'empty_not_verified') {
          return { ...s, finalScore: null };
        }
        if (s.eligibilityStatus === 'graded' && typeof s.weightedTotal === 'number') {
          return { ...s, finalScore: s.weightedTotal };
        }
        return s;
      });

      for (const s of syncedSubs) {
        evaluatedSubmissionsById.set(s.id, s);
      }

      const isUpdated = Boolean(
        params.isSupplemental && updatedStudentKeys.has(`${clsName}::${st.name}`)
      );

      return {
        ...st,
        inf1Orig: evalResult.inf1Orig,
        inf1Theme: evalResult.inf1Theme,
        inf2Orig: evalResult.inf2Orig,
        inf2Theme: evalResult.inf2Theme,
        inf3Orig: evalResult.inf3Orig,
        inf3Theme: evalResult.inf3Theme,
        inf1Score: evalResult.inf1Score,
        inf2Score: evalResult.inf2Score,
        inf3Score: evalResult.inf3Score,
        atsScore: evalResult.atsScore,
        raportAverage: evalResult.raportAverage,
        infographicDescription: evalResult.infographicDescription,
        submissions: syncedSubs,
        deadlineSummary: evalResult.deadlineSummary,
        primaryLink: evalResult.primaryLink,
        workTypeSummary: evalResult.workTypeSummary,
        latestUploadDateWIB: evalResult.latestUploadDateWIB,
        zeroReasonSummary: evalResult.zeroReasonSummary,
        verificationNoteSummary: evalResult.verificationNoteSummary,
        isSupplementalUpdated: isUpdated,
      };
    });
  }

  const fileReports: UploadedFileReport[] = params.files.map((f, idx) => {
    const parseInfo = fileParseReports[idx];
    const matchingGraded = gradedItems
      .filter((g) => g.sourceFileName.startsWith(f.originalname))
      .map((g) => evaluatedSubmissionsById.get(g.id) ?? g);
    const verifiedCount = matchingGraded.filter((g) => g.eligibilityStatus === 'graded').length;
    const needReviewCount = matchingGraded.filter(
      (g) => g.eligibilityStatus === 'empty_not_verified'
    ).length;
    const zeroMissingCount = matchingGraded.filter(
      (g) =>
        g.eligibilityStatus === 'zero_no_link_or_timestamp' ||
        g.eligibilityStatus === 'zero_deadline_late'
    ).length;

    const summaryParts = [
      parseInfo
        ? `${parseInfo.summary} · ${verifiedCount} dinilai (Rubrik: ${rubricSnapshot.title})`
        : `Dokumen tugas diproses (Rubrik: ${rubricSnapshot.title})`,
    ];
    if (needReviewCount > 0) summaryParts.push(`${needReviewCount} perlu pemeriksaan`);
    if (zeroMissingCount > 0) summaryParts.push(`${zeroMissingCount} nilai 0`);

    return {
      id: crypto.randomUUID(),
      fileName: f.originalname,
      fileSize: f.buffer.length,
      fileType: f.originalname.includes('.')
        ? f.originalname.split('.').pop()?.toUpperCase() || 'FILE'
        : 'FILE',
      role: params.isSupplemental ? 'supplemental' : 'assignment',
      status: parseInfo?.ok
        ? verifiedCount === matchingGraded.length && matchingGraded.length > 0
          ? 'success'
          : 'partial'
        : 'error',
      summary: summaryParts.join(', '),
      details: parseInfo?.details ?? [],
      submissionsDetected: matchingGraded.length,
      uploadedAtWIB: nowWib,
    };
  });

  for (const clsAssessment of Object.values(assessments)) {
    clsAssessment.sourceDocs.push(...fileReports);
  }

  return {
    assessments,
    fileReports,
    unmatchedSubmissions,
  };
}
