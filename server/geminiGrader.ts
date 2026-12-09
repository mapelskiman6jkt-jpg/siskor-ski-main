import { GoogleGenAI, Type, GenerateContentResponse } from '@google/genai';
import { AiStatus, ClassRoster } from '../shared/types.ts';
import { ExtractedAssignmentUnit } from './parsers.ts';

const GEMINI_MODEL = 'gemini-3.5-flash-lite';

let cachedAiClient: GoogleGenAI | null = null;
let cachedApiKey: string | undefined;

function getAiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    throw new Error(
      'GEMINI_API_KEY belum tersedia di server. Silakan periksa konfigurasi API key pada panel Settings > Secrets.'
    );
  }
  if (!cachedAiClient || cachedApiKey !== apiKey) {
    cachedAiClient = new GoogleGenAI({
      apiKey,
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    });
    cachedApiKey = apiKey;
  }
  return cachedAiClient;
}

async function withRetry<T>(fn: () => Promise<T>, maxAttempts = 3): Promise<T> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      return await fn();
    } catch (err: any) {
      lastError = err;
      const msg = String(err?.message ?? err ?? '');
      const status = err?.status ?? err?.code;
      if (
        status === 400 ||
        status === 403 ||
        status === 404 ||
        msg.includes('API_KEY_INVALID') ||
        msg.includes('PERMISSION_DENIED') ||
        msg.includes('NOT_FOUND')
      ) {
        throw err;
      }
      if (attempt < maxAttempts) {
        await new Promise((r) => setTimeout(r, 500 * Math.pow(2, attempt - 1)));
      }
    }
  }
  throw lastError;
}

export interface InfographicGradeResult {
  aiStatus: AiStatus;
  isReadableWork: boolean;
  workType?: 'infographic' | 'document';
  originalityScore: number | null;
  themeRelevanceScore: number | null;
  detectedStudentName?: string;
  detectedClassName?: string;
  detectedInfographicNumber?: 1 | 2 | 3;
  observedVisualElements?: string;
  feedback: string;
  unreadableReason?: string;
}

export function parseStrictRubricScore(
  val: unknown,
  minScore = 80,
  maxScore = 95,
  requireInteger = true
): number | null {
  if (typeof val !== 'number') return null;
  if (!Number.isFinite(val)) return null;
  if (requireInteger && !Number.isInteger(val)) return null;
  if (val < minScore || val > maxScore) return null;
  return val;
}

