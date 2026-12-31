import crypto from 'node:crypto';
import { Timestamp } from 'firebase-admin/firestore';
import { getAdminFirestore } from './firebaseAdmin.ts';
import type { SchoolRosterPreviewResult } from './schoolRosterImportPreview.ts';
import { isRosterPreviewApprovable } from './schoolRosterReviewRules.ts';

const IMPORT_ID_PATTERN = /^[a-f0-9]{64}$/i;
const MAX_CANONICAL_RECORDS = 350;

export class RosterPublishError extends Error {
  constructor(message: string, public statusCode: number) {
    super(message);
    this.name = 'RosterPublishError';
  }
}

function sha256(value: string): string {
  return crypto.createHash('sha256').update(value).digest('hex');
}
function hmac(value: string, secret: string): string {
  return crypto.createHmac('sha256', secret).update(value).digest('hex');
}

/**
 * First-publication-only, atomic roster publication.
 * It deliberately refuses to merge with existing canonical records: a later
 * import needs a separately reviewed reconciliation workflow.
 * No activation credentials or student UID bindings are created here.
 */
export async function publishApprovedRosterImport(input: {
  schoolId: string;
  actorUid: string;
  importId: string;
}) {
  if (!IMPORT_ID_PATTERN.test(input.importId)) {
    throw new RosterPublishError('ID impor tidak valid.', 400);
  }
  const pepper = String(process.env.SISKOR_STUDENT_IDENTITY_PEPPER || '');
  if (pepper.length < 32) {
    throw new RosterPublishError('Konfigurasi identitas siswa belum tersedia. Publikasi roster ditahan demi keamanan.', 503);
  }

  const db = getAdminFirestore();
  const schoolRef = db.collection('schools').doc(input.schoolId);
  const importRef = schoolRef.collection('rosterImports').doc(input.importId);
  const classesRef = schoolRef.collection('classes');
  const studentsRef = schoolRef.collection('students');
  const auditRef = schoolRef.collection('auditLogs').doc();
  const now = Timestamp.now();

  return db.runTransaction(async (tx) => {
    const [schoolSnap, importSnap, existingClasses, existingStudents] = await Promise.all([
      tx.get(schoolRef),
      tx.get(importRef),
      tx.get(classesRef.limit(1)),
      tx.get(studentsRef.limit(1)),
    ]);
    if (!schoolSnap.exists || schoolSnap.get('status') !== 'active') {
      throw new RosterPublishError('Sekolah tidak aktif.', 403);
    }
    if (!importSnap.exists) throw new RosterPublishError('Paket impor tidak ditemukan pada sekolah ini.', 404);
    const data = importSnap.data()!;
    if (data.status === 'published' && data.published?.importId === input.importId) {
      return {
        importId: input.importId,
        status: 'published',
        alreadyPublished: true,
        classCount: Number(data.published.classCount || 0),
        studentCount: Number(data.published.studentCount || 0),
      };
    }
    if (data.status !== 'approved') {
      throw new RosterPublishError('Roster harus disetujui sebelum diterbitkan.', 409);
    }
    if (existingClasses.size || existingStudents.size) {
      throw new RosterPublishError('Sekolah sudah memiliki roster kanonis. Impor baru harus melalui proses rekonsiliasi, bukan publikasi awal.', 409);
    }

    const preview = data.preview as SchoolRosterPreviewResult | undefined;
    if (!isRosterPreviewApprovable(preview)) {
      throw new RosterPublishError('Roster tidak lagi memenuhi syarat publikasi. Periksa ulang paket impor.', 409);
    }
    const classes = preview!.classes;
    const studentCount = classes.reduce((sum, cls) => sum + cls.students.length, 0);
    const recordCount = classes.length + studentCount;
    if (!recordCount || recordCount > MAX_CANONICAL_RECORDS) {
      throw new RosterPublishError(
        'Publikasi awal dibatasi maksimal 350 data kelas dan siswa dalam satu transaksi. Pecah roster atau gunakan proses migrasi bertahap yang ditinjau khusus.',
        413,
      );
    }

    const classIds = new Set<string>();
    const studentIds = new Set<string>();
    for (const cls of classes) {
      const classId = sha256(cls.normalizedClassKey).slice(0, 40);
      if (classIds.has(classId)) throw new RosterPublishError('Kelas duplikat terdeteksi saat publikasi.', 409);
      classIds.add(classId);
      tx.create(classesRef.doc(classId), {
        schoolId: input.schoolId,
        classId,
        className: cls.className,
        normalizedClassKey: cls.normalizedClassKey,
        status: 'active',
        sourceImportId: input.importId,
        sourceIndex: cls.sourceIndex,
        createdAt: now,
        createdByUid: input.actorUid,
        schemaVersion: 1,
      });
      for (const student of cls.students) {
        const identityKey = student.normalizedNis
          ? 'nis:' + hmac(student.normalizedNis, pepper)
          : 'row:' + input.importId + ':' + classId + ':' + student.rowIndex;
        const studentId = sha256(identityKey).slice(0, 40);
        if (studentIds.has(studentId)) throw new RosterPublishError('Identitas siswa duplikat terdeteksi saat publikasi.', 409);
        studentIds.add(studentId);
        tx.create(studentsRef.doc(studentId), {
          schoolId: input.schoolId,
          studentId,
          classId,
          className: cls.className,
          rosterNumber: student.no,
          displayName: student.name,
          nisHash: student.normalizedNis ? hmac(student.normalizedNis, pepper) : null,
          identityStatus: student.normalizedNis ? 'roster_candidate_unverified' : 'manual_identity_verification_required',
          activationStatus: 'not_activated',
          status: 'active',
          sourceImportId: input.importId,
          sourceClassIndex: cls.sourceIndex,
          sourceRowIndex: student.rowIndex,
          createdAt: now,
          createdByUid: input.actorUid,
          schemaVersion: 1,
        });
      }
    }

    tx.update(importRef, {
      status: 'published',
      published: {
        importId: input.importId,
        publishedByUid: input.actorUid,
        publishedAt: now,
        classCount: classes.length,
        studentCount,
      },
      updatedAt: now,
    });
    tx.create(auditRef, {
      eventType: 'school_roster_published',
      actorUid: input.actorUid,
      targetImportId: input.importId,
      classCount: classes.length,
      studentCount,
      createdAt: now,
      effect: 'created_initial_canonical_roster_no_activation_codes_or_uid_bindings',
    });
    return {
      importId: input.importId,
      status: 'published',
      alreadyPublished: false,
      classCount: classes.length,
      studentCount,
    };
  });
}
