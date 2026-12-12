// Helper hapus seluruh dokumen dalam subkoleksi secara bertahap
async function deleteCollectionRecursive(
  db: FirebaseFirestore.Firestore,
  collectionRef: FirebaseFirestore.CollectionReference,
  batchSize = 200
): Promise<void> {
  const snap = await collectionRef.limit(batchSize).get();
  if (snap.empty) return;

  const batch = db.batch();
  for (const doc of snap.docs) {
    // Cek subkoleksi umum jika ada
    const subCols = await doc.ref.listCollections();
    for (const subCol of subCols) {
      await deleteCollectionRecursive(db, subCol, batchSize);
    }
    batch.delete(doc.ref);
  }
  await batch.commit();

  if (snap.size >= batchSize) {
    await deleteCollectionRecursive(db, collectionRef, batchSize);
  }
}

// 1. Hapus satu kelas (dari rosters & assessments)
export async function deleteClassFromWorkspace(
  actorUid: string,
  className: string
): Promise<void> {
  const db = getAdminFirestore();
  const classId = sanitizeDocId(className);

  const rosterRef = db.collection(`workspaces/${actorUid}/rosters`).doc(classId);
  const assessmentRef = db.collection(`workspaces/${actorUid}/assessments`).doc(classId);

  await Promise.all([
    deleteCollectionRecursive(db, rosterRef.collection('students')),
    deleteCollectionRecursive(db, assessmentRef.collection('students')),
    deleteCollectionRecursive(db, assessmentRef.collection('verificationAuditLogs')),
    deleteCollectionRecursive(db, assessmentRef.collection('idempotencyKeys')),
  ]);

  await Promise.all([
    rosterRef.delete().catch(() => {}),
    assessmentRef.delete().catch(() => {}),
  ]);
  await touchWorkspace(actorUid);
}

// 2. Hapus laporan upload tertentu (dan opsional reset submission tugas/ASAS)
export async function deleteUploadReportAndReset(
  actorUid: string,
  reportId: string,
  resetMode?: 'roster_template' | 'assignment' | 'asas'
): Promise<void> {
  const db = getAdminFirestore();
  await db.collection(`workspaces/${actorUid}/uploadReports`).doc(reportId).delete();

  if (!resetMode) return;

  if (resetMode === 'roster_template') {
    await deleteCollectionRecursive(db, db.collection(`workspaces/${actorUid}/rosters`));
    await deleteCollectionRecursive(db, db.collection(`workspaces/${actorUid}/assessments`));
    return;
  }

  const assessSnap = await db.collection(`workspaces/${actorUid}/assessments`).get();
  for (const classDoc of assessSnap.docs) {
    const studentsSnap = await classDoc.ref.collection('students').get();
    for (const stDoc of studentsSnap.docs) {
      if (resetMode === 'assignment') {
        await deleteCollectionRecursive(db, stDoc.ref.collection('submissions'));
        await stDoc.ref.update({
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
          raportAverage: null,
          infographicDescription: '',
          deadlineSummary: 'Belum ada pengumpulan.',
          primaryLink: '',
          workTypeSummary: 'Tidak Ada',
          latestUploadDateWIB: '',
          zeroReasonSummary: '',
          verificationNoteSummary: '',
          updatedAtWIB: formatNowWIB(),
        });
      } else if (resetMode === 'asas') {
        const stData = stDoc.data();
        const ats = typeof stData.atsScore === 'number' ? stData.atsScore : null;
        await stDoc.ref.update({
          asasScore: null,
          asasSourceFile: '',
          raportAverage: ats, // jika ASAS dihapus, kembalikan rata-rata ke ATS atau null sesuai aturan
          updatedAtWIB: formatNowWIB(),
        });
      }
    }
  }

  if (resetMode === 'assignment') {
    await deleteCollectionRecursive(db, db.collection(`workspaces/${actorUid}/unmatchedSubmissions`));
  }
}

// 3. Hapus semua submission lama milik siswa/kelas sebelum mengganti dengan tugas baru
export async function clearSubmissionsForClasses(
  actorUid: string,
  targetClassNames?: string[]
): Promise<void> {
  const db = getAdminFirestore();
  const assessSnap = await db.collection(`workspaces/${actorUid}/assessments`).get();
  for (const classDoc of assessSnap.docs) {
    const clsName = String(classDoc.data().className || classDoc.id);
    if (targetClassNames && targetClassNames.length > 0 && !targetClassNames.includes(clsName)) {
      continue;
    }
    const studentsSnap = await classDoc.ref.collection('students').get();
    for (const stDoc of studentsSnap.docs) {
      await deleteCollectionRecursive(db, stDoc.ref.collection('submissions'));
    }
  }
}