export function parseInfographicAiResponseText(
  rawText: string | undefined | null
): InfographicGradeResult {
  const trimmed = typeof rawText === 'string' ? rawText.trim() : '';
  if (!trimmed) {
    return {
      aiStatus: 'invalid_response',
      isReadableWork: false,
      originalityScore: null,
      themeRelevanceScore: null,
      feedback: 'Respons AI kosong sehingga hasil penilaian tidak dapat diverifikasi.',
      unreadableReason: 'Respons AI kosong (invalid_response).',
    };
  }

  let parsed: Record<string, unknown>;
  try {
    const candidate: unknown = JSON.parse(trimmed);
    if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) {
      return {
        aiStatus: 'invalid_response',
        isReadableWork: false,
        originalityScore: null,
        themeRelevanceScore: null,
        feedback: 'Struktur respons JSON AI tidak berbentuk objek yang valid.',
        unreadableReason: 'Struktur JSON respons AI tidak valid (invalid_response).',
      };
    }
    parsed = candidate as Record<string, unknown>;
  } catch {
    return {
      aiStatus: 'invalid_response',
      isReadableWork: false,
      originalityScore: null,
      themeRelevanceScore: null,
      feedback: 'Respons AI bukan JSON yang valid sehingga perlu pemeriksaan guru.',
      unreadableReason: 'Format JSON respons AI rusak (invalid_response).',
    };
  }

  if (typeof parsed.isReadableWork !== 'boolean') {
    return {
      aiStatus: 'invalid_response',
      isReadableWork: false,
      originalityScore: null,
      themeRelevanceScore: null,
      feedback: 'Respons AI tidak menyertakan status keterbacaan karya yang valid.',
      unreadableReason: 'Field isReadableWork pada respons AI tidak valid (invalid_response).',
    };
  }

  const observed =
    typeof parsed.observedVisualElements === 'string'
      ? parsed.observedVisualElements.trim()
      : '';
  const feedbackText =
    typeof parsed.feedback === 'string' ? parsed.feedback.trim() : '';
  const unreadableReasonText =
    typeof parsed.unreadableReason === 'string' ? parsed.unreadableReason.trim() : '';
  const wType =
    parsed.workType === 'document'
      ? 'document'
      : parsed.workType === 'infographic'
      ? 'infographic'
      : undefined;

  if (!parsed.isReadableWork || observed.length < 15) {
    return {
      aiStatus: 'unreadable',
      isReadableWork: false,
      workType: wType,
      originalityScore: null,
      themeRelevanceScore: null,
      observedVisualElements: observed || undefined,
      feedback: feedbackText || 'Karya tidak dapat dibaca atau bukan tugas yang valid.',
      unreadableReason:
        unreadableReasonText || feedbackText || 'Elemen materi SKI pada karya tidak terbaca.',
    };
  }

  const orig = parseStrictRubricScore(parsed.originalityScore, 80, 95, true);
  const theme = parseStrictRubricScore(parsed.themeRelevanceScore, 80, 95, true);

  if (orig === null || theme === null) {
    return {
      aiStatus: 'invalid_response',
      isReadableWork: false,
      workType: wType,
      originalityScore: null,
      themeRelevanceScore: null,
      observedVisualElements: observed,
      feedback:
        feedbackText ||
        'Skor dari AI kosong atau berada di luar rentang rubrik (80–95) sehingga perlu pemeriksaan guru.',
      unreadableReason:
        'Skor AI tidak memenuhi validasi tipe angka bulat rentang 80–95 (invalid_response).',
    };
  }

  const infNum =
    parsed.detectedInfographicNumber === 1 ||
    parsed.detectedInfographicNumber === 2 ||
    parsed.detectedInfographicNumber === 3
      ? parsed.detectedInfographicNumber
      : undefined;

  return {
    aiStatus: 'graded',
    isReadableWork: true,
    workType: wType ?? 'infographic',
    originalityScore: orig,
    themeRelevanceScore: theme,
    detectedStudentName:
      typeof parsed.detectedStudentName === 'string' && parsed.detectedStudentName.trim()
        ? parsed.detectedStudentName.trim()
        : undefined,
    detectedClassName:
      typeof parsed.detectedClassName === 'string' && parsed.detectedClassName.trim()
        ? parsed.detectedClassName.trim()
        : undefined,
    detectedInfographicNumber: infNum,
    observedVisualElements: observed,
    feedback: feedbackText || 'Karya tugas SKI telah diperiksa dan dinilai.',
  };
}

export async function inspectUrlWithUrlContext(url: string): Promise<string> {
  const ai = getAiClient();
  const response: GenerateContentResponse = await withRetry(() =>
    ai.models.generateContent({
      model: GEMINI_MODEL,
      contents: `Buka dan baca secara lengkap isi halaman tautan tugas siswa berikut untuk mata pelajaran Sejarah Kebudayaan Islam (SKI): ${url}. Jelaskan secara objektif judul karya, nama siswa/pembuat bila ada, topik sejarah Islam yang dibahas, elemen visual/teks yang terlihat, struktur infografis/dokumen, dan apakah halaman tersebut benar-benar menampilkan karya infografis/dokumen atau halaman kosong/terkunci.`,
      config: {
        tools: [{ urlContext: {} }],
      },
    })
  );
  return (response.text ?? '').trim();
}

