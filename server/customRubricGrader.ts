import { GoogleGenAI, Type } from '@google/genai';
import {
  CriterionScoreResult,
  RubricCriterion,
  RubricDefinition,
} from '../shared/rubricTypes.ts';

const GEMINI_MODEL = 'gemini-3.5-flash-lite';

let cachedAiClient: GoogleGenAI | null = null;
let cachedApiKey: string | undefined;

function getAiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    throw new Error('GEMINI_API_KEY belum tersedia di server.');
  }
  if (!cachedAiClient || cachedApiKey !== apiKey) {
    cachedAiClient = new GoogleGenAI({
      apiKey,
      httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
    });
    cachedApiKey = apiKey;
  }
  return cachedAiClient;
}

async function withRetry<T>(fn: () => Promise<T>, maxAttempts = 4): Promise<T> {
  let lastErr: unknown;
  for (let i = 0; i < maxAttempts; i++) {
    try {
      return await fn();
    } catch (err) {
      lastErr = err;
      const msg = err instanceof Error ? err.message : String(err);
      const isRetryable =
        /429|500|502|503|504|rate|quota|overloaded|fetch|ECONNRESET|ETIMEDOUT|UNAVAILABLE/i.test(msg);
      if (!isRetryable || i === maxAttempts - 1) break;
      const delay = 1000 * Math.pow(2, i) + Math.floor(Math.random() * 500);
      await new Promise((r) => setTimeout(r, delay));
    }
  }
  throw lastErr;
}

export interface RawCriterionEval {
  criterionId?: string;
  criterionName?: string;
  score?: number | null;
  gradable?: boolean;
  reasoning?: string;
  evidence?: string;
}

export interface CustomRubricMathResult {
  criterionScores: CriterionScoreResult[];
  weightedTotal: number;
  finalScore: number;
}

/**
 * Deterministic backend calculation for custom rubric criterion scores.
 * Normalizes any criterion scale [scaleMin, scaleMax] to 0-100 and sums weighted contributions.
 */
export function computeWeightedCustomRubricScores(
  criteria: RubricCriterion[],
  rawScores: RawCriterionEval[]
): CustomRubricMathResult {
  if (!Array.isArray(criteria) || criteria.length === 0) {
    throw new Error('Rubrik harus memiliki minimal satu kriteria.');
  }

  const totalWeightSum = criteria.reduce((sum, c) => sum + Number(c.weight || 0), 0);
  if (Math.abs(totalWeightSum - 100) > 0.01) {
    throw new Error(
      `Total bobot seluruh kriteria harus 100% (saat ini ${Number(totalWeightSum.toFixed(2))}%).`
    );
  }

  const criterionScores: CriterionScoreResult[] = [];
  let weightedTotalAcc = 0;

  for (const c of criteria) {
    const scaleMin = Number(c.scaleMin);
    const scaleMax = Number(c.scaleMax);
    if (!Number.isFinite(scaleMin) || !Number.isFinite(scaleMax) || scaleMin >= scaleMax) {
      throw new Error(`Skala kriteria '${c.name}' tidak valid (${scaleMin}..${scaleMax}).`);
    }

    const match = rawScores.find(
      (s) =>
        (s?.criterionId && s.criterionId === c.id) ||
        (s?.criterionName &&
          s.criterionName.trim().toLowerCase() === c.name.trim().toLowerCase())
    );

    const hasValidNumericScore =
      match !== undefined &&
      match.gradable !== false &&
      typeof match.score === 'number' &&
      Number.isFinite(match.score);

    const reasoning =
      match && typeof match.reasoning === 'string' && match.reasoning.trim()
        ? match.reasoning.trim()
        : hasValidNumericScore
        ? 'Dinilai oleh AI sesuai kriteria rubrik.'
        : 'Bukti untuk kriteria ini tidak ditemukan atau tidak cukup pada karya siswa.';

    const evidence =
      match && typeof match.evidence === 'string' && match.evidence.trim()
        ? match.evidence.trim()
        : hasValidNumericScore
        ? 'Mengacu pada isi karya siswa yang terbaca.'
        : 'Tidak ada bukti eksplisit yang ditemukan pada karya siswa.';

    if (!hasValidNumericScore) {
      criterionScores.push({
        criterionId: c.id,
        criterionName: c.name,
        score: null,
        scaleMin,
        scaleMax,
        normalizedScore: null,
        weight: c.weight,
        weightedScore: 0,
        gradable: false,
        reasoning,
        evidence,
      });
      continue;
    }

    const clampedScore = Math.max(scaleMin, Math.min(scaleMax, Number(match!.score)));
    const normalized = ((clampedScore - scaleMin) / (scaleMax - scaleMin)) * 100;
    const weightedContribution = (normalized * c.weight) / totalWeightSum;

    weightedTotalAcc += weightedContribution;

    criterionScores.push({
      criterionId: c.id,
      criterionName: c.name,
      score: Number(clampedScore.toFixed(2)),
      scaleMin,
      scaleMax,
      normalizedScore: Number(normalized.toFixed(2)),
      weight: c.weight,
      weightedScore: Number(weightedContribution.toFixed(2)),
      gradable: true,
      reasoning,
      evidence,
    });
  }

  const finalScore = Number(weightedTotalAcc.toFixed(2));
  return {
    criterionScores,
    weightedTotal: finalScore,
    finalScore,
  };
}

