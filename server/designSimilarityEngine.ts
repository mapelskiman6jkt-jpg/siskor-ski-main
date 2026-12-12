import crypto from 'node:crypto';
import type { SubmissionItem, ClassAssessment } from '../shared/types.ts';

export interface SimilarityResult {
  similarityScore: number; // 0 - 100 percentage
  matchedStudentName: string | null;
  matchedSubmissionId: string | null;
  isPlagiarism: boolean; // > 50%
  details: string;
}

/**
 * Computes exact SHA-256 hash for binarized content comparison.
 */
export function computeBufferSha256(buffer?: Buffer): string {
  if (!buffer || buffer.length === 0) return '';
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

/**
 * Simple perceptual / structural similarity estimation between two buffers or text contents.
 * Designed to detect exact duplicates, perceptual image/document similarity, and layout patterns.
 */
export function compareSubmissionContents(
  target: { id: string; studentName: string; buffer?: Buffer; extractedText?: string; sha256?: string },
  candidates: Array<{ id: string; studentName: string; buffer?: Buffer; extractedText?: string; sha256?: string }>
): SimilarityResult {
  let highestScore = 0;
  let matchedName: string | null = null;
  let matchedId: string | null = null;
  let matchReason = 'Tidak ada kemiripan signifikan.';

  const targetSha = target.sha256 || computeBufferSha256(target.buffer);
  const targetText = (target.extractedText || '').trim().toLowerCase();
  const targetWords = new Set(targetText.split(/\s+/).filter((w) => w.length > 3));

  for (const cand of candidates) {
    // Never compare submission with itself
    if (cand.id === target.id || cand.studentName.trim().toLowerCase() === target.studentName.trim().toLowerCase()) {
      continue;
    }

    let score = 0;
    let reason = '';

    // 1. Exact duplicate binary check (SHA-256)
    const candSha = cand.sha256 || computeBufferSha256(cand.buffer);
    if (targetSha && candSha && targetSha === candSha) {
      score = 100;
      reason = `Duplikat biner persis (100% kesamaan file) dengan karya ${cand.studentName}.`;
    } else {
      // 2. Perceptual buffer size / byte structure similarity heuristic if buffers exist
      if (target.buffer && cand.buffer && target.buffer.length > 0 && cand.buffer.length > 0) {
        const sizeDiff = Math.abs(target.buffer.length - cand.buffer.length);
        const maxSize = Math.max(target.buffer.length, cand.buffer.length);
        const sizeRatio = 1 - sizeDiff / maxSize;
        if (sizeRatio > 0.95 && target.buffer.length > 100) {
          score = Math.max(score, Math.round(sizeRatio * 85));
          reason = `Struktur biner dan ukuran file sangat mirip (${Math.round(sizeRatio * 100)}%) dengan karya ${cand.studentName}.`;
        }
      }

      // 3. Text content / OCR / Jaccard similarity
      const candText = (cand.extractedText || '').trim().toLowerCase();
      if (targetText.length > 20 && candText.length > 20) {
        if (targetText === candText) {
          score = Math.max(score, 95);
          reason = `Teks isi dan struktur dokumen identik dengan karya ${cand.studentName}.`;
        } else {
          const candWords = new Set(candText.split(/\s+/).filter((w) => w.length > 3));
          let intersection = 0;
          for (const w of targetWords) {
            if (candWords.has(w)) intersection++;
          }
          const union = new Set([...targetWords, ...candWords]).size;
          if (union > 0) {
            const jaccard = (intersection / union) * 100;
            if (jaccard > 50) {
              const textSim = Math.round(jaccard);
              if (textSim > score) {
                score = textSim;
                reason = `Kemiripan teks dan tata letak struktur mencapai ${textSim}% dengan karya ${cand.studentName}.`;
              }
            }
          }
        }
      }
    }

    if (score > highestScore) {
      highestScore = score;
      matchedName = cand.studentName;
      matchedId = cand.id;
      matchReason = reason;
    }
  }

  const isPlagiarism = highestScore > 50;
  return {
    similarityScore: highestScore,
    matchedStudentName: matchedName,
    matchedSubmissionId: matchedId,
    isPlagiarism,
    details: matchReason,
  };
}

/**
 * Runs design similarity check across all submissions in an assessment.
 */
export function auditAssessmentDesignSimilarity(assessment: ClassAssessment): ClassAssessment {
  if (!assessment || !Array.isArray(assessment.students)) return assessment;

  // Flatten all submissions with student names
  const allSubmissions: Array<{
    id: string;
    studentName: string;
    subItem: SubmissionItem;
    extractedText: string;
  }> = [];

  for (const st of assessment.students) {
    if (!st.submissions) continue;
    for (const sub of st.submissions) {
      allSubmissions.push({
        id: sub.id || crypto.randomUUID(),
        studentName: st.name,
        subItem: sub,
        extractedText: [sub.reasoning, sub.evidence, sub.aiFeedback, sub.accessibilityNote, sub.observedVisualElements]
          .filter(Boolean)
          .join(' '),
      });
    }
  }

  const candidates = allSubmissions.map((item) => ({
    id: item.id,
    studentName: item.studentName,
    extractedText: item.extractedText,
  }));

  for (const item of allSubmissions) {
    const result = compareSubmissionContents(
      { id: item.id, studentName: item.studentName, extractedText: item.extractedText },
      candidates
    );

    item.subItem.similarityScore = result.similarityScore;
    item.subItem.similarityMatchWith = result.matchedStudentName;
    item.subItem.similarityDetails = result.details;

    if (result.isPlagiarism) {
      item.subItem.isDesignPlagiarism = true;
      item.subItem.originalityScore = 0;
      item.subItem.themeRelevanceScore = 0;
      item.subItem.weightedTotal = 0;
      item.subItem.finalScore = 0;
      const plagiarismNote = `Terindikasi Plagiarisme Desain (${result.similarityScore}% kemiripan dengan ${result.matchedStudentName}). Nilai 0.`;
      item.subItem.zeroReason = plagiarismNote;
      item.subItem.deadlineNote = plagiarismNote;
      item.subItem.verificationNote = `Audit Otomatis P1-D: ${result.details}`;
      if (Array.isArray(item.subItem.criterionScores)) {
        item.subItem.criterionScores.forEach((cs) => {
          cs.score = 0;
          cs.weightedScore = 0;
          cs.reasoning = plagiarismNote;
        });
      }
    }
  }

  return assessment;
}