export async function gradeInfographicSubmission(params: {
  studentName: string;
  className: string;
  infographicIndex: 1 | 2 | 3;
  sourceDescription: string;
  mediaBuffer?: Buffer;
  mediaMimeType?: string;
  extractedText?: string;
  extraCriteriaNotes?: string[];
}): Promise<InfographicGradeResult> {
  const cleanText = (params.extractedText ?? '').trim();
  if (!params.mediaBuffer && cleanText.length < 80) {
    return {
      aiStatus: 'unreadable',
      isReadableWork: false,
      originalityScore: null,
      themeRelevanceScore: null,
      feedback: 'Karya visual maupun konten teks infografis/dokumen tidak cukup terbaca untuk dinilai secara objektif.',
      unreadableReason: 'Tidak ada gambar/PDF atau konten isi karya yang dapat diverifikasi.',
    };
  }

  let response: GenerateContentResponse;
  try {
    const ai = getAiClient();
    const criteriaBlock =
      params.extraCriteriaNotes && params.extraCriteriaNotes.length > 0
        ? `\nKriteria tambahan dari dokumen penilaian sebelumnya:\n- ${params.extraCriteriaNotes.join('\n- ')}`
        : '';

    const systemInstruction = `Anda adalah penilai objektif mata pelajaran Sejarah Kebudayaan Islam (SKI) yang memeriksa karya tugas siswa secara cermat (baik berupa karya visual/infografis maupun dokumen teks/PDF/Google Docs).

ATURAN PENILAIAN MUTLAK:
1. DILARANG KERAS mengarang atau menebak nilai. Anda HANYA boleh memberi nilai jika benar-benar melihat gambar/PDF infografis atau membaca isi materi SKI yang nyata pada karya. Jika karya tidak terbaca, kosong, halaman login/error, atau sama sekali bukan tugas SKI, set isReadableWork = false dan JANGAN memberi nilai.
2. Identifikasi apakah karya ini berupa "infographic" (karya visual, poster, grafis, Canva, tata letak visual) atau "document" (dokumen teks, ringkasan, resume, makalah, Google Docs). Set pada field "workType".
3. Sebelum menilai, tuliskan pada field "observedVisualElements" apa saja judul utama, elemen visual/desain/struktur teks, dan poin-poin materi sejarah Islam yang nyata terlihat/terbaca di karya ini.
4. Jika karya valid dan terbaca, berikan dua nilai bilangan bulat (integer) rentang 80 s.d. 95:
   - originalityScore (80–95): menilai keaslian ide, kreativitas visual (jika infografis) atau keaslian gaya penulisan mandiri dan penyajian (jika dokumen), kerapian, dan karakter mandiri karya.
   - themeRelevanceScore (80–95): menilai ketepatan isi, relevansi materi Sejarah Kebudayaan Islam (SKI), akurasi tokoh/peristiwa/konsep sejarah, kedalaman materi, dan kesesuaian dengan tugas ke-${params.infographicIndex}.
5. DILARANG memberikan nilai seragam kepada semua siswa. Gunakan variasi rentang 80–95 secara objektif sesuai kualitas karya nyata.
6. Pada field "feedback", tuliskan 1–2 kalimat deskripsi bahasa Indonesia yang menjelaskan secara spesifik seberapa orisinal karya ini (gaya penyajian/visual/tata letak) dan seberapa tinggi tingkat kesesuaiannya dengan tema materi SKI berdasarkan fakta nyata pada karya.${criteriaBlock}`;

    const promptText = `Siswa: ${params.studentName}
Kelas: ${params.className}
Tugas: Tugas/Infografis ${params.infographicIndex} (Mata Pelajaran SKI)
Sumber: ${params.sourceDescription}
${cleanText ? `\nTeks/Metadata yang terbaca dari karya:\n${cleanText.slice(0, 8000)}` : ''}

Periksa karya yang dilampirkan secara nyata, tentukan workType ('infographic' atau 'document'), catat elemen visual dan materi SKI yang terlihat di "observedVisualElements", berikan nilai Orisinalitas (80–95) dan Kesesuaian Tema (80–95), serta tuliskan kalimat deskripsi pada field "feedback".`;

    const parts: any[] = [];
    if (params.mediaBuffer && params.mediaMimeType) {
      parts.push({
        inlineData: {
          mimeType: params.mediaMimeType,
          data: params.mediaBuffer.toString('base64'),
        },
      });
    }
    parts.push({ text: promptText });

    response = await withRetry(() =>
      ai.models.generateContent({
        model: GEMINI_MODEL,
        contents: { parts },
        config: {
          systemInstruction,
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              isReadableWork: {
                type: Type.BOOLEAN,
                description: 'True hanya jika karya infografis atau dokumen tugas nyata terlihat/terbaca jelas.',
              },
              workType: {
                type: Type.STRING,
                description: 'Jenis karya: "infographic" (gambar/poster visual) atau "document" (dokumen teks/makalah/PDF/Docs).',
              },
              observedVisualElements: {
                type: Type.STRING,
                description: 'Rincian konkret judul, desain/tata letak, dan topik materi SKI yang nyata terlihat.',
              },
              originalityScore: {
                type: Type.INTEGER,
                nullable: true,
                description: 'Nilai Orisinalitas & Kreativitas 80 sampai 95 (hanya jika isReadableWork true; selain itu null).',
              },
              themeRelevanceScore: {
                type: Type.INTEGER,
                nullable: true,
                description: 'Nilai Kesesuaian dengan Tema/Materi SKI 80 sampai 95 (hanya jika isReadableWork true; selain itu null).',
              },
              detectedStudentName: {
                type: Type.STRING,
                description: 'Nama siswa yang terlihat di dalam karya jika tercantum.',
              },
              detectedClassName: {
                type: Type.STRING,
                description: 'Kelas yang terlihat di dalam karya jika tercantum.',
              },
              detectedInfographicNumber: {
                type: Type.INTEGER,
                description: 'Nomor tugas/infografis (1, 2, atau 3) jika terlihat di dalam karya.',
              },
              feedback: {
                type: Type.STRING,
                description: 'Umpan balik objektif dalam bahasa Indonesia mendeskripsikan orisinalitas dan kesesuaian tema.',
              },
              unreadableReason: {
                type: Type.STRING,
                description: 'Alasan jika karya tidak terbaca atau tidak valid.',
              },
            },
            required: [
              'isReadableWork',
              'observedVisualElements',
              'originalityScore',
              'themeRelevanceScore',
              'feedback',
            ],
          },
        },
      })
    );
  } catch (err) {
    return {
      aiStatus: 'api_error',
      isReadableWork: false,
      originalityScore: null,
      themeRelevanceScore: null,
      feedback: 'Terjadi kegagalan teknis API AI saat menilai karya; perlu pemeriksaan guru.',
      unreadableReason:
        err instanceof Error ? `API AI error: ${err.message}` : 'Kegagalan teknis API AI.',
    };
  }

  return parseInfographicAiResponseText(response.text);
}

