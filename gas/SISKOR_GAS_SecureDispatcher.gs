/**
 * SISKOR-SKI — Canonical secure_v2 dispatcher (Firestore identity bootstrap).
 *
 * GAS COPY/STAGING ONLY. Do not deploy to production.
 *
 * Supported here:
 *   ping
 *   identity_self
 *   tenant_context (Firestore-backed, read-only)
 *
 * Task/submission/grade and isolation-test actions intentionally remain closed
 * until their complete server-side implementations are ported and tested.
 */
function sksHandleSecureEvent_(event) {
  try {
    var request = event && typeof event === 'object' ? event : {};
    if (String(request.httpMethod || 'GET').toUpperCase() !== 'POST') {
      throw new Error('BAD_REQUEST: secure_v2 hanya menerima POST.');
    }

    var raw = request.postData && request.postData.contents
      ? String(request.postData.contents).trim() : '';
    if (!raw || raw.length > 1024 * 1024) {
      throw new Error('BAD_REQUEST: Body permintaan kosong atau terlalu besar.');
    }

    var envelope;
    try { envelope = JSON.parse(raw); }
    catch (_) { throw new Error('BAD_REQUEST: Body secure_v2 harus berupa JSON valid.'); }

    if (!envelope || typeof envelope !== 'object' || Array.isArray(envelope) ||
        String(envelope.action || '') !== 'secure_v2') {
      throw new Error('BAD_REQUEST: Envelope secure_v2 tidak valid.');
    }

    var action = String(envelope.secureAction || '').trim();
    if (!action) throw new Error('BAD_REQUEST: secureAction wajib diisi.');

    var input = {};
    Object.keys(envelope).forEach(function(key) {
      if (key !== 'action' && key !== 'secureAction') input[key] = envelope[key];
    });
    return sksHandleSecureAction_(action, input);
  } catch (err) {
    return sksSecureErrorResponse_(err);
  }
}

function sksHandleSecureAction_(action, input) {
  try {
    if (action === 'ping') {
      return { ok: true, data: { service: 'siskor-gas-v2', status: 'available' } };
    }

    if (action === 'identity_self') {
      var principal = requireFirebasePrincipal_(input || {});
      return {
        ok: true,
        data: {
          uid: principal.uid,
          email: principal.email || '',
          emailVerified: principal.emailVerified === true,
          providerIds: Array.isArray(principal.providerIds) ? principal.providerIds : []
        }
      };
    }

    if (action === 'tenant_context') {
      return sksFirestoreBuildTenantContext_(input || {});
    }

    if (action === 'school_membership_self') {
      var selfVerified = requireFirebasePrincipal_(input || {});
      var selfPrincipal = sksFirestoreResolveTenantPrincipal_(selfVerified, '');
      var selfSchool = sksFirestoreGetDocument_('schools/' + selfPrincipal.schoolId);
      return { ok: true, data: { schoolId: selfPrincipal.schoolId, schoolName: String((selfSchool && selfSchool.fields && selfSchool.fields.name) || ''), role: selfPrincipal.role } };
    }

    if (action === 'school_invite_create') return sksTenantCreateInvite_(input || {});
    if (action === 'school_invite_list') return sksTenantListInvites_(input || {});
    if (action === 'school_invite_regenerate') return sksTenantRegenerateInvite_(input || {});
    if (action === 'school_invite_revoke') return sksTenantRevokeInvite_(input || {});
    if (action === 'school_invite_redeem') return sksTenantRedeemInvite_(input || {});
    if (action === 'student_activation_issue') return sksTenantIssueStudentCode_(input || {});
    if (action === 'student_activation_redeem') return sksTenantRedeemStudentCode_(input || {});
    if (action === 'school_roster_preview') return sksRosterPreviewAction_(input || {});
    if (action === 'school_roster_import_create') return sksRosterCreateImport_(input || {});
    if (action === 'school_roster_import_list') return sksRosterListImports_(input || {});
    if (action === 'school_roster_import_get') return sksRosterGetImport_(input || {});
    if (action === 'school_roster_import_correct') return sksRosterCorrectImport_(input || {});
    if (action === 'school_roster_import_decide') return sksRosterDecideImport_(input || {});
    if (action === 'school_roster_import_publish') return sksRosterPublishImport_(input || {});
    if (action === 'school_roster_activation_candidates') return sksRosterActivationCandidates_(input || {});

    // --- Stage 4A: Rubric CRUD (optimistic locking + audit log) ---
    if (action === 'rubric_list') return sksRubricList_(input || {});
    if (action === 'rubric_get') return sksRubricGet_(input || {});
    if (action === 'rubric_create') return sksRubricCreate_(input || {});
    if (action === 'rubric_update') return sksRubricUpdate_(input || {});
    if (action === 'rubric_delete') return sksRubricDelete_(input || {});

    // --- Stage 4B: Student Detail (class access + actorUid ownership) ---
    if (action === 'student_detail_get') return sksStudentDetailGet_(input || {});
    if (action === 'class_gradebook_get') return sksStudentClassGradebookGet_(input || {});

    throw new Error('ACTION_NOT_MIGRATED: Aksi belum tersedia pada dispatcher GAS aman.');
  } catch (err) {
    return sksSecureErrorResponse_(err);
  }
}

function sksSecureErrorResponse_(err) {
  var raw = String(err && err.message || 'INTERNAL_ERROR');
  var match = raw.match(/^([A-Z][A-Z0-9_]*):/);
  var code = match ? match[1] : 'REQUEST_REJECTED';
  var messages = {
    UNAUTHENTICATED: 'Identitas tidak valid atau sesi telah berakhir.',
    FORBIDDEN: 'Akses tidak diizinkan untuk akun ini.',
    NOT_FOUND: 'Data yang diminta tidak ditemukan.',
    BAD_REQUEST: 'Parameter permintaan tidak valid.',
    CONFLICT: 'Terjadi konflik data atau status. Muat ulang halaman lalu coba kembali.',
    VERSION_CONFLICT: 'Versi rubrik telah berubah di sesi lain. Muat ulang versi terbaru sebelum menyimpan.',
    PAYLOAD_TOO_LARGE: 'Ukuran atau jumlah data melebihi batas yang diizinkan.',
    BACKEND_NOT_CONFIGURED: 'Layanan belum dikonfigurasi oleh pengelola.',
    FIRESTORE_NOT_CONFIGURED: 'Database Firestore belum dikonfigurasi.',
    FIRESTORE_PERMISSION_DENIED: 'Akses layanan database ditolak.',
    FIRESTORE_TEMPORARILY_UNAVAILABLE: 'Database sementara tidak tersedia.',
    ACTION_NOT_MIGRATED: 'Aksi belum tersedia pada router aman.'
  };
  return {
    ok: false,
    error: { code: code, message: messages[code] || 'Permintaan tidak dapat diproses.' }
  };
}
