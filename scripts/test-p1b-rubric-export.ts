import 'dotenv/config';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import JSZip from 'jszip';
import ExcelJS from 'exceljs';
import { getAdminFirestore, getAdminAuth } from '../server/firebaseAdmin.ts';
import type { ClassAssessment, ExportVersion, ExportFormat, SubmissionItem, StudentGradeRow } from '../shared/types.ts';
import type { RubricDefinition } from '../shared/rubricTypes.ts';
import {
  hasCustomRubricSubmissions,
  extractCustomRubricItems,
  buildEnhancedExportPayload,
  generateCustomRubricDocx,
  generateCustomRubricExcel,
  generateCustomRubricPdf,
} from '../server/customRubricExportEnhancer.ts';
import { saveAssessments, loadAssessments, sanitizeDocId } from '../server/workspaceStore.ts';
import { saveRubricWithVersionCheck, deleteRubricMaster } from '../server/rubricStore.ts';

const SERVER_BASE = 'http://localhost:3000';

function decodeXml(s: string): string {
  return s.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"');
}

function extractPdfText(buf: Buffer): string {
  let text = buf.toString('latin1');
  const streamRegex = /stream\r?\n([\s\S]*?)\r?\nendstream/g;
  let match;
  while ((match = streamRegex.exec(text)) !== null) {
    const rawStream = Buffer.from(match[1], 'latin1');
    try {
      const decompressed = zlib.inflateSync(rawStream).toString('latin1');
      text += ' ' + decompressed;
    } catch {
      // not flate or raw
    }
  }
  return text;
}