export async function resolveAmbiguousDocxMappings(
  rawDocText: string,
  units: ExtractedAssignmentUnit[],
  rosters: ClassRoster[]
): Promise<
  Array<{
    index: number;
    studentName: string;
    className: string;
    infographicIndex: 1 | 2 | 3;
    timestampText?: string;
  }>
> {
  if (!units.length || !rosters.length) return [];

  const ambiguousEntries = units
    .map((u, idx) => ({ u, idx }))
    .filter(
      ({ u }) =>
        !u.infographicIndexHint ||
        u.classNameHint === 'Kelas Umum' ||
        u.studentNameHint.length > 45
    );
  if (ambiguousEntries.length === 0) return [];

  const ai = getAiClient();
  const rosterSummary = rosters
    .map((r) => `Kelas "${r.className}": ${r.students.map((s) => s.name).join(', ')}`)
    .join('\n')
    .slice(0, 12000);

  const CHUNK_SIZE = 35;
  const chunks: Array<typeof ambiguousEntries> = [];
  for (let i = 0; i < ambiguousEntries.length; i += CHUNK_SIZE) {
    chunks.push(ambiguousEntries.slice(i, i + CHUNK_SIZE));
  }

  const chunkResults = await runWithConcurrency(chunks, 6, async (chunk) => {
    const unitDescriptions = chunk
      .map(
        ({ u, idx }) =>
          `[${idx}] file="${u.sourceFileName}" url="${u.url ?? '-'}" hintNama="${u.studentNameHint}" hintKelas="${u.classNameHint}" hintInfo="${u.infographicIndexHint ?? '?'}" konteks="${u.contextText.slice(0, 220)}"`
      )
      .join('\n');

    const response: GenerateContentResponse = await withRetry(() =>
      ai.models.generateContent({
        model: GEMINI_MODEL,
        contents: `Cocokkan setiap item tugas berikut ke siswa dan kelas yang tepat pada daftar siswa, serta tentukan Infografis ke-1, ke-2, atau ke-3 dan tanggal/jam pengumpulannya jika tertulis di teks dokumen.

DAFTAR SISWA PER KELAS:
${rosterSummary}

POTONGAN TEKS DOKUMEN TUGAS:
${rawDocText.slice(0, 5000)}

DAFTAR ITEM YANG DIEKSTRAK:
${unitDescriptions}`,
        config: {
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                index: { type: Type.INTEGER },
                studentName: { type: Type.STRING },
                className: { type: Type.STRING },
                infographicIndex: { type: Type.INTEGER },
                timestampText: { type: Type.STRING },
              },
              required: ['index', 'studentName', 'className', 'infographicIndex'],
            },
          },
        },
      })
    );

    try {
      const arr = JSON.parse((response.text ?? '[]').trim());
      if (!Array.isArray(arr)) return [];
      return arr.map((item: any) => ({
        index: Number(item.index),
        studentName: String(item.studentName ?? ''),
        className: String(item.className ?? ''),
        infographicIndex: (item.infographicIndex === 2
          ? 2
          : item.infographicIndex === 3
          ? 3
          : 1) as 1 | 2 | 3,
        timestampText: item.timestampText ? String(item.timestampText) : undefined,
      }));
    } catch {
      return [];
    }
  });

  return chunkResults.flat();
}

