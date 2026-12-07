import crypto from 'node:crypto';
import {
  ClassAssessment,
  ClassRoster,
  StudentGradeRow,
  SubmissionItem,
  TemplateSchema,
  UploadedFileReport,
} from '../shared/types.ts';
import {
  computeAtsFromInfographics,
  computeMainRaportAverage,
  evaluateStudentDeadlineRules,
  extractTimestampFromText,
  formatNowWIB,
  formatTimestampWIB,
  INF23_DEADLINE_MS,
  parseWibTimestamp,
} from './deadlineEngine.ts';
import {
  gradeInfographicSubmission,
  inspectPdfOrAsasDocument,
  inspectUrlWithUrlContext,
  resolveAmbiguousDocxMappings,
  runWithConcurrency,
} from './geminiGrader.ts';
import { createLinkFetchCache, fetchExternalLinkCached, getCanonicalLinkKey } from './linkFetcher.ts';
import {
  canonicalClassKey,
  ExtractedAsasScoreEntry,
  ExtractedAssignmentUnit,
  extractClassFromText,
  inferInfographicNumber,
  isStudentNameMatch,
  matchStudentInRoster,
  unpackAsasFiles,
  unpackAssignmentFiles,
} from './parsers.ts';

function toDataUrl(buf: Buffer, mime: string): string | undefined {
  if (!mime.startsWith('image/')) return undefined;
  if (buf.length > 200 * 1024) return undefined;
  return `data:${mime};base64,${buf.toString('base64')}`;
}

export interface BatchProgressInfo {
  phase: 'parsing' | 'fetching' | 'grading' | 'extracting' | 'finalizing';
  done: number;
  total: number;
  message: string;
}

