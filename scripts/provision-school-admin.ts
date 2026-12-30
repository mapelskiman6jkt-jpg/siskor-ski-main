import { Timestamp } from 'firebase-admin/firestore';
import { getAdminAuth, getAdminFirestore, getFirebaseTargetInfo } from '../server/firebaseAdmin.ts';

function arg(name: string): string {
  const prefix = `--${name}=`;
  return process.argv.slice(2).find((value) => value.startsWith(prefix))?.slice(prefix.length).trim() || '';
}

const schoolId = arg('school-id');
const schoolName = arg('school-name');
const adminUid = arg('admin-uid');
const apply = process.argv.slice(2).includes('--apply');

if (!/^[a-zA-Z0-9_-]{3,80}$/.test(schoolId)) {
  throw new Error('school-id wajib 3–80 karakter: huruf, angka, _ atau -.');
}
if (schoolName.length < 3 || schoolName.length > 160) {
  throw new Error('school-name wajib 3–160 karakter.');
}
if (!/^[a-zA-Z0-9_-]{20,128}$/.test(adminUid)) {
  throw new Error('admin-uid tidak valid. Gunakan Firebase Authentication UID, bukan email/password.');
}

const target = getFirebaseTargetInfo();
const auth = getAdminAuth();
const db = getAdminFirestore();

// Validate the target principal before any Firestore write.
const user = await auth.getUser(adminUid);
if (user.disabled) throw new Error('Akun Firebase calon School Admin sedang dinonaktifkan.');

const schoolRef = db.collection('schools').doc(schoolId);
const memberRef = db.collection('schoolMemberships').doc(adminUid);
const [schoolSnap, memberSnap] = await Promise.all([schoolRef.get(), memberRef.get()]);

if (schoolSnap.exists) {
  const school = schoolSnap.data()!;
  if (school.name !== schoolName || school.status !== 'active') {
    throw new Error('Dokumen sekolah sudah ada tetapi nama/status tidak cocok. Tidak ada perubahan dilakukan.');
  }
}
if (memberSnap.exists) {
  const member = memberSnap.data()!;
  if (member.schoolId === schoolId && member.role === 'school_admin' && member.status === 'active') {
    console.log(JSON.stringify({
      mode: apply ? 'apply' : 'dry-run',
      result: 'already_provisioned',
      projectId: target.projectId,
      databaseId: target.databaseId,
      schoolId,
      schoolName,
      adminUid,
      adminEmail: user.email || null,
      writes: 0
    }, null, 2));
    process.exit(0);
  }
  throw new Error('UID sudah memiliki membership sekolah lain/role lain. Tidak ada perubahan dilakukan.');
}

console.log(JSON.stringify({
  mode: apply ? 'apply' : 'dry-run',
  projectId: target.projectId,
  databaseId: target.databaseId,
  school: { schoolId, schoolName, status: 'active' },
  firstSchoolAdmin: { uid: adminUid, email: user.email || null, role: 'school_admin' },
  writes: schoolSnap.exists ? '1 membership + 1 audit event' : '1 school + 1 membership + 1 audit event'
}, null, 2));

if (!apply) {
  console.log('DRY-RUN: tidak ada data yang diubah. Tambahkan --apply untuk menjalankan provisioning.');
  process.exit(0);
}

const now = Timestamp.now();
const auditRef = schoolRef.collection('auditLogs').doc();
await db.runTransaction(async (tx) => {
  const [freshSchool, freshMember] = await Promise.all([tx.get(schoolRef), tx.get(memberRef)]);
  if (freshMember.exists) throw new Error('Membership muncul selama provisioning. Jalankan ulang untuk memeriksa; tidak ditimpa.');
  if (freshSchool.exists) {
    const current = freshSchool.data()!;
    if (current.name !== schoolName || current.status !== 'active') {
      throw new Error('Dokumen sekolah berubah selama provisioning. Tidak ditimpa.');
    }
  } else {
    tx.create(schoolRef, {
      name: schoolName,
      status: 'active',
      createdAt: now,
      createdBy: 'trusted_operator_cli',
      schemaVersion: 1
    });
  }
  tx.create(memberRef, {
    uid: adminUid,
    schoolId,
    role: 'school_admin',
    status: 'active',
    joinedAt: now,
    provisionedBy: 'trusted_operator_cli'
  });
  tx.create(auditRef, {
    action: 'school_and_first_admin_provisioned',
    actorUid: 'trusted_operator_cli',
    targetUid: adminUid,
    schoolId,
    createdAt: now
  });
});

console.log('SUCCESS: sekolah dan membership School Admin awal berhasil dibuat.');
console.log('Catatan: ini tidak mengubah Firebase Auth, password, deployment, APP_PUBLIC_URL, atau data workspace lama.');
