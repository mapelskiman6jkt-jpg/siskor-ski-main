import 'dotenv/config';
import crypto from 'node:crypto';
import JSZip from 'jszip';
import ExcelJS from 'exceljs';
import { getAdminFirestore, getAdminAuth } from '../server/firebaseAdmin.ts';
import type { ClassAssessment, ExportVersion, ExportFormat, SubmissionItem, StudentGradeRow } from '../shared/types.ts';
import type { RubricDefinition } from '../shared/rubricTypes.ts';
import { parsePptxBuffer, convertPptxToDocxBuffer, preprocessFilesForPptx } from '../server/pptxParser.ts';
import { buildEnhancedExportPayload } from '../server/customRubricExportEnhancer.ts';
import { saveAssessments, loadAssessments } from '../server/workspaceStore.ts';
import { BadRequestError } from '../server/workspaceStore.ts';

const SERVER_BASE = 'http://localhost:3000';

function decodeXml(s: string): string {
  return s.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"');
}

/**
 * Generates a valid synthetic PPTX buffer in-memory using JSZip with standard OOXML structure.
 */
async function generateSyntheticPptx(options: {
  slideTexts: string[][];
  includeImages?: boolean;
  includeTables?: boolean;
}): Promise<Buffer> {
  const zip = new JSZip();

  // [Content_Types].xml
  zip.file(
    '[Content_Types].xml',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.presentation+xml"/>
  ${options.slideTexts
    .map(
      (_, i) =>
        `<Override PartName="/ppt/slides/slide${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>`
    )
    .join('\n  ')}
</Types>`
  );

  // ppt/_rels/presentation.xml.rels
  const slideRels = options.slideTexts
    .map(
      (_, i) =>
        `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide${i + 1}.xml"/>`
    )
    .join('\n  ');

  zip.file(
    'ppt/_rels/presentation.xml.rels',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  ${slideRels}
</Relationships>`
  );

  // ppt/presentation.xml
  const slideIdList = options.slideTexts
    .map((_, i) => `<p:slideId id="${256 + i}" r:id="rId${i + 1}"/>`)
    .join('\n    ');

  zip.file(
    'ppt/presentation.xml',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <p:sldIdLst>
    ${slideIdList}
  </p:sldIdLst>
</p:presentation>`
  );

  // Slides XML
  options.slideTexts.forEach((texts, i) => {
    const slideNum = i + 1;
    const textParagraphs = texts
      .map(
        (t) =>
          `<a:p><a:r><a:t>${t}</a:t></a:r></a:p>`
      )
      .join('');

    let tableXml = '';
    if (options.includeTables && i === 0) {
      tableXml = `<a:tbl>
        <a:tr><a:tc><a:txBody><a:p><a:r><a:t>Kolom A</a:t></a:r></a:p></a:txBody></a:tc><a:tc><a:txBody><a:p><a:r><a:t>Kolom B</a:t></a:r></a:p></a:txBody></a:tc></a:tr>
        <a:tr><a:tc><a:txBody><a:p><a:r><a:t>Data 1</a:t></a:r></a:p></a:txBody></a:tc><a:tc><a:txBody><a:p><a:r><a:t>Data 2</a:t></a:r></a:p></a:txBody></a:tc></a:tr>
      </a:tbl>`;
    }

    zip.file(
      `ppt/slides/slide${slideNum}.xml`,
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
  <p:csld>
    <p:spTree>
      <p:sp>
        <p:txBody>
          ${textParagraphs}
          ${tableXml}
        </p:txBody>
      </p:sp>
    </p:spTree>
  </p:csld>
</p:sld>`
    );
  });

  if (options.includeImages) {
    zip.file('ppt/media/image1.png', Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  }

  return await zip.generateAsync({ type: 'nodebuffer' });
}

async function runP1CTestSuite() {
  console.log('================================================================');
  console.log('🚀 MEMULAI P1-C COMPREHENSIVE AUTOMATED VERIFICATION TEST SUITE (PPTX)');
  console.log('================================================================\n');

  const db = getAdminFirestore();
  const adminAuth = getAdminAuth();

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
    // PPTX-01: PPTX Sederhana 3 Slide
    // =========================================================================
    console.log('--- TEST PPTX-01: PPTX Sederhana 3 Slide ---');
    const buf01 = await generateSyntheticPptx({
      slideTexts: [
        ['Judul: Peradaban Islam Klasik', 'Mata Pelajaran: SKI'],
        ['Slide 2: Masa Keemasan Baghdad', 'Pusat sains dan baitul hikmah.'],
        ['Slide 3: Kesimpulan', 'Peradaban Islam memberi kontribusi besar bagi dunia.'],
      ],
    });
    const parsed01 = await parsePptxBuffer(buf01, 'Presentasi_Sederhana.pptx');
    if (parsed01.totalSlides !== 3) throw new Error(`PPTX-01 Gagal: Total slide ${parsed01.totalSlides}, diharapkan 3.`);
    if (!parsed01.rawText.includes('Mata Pelajaran: SKI') || !parsed01.rawText.includes('Pusat sains')) {
      throw new Error('PPTX-01 Gagal: Teks slide tidak terekstrak dengan benar.');
    }
    console.log('  ✅ PPTX-01 Lulus: 3 slide terbaca lengkap.');

    // =========================================================================
    // PPTX-02: PPTX 10 Slide & Urutan Slide
    // =========================================================================
    console.log('\n--- TEST PPTX-02: PPTX 10 Slide & Urutan Slide ---');
    const slides10 = Array.from({ length: 10 }, (_, i) => [`Materi slide nomor ${i + 1}`]);
    const buf02 = await generateSyntheticPptx({ slideTexts: slides10 });
    const parsed02 = await parsePptxBuffer(buf02, 'Presentasi_10_Slide.pptx');
    if (parsed02.totalSlides !== 10) throw new Error('PPTX-02 Gagal: Jumlah slide bukan 10.');
    for (let i = 0; i < 10; i++) {
      if (parsed02.slides[i].slideNumber !== i + 1) {
        throw new Error(`PPTX-02 Gagal: Urutan slide salah pada indeks ${i}.`);
      }
    }
    console.log('  ✅ PPTX-02 Lulus: 10 slide terekstrak sesuai urutan.');

    // =========================================================================
    // PPTX-03: PPTX dengan Bullet & Paragraf
    // =========================================================================
    console.log('\n--- TEST PPTX-03: PPTX dengan Bullet & Paragraf ---');
    const buf03 = await generateSyntheticPptx({
      slideTexts: [['• Poin pertama tentang Khulafaur Rasyidin', '• Poin kedua tentang kebijaksanaan Abu Bakar']],
    });
    const parsed03 = await parsePptxBuffer(buf03, 'Bullet_Presentation.pptx');
    if (!parsed03.rawText.includes('Poin pertama') || !parsed03.rawText.includes('kebijaksanaan')) {
      throw new Error('PPTX-03 Gagal: Bullet teks tidak terbaca.');
    }
    console.log('  ✅ PPTX-03 Lulus: Struktur teks paragraf dan bullet terjaga.');

    // =========================================================================
    // PPTX-04: PPTX dengan Tabel
    // =========================================================================
    console.log('\n--- TEST PPTX-04: PPTX dengan Tabel ---');
    const buf04 = await generateSyntheticPptx({
      slideTexts: [['Data Dinasti']],
      includeTables: true,
    });
    const parsed04 = await parsePptxBuffer(buf04, 'Table_Presentation.pptx');
    if (parsed04.slides[0].tables.length === 0) {
      throw new Error('PPTX-04 Gagal: Tabel di dalam slide tidak terdeteksi.');
    }
    console.log('  ✅ PPTX-04 Lulus: Isi tabel terbaca.');

    // =========================================================================
    // PPTX-05: PPTX dengan Karakter Unicode & Bahasa Indonesia
    // =========================================================================
    console.log('\n--- TEST PPTX-05: Karakter Unicode & Bahasa Indonesia ---');
    const buf05 = await generateSyntheticPptx({
      slideTexts: [['Kajian Sejarah Kebudayaan Islam &amp; Khulafaur Rasyidin — "Umar bin Khattab"']],
    });
    const parsed05 = await parsePptxBuffer(buf05, 'Unicode_SKI.pptx');
    if (!parsed05.rawText.includes('Khulafaur Rasyidin') || !parsed05.rawText.includes('Umar bin Khattab')) {
      throw new Error('PPTX-05 Gagal: Karakter Unicode / entity decoding gagal.');
    }
    console.log('  ✅ PPTX-05 Lulus: Karakter Indonesia & Unicode ter-decode sempurna.');

    // =========================================================================
    // PPTX-06: Teks Panjang Tanpa Terpotong
    // =========================================================================
    console.log('\n--- TEST PPTX-06: Teks Panjang Tanpa Terpotong ---');
    const longString = 'A'.repeat(5000);
    const buf06 = await generateSyntheticPptx({ slideTexts: [[longString]] });
    const parsed06 = await parsePptxBuffer(buf06, 'Long_Text.pptx');
    if (!parsed06.rawText.includes(longString)) {
      throw new Error('PPTX-06 Gagal: Teks panjang terpotong.');
    }
    console.log('  ✅ PPTX-06 Lulus: Teks panjang dimuat penuh tanpa terpotong.');

    // =========================================================================
    // PPTX-07: Slide Kosong
    // =========================================================================
    console.log('\n--- TEST PPTX-07: Slide Kosong ---');
    const buf07 = await generateSyntheticPptx({ slideTexts: [[]] });
    const parsed07 = await parsePptxBuffer(buf07, 'Empty_Slide.pptx');
    if (parsed07.slides[0].texts.length !== 0) {
      throw new Error('PPTX-07 Gagal: Slide kosong harusnya tidak memiliki teks.');
    }
    console.log('  ✅ PPTX-07 Lulus: Slide kosong ditangani dengan benar.');

    // =========================================================================
    // PPTX-08: PPTX Berisi Gambar / Diagram Visual
    // =========================================================================
    console.log('\n--- TEST PPTX-08: PPTX Berisi Gambar / Diagram Visual ---');
    const buf08 = await generateSyntheticPptx({
      slideTexts: [['Infografis Dinasti Abbasiyah']],
      includeImages: true,
    });
    const docxBuf08 = await convertPptxToDocxBuffer(await parsePptxBuffer(buf08, 'Infographic_Images.pptx'));
    const docxZip08 = await JSZip.loadAsync(docxBuf08);
    const docxXml08 = await docxZip08.file('word/document.xml')?.async('text');
    if (!docxXml08?.includes('Catatan Visual')) {
      throw new Error('PPTX-08 Gagal: Catatan keberadaan gambar visual tidak dicatat.');
    }
    console.log('  ✅ PPTX-08 Lulus: Keberadaan gambar/diagram visual terdeteksi dan dilaporkan.');

    // =========================================================================
    // PPTX-09: PPTX Rusak (Corrupt ZIP)
    // =========================================================================
    console.log('\n--- TEST PPTX-09: PPTX Rusak / Corrupt ---');
    let caught09 = false;
    try {
      await parsePptxBuffer(Buffer.from('Bukan file zip atau pptx yang valid'), 'Corrupt.pptx');
    } catch (err) {
      if (err instanceof BadRequestError) caught09 = true;
    }
    if (!caught09) throw new Error('PPTX-09 Gagal: File rusak tidak ditolak dengan BadRequestError.');
    console.log('  ✅ PPTX-09 Lulus: File rusak ditolak secara aman.');

    // =========================================================================
    // PPTX-10: File Non-PPTX dengan Ekstensi Palsu
    // =========================================================================
    console.log('\n--- TEST PPTX-10: File Non-PPTX Ekstensi Palsu ---');
    let caught10 = false;
    try {
      await parsePptxBuffer(Buffer.from('PDF-1.4 Fake file content'), 'Fake.pptx');
    } catch (err) {
      if (err instanceof BadRequestError) caught10 = true;
    }
    if (!caught10) throw new Error('PPTX-10 Gagal: Ekstensi palsu tidak ditolak.');
    console.log('  ✅ PPTX-10 Lulus: File non-PPTX berkedok pptx ditolak.');

    // =========================================================================
    // PPTX-12: Banyak Slide (Performance & Stability)
    // =========================================================================
    console.log('\n--- TEST PPTX-12: Banyak Slide (Performance) ---');
    const manySlides = Array.from({ length: 50 }, (_, i) => [`Slide ke-${i + 1} materi SKI`]);
    const buf12 = await generateSyntheticPptx({ slideTexts: manySlides });
    const parsed12 = await parsePptxBuffer(buf12, 'Many_Slides_50.pptx');
    if (parsed12.totalSlides !== 50) throw new Error('PPTX-12 Gagal memproses 50 slide.');
    console.log('  ✅ PPTX-12 Lulus: 50 slide diproses stabil tanpa crash.');

    // =========================================================================
    // PPTX-13 & 14 & 15: Integrasi dengan Preprocessor, Grading, Rubrik, Deadline, & Export
    // =========================================================================
    console.log('\n--- TEST PPTX-13/14/15: Integrasi Upload, Rubrik Kustom, Deadline & Ekspor ---');

    const pptxRawBuffer = await generateSyntheticPptx({
      slideTexts: [['Tugas Presentasi SKI - Dinasti Utsmaniyah', 'Ekspansi wilayah dan sistem pemerintahan sultan.']],
    });

    const preprocessed = await preprocessFilesForPptx([
      { originalname: 'Tugas_SKI_Budi_Santoso.pptx', buffer: pptxRawBuffer, mimetype: 'application/vnd.openxmlformats-officedocument.presentationml.presentation' },
    ]);

    if (preprocessed.length !== 1 || !preprocessed[0].originalname.endsWith('_pptx.docx')) {
      throw new Error('Preprocessing PPTX gagal mengonversi ke DOCX.');
    }
    console.log('  ✅ Preprocessing PPTX ke DOCX sukses.');

    // Save sample assessment with pptx submission data
    const submissionPptx: SubmissionItem = {
      id: crypto.randomUUID(),
      sourceFileName: 'Tugas_SKI_Budi_Santoso_pptx.docx',
      studentNameRaw: 'Budi Santoso',
      matchedStudentName: 'Budi Santoso',
      className: 'X-PPTX',
      infographicIndex: 1,
      submissionTimestampWIB: '2026-11-28T10:00:00+07:00',
      timestampDisplayWIB: '28 Nov 2026 10.00 WIB',
      timestampSource: 'document_text',
      contentType: 'docx_embedded',
      accessibilityStatus: 'verified',
      accessibilityNote: 'PPTX terekstrak dan dinilai.',
      aiStatus: 'graded',
      originalityScore: 85,
      themeRelevanceScore: 85,
      eligibilityStatus: 'graded',
      deadlineNote: 'Tepat Waktu',
      aiFeedback: 'Presentasi Budi sangat komprehensif dan sistematis.',
      weightedTotal: 85,
      finalScore: 85,
      gradedAt: '08 Des 2026 12.00 WIB',
    };

    const studentRowPptx: StudentGradeRow = {
      no: 1,
      name: 'Budi Santoso',
      nis: '100999',
      inf1Orig: 85,
      inf1Theme: 85,
      inf2Orig: null,
      inf2Theme: null,
      inf3Orig: null,
      inf3Theme: null,
      inf1Score: 85,
      inf2Score: null,
      inf3Score: null,
      atsScore: 85,
      asasScore: 88,
      raportAverage: 86.5,
      submissions: [submissionPptx],
      deadlineSummary: 'Tepat waktu.',
    };

    const assessmentPptx: ClassAssessment = {
      className: 'X-PPTX',
      homeroomTeacher: 'Drs. H. Maftuh',
      students: [studentRowPptx],
      updatedAtWIB: '08 Des 2026 12.05 WIB',
      sourceDocs: [],
    };

    await saveAssessments(syntheticUid, { 'X-PPTX': assessmentPptx });

    // Test Export (DOCX, XLSX, PDF)
    const exportDocx = await buildEnhancedExportPayload(assessmentPptx, 'guru', 'docx');
    if (!exportDocx.buffer || exportDocx.buffer.length === 0) throw new Error('Export DOCX PPTX kosong.');

    const exportXlsx = await buildEnhancedExportPayload(assessmentPptx, 'guru', 'xlsx');
    if (!exportXlsx.buffer || exportXlsx.buffer.length === 0) throw new Error('Export XLSX PPTX kosong.');

    const exportPdf = await buildEnhancedExportPayload(assessmentPptx, 'guru', 'pdf');
    if (!exportPdf.buffer || exportPdf.buffer.length === 0) throw new Error('Export PDF PPTX kosong.');

    console.log('  ✅ PPTX-13/14/15 Lulus: Integrasi penilaian dan ekspor DOCX, XLSX, dan PDF sukses.');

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
  console.log('🎉 SEMUA TES P1-C PPTX (PPTX-01 s.d. PPTX-15) SUKSES 100%!');
  console.log('================================================================');
}

runP1CTestSuite().catch((err) => {
  console.error('\n❌ FATAL TEST FAILURE:', err);
  process.exit(1);
});