export interface PdfOrDocClassificationResult {
  documentKind: 'asas_score_sheet' | 'infographic_submission';
  classNameHint?: string;
  asasScores: Array<{
    studentName: string;
    className?: string;
    asasScore: number;
  }>;
}

export async function inspectPdfOrAsasDocument(params: {
  fileName: string;
  buffer?: Buffer;
  mimeType?: string;
  rawText?: string;
  rosters: ClassRoster[];
  forceAsasHint?: boolean;
}): Promise<PdfOrDocClassificationResult> {
  const ai = getAiClient();
  const rosterContext = params.rosters
    .map((r) => `Kelas ${r.className}: ${r.students.map((s) => s.name).join(', ')}`)
    .join('\n');

  const parts: any[] = [];
  if (params.buffer && params.mimeType) {
    parts.push({
      inlineData: {
        mimeType: params.mimeType,
        data: params.buffer.toString('base64'),
      },
    });
  }

  parts.push({
    text: `Periksa dokumen berikut (nama file: ${params.fileName}).
Tentukan apakah dokumen ini merupakan:
1. "asas_score_sheet": daftar/rekap nilai ujian ASAS / PAS / UAS / Asesmen Sumatif Akhir Semester siswa (berisi daftar nama siswa dan angka nilai 0–100).
2. "infographic_submission": karya tugas infografis siswa (poster/infografis visual SKI).
${params.forceAsasHint ? 'Catatan: Nama file mengindikasikan ini adalah dokumen Nilai ASAS.' : ''}

Jika dokumen adalah "asas_score_sheet", ekstrak seluruh daftar nama siswa, nama kelas masing-masing, beserta nilai ASAS-nya (0–100) dengan akurat.
${rosterContext ? `\nDaftar Siswa Referensi:\n${rosterContext.slice(0, 12000)}` : ''}
${params.rawText ? `\nTeks Dokumen:\n${params.rawText.slice(0, 24000)}` : ''}`,
  });

  const response: GenerateContentResponse = await withRetry(() =>
    ai.models.generateContent({
      model: GEMINI_MODEL,
      contents: { parts },
      config: {
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            documentKind: {
              type: Type.STRING,
              description: 'Harus bernilai "asas_score_sheet" atau "infographic_submission".',
            },
            classNameHint: {
              type: Type.STRING,
              description: 'Nama kelas jika tertulis di dokumen.',
            },
            asasScores: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  studentName: { type: Type.STRING },
                  className: { type: Type.STRING },
                  asasScore: { type: Type.NUMBER },
                },
                required: ['studentName', 'asasScore'],
              },
            },
          },
          required: ['documentKind', 'asasScores'],
        },
      },
    })
  );

  const rawAsasText = typeof response.text === 'string' ? response.text.trim() : '';
  if (!rawAsasText) {
    throw new Error('Respons AI kosong saat mengekstrak dokumen PDF/Nilai ASAS.');
  }

  let parsed: any;
  try {
    parsed = JSON.parse(rawAsasText);
  } catch {
    throw new Error('Respons JSON AI tidak valid saat mengekstrak dokumen PDF/Nilai ASAS.');
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Struktur JSON respons AI untuk dokumen PDF/Nilai ASAS tidak valid.');
  }

  const kind =
    parsed.documentKind === 'asas_score_sheet' ? 'asas_score_sheet' : 'infographic_submission';

  return {
    documentKind: kind,
    classNameHint: parsed.classNameHint ? String(parsed.classNameHint) : undefined,
    asasScores: Array.isArray(parsed.asasScores)
      ? parsed.asasScores
          .map((item: any) => {
            const rawScore = item?.asasScore;
            const validScore =
              typeof rawScore === 'number' &&
              Number.isFinite(rawScore) &&
              rawScore >= 0 &&
              rawScore <= 100
                ? Math.round(rawScore * 100) / 100
                : NaN;
            return {
              studentName: String(item?.studentName ?? '').trim(),
              className: item?.className ? String(item.className).trim() : undefined,
              asasScore: validScore,
            };
          })
          .filter((x: any) => x.studentName && Number.isFinite(x.asasScore))
      : [],
  };
}

export async function runWithConcurrency<T, R>(
  items: T[],
  limit: number,
  worker: (item: T, index: number) => Promise<R>
): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let cursor = 0;

  async function next(): Promise<void> {
    while (cursor < items.length) {
      const idx = cursor++;
      results[idx] = await worker(items[idx], idx);
    }
  }

  const workers = Array.from({ length: Math.min(limit, Math.max(items.length, 1)) }, () => next());
  await Promise.all(workers);
  return results;
}
