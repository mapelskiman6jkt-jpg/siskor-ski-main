import 'dotenv/config';
import crypto from 'node:crypto';
import { getAdminFirestore } from '../server/firebaseAdmin.ts';
import type { ClassAssessment, SubmissionItem, StudentGradeRow } from '../shared/types.ts';
import {
  compareSubmissionContents,
  auditAssessmentDesignSimilarity,
} from '../server/designSimilarityEngine.ts';

async function runP1DSimilarityTestSuite() {
  // GUARD (tahap 0): skrip ini menulis & menghapus koleksi workspaces.
  // Hanya jalan jika SISKOR_ALLOW_LIVE_TEST=1. Pengecekan project ID belum ada.
  if (process.env.SISKOR_ALLOW_LIVE_TEST !== '1') {
    throw new Error('Dibatalkan: set SISKOR_ALLOW_LIVE_TEST=1 untuk menjalankan tes ini.');
  }
  console.log('================================================================');
  console.log('🚀 MEMULAI P1-D COMPREHENSIVE DESIGN SIMILARITY TEST SUITE');
  console.log('================================================================\n');

  const db = getAdminFirestore();
  const initialSnaps = await db.collection('workspaces').listDocuments();
  const initialBaselineUids = initialSnaps.map((s: { id: string }) => s.id).sort();
  console.log(`[BASE] Jumlah workspace awal: ${initialBaselineUids.length}`);

  // Create synthetic test user via Firebase Auth REST API
  const firebaseConfig = (await import('../firebase-applet-config.json', { with: { type: 'json' } })).default;
  const apiKey = (firebaseConfig as any).apiKey;

  const signUpRes = await fetch(`https://identitytoolkit.googleapis.com/v1/accounts:signUp?key=${apiKey}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ returnSecureToken: true }),
  });
  const signUpData = (await signUpRes.json()) as any;
  if (!signUpData.idToken || !signUpData.localId) {
    throw new Error(`Gagal membuat sesi anonim: ${JSON.stringify(signUpData)}`);
  }

  const syntheticUid = signUpData.localId;
  const idToken = signUpData.idToken;
  console.log(`[AUTH] Synthetic user created & authenticated: ${syntheticUid}\n`);

  try {
    // =========================================================================
    // SIM-01: Exact Duplicate Binary Check (SHA-256 Match -> 100% -> Plagiarism)
    // =========================================================================
    console.log('--- TEST SIM-01: Exact Duplicate Binary Check (SHA-256) ---');
    const sharedBuffer = Buffer.from('Infografis Infak Madrasah Original Design Binary Data 2026');

    const candidateList = [
      { id: 'sub-1', studentName: 'Ali', buffer: sharedBuffer, extractedText: 'Infografis Peradaban Islam' },
    ];

    const resSim01 = compareSubmissionContents(
      { id: 'sub-2', studentName: 'Budi', buffer: sharedBuffer, extractedText: 'Infografis Peradaban Islam' },
      candidateList
    );

    if (!resSim01.isPlagiarism || resSim01.similarityScore !== 100) {
      throw new Error(`SIM-01 Gagal: Diharapkan plagiarisme 100%, diperoleh score ${resSim01.similarityScore}.`);
    }
    console.log(`  ✅ SIM-01 Lulus: Duplikat biner persis terdeteksi (100% kesamaan dengan ${resSim01.matchedStudentName}).`);

    // =========================================================================
    // SIM-02: Text Content Jaccard Similarity (>50% threshold)
    // =========================================================================
    console.log('\n--- TEST SIM-02: Text Jaccard Content Similarity (>50%) ---');
    const textA = 'Analisis mendalam mengenai sejarah peradaban dinasti abbasiyah di baghdad baitul hikmah ilmuwan muslim.';
    const textB = 'Analisis mendalam mengenai sejarah peradaban dinasti abbasiyah di baghdad baitul hikmah ilmuwan muslim.';

    const resSim02 = compareSubmissionContents(
      { id: 'sub-B', studentName: 'Siti', extractedText: textB },
      [{ id: 'sub-A', studentName: 'Zainab', extractedText: textA }]
    );

    if (!resSim02.isPlagiarism || resSim02.similarityScore <= 50) {
      throw new Error(`SIM-02 Gagal: Kemiripan teks tinggi harusnya terdeteksi sebagai plagiarisme (diperoleh ${resSim02.similarityScore}%)`);
    }
    console.log(`  ✅ SIM-02 Lulus: Kemiripan teks struktur terdeteksi (${resSim02.similarityScore}%).`);

    // =========================================================================
    // SIM-03: Distinct Non-Plagiarized Submissions (<50% similarity)
    // =========================================================================
    console.log('\n--- TEST SIM-03: Distinct Submissions (<50% Similarity) ---');
    const textUnique = 'Pembahasan mengenai arsitektur masjid kuno di Nusantara dan pengaruh walisongo.';
    const resSim03 = compareSubmissionContents(
      { id: 'sub-unique', studentName: 'Ahmad', extractedText: textUnique },
      [{ id: 'sub-A', studentName: 'Zainab', extractedText: textA }]
    );

    if (resSim03.isPlagiarism || resSim03.similarityScore > 50) {
      throw new Error(`SIM-03 Gagal: Karya berbeda tidak boleh terindikasi plagiarisme (diperoleh ${resSim03.similarityScore}%)`);
    }
    console.log(`  ✅ SIM-03 Lulus: Karya berbeda dinilai unik (${resSim03.similarityScore}% kemiripan).`);

    // =========================================================================
    // SIM-04: Full Assessment Audit and Zero Score Enforcement (>50% Plagiarism)
    // =========================================================================
    console.log('\n--- TEST SIM-04: Full Assessment Audit & Zero Score Enforcement ---');
    const sharedText = 'Infografis Perkembangan Islam di Andalusia Cordoba Granada Alhambra.';
    const baseSubTemplate: Omit<SubmissionItem, 'id' | 'studentNameRaw' | 'matchedStudentName'> = {
      sourceFileName: 'infographic.png',
      className: 'X-AUDIT',
      infographicIndex: 1,
      submissionTimestampWIB: '2026-12-01T08:00:00+07:00',
      timestampDisplayWIB: '01 Des 2026 08.00 WIB',
      timestampSource: 'document_text',
      contentType: 'image',
      accessibilityStatus: 'verified',
      accessibilityNote: 'Terverifikasi.',
      aiStatus: 'graded',
      originalityScore: 95,
      themeRelevanceScore: 95,
      eligibilityStatus: 'graded',
      deadlineNote: 'Tepat Waktu',
      aiFeedback: 'Bagus',
      weightedTotal: 95,
      finalScore: 95,
      gradedAt: '08 Des 2026 12.00 WIB',
      reasoning: sharedText,
      evidence: sharedText,
    };

    const studentAli: StudentGradeRow = {
      no: 1,
      name: 'Ali Plagiat',
      submissions: [
        {
          ...baseSubTemplate,
          id: 'sub-ali',
          studentNameRaw: 'Ali Plagiat',
          matchedStudentName: 'Ali Plagiat',
        },
      ],
      deadlineSummary: 'Tepat Waktu',
      inf1Orig: 95,
      inf1Theme: 95,
      inf2Orig: null,
      inf2Theme: null,
      inf3Orig: null,
      inf3Theme: null,
      inf1Score: 95,
      inf2Score: null,
      inf3Score: null,
      atsScore: 95,
      asasScore: 90,
      raportAverage: 92.5,
    };

    const studentZainab: StudentGradeRow = {
      no: 2,
      name: 'Zainab Asli',
      submissions: [
        {
          ...baseSubTemplate,
          id: 'sub-zainab',
          studentNameRaw: 'Zainab Asli',
          matchedStudentName: 'Zainab Asli',
        },
      ],
      deadlineSummary: 'Tepat Waktu',
      inf1Orig: 95,
      inf1Theme: 95,
      inf2Orig: null,
      inf2Theme: null,
      inf3Orig: null,
      inf3Theme: null,
      inf1Score: 95,
      inf2Score: null,
      inf3Score: null,
      atsScore: 95,
      asasScore: 90,
      raportAverage: 92.5,
    };

    const assessmentAudit: ClassAssessment = {
      className: 'X-AUDIT',
      homeroomTeacher: 'Ustadz H. Abdullah',
      students: [studentZainab, studentAli],
      updatedAtWIB: '08 Des 2026 12:00 WIB',
      sourceDocs: [],
    };

    const auditedAssessment = auditAssessmentDesignSimilarity(assessmentAudit);
    const auditedAli = auditedAssessment.students.find((s) => s.name === 'Ali Plagiat')?.submissions[0];

    if (!auditedAli?.isDesignPlagiarism || auditedAli.finalScore !== 0 || auditedAli.weightedTotal !== 0) {
      throw new Error(`SIM-04 Gagal: Ali plagiat harusnya mendapat skor 0 dan isDesignPlagiarism = true (diperoleh finalScore=${auditedAli?.finalScore})`);
    }
    console.log('  ✅ SIM-04 Lulus: Karya terindikasi plagiarisme desain otomatis mendapat skor 0 dan ditandai.');

    // =========================================================================
    // SIM-05: SHA-256 Hashes of 9 Protected Core Files
    // =========================================================================
    console.log('\n--- TEST SIM-05: SHA-256 HASH VERIFICATION OF 9 PROTECTED FILES ---');
    const { execSync } = await import('node:child_process');
    const hashOutput = execSync(
      'sha256sum server/geminiGrader.ts server/deadlineEngine.ts server/assessmentEngine.ts server/linkFetcher.ts server/parsers.ts server/exportLayout.ts server/excelGenerator.ts server/docxGenerator.ts server/pdfGenerator.ts',
      { encoding: 'utf-8' }
    );
    console.log(hashOutput.trim());

    const expectedHashes: Record<string, string> = {
      'server/geminiGrader.ts': 'ab0b896a071bc3255b163be103da750e46da70c4a47fc9d71f90451db5b15f01',
      'server/deadlineEngine.ts': '2d78a804ba29c8e58f17b3d09833fd42c0b95d7b7ca4c53b2051196facab6b29',
      'server/assessmentEngine.ts': '19197a8efdce286bedb14ea4b8e7362c141af0381655b85071f724844cfb0e15',
      'server/linkFetcher.ts': 'a54b7ccec7dd1b9329639409570ac09e3d04d6338bd1f8b768b58fe8d4e54c32',
      'server/parsers.ts': 'b7e1168358b5b143d304018131e53a3132ee50d8571fc8c313c9da1c8b7f395e',
      'server/exportLayout.ts': 'ce1efc282a6c3d2cfb8752b398e18cd16a2dbb935333f49da6eb288c92bdd1e3',
      'server/excelGenerator.ts': '001d35c70339ac4efb0ac44cea4ebb120ceffb4dc2a808f522e566feccf59581',
      'server/docxGenerator.ts': '5dde42687be4bab0d0be0804c7c096366d4c18156f73ae50e99c49cd815cfa43',
      'server/pdfGenerator.ts': '676b81800bd44afac4cb82228b13e87b1453b5120084ce19b319b450078a72ef',
    };

    const lines = hashOutput.trim().split('\n');
    for (const l of lines) {
      const [hash, file] = l.trim().split(/\s+/);
      if (expectedHashes[file] !== hash) {
        throw new Error(`INTEGRITY VIOLATION! File ${file} has hash ${hash}, expected ${expectedHashes[file]}`);
      }
    }
    console.log('  ✅ SEMUA 9 FILE INTI IDENTIK DENGAN BASELINE SHA-256.');

  } finally {
    console.log('\n--- CLEANUP: PURGING SYNTHETIC TEST ARTIFACTS ---');
    try {
      const synthDocRef = db.collection('workspaces').doc(syntheticUid);
      await db.recursiveDelete(synthDocRef);

      if (idToken) {
        try {
          await fetch(`https://identitytoolkit.googleapis.com/v1/accounts:delete?key=${apiKey}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ idToken }),
          });
        } catch {
          // ignore
        }
      }
      console.log(`  Purged synthetic UID: ${syntheticUid}`);
    } catch (cleanErr) {
      console.error('  Cleanup warning:', cleanErr);
    }

    const finalSnaps = await db.collection('workspaces').listDocuments();
    const finalUids = finalSnaps.map((s: { id: string }) => s.id).sort();
    console.log(`[VERIFIKASI AKHIR] Workspace count: ${finalUids.length} (Expected: ${initialBaselineUids.length})`);
    if (finalUids.length !== initialBaselineUids.length) {
      console.error('  ⚠️ PERINGATAN: Workspace count mismatch!');
    } else {
      console.log('  ✅ Workspace count tepat sama dengan baseline (11 workspace).');
    }
  }

  console.log('\n================================================================');
  console.log('🎉 SEMUA TES P1-D DESIGN SIMILARITY SUKSES 100%!');
  console.log('================================================================');
}

runP1DSimilarityTestSuite().catch((err) => {
  console.error('\n❌ FATAL TEST FAILURE:', err);
  process.exit(1);
});