export interface CustomRubricGradingResult {
  isReadableWork: boolean;
  criterionScores: CriterionScoreResult[];
  weightedTotal: number;
  finalScore: number;
  overallFeedback: string;
  evidenceSummary: string;
  unreadableReason?: string;
}

export async function gradeSubmissionWithCustomRubric(params: {
  studentName: string;
  className: string;
  sourceDescription: string;
  mediaBuffer?: Buffer;
  mediaMimeType?: string;
  extractedText?: string;
  rubric: RubricDefinition;
}): Promise<CustomRubricGradingResult> {
  const ai = getAiClient();

  const criteriaPrompt = params.rubric.criteria
    .map((c, idx) => {
      const levelsText =
        Array.isArray(c.levels) && c.levels.length > 0
          ? c.levels
              .map(
                (lv) =>
                  `      * Skor ${lv.score} (${lv.label}): ${lv.description || 'Sesuai indikator level.'}`
              )
              .join('\n')
          : '      * Tidak ada deskripsi level spesifik; gunakan rentang skala secara proporsional.';

      return [
        `  Kriteria ${idx + 1}: ${c.name} (ID: "${c.id}")`,
        `  - Bobot: ${c.weight}%`,
        `  - Rentang Skala: ${c.scaleMin} s.d. ${c.scaleMax}`,
        `  - Deskripsi/Indikator: ${c.description || 'Nilai kualitas sesuai nama kriteria.'}`,
        `  - Level / Aturan Skor:\n${levelsText}`,
      ].join('\n');
    })
    .join('\n\n');

  const systemInstruction = `
Anda adalah Asisten Penilaian Akademik Senior untuk Madrasah/Sekolah (Proyek SISKOR-SKI).
Tugas Anda adalah menilai karya siswa secara objektif, jujur, dan terukur berdasarkan RUBRIK KUSTOM yang diberikan oleh Guru.

RUBRIK PENILAIAN:
- Judul: ${params.rubric.title} (Versi ${params.rubric.version})
- Deskripsi: ${params.rubric.description || 'Tidak ada deskripsi tambahan.'}

DAFTAR KRITERIA (${params.rubric.criteria.length} Kriteria):
${criteriaPrompt}

ATURAN PENILAIAN KERAS (WAJIB DIPATUHI):
1. Periksa apakah karya siswa terbaca dan dapat dievaluasi. Jika berkas kosong, rusak, gelap total, atau sama sekali tidak mengandung karya, set "isReadableWork": false dan jelaskan alasannya pada "unreadableReason".
2. Jangan pernah mengarang atau memalsukan bukti dari karya siswa! Hanya kutip atau deskripsikan fakta, teks, elemen visual, atau argumen yang benar-benar terlihat/terbaca pada karya siswa.
3. Untuk SETIAP kriteria di atas (gunakan exact criterionId yang tercantum):
   - Jika bukti pada karya memadai untuk menilai kriteria tersebut, set "gradable": true, berikan "score" numerik tepat berada dalam rentang [scaleMin, scaleMax] kriteria tersebut (mengacu pada level/aturan skor bila tersedia).
   - Jika suatu kriteria sama sekali tidak dapat dinilai karena karya tidak memuat aspek tersebut atau informasi tidak cukup, set "gradable": false dan "score": null (jangan memberi skor mengarang), serta jelaskan kekurangannya pada "reasoning" dan "evidence".
   - Isi "reasoning" dengan alasan penilaian yang jelas dan konkret dalam Bahasa Indonesia.
   - Isi "evidence" dengan bukti spesifik dari karya siswa (kutipan teks, judul, tokoh, konsep, atau detail visual yang terlihat).
4. Isi "overallFeedback" dengan ringkasan penilaian karya secara keseluruhan dan "evidenceSummary" dengan ringkasan isi/bukti karya yang terbaca.
5. Kembalikan JSON murni sesuai schema tanpa teks di luar JSON.
  `.trim();

  const contents: any[] = [];
  if (params.mediaBuffer && params.mediaMimeType) {
    contents.push({
      inlineData: {
        data: params.mediaBuffer.toString('base64'),
        mimeType: params.mediaMimeType,
      },
    });
  }

  const promptText = `
Siswa: ${params.studentName} (Kelas: ${params.className})
Sumber Karya: ${params.sourceDescription}
Teks Ekstraksi / Konteks Karya:
${params.extractedText || 'Tidak ada teks tambahan.'}
  `.trim();
  contents.push(promptText);

  try {
    const response = await withRetry(() =>
      ai.models.generateContent({
        model: GEMINI_MODEL,
        contents,
        config: {
          systemInstruction,
          temperature: 0.1,
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              isReadableWork: { type: Type.BOOLEAN },
              overallFeedback: { type: Type.STRING },
              evidenceSummary: { type: Type.STRING },
              unreadableReason: { type: Type.STRING },
              scores: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    criterionId: { type: Type.STRING },
                    criterionName: { type: Type.STRING },
                    gradable: { type: Type.BOOLEAN },
                    score: { type: Type.NUMBER, nullable: true },
                    reasoning: { type: Type.STRING },
                    evidence: { type: Type.STRING },
                  },
                  required: ['criterionId', 'gradable', 'reasoning', 'evidence'],
                },
              },
            },
            required: ['isReadableWork', 'overallFeedback', 'evidenceSummary', 'scores'],
          },
        },
      })
    );

    const rawText = response.text;
    if (!rawText) {
      throw new Error('Respons kosong dari AI Gemini.');
    }

    const parsed = JSON.parse(rawText);
    if (!parsed || typeof parsed !== 'object') {
      throw new Error('Format JSON respons AI tidak valid.');
    }

    if (!parsed.isReadableWork) {
      return {
        isReadableWork: false,
        criterionScores: [],
        weightedTotal: 0,
        finalScore: 0,
        overallFeedback: parsed.overallFeedback || 'Karya tidak dapat dibaca.',
        evidenceSummary:
          parsed.evidenceSummary || parsed.unreadableReason || 'Karya tidak terbaca oleh AI.',
        unreadableReason: parsed.unreadableReason || 'Karya tidak terbaca oleh AI.',
      };
    }

    const rawScores = Array.isArray(parsed.scores) ? parsed.scores : [];
    const mathResult = computeWeightedCustomRubricScores(params.rubric.criteria, rawScores);

    return {
      isReadableWork: true,
      criterionScores: mathResult.criterionScores,
      weightedTotal: mathResult.weightedTotal,
      finalScore: mathResult.finalScore,
      overallFeedback: parsed.overallFeedback || 'Penilaian rubrik kustom selesai.',
      evidenceSummary:
        parsed.evidenceSummary ||
        mathResult.criterionScores.map((c) => `${c.criterionName}: ${c.evidence}`).join(' | '),
    };
  } catch (err: any) {
    throw new Error(`Gagal menilai tugas dengan rubrik kustom: ${err?.message || 'Error AI'}`);
  }
}
