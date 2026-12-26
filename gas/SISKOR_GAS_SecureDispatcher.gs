/**
 * SISKOR-SKI — secure_v2 event dispatcher and action router.
 *
 * Additive GAS module. Install as a NEW .gs file alongside the existing
 * verification, tenant, and legacy identity bridge modules.
 *
 * This file does not alter legacy handlers, create tenant rows, or provision
 * identities. All protected actions derive authority from a verified ID token.
 */

function sksHandleSecureEvent_(event) {
  try {
    var request = event && typeof event === 'object' ? event : {};
    var method = String(request.httpMethod || 'GET').toUpperCase();
    if (method !== 'POST') {
      throw new Error('BAD_REQUEST: secure_v2 hanya menerima POST.');
    }

    // Read the JSON body only. Never accept ID tokens or credentials from URL
    // query parameters. The frontend sends text/plain JSON to avoid preflight.
    var raw = request.postData && request.postData.contents
      ? String(request.postData.contents).trim()
      : '';
    if (!raw || raw.length > 1024 * 1024) {
      throw new Error('BAD_REQUEST: Body permintaan kosong atau terlalu besar.');
    }

    var envelope;
    try {
      envelope = JSON.parse(raw);
    } catch (_) {
      throw new Error('BAD_REQUEST: Body secure_v2 harus berupa JSON yang valid.');
    }
    if (!envelope || typeof envelope !== 'object' || Array.isArray(envelope) ||
        String(envelope.action || '') !== 'secure_v2') {
      throw new Error('BAD_REQUEST: Envelope secure_v2 tidak valid.');
    }

    var secureAction = String(envelope.secureAction || '').trim();
    if (!secureAction) {
      throw new Error('BAD_REQUEST: secureAction wajib diisi.');
    }

    // Normalize the frontend transport contract to the action-router contract.
    // Preserve idToken and payload fields without trusting browser-supplied role/UID.
    var input = {};
    Object.keys(envelope).forEach(function(key) {
      if (key !== 'action' && key !== 'secureAction') input[key] = envelope[key];
    });
    input.action = secureAction;

    return sksHandleSecureAction_(input);
  } catch (err) {
    return sksSecureErrorResponse_(err);
  }
}

function sksHandleSecureAction_(params) {
  var input = params && typeof params === 'object' && !Array.isArray(params)
    ? params : {};
  var action = String(input.action || '').trim();

  try {
    if (action === 'ping') {
      return { ok: true, data: { service: 'siskor-gas-v2', status: 'available' } };
    }

    if (action === 'identity_self') {
      var self = requireFirebasePrincipal_(input);
      return {
        ok: true,
        data: {
          uid: self.uid,
          email: self.email,
          emailVerified: self.emailVerified,
          providerIds: self.providerIds
        }
      };
    }

    if (action === 'legacy_identity_verify') {
      return sksVerifyLegacyIdentityLink_(input);
    }

    if (action === 'tenant_context') {
      return sksBuildTenantContext_(input);
    }

    if (action === 'tenant_tasks_submissions') {
      var readPrincipal = sksRequireTenantContext_(input);
      return sksListTenantTasksAndSubmissions_(readPrincipal);
    }

    if (action === 'grade_update') {
      var principal = sksRequireTenantContext_(input);
      var gradeResult = sksUpdateTenantSubmissionGrade_(principal, input);
      return { ok: true, data: gradeResult };
    }

    throw new Error('ACTION_NOT_MIGRATED: Aksi belum tersedia pada router aman.');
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
    BACKEND_NOT_CONFIGURED: 'Layanan belum dikonfigurasi oleh pengelola.',
    TENANT_DATABASE_NOT_CONFIGURED: 'Database tenant belum dikonfigurasi.',
    TENANT_DATABASE_UNAVAILABLE: 'Database tenant tidak dapat diakses.',
    AUTH_SERVICE_UNAVAILABLE: 'Layanan verifikasi identitas sementara tidak tersedia.',
    ACTION_NOT_MIGRATED: 'Aksi belum tersedia pada router aman.'
  };
  return {
    ok: false,
    error: {
      code: code,
      message: messages[code] || 'Permintaan tidak dapat diproses.'
    }
  };
}