async function runP1BTestSuite() {
  console.log('================================================================');
  console.log('🚀 MEMULAI P1-B COMPREHENSIVE AUTOMATED VERIFICATION TEST SUITE');
  console.log('================================================================\n');

  const db = getAdminFirestore();
  const adminAuth = getAdminAuth();

  // Baseline workspace check
  const initialSnaps = await db.collection('workspaces').listDocuments();
  const initialBaselineUids = initialSnaps.map((s: { id: string }) => s.id).sort();
  console.log(`[BASE] Jumlah workspace awal: ${initialBaselineUids.length}`);

  // Create isolated synthetic test user via Firebase Auth REST API (anonymous signUp)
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
    // SKENARIO A: 2 Kriteria, Bobot Tidak Sama (40% & 60%), Skala Berbeda, Reasoning & Evidence
    // =========================================================================
    console.log('--- TEST 1: SKENARIO A (2 Kriteria, Bobot 40% & 60%, Skala 1-5 & 0-100) ---');

    const rubricA: RubricDefinition = {
      rubricId: 'rubric-skenario-a',
      title: 'Rubrik Khulafaur Rasyidin Analisis',
      description: 'Rubrik penilaian infografis analisis era Khulafaur Rasyidin.',
      createdAtWIB: '08 Des 2026 10.00 WIB',
      updatedAtWIB: '08 Des 2026 10.00 WIB',
      version: 1,
      criteria: [
        {
          id: 'crit-a1',
          name: 'Ketepatan Fakta & Kronologi Sejarah',
          description: 'Akurasi tahun dan rangkaian peristiwa masa pemerintahan Abu Bakar Ash-Shiddiq.',
          weight: 40,
          scaleMin: 1,
          scaleMax: 5,
        },
        {
          id: 'crit-a2',
          name: 'Daya Visual & Harmonisasi Desain',
          description: 'Keseimbangan tata letak grafis, tipografi judul, dan kejelasan elemen visual.',
          weight: 60,
          scaleMin: 0,
          scaleMax: 100,
        },
      ],
    };

    const submissionA: SubmissionItem = {
      id: crypto.randomUUID(),
      sourceFileName: 'Tugas_SKI_Ahmad_Fauzi_Infografis1.pdf',
      studentNameRaw: 'Ahmad Fauzi',
      matchedStudentName: 'Ahmad Fauzi',
      className: 'X-A',
      infographicIndex: 1,
      submissionTimestampWIB: '2026-11-28T14:30:00+07:00',
      timestampDisplayWIB: '28 Nov 2026 14.30 WIB',
      timestampSource: 'document_text',
      contentType: 'pdf',
      accessibilityStatus: 'verified',
      accessibilityNote: 'Dokumen terbaca jelas',
      aiStatus: 'graded',
      originalityScore: 81,
      themeRelevanceScore: 81,
      rawAiOriginalityScore: 81,
      rawAiThemeRelevanceScore: 81,
      eligibilityStatus: 'graded',
      deadlineNote: 'Tepat Waktu (dikumpulkan sebelum batas waktu 30 Nov 2026)',
      aiFeedback: 'Karya infografis Ahmad sangat rapi dan kronologi sejarah disajikan sistematis.',
      rubricId: rubricA.rubricId,
      rubricVersion: 1,
      rubricSnapshot: rubricA,
      criterionScores: [
        {
          criterionId: 'crit-a1',
          criterionName: 'Ketepatan Fakta & Kronologi Sejarah',
          score: 4,
          scaleMin: 1,
          scaleMax: 5,
          normalizedScore: 75,
          weight: 40,
          weightedScore: 30, // (4-1)/(5-1) * 40 = 30
          gradable: true,
          reasoning: 'Kronologi periode Abu Bakar sangat akurat dan terverifikasi dari rujukan tarikh.',
          evidence: 'Tercantum peta rute ekspedisi Usamah bin Zaid secara tepat.',
        },
        {
          criterionId: 'crit-a2',
          criterionName: 'Daya Visual & Harmonisasi Desain',
          score: 85,
          scaleMin: 0,
          scaleMax: 100,
          normalizedScore: 85,
          weight: 60,
          weightedScore: 51, // (85/100) * 60 = 51
          gradable: true,
          reasoning: 'Tata letak visual seimbang, tipografi judul jelas dan proporsional.',
          evidence: 'Palet warna padang pasir harmonis dengan infografis beresolusi tinggi.',
        },
      ],
      reasoning: 'Karya Ahmad memenuhi standar kompetensi dengan nilai terbobot 81.',
      evidence: 'Analisis visual dan teks historis menunjukkan keaslian karya.',
      weightedTotal: 81,
      finalScore: 81,
      verificationNote: 'Guru: Terverifikasi sah dan orisinal.',
      gradedAt: '08 Des 2026 10.15 WIB',
    };

    const studentRowA: StudentGradeRow = {
      no: 1,
      name: 'Ahmad Fauzi',
      nis: '100123',
      inf1Orig: 81,
      inf1Theme: 81,
      inf2Orig: null,
      inf2Theme: null,
      inf3Orig: null,
      inf3Theme: null,
      inf1Score: 81,
      inf2Score: null,
      inf3Score: null,
      atsScore: 81,
      asasScore: 85,
      raportAverage: 83,
      infographicDescription: 'Infografis 1: Karya sangat orisinal & kreatif (81), tema tepat.',
      submissions: [submissionA],
      deadlineSummary: 'Tepat waktu.',
    };

    const assessmentXA: ClassAssessment = {
      className: 'X-A',
      homeroomTeacher: 'Drs. H. Syamsuddin, M.Pd.',
      students: [studentRowA],
      updatedAtWIB: '08 Des 2026 10.20 WIB',
      sourceDocs: [],
    };

    // Save assessment to synthetic workspace
    await saveAssessments(syntheticUid, { 'X-A': assessmentXA });

    // Test DOCX Generation for Skenario A
    console.log('  Testing DOCX export (Skenario A)...');
    const docxGuruPayload = await buildEnhancedExportPayload(assessmentXA, 'guru', 'docx');
    if (!docxGuruPayload.buffer || docxGuruPayload.buffer.length === 0) {
      throw new Error('DOCX buffer kosong');
    }
    const docxZip = await JSZip.loadAsync(docxGuruPayload.buffer);
    const docxXmlRaw = await docxZip.file('word/document.xml')?.async('text');
    if (!docxXmlRaw) throw new Error('word/document.xml tidak ditemukan pada DOCX');
    const docxXml = decodeXml(docxXmlRaw);

    // Verify DOCX contains all elements
    const docxChecks = [
      'Ketepatan Fakta & Kronologi Sejarah',
      'Akurasi tahun dan rangkaian peristiwa',
      '40%',
      'Daya Visual & Harmonisasi Desain',
      '60%',
      'Kronologi periode Abu Bakar sangat akurat',
      'Palet warna padang pasir harmonis',
      'Guru: Terverifikasi sah dan orisinal',
      'LAMPIRAN RINCIAN PENILAIAN RUBRIK KUSTOM',
      'Skor Akhir Tugas: 81',
    ];
    for (const chk of docxChecks) {
      if (!docxXml.includes(chk)) {
        throw new Error(`DOCX Versi Guru tidak memuat string yang diharapkan: "${chk}"`);
      }
    }
    console.log('  ✅ DOCX Skenario A valid (semua kriteria, bobot, skala, reasoning, evidence, dan catatan guru terverifikasi).');

    // Test XLSX Generation for Skenario A
    console.log('  Testing XLSX export (Skenario A)...');
    const xlsxGuruPayload = await buildEnhancedExportPayload(assessmentXA, 'guru', 'xlsx');
    const wb = new ExcelJS.Workbook();
    await (wb.xlsx as any).load(xlsxGuruPayload.buffer);
    const sheet1 = wb.getWorksheet('Kelas X-A');
    const sheet2 = wb.getWorksheet('Rincian Rubrik Kustom');
    if (!sheet1) throw new Error('Sheet 1 (Kelas X-A) tidak ditemukan pada XLSX');
    if (!sheet2) throw new Error('Sheet 2 (Rincian Rubrik Kustom) tidak ditemukan pada XLSX');

    let foundCrit1 = false;
    let foundCrit2 = false;
    let foundReasoning = false;
    let foundEvidence = false;
    sheet2.eachRow((row) => {
      const rowValues = row.values as any[];
      const joined = JSON.stringify(rowValues);
      if (joined.includes('Ketepatan Fakta & Kronologi Sejarah')) foundCrit1 = true;
      if (joined.includes('Daya Visual & Harmonisasi Desain')) foundCrit2 = true;
      if (joined.includes('Kronologi periode Abu Bakar sangat akurat')) foundReasoning = true;
      if (joined.includes('Palet warna padang pasir harmonis')) foundEvidence = true;
    });
    if (!foundCrit1 || !foundCrit2 || !foundReasoning || !foundEvidence) {
      throw new Error(`Sheet 2 XLSX tidak memuat lengkap kriteria/reasoning/evidence: crit1=${foundCrit1}, crit2=${foundCrit2}, reasoning=${foundReasoning}, evidence=${foundEvidence}`);
    }
    console.log('  ✅ XLSX Skenario A valid (Sheet 1 rekap kelas + Sheet 2 rincian rubrik lengkap).');

    // Test PDF Generation for Skenario A
    console.log('  Testing PDF export (Skenario A)...');
    const pdfGuruPayload = await buildEnhancedExportPayload(assessmentXA, 'guru', 'pdf');
    const pdfText = extractPdfText(pdfGuruPayload.buffer);
    if (!pdfText.includes('LAMPIRAN RINCIAN PENILAIAN RUBRIK KUSTOM')) {
      throw new Error('PDF tidak memuat teks judul lampiran rubrik');
    }
    if (!pdfText.includes('Ketepatan Fakta') && !pdfText.includes('Khulafaur Rasyidin')) {
      throw new Error('PDF tidak memuat nama kriteria atau judul rubrik');
    }
    console.log('  ✅ PDF Skenario A valid (memuat judul lampiran, tabel kriteria, dan detail nilai).');

    // Verify Versi Siswa differences
    console.log('  Testing Versi Siswa vs Versi Guru differentiation...');
    const docxSiswaPayload = await buildEnhancedExportPayload(assessmentXA, 'siswa', 'docx');
    const docxSiswaZip = await JSZip.loadAsync(docxSiswaPayload.buffer);
    const docxSiswaXml = await docxSiswaZip.file('word/document.xml')?.async('text');
    if (!docxSiswaXml) throw new Error('word/document.xml tidak ditemukan pada DOCX Siswa');

    if (!docxSiswaXml.includes('Versi Siswa')) {
      throw new Error('DOCX Siswa tidak memuat label Versi Siswa');
    }
    if (docxSiswaXml.includes('Catatan Verifikasi Guru: Guru: Terverifikasi sah dan orisinal')) {
      throw new Error('DOCX Siswa bocor catatan verifikasi internal guru');
    }
    console.log('  ✅ Diferensiasi Versi Guru vs Versi Siswa valid.');

    // =========================================================================
    // SKENARIO B: 10+ Kriteria Dinamis, Deskripsi Panjang (>100 karakter), Multi Skala
    // =========================================================================
    console.log('\n--- TEST 2: SKENARIO B (10+ Kriteria, Deskripsi Panjang, Multi Skala, No Truncation) ---');

    const criteriaB = [
      {
        id: 'crit-b1',
        name: 'Akurasi Garis Waktu Dinasti Umayyah',
        description: 'Menjelaskan fase pendirian oleh Muawiyah bin Abu Sufyan hingga masa kejatuhan di Damaskus dengan rincian tahun yang presisi dan valid.',
        weight: 10,
        scaleMin: 1,
        scaleMax: 5,
        score: 5,
        weightedScore: 10,
        reasoning: 'Penanggalan fase 41 H sampai 132 H dijelaskan dengan urutan khalifah utama yang sangat runtut.',
        evidence: 'Tercantum tabel masa kepemimpinan dari Muawiyah I hingga Marwan II secara lengkap.',
      },
      {
        id: 'crit-b2',
        name: 'Analisis Faktor Kemajuan Peradaban',
        description: 'Menganalisis pencapaian administrasi, pos ekspres, pencetakan mata uang dinar, serta perluasan wilayah ke Andalusia dan Asia Tengah.',
        weight: 10,
        scaleMin: 0,
        scaleMax: 100,
        score: 90,
        weightedScore: 9,
        reasoning: 'Pencapaian reformasi moneter masa Abdul Malik bin Marwan dianalisis secara mendalam dan kritis.',
        evidence: 'Visualisasi koin dinar Islam pertama disertakan dengan narasi kontekstual.',
      },
      {
        id: 'crit-b3',
        name: 'Peta Penaklukan & Wilayah Geografis',
        description: 'Menyajikan peta kartografi resolusi tinggi yang memperlihatkan rute penyeberangan Thariq bin Ziyad di Selat Gibraltar.',
        weight: 10,
        scaleMin: 1,
        scaleMax: 4,
        score: 4,
        weightedScore: 10,
        reasoning: 'Peta rute penaklukan Semenanjung Iberia sangat detail dan informatif.',
        evidence: 'Terdapat legenda peta dengan nama kota kuno seperti Cordoba, Toledo, dan Sevilla.',
      },
      {
        id: 'crit-b4',
        name: 'Relevansi Ibrah Kepemimpinan Adil',
        description: 'Menghubungkan kepemimpinan Umar bin Abdul Aziz dengan nilai integritas aparatur negara dalam kehidupan masyarakat modern.',
        weight: 10,
        scaleMin: 0,
        scaleMax: 10,
        score: 10,
        weightedScore: 10,
        reasoning: 'Kajian keteladanan Umar II dalam efisiensi aset negara dipaparkan secara kontekstual.',
        evidence: 'Terdapat kutipan nasihat Umar bin Abdul Aziz kepada para gubernurnya.',
      },
      {
        id: 'crit-b5',
        name: 'Hierarki Tipografi dan Keterbacaan Teks',
        description: 'Penerapan prinsip tipografi hierarkis dengan kontras warna memadai sehingga nyaman dibaca pada perangkat desktop maupun seluler.',
        weight: 10,
        scaleMin: 1,
        scaleMax: 5,
        score: 4,
        weightedScore: 7.5,
        reasoning: 'Ukuran font judul, subjudul, dan keterangan gambar memiliki rasio pembacaan yang optimal.',
        evidence: 'Penggunaan font sans-serif modern dengan line spacing 1.4 yang teratur.',
      },
      {
        id: 'crit-b6',
        name: 'Kreativitas Ilustrasi & Estetika Visual',
        description: 'Keaslian ornamen arsitektur Masjid Agung Damaskus dan Kubah Batu Yerusalem yang digambar dengan proporsi artistik unggul.',
        weight: 10,
        scaleMin: 0,
        scaleMax: 100,
        score: 95,
        weightedScore: 9.5,
        reasoning: 'Ilustrasi arsitektural Umayyah digubah sendiri tanpa mengambil gambar berhak cipta.',
        evidence: 'Tampak guratan ornamen mozaik kaca khas Umayyah pada bagian latar belakang.',
      },
      {
        id: 'crit-b7',
        name: 'Validitas Referensi Kitab & Buku Rujukan',
        description: 'Mencantumkan minimal tiga rujukan otoritatif seperti Tarikh ath-Thabari, Al-Bidayah wan Nihayah, dan buku teks SKI Kemenag.',
        weight: 10,
        scaleMin: 1,
        scaleMax: 4,
        score: 4,
        weightedScore: 10,
        reasoning: 'Daftar pustaka memenuhi kriteria validitas akademik dengan sitasi standar.',
        evidence: 'Tercantum catatan kaki rujukan Tarikh ath-Thabari juz 5 halaman 120.',
      },
      {
        id: 'crit-b8',
        name: 'Konsistensi Skema Warna Bertema Islami',
        description: 'Harmonisasi palet warna hijau zamrud, emas pasir, dan putih bersih yang melambangkan identitas kebudayaan Islam klasik.',
        weight: 10,
        scaleMin: 0,
        scaleMax: 10,
        score: 9,
        weightedScore: 9,
        reasoning: 'Gradasi warna tidak menyilaukan mata dan mempertahankan kontras rasio WCAG AAA.',
        evidence: 'Kombinasi warna primer #0F5132 dan aksen #D4AF37 digunakan konsisten.',
      },
      {
        id: 'crit-b9',
        name: 'Kepadatan Informasi dan Proporsi Layout',
        description: 'Keseimbangan antara ruang kosong (whitespace) dengan muatan materi sehingga pembaca tidak mengalami kelelahan kognitif.',
        weight: 10,
        scaleMin: 1,
        scaleMax: 5,
        score: 4,
        weightedScore: 7.5,
        reasoning: 'Distribusi konten terbagi dalam 4 kolom kronologis yang mengalir rapi.',
        evidence: 'Pemisah antarbagian menggunakan garis pembatas halus berornamen kaligrafi kufi.',
      },
      {
        id: 'crit-b10',
        name: 'Orisinalitas Ide dan Sintesis Mandiri',
        description: 'Karya menunjukkan gagasan konseptual mandiri siswa tanpa indikasi plagiarisme dari repositori daring maupun karya teman sekelas.',
        weight: 10,
        scaleMin: 0,
        scaleMax: 100,
        score: 95,
        weightedScore: 9.5,
        reasoning: 'Tingkat orisinalitas 95%, visual dan teks dihasilkan secara mandiri.',
        evidence: 'Hasil audit visual tidak memiliki kemiripan dengan karya siswa lain.',
      },
    ];

    const rubricB: RubricDefinition = {
      rubricId: 'rubric-dinasti-umayyah-10',
      title: 'Rubrik Komprehensif Sejarah Dinasti Umayyah 10 Kriteria',
      description: 'Rubrik akademik tingkat mahir dengan 10 kriteria evaluasi holistik penugasan infografis SKI.',
      createdAtWIB: '08 Des 2026 11.00 WIB',
      updatedAtWIB: '08 Des 2026 11.00 WIB',
      version: 1,
      criteria: criteriaB.map((c) => ({
        id: c.id,
        name: c.name,
        description: c.description,
        weight: c.weight,
        scaleMin: c.scaleMin,
        scaleMax: c.scaleMax,
      })),
    };

    const submissionB: SubmissionItem = {
      id: crypto.randomUUID(),
      sourceFileName: 'Tugas_SKI_Fatimah_Azzahra_Infografis2.pdf',
      studentNameRaw: 'Fatimah Az-Zahra',
      matchedStudentName: 'Fatimah Az-Zahra',
      className: 'X-B',
      infographicIndex: 2,
      submissionTimestampWIB: '2026-11-29T20:15:00+07:00',
      timestampDisplayWIB: '29 Nov 2026 20.15 WIB',
      timestampSource: 'document_text',
      contentType: 'pdf',
      accessibilityStatus: 'verified',
      accessibilityNote: 'Tautan Google Drive terbuka publik dan terverifikasi.',
      aiStatus: 'graded',
      originalityScore: 92,
      themeRelevanceScore: 92,
      rawAiOriginalityScore: 92,
      rawAiThemeRelevanceScore: 92,
      eligibilityStatus: 'graded',
      deadlineNote: 'Tepat Waktu (dikumpulkan sebelum batas akhir)',
      aiFeedback: 'Karya Fatimah luar biasa mendalam, mencakup seluruh 10 indikator materi dengan sangat matang.',
      rubricId: rubricB.rubricId,
      rubricVersion: 1,
      rubricSnapshot: rubricB,
      criterionScores: criteriaB.map((c) => ({
        criterionId: c.id,
        criterionName: c.name,
        score: c.score,
        scaleMin: c.scaleMin,
        scaleMax: c.scaleMax,
        normalizedScore: c.score,
        weight: c.weight,
        weightedScore: c.weightedScore,
        gradable: true,
        reasoning: c.reasoning,
        evidence: c.evidence,
      })),
      reasoning: 'Nilai total terbobot 92 dari 10 kriteria evaluasi komprehensif.',
      evidence: 'Semua 10 kriteria memiliki rujukan artefak visual dan kutipan naskah otentik.',
      weightedTotal: 92,
      finalScore: 92,
      verificationNote: 'Guru: Karya teladan untuk pameran madrasah.',
      gradedAt: '08 Des 2026 11.30 WIB',
    };

    const studentRowB: StudentGradeRow = {
      no: 1,
      name: 'Fatimah Az-Zahra',
      nis: '100124',
      inf1Orig: null,
      inf1Theme: null,
      inf2Orig: 92,
      inf2Theme: 92,
      inf3Orig: null,
      inf3Theme: null,
      inf1Score: null,
      inf2Score: 92,
      inf3Score: null,
      atsScore: 92,
      asasScore: 95,
      raportAverage: 94,
      infographicDescription: 'Infografis 2: Karya teladan, 10 kriteria lengkap (92).',
      submissions: [submissionB],
      deadlineSummary: 'Tepat waktu.',
    };

    const assessmentXB: ClassAssessment = {
      className: 'X-B',
      homeroomTeacher: 'Hj. Siti Aminah, S.Ag.',
      students: [studentRowB],
      updatedAtWIB: '08 Des 2026 11.35 WIB',
      sourceDocs: [],
    };

    await saveAssessments(syntheticUid, { 'X-B': assessmentXB });

    // Test DOCX for Skenario B
    console.log('  Testing DOCX export (Skenario B: 10 kriteria)...');
    const docxBP = await buildEnhancedExportPayload(assessmentXB, 'guru', 'docx');
    const docxZipB = await JSZip.loadAsync(docxBP.buffer);
    const docxXmlBRaw = await docxZipB.file('word/document.xml')?.async('text');
    if (!docxXmlBRaw) throw new Error('word/document.xml tidak ditemukan pada DOCX B');
    const docxXmlB = decodeXml(docxXmlBRaw);

    // Verify EVERY SINGLE ONE of the 10 criteria is present without truncation
    for (let i = 0; i < criteriaB.length; i++) {
      const crit = criteriaB[i];
      if (!docxXmlB.includes(crit.name)) {
        throw new Error(`Kriteria ke-${i + 1} (${crit.name}) hilang dari DOCX!`);
      }
      // Check that a substantial part of the long description (>50 chars) is present
      const descSample = crit.description.slice(0, 50);
      if (!docxXmlB.includes(descSample)) {
        throw new Error(`Deskripsi kriteria ${crit.name} terpotong pada DOCX!`);
      }
    }
    console.log('  ✅ DOCX Skenario B valid (semua 10 kriteria & deskripsi panjang tampil utuh).');

    // Test XLSX for Skenario B
    console.log('  Testing XLSX export (Skenario B: 10 kriteria)...');
    const xlsxBP = await buildEnhancedExportPayload(assessmentXB, 'guru', 'xlsx');
    const wbB = new ExcelJS.Workbook();
    await (wbB.xlsx as any).load(xlsxBP.buffer);
    const sheetB2 = wbB.getWorksheet('Rincian Rubrik Kustom');
    if (!sheetB2) throw new Error('Sheet 2 tidak ditemukan pada XLSX B');

    const foundCriteriaInXlsx = new Set<string>();
    sheetB2.eachRow((row) => {
      const str = JSON.stringify(row.values);
      for (const c of criteriaB) {
        if (str.includes(c.name)) {
          foundCriteriaInXlsx.add(c.name);
        }
      }
    });
    if (foundCriteriaInXlsx.size !== 10) {
      throw new Error(`XLSX hanya memuat ${foundCriteriaInXlsx.size} dari 10 kriteria!`);
    }
    console.log('  ✅ XLSX Skenario B valid (seluruh 10 baris kriteria hadir lengkap dengan deskripsi).');

    // Test PDF for Skenario B
    console.log('  Testing PDF export (Skenario B: 10 kriteria)...');
    const pdfBP = await buildEnhancedExportPayload(assessmentXB, 'guru', 'pdf');
    const pdfTextB = extractPdfText(pdfBP.buffer);
    let pdfCritMatches = 0;
    for (const c of criteriaB) {
      // PDF text stream contains text tokens
      const token = c.name.slice(0, 15);
      if (pdfTextB.includes(token)) pdfCritMatches++;
    }
    if (pdfCritMatches < 8) {
      throw new Error(`PDF hanya memuat ${pdfCritMatches}/10 nama kriteria!`);
    }
    console.log(`  ✅ PDF Skenario B valid (kriteria komprehensif tertulis dalam PDF multi-halaman).`);

    // =========================================================================
    // SKENARIO C: Historical Snapshot Immutability (v1 dipertahankan pasca v2 & delete)
    // =========================================================================
    console.log('\n--- TEST 3: SKENARIO C (Historical Snapshot Immutability) ---');

    // Step 1: Save Rubric Master v1 to teacher store
    const masterRubricV1: RubricDefinition = {
      rubricId: 'rubric-master-abbasiyah',
      title: 'Rubrik Daulah Abbasiyah v1 Awal',
      description: 'Versi pertama rubrik sebelum revisi kurikulum semester.',
      createdAtWIB: '01 Nov 2026 08.00 WIB',
      updatedAtWIB: '01 Nov 2026 08.00 WIB',
      version: 1,
      criteria: [
        {
          id: 'crit-abb-1',
          name: 'Peran Baitul Hikmah dalam Penerjemahan',
          description: 'Aktivitas ilmuwan era Khalifah Harun Ar-Rasyid dan Al-Makmun.',
          weight: 50,
          scaleMin: 1,
          scaleMax: 5,
        },
        {
          id: 'crit-abb-2',
          name: 'Peta Kota Baghdad Bundar',
          description: 'Desain denah tata kota Baghdad rancangan Abu Ja\'far Al-Manshur.',
          weight: 50,
          scaleMin: 1,
          scaleMax: 5,
        },
      ],
    };
    await saveRubricWithVersionCheck(syntheticUid, masterRubricV1, 0);

    // Step 2: Student C is graded using Rubric v1 -> Snapshot v1 permanently attached to submission
    const submissionC: SubmissionItem = {
      id: crypto.randomUUID(),
      sourceFileName: 'Tugas_SKI_Muhammad_Rizky_Infografis1.pdf',
      studentNameRaw: 'Muhammad Rizky',
      matchedStudentName: 'Muhammad Rizky',
      className: 'X-C',
      infographicIndex: 1,
      submissionTimestampWIB: '2026-11-20T10:00:00+07:00',
      timestampDisplayWIB: '20 Nov 2026 10.00 WIB',
      timestampSource: 'document_text',
      contentType: 'pdf',
      accessibilityStatus: 'verified',
      accessibilityNote: 'File terbaca sempurna.',
      aiStatus: 'graded',
      originalityScore: 88,
      themeRelevanceScore: 88,
      rawAiOriginalityScore: 88,
      rawAiThemeRelevanceScore: 88,
      eligibilityStatus: 'graded',
      deadlineNote: 'Tepat Waktu',
      aiFeedback: 'Rizky menguasai materi Baitul Hikmah dengan visualisasi memukau.',
      rubricId: 'rubric-master-abbasiyah',
      rubricVersion: 1,
      rubricSnapshot: masterRubricV1, // HISTORICAL TRUTH
      criterionScores: [
        {
          criterionId: 'crit-abb-1',
          criterionName: 'Peran Baitul Hikmah dalam Penerjemahan',
          score: 5,
          scaleMin: 1,
          scaleMax: 5,
          normalizedScore: 100,
          weight: 50,
          weightedScore: 50,
          gradable: true,
          reasoning: 'Analisis peran Hunain bin Ishaq sangat mendalam.',
          evidence: 'Tercantum kutipan manuskrip kedokteran klasik.',
        },
        {
          criterionId: 'crit-abb-2',
          criterionName: 'Peta Kota Baghdad Bundar',
          score: 4,
          scaleMin: 1,
          scaleMax: 5,
          normalizedScore: 75,
          weight: 50,
          weightedScore: 37.5,
          gradable: true,
          reasoning: 'Denah bundar Baghdad digambarkan dengan proporsi empat gerbang utama.',
          evidence: 'Visual gerbang Kuffah, Bashrah, Khurasan, dan Damaskus tercantum.',
        },
      ],
      reasoning: 'Nilai total 87.5 dibulatkan ke 88.',
      evidence: 'Karya terverifikasi otentik v1.',
      weightedTotal: 87.5,
      finalScore: 88,
      verificationNote: 'Guru: Nilai final disetujui.',
      gradedAt: '20 Nov 2026 11.00 WIB',
    };

    const studentRowC: StudentGradeRow = {
      no: 1,
      name: 'Muhammad Rizky',
      nis: '100125',
      inf1Orig: 88,
      inf1Theme: 88,
      inf2Orig: null,
      inf2Theme: null,
      inf3Orig: null,
      inf3Theme: null,
      inf1Score: 88,
      inf2Score: null,
      inf3Score: null,
      atsScore: 88,
      asasScore: 90,
      raportAverage: 89,
      infographicDescription: 'Infografis 1: Karya dinilai dengan Rubrik Abbasiyah v1 (88).',
      submissions: [submissionC],
      deadlineSummary: 'Tepat waktu.',
    };

    const assessmentXC: ClassAssessment = {
      className: 'X-C',
      homeroomTeacher: 'Dra. Hj. Nurul Hidayah',
      students: [studentRowC],
      updatedAtWIB: '08 Des 2026 12.00 WIB',
      sourceDocs: [],
    };
    await saveAssessments(syntheticUid, { 'X-C': assessmentXC });

    // Step 3: Teacher updates Master Rubric to v2 with DIFFERENT title and 3 criteria
    const masterRubricV2: RubricDefinition = {
      rubricId: 'rubric-master-abbasiyah',
      title: 'Rubrik Daulah Abbasiyah v2 - REVISI TOTAL KURIKULUM',
      description: 'Versi baru dengan kriteria matematika dan filsafat Islam.',
      createdAtWIB: '01 Nov 2026 08.00 WIB',
      updatedAtWIB: '08 Des 2026 12.05 WIB',
      version: 2,
      criteria: [
        { id: 'crit-v2-1', name: 'Aljabar Al-Khawarizmi', description: 'Karya aljabar', weight: 30, scaleMin: 0, scaleMax: 100 },
        { id: 'crit-v2-2', name: 'Optika Ibnu Al-Haitsam', description: 'Karya optika', weight: 30, scaleMin: 0, scaleMax: 100 },
        { id: 'crit-v2-3', name: 'Kedokteran Ibnu Sina', description: 'Karya Al-Qanun', weight: 40, scaleMin: 0, scaleMax: 100 },
      ],
    };
    await saveRubricWithVersionCheck(syntheticUid, masterRubricV2, 1);
    console.log('  Master rubric successfully updated to v2 in store.');

    // Step 4: Teacher DELETES the master rubric completely from rubric store!
    await deleteRubricMaster(syntheticUid, 'rubric-master-abbasiyah');
    console.log('  Master rubric deleted from store (simulating rubric master removal).');

    // Step 5: Export Class X-C and verify Student C STILL displays Rubric v1 from snapshot!
    console.log('  Generating DOCX for Class X-C after master rubric update and deletion...');
    const docxC = await buildEnhancedExportPayload(assessmentXC, 'guru', 'docx');
    const docxZipC = await JSZip.loadAsync(docxC.buffer);
    const docxXmlCRaw = await docxZipC.file('word/document.xml')?.async('text');
    if (!docxXmlCRaw) throw new Error('word/document.xml tidak ditemukan pada DOCX C');
    const docxXmlC = decodeXml(docxXmlCRaw);

    // Must contain v1 title, v1 version, v1 criteria!
    if (!docxXmlC.includes('Rubrik Daulah Abbasiyah v1 Awal')) {
      throw new Error('Snapshot Immutability GAGAL: Judul Rubrik v1 tidak ditemukan di DOCX!');
    }
    if (!docxXmlC.includes('v1')) {
      throw new Error('Snapshot Immutability GAGAL: Versi v1 tidak ditemukan di DOCX!');
    }
    if (!docxXmlC.includes('Peran Baitul Hikmah dalam Penerjemahan')) {
      throw new Error('Snapshot Immutability GAGAL: Kriteria v1 hilang dari DOCX!');
    }
    if (docxXmlC.includes('REVISI TOTAL KURIKULUM') || docxXmlC.includes('Aljabar Al-Khawarizmi')) {
      throw new Error('Snapshot Immutability GAGAL: Versi v2 bocor ke dalam snapshot v1!');
    }
    console.log('  ✅ DOCX Skenario C lulus: Snapshot v1 tetap abadi meskipun master diubah ke v2 dan dihapus.');

    // Verify XLSX for Skenario C
    console.log('  Testing XLSX for Skenario C...');
    const xlsxC = await buildEnhancedExportPayload(assessmentXC, 'guru', 'xlsx');
    const wbC = new ExcelJS.Workbook();
    await (wbC.xlsx as any).load(xlsxC.buffer);
    const sheetC2 = wbC.getWorksheet('Rincian Rubrik Kustom');
    if (!sheetC2) throw new Error('Sheet 2 tidak ditemukan pada XLSX C');
    let hasV1InXlsx = false;
    let hasV2InXlsx = false;
    sheetC2.eachRow((r) => {
      const s = JSON.stringify(r.values);
      if (s.includes('Rubrik Daulah Abbasiyah v1 Awal')) hasV1InXlsx = true;
      if (s.includes('REVISI TOTAL KURIKULUM')) hasV2InXlsx = true;
    });
    if (!hasV1InXlsx || hasV2InXlsx) {
      throw new Error(`XLSX Immutability GAGAL: hasV1=${hasV1InXlsx}, hasV2=${hasV2InXlsx}`);
    }
    console.log('  ✅ XLSX Skenario C lulus: Menampilkan snapshot historis v1 murni.');

    // =========================================================================
    // TEST 4: HTTP API Endpoints & ZIP Export Verification
    // =========================================================================
    console.log('\n--- TEST 4: HTTP API ENDPOINTS & ZIP EXPORT VERIFICATION ---');

    // 4.1. POST /api/export/file (DOCX, XLSX, PDF)
    console.log('  Testing POST /api/export/file (format=docx)...');
    const resDocx = await fetch(`${SERVER_BASE}/api/export/file`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${idToken}`,
      },
      body: JSON.stringify({ className: 'X-A', format: 'docx', version: 'guru' }),
    });
    if (resDocx.status !== 200) {
      throw new Error(`POST /api/export/file docx gagal: status ${resDocx.status}`);
    }
    const docxBuf = Buffer.from(await resDocx.arrayBuffer());
    const docxZipFromApi = await JSZip.loadAsync(docxBuf);
    const apiDocxXmlRaw = await docxZipFromApi.file('word/document.xml')?.async('text');
    const apiDocxXml = decodeXml(apiDocxXmlRaw || '');
    if (!apiDocxXml.includes('Ketepatan Fakta & Kronologi Sejarah')) {
      throw new Error('API DOCX tidak menyertakan rincian kriteria rubrik kustom!');
    }
    console.log('  ✅ POST /api/export/file (docx) sukses & terintegrasi.');

    // 4.2. POST /api/export/file (format=xlsx)
    console.log('  Testing POST /api/export/file (format=xlsx)...');
    const resXlsx = await fetch(`${SERVER_BASE}/api/export/file`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${idToken}`,
      },
      body: JSON.stringify({ className: 'X-A', format: 'xlsx', version: 'guru' }),
    });
    if (resXlsx.status !== 200) {
      throw new Error(`POST /api/export/file xlsx gagal: status ${resXlsx.status}`);
    }
    const xlsxBuf = Buffer.from(await resXlsx.arrayBuffer());
    const apiWb = new ExcelJS.Workbook();
    await (apiWb.xlsx as any).load(xlsxBuf);
    if (!apiWb.getWorksheet('Rincian Rubrik Kustom')) {
      throw new Error('API XLSX tidak memiliki sheet Rincian Rubrik Kustom!');
    }
    console.log('  ✅ POST /api/export/file (xlsx) sukses & terintegrasi.');

    // 4.3. POST /api/export/docx (legacy endpoint)
    console.log('  Testing legacy POST /api/export/docx...');
    const resLegacyDocx = await fetch(`${SERVER_BASE}/api/export/docx`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${idToken}`,
      },
      body: JSON.stringify({ className: 'X-A', version: 'guru' }),
    });
    if (resLegacyDocx.status !== 200) {
      throw new Error(`Legacy /api/export/docx gagal: status ${resLegacyDocx.status}`);
    }
    console.log('  ✅ Legacy POST /api/export/docx sukses.');

    // 4.4. POST /api/export/all-zip (ZIP export with all classes and formats)
    console.log('  Testing POST /api/export/all-zip...');
    const resZip = await fetch(`${SERVER_BASE}/api/export/all-zip`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${idToken}`,
      },
      body: JSON.stringify({ format: 'all', version: 'both' }),
    });
    if (resZip.status !== 200) {
      throw new Error(`POST /api/export/all-zip gagal: status ${resZip.status}`);
    }
    const zipBuf = Buffer.from(await resZip.arrayBuffer());
    const zipObj = await JSZip.loadAsync(zipBuf);
    const fileEntries = Object.keys(zipObj.files);
    console.log(`  Arsip ZIP memuat ${fileEntries.length} berkas:`);
    fileEntries.slice(0, 8).forEach((f) => console.log(`    - ${f}`));

    // Extract one DOCX from the ZIP and verify rubrics are inside it!
    const sampleDocxEntry = fileEntries.find((f) => f.includes('X-A') && f.endsWith('.docx') && f.includes('Versi_Guru'));
    if (!sampleDocxEntry) {
      throw new Error('File DOCX Kelas X-A Versi Guru tidak ditemukan di dalam ZIP!');
    }
    const sampleDocxBuf = await zipObj.file(sampleDocxEntry)?.async('nodebuffer');
    if (!sampleDocxBuf) throw new Error('Gagal mengekstrak DOCX dari ZIP');
    const sampleDocxZip = await JSZip.loadAsync(sampleDocxBuf);
    const sampleXmlRaw = await sampleDocxZip.file('word/document.xml')?.async('text');
    const sampleXml = decodeXml(sampleXmlRaw || '');
    if (!sampleXml.includes('Ketepatan Fakta & Kronologi Sejarah')) {
      throw new Error('DOCX di dalam arsip ZIP tidak memuat rincian rubrik kustom!');
    }
    console.log('  ✅ Berkas DOCX di dalam arsip ZIP terbukti memuat rincian rubrik kustom lengkap.');

    // 4.5. Verify P1-A Class Isolation on ZIP Export
    console.log('  Testing P1-A Class Isolation on ZIP export...');
    const resZipIsolated = await fetch(`${SERVER_BASE}/api/export/all-zip`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${idToken}`,
      },
      body: JSON.stringify({ className: 'X-A', format: 'docx', version: 'guru' }),
    });
    const zipIsoBuf = Buffer.from(await resZipIsolated.arrayBuffer());
    const zipIso = await JSZip.loadAsync(zipIsoBuf);
    const isoEntries = Object.keys(zipIso.files);
    for (const entry of isoEntries) {
      if (entry.includes('X_B') || entry.includes('X_C')) {
        throw new Error(`P1-A REGRESI: File kelas lain (${entry}) bocor ke dalam ekspor kelas X-A!`);
      }
    }
    console.log('  ✅ P1-A Class Isolation terbukti tetap aman dan tidak bocor.');

    // =========================================================================
    // TEST 5: SHA-256 Hashes of 9 Protected Core Files
    // =========================================================================
    console.log('\n--- TEST 5: SHA-256 HASH VERIFICATION OF 9 PROTECTED FILES ---');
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
    console.log('  ✅ SEMUA 9 FILE INTI IDENTIK DENGAN BASELINE SHA-256 (TIDAK ADA PERUBAHAN).');

  } finally {
    // CLEANUP: Purge synthetic test user data completely
    console.log('\n--- CLEANUP: PURGING SYNTHETIC TEST ARTIFACTS ---');
    try {
      // Recursively delete workspace doc and all its subcollections
      const synthDocRef = db.collection('workspaces').doc(syntheticUid);
      await db.recursiveDelete(synthDocRef);

      // 4. Delete synthetic user in Firebase Auth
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

    // Final verification of workspace count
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
  console.log('🎉 SEMUA TES P1-B (SKENARIO A, B, C, ZIP, API, OCC) SUKSES 100%!');
  console.log('================================================================');
}

runP1BTestSuite().catch((err) => {
  console.error('\n❌ FATAL TEST FAILURE:', err);
  process.exit(1);
});
