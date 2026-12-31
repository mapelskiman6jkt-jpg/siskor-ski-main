import crypto from 'node:crypto';
import express, { type Express, type Request, type Response } from 'express';
import { FieldValue, Timestamp, type DocumentReference } from 'firebase-admin/firestore';
import { getAdminFirestore } from './firebaseAdmin.ts';
import { isSafeSchoolId, isTenantRole, isInviteRole, isGenericInviteRole, isInviteId } from './tenantValidation.ts';

type SchoolRole = 'school_admin' | 'teacher' | 'student';
type ActorRequest = Request & { actorUid?: string; actorEmail?: string; actorIsVerifiedHuman?: boolean };

const db = () => getAdminFirestore();
const tokenHash = (token: string) => crypto.createHash('sha256').update(token).digest('hex');
const newToken = () => crypto.randomBytes(32).toString('base64url');
const safeEqual = (a: string, b: string) => {
  const aa = Buffer.from(a, 'hex'); const bb = Buffer.from(b, 'hex');
  return aa.length === bb.length && crypto.timingSafeEqual(aa, bb);
};
const publicBaseUrl = () => {
  const raw = String(process.env.APP_PUBLIC_URL || '').trim();
  if (!raw) throw new Error('APP_PUBLIC_URL belum dikonfigurasi; tautan undangan tidak dapat dibuat.');
  const url = new URL(raw);
  if (url.protocol !== 'https:' && url.hostname !== 'localhost') throw new Error('APP_PUBLIC_URL harus menggunakan HTTPS.');
  return url.toString().replace(/\/$/, '');
};

async function requireSchoolAdmin(uid: string) {
  const member = await db().collection('schoolMemberships').doc(uid).get();
  if (!member.exists) throw Object.assign(new Error('Akun belum terdaftar sebagai anggota sekolah.'), { statusCode: 403 });
  const data = member.data()!;
  const schoolId = typeof data.schoolId === 'string' ? data.schoolId.trim() : '';
  if (data.status !== 'active' || data.role !== 'school_admin' || !isSafeSchoolId(schoolId)) {
    throw Object.assign(new Error('Hanya School Admin aktif dengan identitas sekolah valid yang dapat mengelola tautan sekolah.'), { statusCode: 403 });
  }
  const school = await db().collection('schools').doc(schoolId).get();
  if (!school.exists || school.get('status') !== 'active') {
    throw Object.assign(new Error('Sekolah tidak ditemukan atau tidak aktif.'), { statusCode: 403 });
  }
  return { schoolId, schoolName: String(school.get('name') || ''), member };
}

function sendError(res: Response, error: unknown) {
  const status = Number((error as any)?.statusCode) || 500;
  res.status(status).json({ ok: false, error: (error as Error)?.message || 'Terjadi kesalahan layanan sekolah.' });
}