export async function processAndGradeAssignments(params: {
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
  params.onProgress?.({
    phase: 'parsing',
    done: 0,
    total: params.files.length,
    message: `Membuka dan membaca ${params.files.length} dokumen tugas...`,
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
    const tsFromName = extractTimestampFromText(cand.fileName);
    units.push({
      sourceFileName: cand.fileName,
      studentNameHint: matched?.studentName ?? baseName.replace(/[_-]+/g, ' '),
      classNameHint: matched?.className ?? classFromName ?? params.targetClassName ?? 'Kelas Umum',
      infographicIndexHint: inferInfographicNumber(cand.fileName),
      timestampWIB: tsFromName,
      timestampSource: tsFromName ? 'document_text' : 'missing',
      kind: 'buffer',
      buffer: cand.buffer,
      mimeType: cand.mimeType,
      contextText: `File PDF: ${cand.fileName}`,
    });
  }

  // Resolve only genuinely ambiguous DOCX mappings in parallel batches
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
          const parsedTs = parseWibTimestamp(item.timestampText);
          if (parsedTs) {
            target.timestampWIB = parsedTs;
            target.timestampSource = 'document_text';
          }
        }
      }
    } catch {
      // Non-fatal
    }
  }

  // Expand units pointing to external URLs/ZIPs with shared cache & concurrency 12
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
      const fetched = await fetchExternalLinkCached(unit.url, linkCache);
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
        for (const nf of fetched.nestedFiles) {
          const nfClass = extractClassFromText(nf.name, knownClasses) ?? unit.classNameHint;
          const nfInf = inferInfographicNumber(nf.name) ?? unit.infographicIndexHint;
          const nfMatch = matchStudentInRoster(
            nf.name.replace(/[_-]+/g, ' '),
            params.rosters,
            nfClass
          );
          expandedUnits.push({
            sourceFileName: `${unit.sourceFileName} → ${nf.name}`,
            studentNameHint: nfMatch?.studentName ?? unit.studentNameHint,
            classNameHint: nfMatch?.className ?? nfClass,
            infographicIndexHint: nfInf,
            timestampWIB: unit.timestampWIB,
            timestampSource: unit.timestampSource,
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

  // Pre-build duplicate map across distinct students using canonical link keys
  const studentsByCanonicalUrl = new Map<string, Set<string>>();
  for (const unit of expandedUnits) {
    if (unit.kind === 'url' && unit.url) {
      const key = getCanonicalLinkKey(unit.url);
      const rosterMatch = matchStudentInRoster(unit.studentNameHint, params.rosters, unit.classNameHint);
      const stName = (rosterMatch?.studentName ?? unit.studentNameHint).trim().toLowerCase();
      if (!stName) continue;
      const set = studentsByCanonicalUrl.get(key) ?? new Set<string>();
      set.add(stName);
      studentsByCanonicalUrl.set(key, set);
    }
  }

  // Also include previously stored URLs from existingAssessments so supplemental uploads detect duplicates too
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

  // Grade each infographic submission via Gemini (high concurrency: 10)
  const totalToGrade = expandedUnits.length;
  let gradedDone = 0;
  params.onProgress?.({
    phase: 'grading',
    done: 0,
    total: totalToGrade,
    message: `Menilai ${totalToGrade} karya infografis lintas kelas...`,
  });

  const gradedItems: SubmissionItem[] = await runWithConcurrency(
    expandedUnits,
    10,
    async (unit): Promise<SubmissionItem> => {
      const reportProgress = () => {
        gradedDone++;
        if (gradedDone % 4 === 0 || gradedDone === totalToGrade) {
          params.onProgress?.({
            phase: 'grading',
            done: gradedDone,
            total: totalToGrade,
            message: `Menilai karya infografis (${gradedDone}/${totalToGrade})...`,
          });
        }
      };

      const effectiveClassHint =
        params.targetClassName && unit.classNameHint === 'Kelas Umum'
          ? params.targetClassName
          : unit.classNameHint;

      const rosterMatch = matchStudentInRoster(
        unit.studentNameHint,
        params.rosters,
        effectiveClassHint
      );

      let resolvedClass = rosterMatch?.className ?? effectiveClassHint ?? 'Kelas Umum';
      if (params.targetClassName && !rosterMatch) {
        resolvedClass = params.targetClassName;
      }

      const studentDisplay = rosterMatch?.studentName ?? unit.studentNameHint;
      const infIndex: 1 | 2 | 3 = unit.infographicIndexHint ?? 1;

      if (unit.kind === 'no_link') {
        reportProgress();
        const reason = 'Tidak ada link pengumpulan pada dokumen tugas.';
        return {
          id: crypto.randomUUID(),
          sourceFileName: unit.sourceFileName,
          studentNameRaw: unit.studentNameHint,
          matchedStudentName: rosterMatch?.studentName ?? null,
          className: resolvedClass,
          infographicIndex: infIndex,
          submissionTimestampWIB: unit.timestampWIB,
          timestampDisplayWIB: unit.timestampWIB
            ? formatTimestampWIB(unit.timestampWIB)
            : 'Tidak tercantum',
          timestampSource: unit.timestampSource,
          contentType: 'no_link',
          accessibilityStatus: 'broken',
          accessStatus: 'no_link',
          accessibilityNote: reason,
          originalityScore: 0,
          themeRelevanceScore: 0,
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
        const effectiveTimestampWIB =
          unit.timestampWIB ?? fetched.createdTimeWIB ?? fetched.lastModifiedWIB ?? null;
        const effectiveTimestampSource: SubmissionItem['timestampSource'] = unit.timestampWIB
          ? unit.timestampSource
          : fetched.createdTimeWIB
          ? 'gdrive_api'
          : fetched.lastModifiedWIB
          ? 'file_metadata'
          : 'missing';

        // Duplicate / plagiarized link -> Score 0
        if (isDuplicate) {
          reportProgress();
          const dupMsg = `Link duplikat dengan siswa lain${
            otherStudents.length > 0 ? ` (${otherStudents.slice(0, 3).join(', ')})` : ''
          }`;
          return {
            id: crypto.randomUUID(),
            sourceFileName: unit.sourceFileName,
            studentNameRaw: unit.studentNameHint,
            matchedStudentName: rosterMatch?.studentName ?? null,
            className: resolvedClass,
            infographicIndex: infIndex,
            submissionTimestampWIB: effectiveTimestampWIB,
            timestampDisplayWIB: effectiveTimestampWIB
              ? formatTimestampWIB(effectiveTimestampWIB)
              : 'Tidak tercantum',
            timestampSource: effectiveTimestampSource,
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
            eligibilityStatus: 'zero_no_link_or_timestamp',
            zeroReason: dupMsg,
            deadlineNote: dupMsg,
            aiFeedback: dupMsg,
          };
        }

        // Restricted (403), Deleted (404), or Broken Link -> Score 0 with specific reason
        if (fetched.status !== 'verified') {
          reportProgress();
          return {
            id: crypto.randomUUID(),
            sourceFileName: unit.sourceFileName,
            studentNameRaw: unit.studentNameHint,
            matchedStudentName: rosterMatch?.studentName ?? null,
            className: resolvedClass,
            infographicIndex: infIndex,
            submissionTimestampWIB: effectiveTimestampWIB,
            timestampDisplayWIB: effectiveTimestampWIB
              ? formatTimestampWIB(effectiveTimestampWIB)
              : 'Tidak tercantum',
            timestampSource: effectiveTimestampSource,
            contentType: fetched.contentType,
            sourceUrl: unit.url,
            cleanCanonicalUrl: canonicalKey,
            gdriveFileId: fetched.gdriveFileId,
            accessibilityStatus: fetched.status,
            accessStatus: fetched.accessStatus,
            accessibilityNote: fetched.note,
            originalityScore: 0,
            themeRelevanceScore: 0,
            eligibilityStatus: 'zero_no_link_or_timestamp',
            zeroReason: fetched.note,
            deadlineNote: fetched.note,
            aiFeedback: fetched.note,
          };
        }

        // Binding Rule: Past final deadline 30 November 2026 23:00 WIB -> Fast skip Gemini (always empty)
        const tsMs = effectiveTimestampWIB ? new Date(effectiveTimestampWIB).getTime() : NaN;
        if (Number.isFinite(tsMs) && tsMs > INF23_DEADLINE_MS) {
          reportProgress();
          const lateNote = `Dikosongkan: melewati batas akhir 30 Nov 2026 23.00 WIB (${formatTimestampWIB(
            effectiveTimestampWIB
          )}).`;
          return {
            id: crypto.randomUUID(),
            sourceFileName: unit.sourceFileName,
            studentNameRaw: unit.studentNameHint,
            matchedStudentName: rosterMatch?.studentName ?? null,
            className: resolvedClass,
            infographicIndex: infIndex,
            submissionTimestampWIB: effectiveTimestampWIB,
            timestampDisplayWIB: formatTimestampWIB(effectiveTimestampWIB),
            timestampSource: effectiveTimestampSource,
            contentType: fetched.contentType,
            sourceUrl: unit.url,
            cleanCanonicalUrl: canonicalKey,
            gdriveFileId: fetched.gdriveFileId,
            accessibilityStatus: 'verified',
            accessStatus: 'verified',
            accessibilityNote: fetched.note,
            originalityScore: null,
            themeRelevanceScore: null,
            eligibilityStatus: 'empty_deadline_missed',
            zeroReason: lateNote,
            deadlineNote: lateNote,
            aiFeedback: lateNote,
          };
        }

        let extraUrlText = fetched.extractedText ?? '';
        const mediaBuf = fetched.buffer ?? fetched.previewImageBuffer;
        const mediaMime = fetched.mimeType ?? fetched.previewImageMimeType;

        if (!mediaBuf && fetched.needsUrlContextFallback) {
          try {
            const ctxSummary = await inspectUrlWithUrlContext(unit.url);
            if (ctxSummary) {
              extraUrlText = `${extraUrlText}\n\nRingkasan URL Context:\n${ctxSummary}`.trim();
            }
          } catch {
            // Keep existing extractedText
          }
        }

        const grade = await gradeInfographicSubmission({
          studentName: studentDisplay,
          className: resolvedClass,
          infographicIndex: infIndex,
          sourceDescription: `Tautan eksternal (${unit.url}) dari file ${unit.sourceFileName}`,
          mediaBuffer: mediaBuf,
          mediaMimeType: mediaMime,
          extractedText: extraUrlText,
          extraCriteriaNotes: params.templateMeta?.extraCriteriaNotes,
        });

        const finalMatch =
          !rosterMatch && grade.detectedStudentName
            ? matchStudentInRoster(
                grade.detectedStudentName,
                params.rosters,
                grade.detectedClassName ?? resolvedClass
              )
            : rosterMatch;

        const finalInfIndex = grade.detectedInfographicNumber ?? infIndex;
        reportProgress();

        if (!grade.isReadableWork) {
          const reason = grade.unreadableReason || 'Karya pada tautan tidak terbaca atau kosong.';
          return {
            id: crypto.randomUUID(),
            sourceFileName: unit.sourceFileName,
            studentNameRaw: unit.studentNameHint,
            matchedStudentName: finalMatch?.studentName ?? null,
            className: finalMatch?.className ?? resolvedClass,
            infographicIndex: finalInfIndex,
            submissionTimestampWIB: effectiveTimestampWIB,
            timestampDisplayWIB: effectiveTimestampWIB
              ? formatTimestampWIB(effectiveTimestampWIB)
              : 'Tidak tercantum',
            timestampSource: effectiveTimestampSource,
            contentType: fetched.contentType,
            workType: grade.workType,
            sourceUrl: unit.url,
            cleanCanonicalUrl: canonicalKey,
            gdriveFileId: fetched.gdriveFileId,
            accessibilityStatus: 'unverified',
            accessStatus: 'broken_empty',
            accessibilityNote: reason,
            originalityScore: 0,
            themeRelevanceScore: 0,
            eligibilityStatus: 'zero_no_link_or_timestamp',
            zeroReason: reason,
            deadlineNote: reason,
            aiFeedback: grade.feedback,
            observedVisualElements: grade.observedVisualElements,
          };
        }

        return {
          id: crypto.randomUUID(),
          sourceFileName: unit.sourceFileName,
          studentNameRaw: unit.studentNameHint,
          matchedStudentName: finalMatch?.studentName ?? null,
          className: finalMatch?.className ?? resolvedClass,
          infographicIndex: finalInfIndex,
          submissionTimestampWIB: effectiveTimestampWIB,
          timestampDisplayWIB: effectiveTimestampWIB
            ? formatTimestampWIB(effectiveTimestampWIB)
            : 'Tidak tercantum',
          timestampSource: effectiveTimestampSource,
          contentType: fetched.contentType,
          workType: grade.workType ?? 'infographic',
          sourceUrl: unit.url,
          cleanCanonicalUrl: canonicalKey,
          gdriveFileId: fetched.gdriveFileId,
          accessibilityStatus: 'verified',
          accessStatus: 'verified',
          accessibilityNote: fetched.note,
          originalityScore: grade.originalityScore,
          themeRelevanceScore: grade.themeRelevanceScore,
          rawAiOriginalityScore: grade.originalityScore,
          rawAiThemeRelevanceScore: grade.themeRelevanceScore,
          eligibilityStatus: 'graded',
          deadlineNote: 'Karya valid dan siap dievaluasi.',
          aiFeedback: grade.feedback,
          observedVisualElements: grade.observedVisualElements,
          visualPreviewDataUrl: mediaBuf && mediaMime ? toDataUrl(mediaBuf, mediaMime) : undefined,
        };
      }

      // Direct file buffer (image/pdf/docx_embedded)
      const bufTsMs = unit.timestampWIB ? new Date(unit.timestampWIB).getTime() : NaN;
      if (Number.isFinite(bufTsMs) && bufTsMs > INF23_DEADLINE_MS) {
        reportProgress();
        const lateNote = `Dikosongkan: melewati batas akhir 30 Nov 2026 23.00 WIB (${formatTimestampWIB(
          unit.timestampWIB
        )}).`;
        return {
          id: crypto.randomUUID(),
          sourceFileName: unit.sourceFileName,
          studentNameRaw: unit.studentNameHint,
          matchedStudentName: rosterMatch?.studentName ?? null,
          className: resolvedClass,
          infographicIndex: infIndex,
          submissionTimestampWIB: unit.timestampWIB,
          timestampDisplayWIB: formatTimestampWIB(unit.timestampWIB),
          timestampSource: unit.timestampSource,
          contentType:
            unit.mimeType === 'application/pdf'
              ? 'pdf'
              : unit.sourceFileName.includes('[')
              ? 'docx_embedded'
              : 'image',
          accessibilityStatus: 'verified',
          accessStatus: 'verified',
          accessibilityNote: 'File terbaca; melewati batas waktu 30 November 2026 23.00 WIB.',
          originalityScore: null,
          themeRelevanceScore: null,
          eligibilityStatus: 'empty_deadline_missed',
          zeroReason: lateNote,
          deadlineNote: lateNote,
          aiFeedback: lateNote,
        };
      }

      const grade = await gradeInfographicSubmission({
        studentName: studentDisplay,
        className: resolvedClass,
        infographicIndex: infIndex,
        sourceDescription: `Lampiran langsung (${unit.sourceFileName})`,
        mediaBuffer: unit.buffer,
        mediaMimeType: unit.mimeType,
        extractedText: unit.contextText,
        extraCriteriaNotes: params.templateMeta?.extraCriteriaNotes,
      });

      const finalMatch =
        !rosterMatch && grade.detectedStudentName
          ? matchStudentInRoster(
              grade.detectedStudentName,
              params.rosters,
              grade.detectedClassName ?? resolvedClass
            )
          : rosterMatch;

      const finalInfIndex = grade.detectedInfographicNumber ?? infIndex;
      reportProgress();

      if (!grade.isReadableWork) {
        const reason = grade.unreadableReason || 'Karya tidak terbaca atau kosong.';
        return {
          id: crypto.randomUUID(),
          sourceFileName: unit.sourceFileName,
          studentNameRaw: unit.studentNameHint,
          matchedStudentName: finalMatch?.studentName ?? null,
          className: finalMatch?.className ?? resolvedClass,
          infographicIndex: finalInfIndex,
          submissionTimestampWIB: unit.timestampWIB,
          timestampDisplayWIB: unit.timestampWIB
            ? formatTimestampWIB(unit.timestampWIB)
            : 'Tidak tercantum',
          timestampSource: unit.timestampSource,
          contentType:
            unit.mimeType === 'application/pdf'
              ? 'pdf'
              : unit.sourceFileName.includes('[')
              ? 'docx_embedded'
              : 'image',
          workType: grade.workType,
          accessibilityStatus: 'unverified',
          accessStatus: 'broken_empty',
          accessibilityNote: reason,
          originalityScore: 0,
          themeRelevanceScore: 0,
          eligibilityStatus: 'zero_no_link_or_timestamp',
          zeroReason: reason,
          deadlineNote: reason,
          aiFeedback: grade.feedback,
          observedVisualElements: grade.observedVisualElements,
        };
      }

      return {
        id: crypto.randomUUID(),
        sourceFileName: unit.sourceFileName,
        studentNameRaw: unit.studentNameHint,
        matchedStudentName: finalMatch?.studentName ?? null,
        className: finalMatch?.className ?? resolvedClass,
        infographicIndex: finalInfIndex,
        submissionTimestampWIB: unit.timestampWIB,
        timestampDisplayWIB: unit.timestampWIB
          ? formatTimestampWIB(unit.timestampWIB)
          : 'Tidak tercantum',
        timestampSource: unit.timestampSource,
        contentType:
          unit.mimeType === 'application/pdf'
            ? 'pdf'
            : unit.sourceFileName.includes('[')
            ? 'docx_embedded'
            : 'image',
        workType: grade.workType ?? (unit.mimeType === 'application/pdf' ? 'document' : 'infographic'),
        accessibilityStatus: 'verified',
        accessStatus: 'verified',
        accessibilityNote: 'File karya berhasil diperiksa langsung.',
        originalityScore: grade.originalityScore,
        themeRelevanceScore: grade.themeRelevanceScore,
        rawAiOriginalityScore: grade.originalityScore,
        rawAiThemeRelevanceScore: grade.themeRelevanceScore,
        eligibilityStatus: 'graded',
        deadlineNote: 'Karya valid dan telah dinilai.',
        aiFeedback: grade.feedback,
        observedVisualElements: grade.observedVisualElements,
        visualPreviewDataUrl:
          unit.buffer && unit.mimeType ? toDataUrl(unit.buffer, unit.mimeType) : undefined,
      };
    }
  );

  // Build or clone ClassAssessments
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

  // Merge Infographic submissions
  for (const item of gradedItems) {
    let targetClass = item.className || 'Kelas Umum';
    if (params.targetClassName && findAssessmentKey(params.targetClassName)) {
      targetClass = findAssessmentKey(params.targetClassName)!;
    }

    // Step 1: Resolve target student name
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

    // Step 2: Resolve target class assessment
    let resolvedAssessmentKey = findAssessmentKey(targetClass);

    // If targetClass is "Kelas Umum" or not found in assessments, search if student belongs to any class in assessments
    if (!resolvedAssessmentKey || targetClass === 'Kelas Umum') {
      for (const [k, cAss] of Object.entries(assessments)) {
        if (cAss.students.some((s) => isStudentNameMatch(s.name, studentTargetName))) {
          resolvedAssessmentKey = k;
          break;
        }
      }
    }

    // If still not resolved and there is only 1 class in assessments, default to it
    if (!resolvedAssessmentKey && Object.keys(assessments).length === 1) {
      resolvedAssessmentKey = Object.keys(assessments)[0];
    }

    // If still not resolved, check params.targetClassName
    if (!resolvedAssessmentKey && params.targetClassName && findAssessmentKey(params.targetClassName)) {
      resolvedAssessmentKey = findAssessmentKey(params.targetClassName);
    }

    // If still not resolved: create the class so data is NEVER lost!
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

    // Step 3: Find student row or add new student row to clsAssessment
    let row = clsAssessment.students.find((s) =>
      isStudentNameMatch(s.name, studentTargetName)
    );

    if (!row) {
      // Student row did not exist in roster: add new row to the table!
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
  const fileReports: UploadedFileReport[] = params.files.map((f, idx) => {
    const parseInfo = fileParseReports[idx];
    const matchingGraded = gradedItems.filter((g) => g.sourceFileName.startsWith(f.originalname));
    const verifiedCount = matchingGraded.filter((g) => g.accessibilityStatus === 'verified').length;
    const zeroMissingCount = matchingGraded.filter(
      (g) => g.contentType === 'no_link' || g.submissionTimestampWIB === null
    ).length;

    const summaryText = parseInfo
      ? `${parseInfo.summary} · ${verifiedCount} terverifikasi${
          zeroMissingCount > 0 ? `, ${zeroMissingCount} nilai 0 (tanpa link/waktu)` : ''
        }`
      : 'Dokumen tugas diproses';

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
      summary: summaryText,
      details: parseInfo?.details ?? [],
      submissionsDetected: matchingGraded.length,
      uploadedAtWIB: nowWib,
    };
  });

  params.onProgress?.({
    phase: 'finalizing',
    done: totalToGrade,
    total: totalToGrade,
    message: `Menghitung batas waktu WIB & rata-rata ${Object.keys(assessments).length} kelas...`,
  });

  for (const [clsName, clsAssessment] of Object.entries(assessments)) {
    clsAssessment.updatedAtWIB = nowWib;
    clsAssessment.templateMeta = params.templateMeta ?? clsAssessment.templateMeta;
    clsAssessment.homeroomTeacher =
      clsAssessment.homeroomTeacher ?? params.templateMeta?.homeroomTeacher;
    clsAssessment.sourceDocs.push(...fileReports);

    clsAssessment.students = clsAssessment.students.map((st): StudentGradeRow => {
      const evalResult = evaluateStudentDeadlineRules(st.submissions, st.asasScore);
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
        submissions: evalResult.updatedSubmissions,
        deadlineSummary: evalResult.deadlineSummary,
        primaryLink: evalResult.primaryLink,
        workTypeSummary: evalResult.workTypeSummary,
        latestUploadDateWIB: evalResult.latestUploadDateWIB,
        zeroReasonSummary: evalResult.zeroReasonSummary,
        isSupplementalUpdated: isUpdated,
      };
    });
  }

  return {
    assessments,
    fileReports,
    unmatchedSubmissions,
  };
}

export async function processAsasFiles(params: {
  files: Array<{ originalname: string; buffer: Buffer; mimetype: string }>;
  rosters: ClassRoster[];
  templateMeta: TemplateSchema | null;
  existingAssessments?: Record<string, ClassAssessment>;
  onProgress?: (info: BatchProgressInfo) => void;
}): Promise<{
  assessments: Record<string, ClassAssessment>;
  fileReports: UploadedFileReport[];
}> {
  params.onProgress?.({
    phase: 'parsing',
    done: 0,
    total: params.files.length,
    message: `Membaca ${params.files.length} dokumen Nilai ASAS...`,
  });

  const knownClasses = params.rosters.map((r) => r.className);
  const { asasEntries, unstructuredCandidates, fileParseReports } = await unpackAsasFiles(
    params.files,
    knownClasses,
    params.rosters
  );

  const allAsasEntries: ExtractedAsasScoreEntry[] = [...asasEntries];
  const handledFiles = new Set<string>();

  if (unstructuredCandidates.length > 0) {
    let asasDone = 0;
    const asasTotal = unstructuredCandidates.length;
    params.onProgress?.({
      phase: 'extracting',
      done: 0,
      total: asasTotal,
      message: `Mengekstrak ${asasTotal} dokumen PDF/Word Nilai ASAS...`,
    });

    await runWithConcurrency(unstructuredCandidates, 8, async (cand) => {
      const result = await inspectPdfOrAsasDocument({
        fileName: cand.fileName,
        buffer: cand.buffer,
        mimeType: cand.mimeType,
        rawText: cand.rawText,
        rosters: params.rosters,
        forceAsasHint: true,
      });

      asasDone++;
      params.onProgress?.({
        phase: 'extracting',
        done: asasDone,
        total: asasTotal,
        message: `Mengekstrak dokumen Nilai ASAS (${asasDone}/${asasTotal})...`,
      });

      if (result.asasScores.length > 0) {
        handledFiles.add(cand.fileName);
        const docClassHint =
          result.classNameHint ?? extractClassFromText(cand.fileName, knownClasses) ?? 'Kelas Umum';

        for (const row of result.asasScores) {
          const matched = matchStudentInRoster(
            row.studentName,
            params.rosters,
            row.className ?? docClassHint
          );
          allAsasEntries.push({
            sourceFileName: cand.fileName,
            studentNameRaw: row.studentName,
            matchedStudentName: matched?.studentName ?? null,
            className: matched?.className ?? row.className ?? docClassHint,
            score: row.asasScore,
          });
        }
      }
    });
  }

  const assessments: Record<string, ClassAssessment> = {};
  if (params.existingAssessments) {
    for (const [k, v] of Object.entries(params.existingAssessments)) {
      assessments[k] = {
        ...v,
        students: v.students.map((s) => ({
          ...s,
          submissions: [...s.submissions],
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

  for (const entry of allAsasEntries) {
    let resolvedKey = findAssessmentKey(entry.className);
    const targetName = entry.matchedStudentName ?? entry.studentNameRaw;

    if (!resolvedKey || entry.className === 'Kelas Umum') {
      for (const [k, cAss] of Object.entries(assessments)) {
        if (cAss.students.some((s) => isStudentNameMatch(s.name, targetName))) {
          resolvedKey = k;
          break;
        }
      }
    }

    if (!resolvedKey && Object.keys(assessments).length === 1) {
      resolvedKey = Object.keys(assessments)[0];
    }

    if (!resolvedKey) {
      const cls = entry.className && entry.className !== 'Kelas Umum' ? entry.className : 'Kelas Umum';
      assessments[cls] = {
        className: cls,
        students: [],
        templateMeta: params.templateMeta ?? undefined,
        updatedAtWIB: formatNowWIB(),
        sourceDocs: [],
      };
      resolvedKey = cls;
    }

    const clsAssessment = assessments[resolvedKey];
    let row = clsAssessment.students.find((s) => isStudentNameMatch(s.name, targetName));
    if (!row) {
      row = {
        no: clsAssessment.students.length + 1,
        name: targetName,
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

    row.asasScore = entry.score;
    row.asasSourceFile = entry.sourceFileName;
  }

  const nowWib = formatNowWIB();
  const fileReports: UploadedFileReport[] = params.files.map((f, idx) => {
    const parseInfo = fileParseReports[idx];
    const matchedEntries = allAsasEntries.filter(
      (a) => a.sourceFileName === f.originalname || a.sourceFileName.startsWith(`${f.originalname} → `)
    );
    const hasResults =
      matchedEntries.length > 0 ||
      Array.from(handledFiles).some(
        (hf) => hf === f.originalname || hf.startsWith(`${f.originalname} → `)
      );

    return {
      id: crypto.randomUUID(),
      fileName: f.originalname,
      fileSize: f.buffer.length,
      fileType: f.originalname.includes('.')
        ? f.originalname.split('.').pop()?.toUpperCase() || 'FILE'
        : 'FILE',
      role: 'asas',
      status: hasResults ? 'success' : parseInfo?.ok ? 'partial' : 'error',
      summary:
        matchedEntries.length > 0
          ? `Berhasil membaca ${matchedEntries.length} nilai ASAS`
          : parseInfo?.summary || 'Tidak ada nilai ASAS yang cocok dengan daftar siswa',
      details: parseInfo?.details ?? [],
      submissionsDetected: matchedEntries.length,
      uploadedAtWIB: nowWib,
    };
  });

  for (const clsAssessment of Object.values(assessments)) {
    clsAssessment.updatedAtWIB = nowWib;
    clsAssessment.sourceDocs.push(...fileReports);
    clsAssessment.students = clsAssessment.students.map((st): StudentGradeRow => {
      const atsScore =
        st.atsScore ?? computeAtsFromInfographics(st.inf1Score, st.inf2Score, st.inf3Score);
      const raportAverage = computeMainRaportAverage({ atsScore, asasScore: st.asasScore });
      return {
        ...st,
        atsScore,
        raportAverage,
        deadlineSummary:
          st.submissions.length > 0
            ? st.deadlineSummary
            : st.asasScore !== null
            ? 'Nilai ASAS tercatat; belum ada tugas infografis.'
            : st.deadlineSummary,
      };
    });
  }

  return {
    assessments,
    fileReports,
  };
}
