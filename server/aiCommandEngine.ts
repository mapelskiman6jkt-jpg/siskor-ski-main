import { Type } from '@google/genai';
import type { ClassAssessment, StudentGradeRow } from '../shared/types.ts';
import { executeGeminiWithRotation, AllKeysExhaustedError } from './geminiKeyManager.ts';

const GEMINI_MODEL = 'gemini-3.5-flash-lite';

export interface AiCommandRequest {
  commandText: string;
  classAssessment: ClassAssessment;
}

export interface StudentRowUpdatePatch {
  studentName: string;
  inf1Score?: number | null;
  inf2Score?: number | null;
  inf3Score?: number | null;
  atsScore?: number | null;
  asasScore?: number | null;
  infographicDescription?: string;
  feedbackNote?: string;
}

export interface AiCommandResult {
  message: string;
  updatedAssessment: ClassAssessment;
  modifiedCount: number;
}

export async function processTeacherAiCommand(
  req: AiCommandRequest
): Promise<AiCommandResult> {
  const { commandText, classAssessment } = req;
  if (!commandText || !commandText.trim()) {
    throw new Error('Instruksi perintah AI tidak boleh kosong.');
  }

  const studentSummaryList = classAssessment.students.map((st) => ({
    no: st.no,
    name: st.name,
    nis: st.nis || '-',
    inf1Score: st.inf1Score,
    inf2Score: st.inf2Score,
    inf3Score: st.inf3Score,
    atsScore: st.atsScore,
    asasScore: st.asasScore,
    raportAverage: st.raportAverage,
    description: st.infographicDescription || '',
  }));

  const systemInstruction = `
Anda adalah Asisten AI Kurikulum & Penilaian Madrasah/Sekolah yang cerdas dan fleksibel.
Tugas Anda adalah membaca instruksi bebas (natural language command) dari guru untuk kelas ${classAssessment.className}, lalu menerapkan modifikasi, penyesuaian nilai (0-100), catatan, atau filter secara akurat pada daftar siswa.

Format JSON yang WAJIB dikembalikan:
{
  "message": "Ringkasan tindakan yang dilakukan dalam Bahasa Indonesia yang ramah",
  "updates": [
    {
      "studentName": "Nama Siswa yang persis sesuai daftar",
      "inf1Score": 85 (atau null jika tidak diubah),
      "inf2Score": null,
      "inf3Score": null,
      "atsScore": null,
      "asasScore": null,
      "infographicDescription": "Catatan atau keterangan baru",
      "feedbackNote": "Catatan evaluasi"
    }
  ]
}
Catatan: Hanya sertakan siswa yang mengalami perubahan atau penambahan nilai/catatan. Jika seluruh kelas atau kelompok siswa tertentu yang diberi perlakuan (misalnya menaikkan nilai infografis 1 sebesar 5 poin untuk yang di bawah 75, atau memberikan catatan khusus), sesuaikan dengan bijak dan objektif.
`;

  const prompt = `
Instruksi Guru: "${commandText.trim()}"

Daftar Siswa Kelas ${classAssessment.className}:
${JSON.stringify(studentSummaryList, null, 2)}
`;

  try {
    const response = await executeGeminiWithRotation(async (client) => {
      return client.models.generateContent({
        model: GEMINI_MODEL,
        contents: prompt,
        config: {
          systemInstruction,
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              message: { type: Type.STRING },
              updates: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    studentName: { type: Type.STRING },
                    inf1Score: { type: Type.NUMBER, nullable: true },
                    inf2Score: { type: Type.NUMBER, nullable: true },
                    inf3Score: { type: Type.NUMBER, nullable: true },
                    atsScore: { type: Type.NUMBER, nullable: true },
                    asasScore: { type: Type.NUMBER, nullable: true },
                    infographicDescription: { type: Type.STRING, nullable: true },
                    feedbackNote: { type: Type.STRING, nullable: true },
                  },
                  required: ['studentName'],
                },
              },
            },
            required: ['message', 'updates'],
          },
        },
      });
    });

    const rawText = response.text;
    if (!rawText) {
      throw new Error('Respons AI kosong.');
    }

    const parsed = JSON.parse(rawText) as {
      message?: string;
      updates?: StudentRowUpdatePatch[];
    };

    const updates = Array.isArray(parsed.updates) ? parsed.updates : [];
    const updatedStudents = classAssessment.students.map((st) => {
      const match = updates.find(
        (u) => u.studentName && u.studentName.trim().toLowerCase() === st.name.toLowerCase()
      );
      if (!match) return st;

      const inf1 = match.inf1Score !== undefined && match.inf1Score !== null ? Number(match.inf1Score) : st.inf1Score;
      const inf2 = match.inf2Score !== undefined && match.inf2Score !== null ? Number(match.inf2Score) : st.inf2Score;
      const inf3 = match.inf3Score !== undefined && match.inf3Score !== null ? Number(match.inf3Score) : st.inf3Score;
      const ats = match.atsScore !== undefined && match.atsScore !== null ? Number(match.atsScore) : st.atsScore;
      const asas = match.asasScore !== undefined && match.asasScore !== null ? Number(match.asasScore) : st.asasScore;

      // Recalculate ATS and raport average
      const validInfScores = [inf1, inf2, inf3].filter((v): v is number => v !== null && Number.isFinite(v));
      const computedAts =
        validInfScores.length > 0
          ? Math.round((validInfScores.reduce((a, b) => a + b, 0) / validInfScores.length) * 100) / 100
          : ats;

      const validAts = computedAts !== null && Number.isFinite(computedAts) ? computedAts : null;
      const validAsas = asas !== null && Number.isFinite(asas) ? asas : null;

      let raportAverage: number | null = null;
      if (validAts !== null && validAsas !== null) {
        raportAverage = Math.round(((validAts + validAsas) / 2) * 100) / 100;
      } else {
        raportAverage = validAsas ?? validAts ?? null;
      }

      return {
        ...st,
        inf1Score: inf1 !== null && Number.isFinite(inf1) ? Math.round(inf1 * 100) / 100 : null,
        inf2Score: inf2 !== null && Number.isFinite(inf2) ? Math.round(inf2 * 100) / 100 : null,
        inf3Score: inf3 !== null && Number.isFinite(inf3) ? Math.round(inf3 * 100) / 100 : null,
        atsScore: validAts,
        asasScore: validAsas,
        raportAverage,
        infographicDescription:
          match.infographicDescription !== undefined
            ? match.infographicDescription
            : st.infographicDescription,
      };
    });

    const modifiedCount = updates.length;
    const finalMessage = parsed.message || `Berhasil memperbarui ${modifiedCount} siswa berdasarkan perintah AI.`;

    const updatedAssessment: ClassAssessment = {
      ...classAssessment,
      students: updatedStudents,
      updatedAtWIB: new Date().toLocaleString('id-ID', { timeZone: 'Asia/Jakarta' }) + ' WIB',
    };

    return {
      message: finalMessage,
      updatedAssessment,
      modifiedCount,
    };
  } catch (err: any) {
    if (err instanceof AllKeysExhaustedError) {
      throw err;
    }
    throw new Error(`Gagal memproses perintah AI: ${err?.message || 'Error AI'}`);
  }
}