export function registerSchoolTenantRoutes(app: Express) {
  const router = express.Router();

  // The user's school and role are always resolved from the server-side membership record.
  router.get('/me', async (req: ActorRequest, res) => {
    try {
      const uid = req.actorUid!;
      const member = await db().collection('schoolMemberships').doc(uid).get();
      if (!member.exists || member.get('status') !== 'active') {
        res.status(404).json({ ok: false, error: 'Keanggotaan sekolah aktif tidak ditemukan.' }); return;
      }
      const schoolId = typeof member.get('schoolId') === 'string' ? String(member.get('schoolId')).trim() : '';
      if (!isSafeSchoolId(schoolId) || !isTenantRole(member.get('role'))) {
        res.status(403).json({ ok: false, error: 'Data keanggotaan sekolah tidak valid.' }); return;
      }
      const school = await db().collection('schools').doc(schoolId).get();
      if (!school.exists || school.get('status') !== 'active') {
        res.status(403).json({ ok: false, error: 'Sekolah tidak aktif.' }); return;
      }
      res.json({ ok: true, data: { schoolId, schoolName: school.get('name') || '', role: member.get('role') } });
    } catch (error) { sendError(res, error); }
  });

  router.post('/invites', async (req: ActorRequest, res) => {
    try {
      const uid = req.actorUid!;
      const { schoolId, schoolName } = await requireSchoolAdmin(uid);
      const baseUrl = publicBaseUrl();
      const role = String(req.body?.role || '');
      if (!isGenericInviteRole(role)) {
        res.status(400).json({ ok: false, error: 'Undangan umum hanya boleh untuk guru. Akun siswa wajib diaktifkan melalui pencocokan roster sekolah.' }); return;
      }
      const days = Math.floor(Math.min(30, Math.max(1, Number(req.body?.expiresInDays) || 7)));
      const maxUses = Math.floor(Math.min(5000, Math.max(1, Number(req.body?.maxUses) || 1)));
      const id = crypto.randomUUID();
      const token = newToken();
      const now = Timestamp.now();
      const expiresAt = Timestamp.fromMillis(now.toMillis() + days * 86400000);
      const inviteRef = db().collection('schoolInvites').doc(id);
      const auditRef = db().collection('schools').doc(schoolId).collection('auditLogs').doc();
      await db().runTransaction(async tx => {
        tx.create(inviteRef, {
          schoolId, role, tokenHash: tokenHash(token), status: 'active',
          createdBy: uid, createdAt: now, expiresAt, maxUses, useCount: 0,
          version: 1
        });
        tx.create(auditRef, {
          action: 'school_invite_created', actorUid: uid, inviteId: id,
          role, createdAt: now
        });
      });
      const url = `${baseUrl}/join/${encodeURIComponent(id)}#token=${encodeURIComponent(token)}`;
      res.status(201).json({ ok: true, data: { inviteId: id, schoolId, schoolName, role, url, expiresAt: expiresAt.toDate().toISOString(), maxUses } });
    } catch (error) { sendError(res, error); }
  });

  router.get('/invites', async (req: ActorRequest, res) => {
    try {
      const { schoolId } = await requireSchoolAdmin(req.actorUid!);
      const snap = await db().collection('schoolInvites').where('schoolId', '==', schoolId).limit(100).get();
      const rows = snap.docs.map(d => {
        const v = d.data();
        return { inviteId: d.id, role: v.role, status: v.status, createdAt: v.createdAt?.toDate?.()?.toISOString() || null, expiresAt: v.expiresAt?.toDate?.()?.toISOString() || null, maxUses: v.maxUses, useCount: v.useCount, version: v.version };
      });
      rows.sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
      res.json({ ok: true, data: rows });
    } catch (error) { sendError(res, error); }
  });

  router.post('/invites/:inviteId/regenerate', async (req: ActorRequest, res) => {
    try {
      const uid = req.actorUid!;
      const { schoolId, schoolName } = await requireSchoolAdmin(uid);
      const baseUrl = publicBaseUrl();
      if (!isInviteId(req.params.inviteId)) { res.status(404).json({ ok: false, error: 'Undangan tidak ditemukan.' }); return; }
      const ref = db().collection('schoolInvites').doc(req.params.inviteId);
      const token = newToken();
      const now = Timestamp.now();
      let role = '';
      let expiresAt: Timestamp | undefined;
      await db().runTransaction(async tx => {
        const snap = await tx.get(ref);
        if (!snap.exists) throw Object.assign(new Error('Undangan tidak ditemukan.'), { statusCode: 404 });
        const old = snap.data()!;
        const storedSchoolId = typeof old.schoolId === 'string' ? old.schoolId.trim() : '';
        if (!isSafeSchoolId(storedSchoolId) || storedSchoolId !== schoolId) throw Object.assign(new Error('Undangan bukan milik sekolah Anda.'), { statusCode: 404 });
        if (!isGenericInviteRole(old.role)) throw Object.assign(new Error('Undangan siswa lama tidak dapat diperbarui melalui jalur undangan umum. Aktivasi siswa wajib melalui roster sekolah.'), { statusCode: 409 });
        if (old.status !== 'active' || typeof old.expiresAt?.toMillis !== 'function' || old.expiresAt.toMillis() <= now.toMillis()) {
          throw Object.assign(new Error('Undangan sudah tidak aktif atau kedaluwarsa.'), { statusCode: 409 });
        }
        role = old.role;
        expiresAt = old.expiresAt;
        tx.update(ref, { tokenHash: tokenHash(token), version: Number(old.version || 1) + 1, regeneratedAt: now, regeneratedBy: uid });
        tx.create(db().collection('schools').doc(schoolId).collection('auditLogs').doc(), {
          action: 'school_invite_regenerated', actorUid: uid, inviteId: ref.id, createdAt: now
        });
      });
      const url = `${baseUrl}/join/${encodeURIComponent(ref.id)}#token=${encodeURIComponent(token)}`;
      res.json({ ok: true, data: { inviteId: ref.id, schoolId, schoolName, role, url, expiresAt: expiresAt?.toDate().toISOString() } });
    } catch (error) { sendError(res, error); }
  });

  router.post('/invites/:inviteId/revoke', async (req: ActorRequest, res) => {
    try {
      const uid = req.actorUid!;
      const { schoolId } = await requireSchoolAdmin(uid);
      if (!isInviteId(req.params.inviteId)) { res.status(404).json({ ok: false, error: 'Undangan tidak ditemukan.' }); return; }
      const ref = db().collection('schoolInvites').doc(req.params.inviteId);
      const now = Timestamp.now();
      await db().runTransaction(async tx => {
        const snap = await tx.get(ref);
        if (!snap.exists || snap.get('schoolId') !== schoolId) throw Object.assign(new Error('Undangan tidak ditemukan.'), { statusCode: 404 });
        if (snap.get('status') === 'revoked') return;
        tx.update(ref, { status: 'revoked', revokedAt: now, revokedBy: uid, tokenHash: '' });
        tx.create(db().collection('schools').doc(schoolId).collection('auditLogs').doc(), {
          action: 'school_invite_revoked', actorUid: uid, inviteId: ref.id, createdAt: now
        });
      });
      res.json({ ok: true, data: { inviteId: ref.id, status: 'revoked' } });
    } catch (error) { sendError(res, error); }
  });

  // Invite tokens never grant access on their own: a verified Firebase account is required.
  router.post('/redeem', async (req: ActorRequest, res) => {
    try {
      const uid = req.actorUid!;
      if (req.actorIsVerifiedHuman !== true) {
        res.status(403).json({ ok: false, error: 'Untuk bergabung, hubungkan akun Google dengan email terverifikasi terlebih dahulu. Sesi anonim tidak dapat menjadi identitas anggota sekolah.' });
        return;
      }
      const inviteId = String(req.body?.inviteId || '').trim();
      const token = String(req.body?.token || '').trim();
      if (!inviteId || !token) { res.status(400).json({ ok: false, error: 'inviteId dan token wajib diisi.' }); return; }
      const schools = db().collection('schools');
      const membershipRef = db().collection('schoolMemberships').doc(uid);
      const now = Timestamp.now();
      let result: any;
      if (!/^[0-9a-f-]{36}$/i.test(inviteId)) { res.status(404).json({ ok: false, error: 'Undangan tidak valid.' }); return; }
      const inviteRef = db().collection('schoolInvites').doc(inviteId);
      const initialInvite = await inviteRef.get();
      if (!initialInvite.exists) { res.status(404).json({ ok: false, error: 'Undangan tidak ditemukan.' }); return; }
      await db().runTransaction(async tx => {
        const inviteSnap = await tx.get(inviteRef!);
        const memberSnap = await tx.get(membershipRef);
        if (!inviteSnap.exists) throw Object.assign(new Error('Undangan tidak ditemukan.'), { statusCode: 404 });
        const invite = inviteSnap.data()!;
        const inviteSchoolId = typeof invite.schoolId === 'string' ? invite.schoolId.trim() : '';
        if (!isSafeSchoolId(inviteSchoolId) || (invite.role !== 'teacher' && invite.role !== 'student')) {
          throw Object.assign(new Error('Data undangan tidak valid.'), { statusCode: 400 });
        }
        if (invite.role !== 'teacher') {
          throw Object.assign(new Error('Undangan umum tidak dapat mengaktifkan akun siswa. Siswa harus dicocokkan dan diaktifkan melalui roster sekolah.'), { statusCode: 403 });
        }
        // Existing active members can safely retry the same join request after the
        // invite expires, is revoked, or reaches its use limit. No role is changed.
        if (memberSnap.exists && memberSnap.get('status') === 'active') {
          if (memberSnap.get('schoolId') !== inviteSchoolId) throw Object.assign(new Error('Akun sudah terikat pada sekolah lain. Hubungi administrator platform.'), { statusCode: 409 });
          result = { schoolId: inviteSchoolId, role: memberSnap.get('role'), alreadyMember: true };
          return;
        }
        const hash = tokenHash(token);
        if (!invite.tokenHash || !safeEqual(String(invite.tokenHash), hash)) throw Object.assign(new Error('Token undangan salah atau sudah diganti.'), { statusCode: 403 });
        if (invite.status !== 'active' || !invite.expiresAt || invite.expiresAt.toMillis() <= now.toMillis()) throw Object.assign(new Error('Undangan sudah kedaluwarsa atau dicabut.'), { statusCode: 410 });
        if (Number(invite.useCount || 0) >= Number(invite.maxUses || 1)) throw Object.assign(new Error('Batas penggunaan undangan sudah tercapai.'), { statusCode: 410 });
        const schoolRef = schools.doc(inviteSchoolId);
        const schoolSnap = await tx.get(schoolRef);
        if (!schoolSnap.exists || schoolSnap.get('status') !== 'active') throw Object.assign(new Error('Sekolah tidak aktif.'), { statusCode: 403 });
        tx.set(membershipRef, {
          uid, schoolId: inviteSchoolId, role: invite.role, status: 'active',
          joinedAt: now, invitedBy: invite.createdBy, inviteId
        });
        tx.update(inviteRef!, { useCount: FieldValue.increment(1), lastUsedAt: now });
        tx.create(schoolRef.collection('auditLogs').doc(), {
          action: 'school_invite_redeemed', actorUid: uid, inviteId, role: invite.role, createdAt: now
        });
        result = { schoolId: inviteSchoolId, schoolName: schoolSnap.get('name') || '', role: invite.role, alreadyMember: false };
      });
      res.json({ ok: true, data: result });
    } catch (error) { sendError(res, error); }
  });

  app.use('/api/school-tenant', router);
}
