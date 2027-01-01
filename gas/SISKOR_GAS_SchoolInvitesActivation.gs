/**
 * SISKOR-SKI — Firestore school invites and roster-bound student activation.
 *
 * GAS COPY/STAGING ONLY. Requires:
 * - SISKOR_GAS_FirestoreRest.gs
 * - SISKOR_GAS_FirestoreTransactions.gs
 * - requireFirebasePrincipal_ from the canonical Firebase verifier.
 *
 * This module is intentionally separate from Sheets legacy tenant storage.
 * No production configuration or database is created or changed here.
 */
function sksTenantToken_() {
  return Utilities.getUuid().replace(/-/g, '') + Utilities.getUuid().replace(/-/g, '');
}
function sksTenantSha256_(value) {
  var bytes = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, String(value), Utilities.Charset.UTF_8);
  return bytes.map(function(b) { var n = (b + 256) % 256; return ('0' + n.toString(16)).slice(-2); }).join('');
}
function sksTenantNow_() { return new Date(); }
function sksTenantIso_(value) {
  if (!value) return null;
  var d = value instanceof Date ? value : new Date(value);
  return isNaN(d.getTime()) ? null : d.toISOString();
}
function sksTenantDocFields_(doc) { return doc && doc.fields ? doc.fields : {}; }
function sksTenantSafeId_(value) { return /^[A-Za-z0-9_-]{1,150}$/.test(String(value || '')); }
function sksTenantInviteId_(value) { return /^[0-9a-f-]{36}$/i.test(String(value || '')); }
function sksTenantStudentId_(value) { return /^[a-f0-9]{40}$/i.test(String(value || '')); }
function sksTenantAuditPath_(schoolId, auditId) { return 'schools/' + schoolId + '/auditLogs/' + auditId; }
function sksTenantNewId_() { return Utilities.getUuid().toLowerCase(); }
function sksTenantRequireAdmin_(input) {
  var verified = requireFirebasePrincipal_(input || {});
  var uid = String(verified.uid || '');
  var member = sksFirestoreGetDocument_('schoolMemberships/' + uid);
  var m = sksTenantDocFields_(member);
  var schoolId = String(m.schoolId || '');
  if (!member || m.status !== 'active' || m.role !== 'school_admin' || !sksTenantSafeId_(schoolId)) {
    throw new Error('FORBIDDEN: Hanya School Admin aktif yang dapat mengelola sekolah.');
  }
  var school = sksFirestoreGetDocument_('schools/' + schoolId);
  if (!school || sksTenantDocFields_(school).status !== 'active') {
    throw new Error('FORBIDDEN: Sekolah tidak ditemukan atau tidak aktif.');
  }
  return { uid: uid, schoolId: schoolId, schoolName: String(sksTenantDocFields_(school).name || '') };
}
function sksTenantRequireVerifiedHuman_(verified) {
  var providers = Array.isArray(verified && verified.providerIds) ? verified.providerIds : [];
  if (!verified || verified.emailVerified !== true || providers.indexOf('google.com') < 0) {
    throw new Error('FORBIDDEN: Hubungkan akun Google dengan email terverifikasi sebelum bergabung atau aktivasi.');
  }
}
function sksTenantInviteUrl_(inviteId, token) {
  var base = String(PropertiesService.getScriptProperties().getProperty('SISKOR_PUBLIC_BASE_URL') || '').trim();
  if (!base || !/^https:\/\//i.test(base)) throw new Error('BACKEND_NOT_CONFIGURED: SISKOR_PUBLIC_BASE_URL HTTPS belum dikonfigurasi.');
  return base.replace(/\/$/, '') + '/join/' + encodeURIComponent(inviteId) + '#token=' + encodeURIComponent(token);
}

/** Create a teacher-only invite. */
function sksTenantCreateInvite_(input) {
  var admin = sksTenantRequireAdmin_(input);
  if (String(input.role || '') !== 'teacher') throw new Error('BAD_REQUEST: Undangan umum hanya boleh untuk guru; siswa wajib melalui aktivasi roster.');
  var days = Math.floor(Math.min(30, Math.max(1, Number(input.expiresInDays) || 7)));
  var maxUses = Math.floor(Math.min(5000, Math.max(1, Number(input.maxUses) || 1)));
  var id = sksTenantNewId_(), token = sksTenantToken_(), now = sksTenantNow_();
  var expires = new Date(now.getTime() + days * 86400000);
  var tx = sksFirestoreBeginTransaction_();
  try {
    sksFirestoreGetDocumentInTransaction_(tx, 'schools/' + admin.schoolId);
    sksFirestoreCommitTransaction_(tx, [
      { type: 'create', path: 'schoolInvites/' + id, data: { schoolId: admin.schoolId, role: 'teacher', tokenHash: sksTenantSha256_(token), status: 'active', createdBy: admin.uid, createdAt: now, expiresAt: expires, maxUses: maxUses, useCount: 0, version: 1 } },
      { type: 'create', path: sksTenantAuditPath_(admin.schoolId, sksTenantNewId_()), data: { action: 'school_invite_created', actorUid: admin.uid, inviteId: id, role: 'teacher', createdAt: now } }
    ]);
  } catch (err) { if (tx.state === 'ACTIVE') sksFirestoreRollbackTransaction_(tx); throw err; }
  return { ok: true, data: { inviteId: id, schoolId: admin.schoolId, schoolName: admin.schoolName, role: 'teacher', url: sksTenantInviteUrl_(id, token), expiresAt: expires.toISOString(), maxUses: maxUses } };
}

/** List at most 100 school-owned invitations. */
function sksTenantListInvites_(input) {
  var admin = sksTenantRequireAdmin_(input);
  var docs = sksFirestoreQueryCollection_('schoolInvites', [{ field: 'schoolId', op: 'EQUAL', value: admin.schoolId }], 100);
  var rows = docs.map(function(doc) {
    var v = sksTenantDocFields_(doc);
    return { inviteId: doc.id, role: v.role, status: v.status, createdAt: sksTenantIso_(v.createdAt), expiresAt: sksTenantIso_(v.expiresAt), maxUses: v.maxUses, useCount: v.useCount, version: v.version };
  });
  rows.sort(function(a,b) { return String(b.createdAt || '').localeCompare(String(a.createdAt || '')); });
  return { ok: true, data: rows };
}

/** Regenerate the secret for an active, unexpired invite owned by this school. */
function sksTenantRegenerateInvite_(input) {
  var admin = sksTenantRequireAdmin_(input), id = String(input.inviteId || '');
  if (!sksTenantInviteId_(id)) throw new Error('NOT_FOUND: Undangan tidak ditemukan.');
  var token = sksTenantToken_(), now = sksTenantNow_(), tx = sksFirestoreBeginTransaction_();
  var invite;
  try {
    invite = sksFirestoreGetDocumentInTransaction_(tx, 'schoolInvites/' + id);
    var v = sksTenantDocFields_(invite);
    if (!invite || v.schoolId !== admin.schoolId) throw new Error('NOT_FOUND: Undangan tidak ditemukan.');
    if (v.role !== 'teacher' || v.status !== 'active' || !v.expiresAt || new Date(v.expiresAt).getTime() <= now.getTime()) throw new Error('CONFLICT: Undangan tidak aktif atau kedaluwarsa.');
    var expires = new Date(v.expiresAt);
    sksFirestoreCommitTransaction_(tx, [
      { type: 'patch', path: 'schoolInvites/' + id, data: { tokenHash: sksTenantSha256_(token), version: Number(v.version || 1) + 1, regeneratedAt: now, regeneratedBy: admin.uid } },
      { type: 'create', path: sksTenantAuditPath_(admin.schoolId, sksTenantNewId_()), data: { action: 'school_invite_regenerated', actorUid: admin.uid, inviteId: id, createdAt: now } }
    ]);
    return { ok: true, data: { inviteId: id, schoolId: admin.schoolId, schoolName: admin.schoolName, role: 'teacher', url: sksTenantInviteUrl_(id, token), expiresAt: expires.toISOString() } };
  } catch (err) { if (tx.state === 'ACTIVE') sksFirestoreRollbackTransaction_(tx); throw err; }
}

/** Revoke invite. Repeated revoke is idempotent. */
function sksTenantRevokeInvite_(input) {
  var admin = sksTenantRequireAdmin_(input), id = String(input.inviteId || '');
  if (!sksTenantInviteId_(id)) throw new Error('NOT_FOUND: Undangan tidak ditemukan.');
  var now = sksTenantNow_(), tx = sksFirestoreBeginTransaction_();
  try {
    var invite = sksFirestoreGetDocumentInTransaction_(tx, 'schoolInvites/' + id), v = sksTenantDocFields_(invite);
    if (!invite || v.schoolId !== admin.schoolId) throw new Error('NOT_FOUND: Undangan tidak ditemukan.');
    if (v.status === 'revoked') { sksFirestoreRollbackTransaction_(tx); return { ok: true, data: { inviteId: id, status: 'revoked' } }; }
    sksFirestoreCommitTransaction_(tx, [
      { type: 'patch', path: 'schoolInvites/' + id, data: { status: 'revoked', revokedAt: now, revokedBy: admin.uid, tokenHash: '' } },
      { type: 'create', path: sksTenantAuditPath_(admin.schoolId, sksTenantNewId_()), data: { action: 'school_invite_revoked', actorUid: admin.uid, inviteId: id, createdAt: now } }
    ]);
    return { ok: true, data: { inviteId: id, status: 'revoked' } };
  } catch (err) { if (tx.state === 'ACTIVE') sksFirestoreRollbackTransaction_(tx); throw err; }
}

/** Redeem teacher invite with a verified Google-linked Firebase account. */
function sksTenantRedeemInvite_(input) {
  var verified = requireFirebasePrincipal_(input || {});
  sksTenantRequireVerifiedHuman_(verified);
  var uid = String(verified.uid || ''), id = String(input.inviteId || ''), token = String(input.token || '');
  if (!sksTenantInviteId_(id) || !token) throw new Error('BAD_REQUEST: inviteId dan token wajib diisi.');
  var now = sksTenantNow_(), tx = sksFirestoreBeginTransaction_();
  try {
    var invite = sksFirestoreGetDocumentInTransaction_(tx, 'schoolInvites/' + id);
    var member = sksFirestoreGetDocumentInTransaction_(tx, 'schoolMemberships/' + uid);
    var v = sksTenantDocFields_(invite), m = sksTenantDocFields_(member);
    if (!invite) throw new Error('NOT_FOUND: Undangan tidak ditemukan.');
    var schoolId = String(v.schoolId || '');
    if (!sksTenantSafeId_(schoolId) || v.role !== 'teacher') throw new Error('BAD_REQUEST: Data undangan tidak valid.');
    if (member && m.status === 'active') {
      if (m.schoolId !== schoolId) throw new Error('CONFLICT: Akun sudah terikat pada sekolah lain.');
      sksFirestoreRollbackTransaction_(tx);
      return { ok: true, data: { schoolId: schoolId, role: m.role, alreadyMember: true } };
    }
    if (String(v.tokenHash || '') !== sksTenantSha256_(token)) throw new Error('FORBIDDEN: Token undangan salah atau sudah diganti.');
    if (v.status !== 'active' || !v.expiresAt || new Date(v.expiresAt).getTime() <= now.getTime()) throw new Error('GONE: Undangan kedaluwarsa atau dicabut.');
    if (Number(v.useCount || 0) >= Number(v.maxUses || 1)) throw new Error('GONE: Batas penggunaan undangan tercapai.');
    var school = sksFirestoreGetDocumentInTransaction_(tx, 'schools/' + schoolId);
    if (!school || sksTenantDocFields_(school).status !== 'active') throw new Error('FORBIDDEN: Sekolah tidak aktif.');
    var s = sksTenantDocFields_(school);
    sksFirestoreCommitTransaction_(tx, [
      { type: 'create', path: 'schoolMemberships/' + uid, data: { uid: uid, schoolId: schoolId, role: 'teacher', status: 'active', joinedAt: now, invitedBy: v.createdBy, inviteId: id } },
      { type: 'patch', path: 'schoolInvites/' + id, data: { useCount: Number(v.useCount || 0) + 1, lastUsedAt: now } },
      { type: 'create', path: sksTenantAuditPath_(schoolId, sksTenantNewId_()), data: { action: 'school_invite_redeemed', actorUid: uid, inviteId: id, role: 'teacher', createdAt: now } }
    ]);
    return { ok: true, data: { schoolId: schoolId, schoolName: String(s.name || ''), role: 'teacher', alreadyMember: false } };
  } catch (err) { if (tx.state === 'ACTIVE') sksFirestoreRollbackTransaction_(tx); throw err; }
}

/** Issue a one-time roster-bound activation code after explicit manual identity confirmation. */
function sksTenantIssueStudentCode_(input) {
  var admin = sksTenantRequireAdmin_(input), studentId = String(input.studentId || '');
  if (!sksTenantStudentId_(studentId)) throw new Error('BAD_REQUEST: ID siswa tidak valid.');
  if (input.confirmRosterIdentity !== true) throw new Error('BAD_REQUEST: School Admin wajib mengonfirmasi pencocokan identitas siswa.');
  var raw = sksTenantToken_(), hash = sksTenantSha256_(raw), now = sksTenantNow_(), expires = new Date(now.getTime() + 86400000);
  var codePath = 'studentActivationCodes/' + hash, studentPath = 'schools/' + admin.schoolId + '/students/' + studentId;
  var tx = sksFirestoreBeginTransaction_();
  try {
    var school = sksFirestoreGetDocumentInTransaction_(tx, 'schools/' + admin.schoolId);
    var student = sksFirestoreGetDocumentInTransaction_(tx, studentPath), s = sksTenantDocFields_(student);
    if (!school || sksTenantDocFields_(school).status !== 'active') throw new Error('FORBIDDEN: Sekolah tidak aktif.');
    if (!student || s.status !== 'active') throw new Error('NOT_FOUND: Data siswa aktif tidak ditemukan pada roster sekolah ini.');
    if (s.activationStatus === 'activated' || s.uid) throw new Error('CONFLICT: Data siswa sudah terikat ke akun.');
    var writes = [];
    var oldHash = String(s.activationCodeHash || '');
    if (/^[a-f0-9]{64}$/i.test(oldHash)) {
      var oldCode = sksFirestoreGetDocumentInTransaction_(tx, 'studentActivationCodes/' + oldHash);
      if (oldCode && sksTenantDocFields_(oldCode).status === 'active') writes.push({ type: 'patch', path: 'studentActivationCodes/' + oldHash, data: { status: 'revoked', revokedAt: now, revokedBy: admin.uid, revokeReason: 'superseded_by_new_code' } });
    }
    writes.push(
      { type: 'create', path: codePath, data: { schoolId: admin.schoolId, studentId: studentId, status: 'active', createdByUid: admin.uid, createdAt: now, expiresAt: expires } },
      { type: 'patch', path: studentPath, data: { activationStatus: 'code_issued', identityStatus: 'manually_reconciled_by_school_admin', activationCodeHash: hash, activationCodeExpiresAt: expires, activationCodeIssuedAt: now, activationCodeIssuedBy: admin.uid } },
      { type: 'create', path: sksTenantAuditPath_(admin.schoolId, sksTenantNewId_()), data: { eventType: 'student_activation_code_issued', actorUid: admin.uid, studentId: studentId, codeHash: hash, expiresAt: expires, createdAt: now, identityConfirmation: 'school_admin_manual' } }
    );
    sksFirestoreCommitTransaction_(tx, writes);
    return { ok: true, data: { studentId: studentId, code: raw, expiresAt: expires.toISOString(), oneTimeDisplay: true } };
  } catch (err) { if (tx.state === 'ACTIVE') sksFirestoreRollbackTransaction_(tx); throw err; }
}

/** Redeem a one-time code. Anonymous sessions and accounts with any existing membership are rejected. */
function sksTenantRedeemStudentCode_(input) {
  var verified = requireFirebasePrincipal_(input || {});
  sksTenantRequireVerifiedHuman_(verified);
  var uid = String(verified.uid || ''), code = String(input.code || '').trim();
  if (!/^[A-Za-z0-9_-]{32,64}$/.test(code)) throw new Error('BAD_REQUEST: Kode aktivasi tidak valid.');
  var hash = sksTenantSha256_(code), now = sksTenantNow_(), tx = sksFirestoreBeginTransaction_();
  try {
    var codePath = 'studentActivationCodes/' + hash;
    var codeDoc = sksFirestoreGetDocumentInTransaction_(tx, codePath), c = sksTenantDocFields_(codeDoc);
    if (!codeDoc || c.status !== 'active') throw new Error('GONE: Kode tidak valid, sudah digunakan, atau dicabut.');
    var schoolId = String(c.schoolId || ''), studentId = String(c.studentId || '');
    if (!sksTenantSafeId_(schoolId) || !sksTenantStudentId_(studentId)) throw new Error('BAD_REQUEST: Data aktivasi tidak valid.');
    var studentPath = 'schools/' + schoolId + '/students/' + studentId;
    var student = sksFirestoreGetDocumentInTransaction_(tx, studentPath), s = sksTenantDocFields_(student);
    var member = sksFirestoreGetDocumentInTransaction_(tx, 'schoolMemberships/' + uid);
    var school = sksFirestoreGetDocumentInTransaction_(tx, 'schools/' + schoolId);
    if (!school || sksTenantDocFields_(school).status !== 'active') throw new Error('FORBIDDEN: Sekolah tidak aktif.');
    if (!student || s.status !== 'active' || s.activationStatus !== 'code_issued' || s.activationCodeHash !== hash) throw new Error('CONFLICT: Kode tidak lagi terikat pada data siswa aktif.');
    if (!c.expiresAt || new Date(c.expiresAt).getTime() <= now.getTime() || !s.activationCodeExpiresAt || new Date(s.activationCodeExpiresAt).getTime() <= now.getTime()) throw new Error('GONE: Kode aktivasi kedaluwarsa.');
    if (member) throw new Error('CONFLICT: Akun sudah memiliki catatan keanggotaan; perlu pemeriksaan administrator.');
    if (s.uid) throw new Error('CONFLICT: Data siswa sudah terikat pada akun lain.');
    var schoolName = String(sksTenantDocFields_(school).name || '');
    sksFirestoreCommitTransaction_(tx, [
      { type: 'patch', path: codePath, data: { status: 'redeemed', redeemedByUid: uid, redeemedAt: now } },
      { type: 'patch', path: studentPath, data: { uid: uid, activationStatus: 'activated', identityStatus: 'activated', activatedAt: now, activationCodeHash: '', activationCodeExpiresAt: null } },
      { type: 'create', path: 'schoolMemberships/' + uid, data: { uid: uid, schoolId: schoolId, role: 'student', status: 'active', studentId: studentId, joinedAt: now, activationCodeHash: hash } },
      { type: 'create', path: sksTenantAuditPath_(schoolId, sksTenantNewId_()), data: { eventType: 'student_activation_code_redeemed', actorUid: uid, studentId: studentId, createdAt: now } }
    ]);
    return { ok: true, data: { schoolId: schoolId, schoolName: schoolName, studentId: studentId, role: 'student' } };
  } catch (err) { if (tx.state === 'ACTIVE') sksFirestoreRollbackTransaction_(tx); throw err; }
}
