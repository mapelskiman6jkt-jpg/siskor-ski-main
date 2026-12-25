/**
 * SISKOR-SKI — Secure GAS tenant modules (additive bundle).
 *
 * Add this as a NEW .gs file in the existing Apps Script project.
 * Do not replace or delete the existing Code.gs.
 *
 * Required Script Properties:
 *   FIREBASE_WEB_API_KEY
 *   FIREBASE_PROJECT_ID = siskor-ski
 *   SISKOR_SPREADSHEET_ID = existing SISKOR spreadsheet ID
 *
 * Secure transport envelope:
 *   POST JSON { action:"secure_v2", secureAction:"tenant_context" | "tenant_tasks_submissions" | "grade_update", ... }
 *   Firebase ID token must be sent in idToken in the JSON body, never in a URL.
 *
 * This bundle does not activate itself. The small Code.gs entrypoint patch is
 * documented in CodeGsEntryPatch.md. Do not deploy until the two-account
 * isolation test and the browser-to-GAS transport test pass.
 */

/* ================= gas/Identity.gs ================= */

/**
 * SISKOR-SKI GAS v2 identity gateway (additive; not wired to legacy actions yet).
 * Store FIREBASE_WEB_API_KEY in Apps Script Script Properties.
 * FIREBASE_PROJECT_ID must be siskor-ski.
 */
var SISKOR_GAS_FIREBASE_PROJECT_ID = 'siskor-ski';

function verifyFirebaseIdToken_(idToken) {
  if (typeof idToken !== 'string' || !idToken.trim()) {
    throw new Error('UNAUTHENTICATED: Firebase ID token wajib disertakan.');
  }
  var token = idToken.trim();
  if (token.length > 10000 || token.split('.').length !== 3) {
    throw new Error('UNAUTHENTICATED: Format Firebase ID token tidak valid.');
  }

  var props = PropertiesService.getScriptProperties();
  var apiKey = String(props.getProperty('FIREBASE_WEB_API_KEY') || '').trim();
  var projectId = String(props.getProperty('FIREBASE_PROJECT_ID') || SISKOR_GAS_FIREBASE_PROJECT_ID).trim();
  if (!apiKey || projectId !== SISKOR_GAS_FIREBASE_PROJECT_ID) {
    throw new Error('BACKEND_NOT_CONFIGURED: Konfigurasi verifikasi Firebase belum benar.');
  }

  // Firebase Identity Toolkit validates the supplied Firebase ID token against this project's API key.
  var endpoint = 'https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=' + encodeURIComponent(apiKey);
  var response;
  try {
    response = UrlFetchApp.fetch(endpoint, {
      method: 'post',
      contentType: 'application/json',
      payload: JSON.stringify({ idToken: token }),
      muteHttpExceptions: true
    });
  } catch (err) {
    throw new Error('AUTH_SERVICE_UNAVAILABLE: Verifikasi identitas tidak dapat dihubungi.');
  }
  if (response.getResponseCode() !== 200) {
    throw new Error('UNAUTHENTICATED: Firebase menolak token atau token sudah tidak berlaku.');
  }

  var body;
  try { body = JSON.parse(response.getContentText()); }
  catch (_) { throw new Error('AUTH_RESPONSE_INVALID: Respons verifikasi Firebase tidak valid.'); }
  var users = body && Array.isArray(body.users) ? body.users : [];
  if (users.length !== 1 || !users[0] || !users[0].localId) {
    throw new Error('UNAUTHENTICATED: Identitas Firebase tidak ditemukan.');
  }
  var user = users[0];
  if (user.disabled === true) {
    throw new Error('UNAUTHENTICATED: Akun Firebase dinonaktifkan.');
  }

  // The remote lookup verifies the token signature. Check project claims and revocation boundary as defense in depth.
  var claims = decodeFirebaseJwtPayload_(token);
  var nowSeconds = Math.floor(Date.now() / 1000);
  if (claims.aud !== projectId || claims.iss !== 'https://securetoken.google.com/' + projectId ||
      claims.sub !== String(user.localId) || !claims.exp || Number(claims.exp) <= nowSeconds ||
      !claims.iat || Number(claims.iat) > nowSeconds + 60 || !claims.auth_time ||
      Number(claims.auth_time) > nowSeconds + 60) {
    throw new Error('UNAUTHENTICATED: Klaim token Firebase tidak cocok dengan proyek atau masa berlaku.');
  }
  var validSince = Number(user.validSince || 0);
  if (validSince && Number(claims.iat) < validSince) {
    throw new Error('UNAUTHENTICATED: Token Firebase telah dicabut.');
  }

  return {
    uid: String(user.localId),
    email: typeof user.email === 'string' ? user.email : '',
    emailVerified: user.emailVerified === true,
    displayName: typeof user.displayName === 'string' ? user.displayName : '',
    providerIds: (Array.isArray(user.providerUserInfo) ? user.providerUserInfo : []).map(function (p) {
      return String(p.providerId || '');
    }).filter(Boolean)
  };
}

function decodeFirebaseJwtPayload_(token) {
  var parts = String(token).split('.');
  if (parts.length !== 3) throw new Error('UNAUTHENTICATED: Format token tidak valid.');
  try {
    var encoded = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    while (encoded.length % 4) encoded += '=';
    var bytes = Utilities.base64Decode(encoded);
    var json = Utilities.newBlob(bytes).getDataAsString('UTF-8');
    var claims = JSON.parse(json);
    if (!claims || typeof claims !== 'object' || Array.isArray(claims)) throw new Error('bad claims');
    return claims;
  } catch (_) {
    throw new Error('UNAUTHENTICATED: Klaim token Firebase tidak dapat dibaca.');
  }
}

function requireFirebasePrincipal_(params) {
  var input = params && typeof params === 'object' ? params : {};
  return verifyFirebaseIdToken_(input.idToken);
}

function assertWorkspaceUid_(principal, requestedUid) {
  if (!principal || !principal.uid || String(principal.uid) !== String(requestedUid || '')) {
    throw new Error('FORBIDDEN: Operasi lintas ruang kerja tidak diizinkan.');
  }
  return true;
}

// Do not call legacy handlers with browser-supplied usernames/roles until they are migrated
// to consume the verified principal and enforce ownership on every read/write.


/* ================= gas/Tenant.gs ================= */

/**
 * SISKOR-SKI GAS tenant authorization foundation.
 * Additive only: this module is NOT wired to legacy actions or production deployment.
 * All identities must come from verifyFirebaseIdToken_(); never accept role/UID as authority from a browser.
 */
function sksGetConfiguredTenantSpreadsheet_() {
  var id = String(PropertiesService.getScriptProperties().getProperty('SISKOR_SPREADSHEET_ID') || '').trim();
  if (!id) throw new Error('TENANT_DATABASE_NOT_CONFIGURED: Spreadsheet ID belum ditetapkan; tidak membuat database baru otomatis.');
  try { return SpreadsheetApp.openById(id); }
  catch (_) { throw new Error('TENANT_DATABASE_UNAVAILABLE: Spreadsheet tenant tidak dapat dibuka.'); }
}

function sksRequireTenantContext_(params) {
  var input = params && typeof params === 'object' ? params : {};
  var verified = requireFirebasePrincipal_(input);
  var school = sksResolveSchoolPrincipal_(verified, input.schoolId);
  return school;
}

var SKS_TENANT_SHEETS_ = {
  Schools: ['schoolId','name','status','createdAt'],
  SchoolMembers: ['schoolId','uid','role','status','email','createdAt'],
  SchoolClasses: ['schoolId','classId','name','status','createdAt'],
  ClassAssignments: ['schoolId','classId','teacherUid','status','createdAt'],
  StudentEnrollments: ['schoolId','classId','studentUid','status','effectiveFrom','effectiveTo','createdAt'],
  GradeAudit: ['eventId','schoolId','classId','studentUid','submissionId','actorUid','action','beforeJson','afterJson','createdAt'],
  GradeMutationRequests: ['requestId','schoolId','submissionId','actorUid','status','beforeJson','afterJson','createdAt','updatedAt'],
  PlatformOperators: ['uid','status','createdAt','createdBy'],
  LegacyIdentityLinks: ['schoolId','uid','legacyUserId','status','createdAt','createdBy'],
  AssignmentTenantLinks: ['schoolId','assignmentId','classId','teacherUid','status'],
  SubmissionTenantLinks: ['schoolId','submissionId','assignmentId','classId','studentUid','status']
};

function sksTenantEnsureSchema_() {
  var ss = sksGetConfiguredTenantSpreadsheet_();
  Object.keys(SKS_TENANT_SHEETS_).forEach(function(name) {
    var expected = SKS_TENANT_SHEETS_[name];
    var sheet = ss.getSheetByName(name);
    if (!sheet) {
      sheet = ss.insertSheet(name);
      sheet.getRange(1, 1, 1, expected.length).setValues([expected]);
      return;
    }
    if (sheet.getLastRow() === 0) {
      sheet.getRange(1, 1, 1, expected.length).setValues([expected]);
      return;
    }
    var actual = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0].map(String);
    if (actual.length !== expected.length || expected.some(function(h, i) { return actual[i] !== h; })) {
      throw new Error('TENANT_SCHEMA_MISMATCH: Sheet ' + name + ' memiliki header berbeda; data tidak diubah.');
    }
  });
  return true;
}

function sksTenantRows_(sheetName) {
  var sh = sksGetConfiguredTenantSpreadsheet_().getSheetByName(sheetName);
  if (!sh || sh.getLastRow() < 2) return [];
  var headers = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0].map(String);
  return sh.getRange(2, 1, sh.getLastRow() - 1, headers.length).getValues().map(function(row, index) {
    var item = { _rowIndex: index + 2 };
    headers.forEach(function(key, i) { item[key] = row[i]; });
    return item;
  });
}

function sksTenantActive_(value) { return String(value || '').trim().toUpperCase() === 'ACTIVE'; }

function sksResolveSchoolPrincipal_(verifiedPrincipal, requestedSchoolId) {
  if (!verifiedPrincipal || !verifiedPrincipal.uid) throw new Error('UNAUTHENTICATED: Identitas terverifikasi wajib ada.');
  var schoolId = String(requestedSchoolId || '').trim();
  if (!schoolId) throw new Error('BAD_REQUEST: School ID wajib diisi.');
  var school = sksTenantRows_('Schools').filter(function(x) {
    return String(x.schoolId) === schoolId && sksTenantActive_(x.status);
  });
  if (school.length !== 1) throw new Error('NOT_FOUND: Sekolah tidak ditemukan atau tidak aktif.');
  var memberships = sksTenantRows_('SchoolMembers').filter(function(x) {
    return String(x.schoolId) === schoolId && String(x.uid) === String(verifiedPrincipal.uid) && sksTenantActive_(x.status);
  });
  if (memberships.length !== 1) throw new Error('FORBIDDEN: Keanggotaan sekolah tidak ditemukan atau ambigu.');
  var role = String(memberships[0].role || '').trim().toLowerCase();
  if (['school_admin','teacher','student'].indexOf(role) < 0) throw new Error('FORBIDDEN: Peran sekolah tidak valid.');
  return { uid: String(verifiedPrincipal.uid), schoolId: schoolId, role: role, email: String(verifiedPrincipal.email || '') };
}

function sksRequireSchoolRole_(principal, allowedRoles) {
  if (!principal || allowedRoles.indexOf(principal.role) < 0) throw new Error('FORBIDDEN: Peran tidak memiliki izin untuk tindakan ini.');
  return true;
}

function sksRequireClassAccess_(principal, classId) {
  if (!principal || !principal.uid || !principal.schoolId) throw new Error('UNAUTHENTICATED: Konteks sekolah tidak valid.');
  var id = String(classId || '').trim();
  if (!id) throw new Error('BAD_REQUEST: Class ID wajib diisi.');
  var klass = sksTenantRows_('SchoolClasses').filter(function(x) {
    return String(x.schoolId) === principal.schoolId && String(x.classId) === id && sksTenantActive_(x.status);
  });
  if (klass.length !== 1) throw new Error('NOT_FOUND: Kelas tidak ditemukan atau tidak aktif.');
  if (principal.role === 'school_admin') return true;
  if (principal.role === 'teacher') {
    var assigned = sksTenantRows_('ClassAssignments').filter(function(x) {
      return String(x.schoolId) === principal.schoolId && String(x.classId) === id &&
        String(x.teacherUid) === principal.uid && sksTenantActive_(x.status);
    });
    if (assigned.length === 1) return true;
  }
  if (principal.role === 'student') {
    var enrolled = sksTenantRows_('StudentEnrollments').filter(function(x) {
      return String(x.schoolId) === principal.schoolId && String(x.classId) === id &&
        String(x.studentUid) === principal.uid && sksTenantActive_(x.status);
    });
    if (enrolled.length === 1) return true;
  }
  throw new Error('FORBIDDEN: Pengguna tidak memiliki akses ke kelas ini.');
}

function sksRequireGradeEditAccess_(principal, classId) {
  if (!principal || principal.role !== 'teacher') {
    throw new Error('FORBIDDEN: Hanya guru pengampu yang boleh mengubah nilai; Admin Sekolah hanya dapat melihat/mengelola keanggotaan.');
  }
  return sksRequireClassAccess_(principal, classId);
}

function sksAppendGradeAudit_(principal, event) {
  if (!principal || principal.role !== 'teacher') throw new Error('FORBIDDEN: Audit perubahan nilai hanya untuk guru pengampu.');
  var data = event && typeof event === 'object' ? event : {};
  sksRequireGradeEditAccess_(principal, data.classId);
  if (!data.submissionId || !data.studentUid) throw new Error('BAD_REQUEST: Identitas submission dan siswa wajib diisi.');
  var enrollment = sksTenantRows_('StudentEnrollments').filter(function(x) {
    return String(x.schoolId) === principal.schoolId && String(x.classId) === String(data.classId) &&
      String(x.studentUid) === String(data.studentUid) && sksTenantActive_(x.status);
  });
  if (enrollment.length !== 1) throw new Error('FORBIDDEN: Siswa tidak memiliki tepat satu enrollment aktif pada kelas ini.');
  var sh = sksGetConfiguredTenantSpreadsheet_().getSheetByName('GradeAudit');
  var beforeJson = JSON.stringify(data.before === undefined ? null : data.before);
  var afterJson = JSON.stringify(data.after === undefined ? null : data.after);
  if (beforeJson.length > 30000 || afterJson.length > 30000) throw new Error('BAD_REQUEST: Data audit terlalu besar.');
  sh.appendRow(['GRA-' + Utilities.getUuid(), principal.schoolId, String(data.classId), String(data.studentUid),
    String(data.submissionId), principal.uid, String(data.action || 'GRADE_UPDATE'), beforeJson, afterJson, new Date().toISOString()]);
  return true;
}

// Platform operator provisioning remains a manual, separately reviewed operation.
// No browser-facing action may add operators or memberships.

// Read-only tenant bootstrap payload. This function is intentionally not wired to
// doGet/doPost yet; a later router must call it only after token verification.
function sksBuildTenantContext_(params) {
  var principal = sksRequireTenantContext_(params);
  var schools = sksTenantRows_('Schools').filter(function(x) {
    return String(x.schoolId) === principal.schoolId && sksTenantActive_(x.status);
  });
  if (schools.length !== 1) throw new Error('NOT_FOUND: Konteks sekolah tidak valid atau ambigu.');

  var assignments = sksTenantRows_('ClassAssignments');
  var enrollments = sksTenantRows_('StudentEnrollments');
  var classes = sksTenantRows_('SchoolClasses').filter(function(klass) {
    if (String(klass.schoolId) !== principal.schoolId || !sksTenantActive_(klass.status)) return false;
    var classId = String(klass.classId || '');
    if (!classId) return false;
    if (principal.role === 'school_admin') return true;
    if (principal.role === 'teacher') {
      var ownAssignments = assignments.filter(function(a) {
        return String(a.schoolId) === principal.schoolId && String(a.classId) === classId &&
          String(a.teacherUid) === principal.uid && sksTenantActive_(a.status);
      });
      return ownAssignments.length === 1;
    }
    if (principal.role === 'student') {
      var ownEnrollments = enrollments.filter(function(e) {
        return String(e.schoolId) === principal.schoolId && String(e.classId) === classId &&
          String(e.studentUid) === principal.uid && sksTenantActive_(e.status);
      });
      return ownEnrollments.length === 1;
    }
    return false;
  }).filter(function(klass, index, all) {
    // Ambiguous duplicate class IDs are omitted rather than exposing an arbitrary row.
    return all.filter(function(other) {
      return String(other.schoolId) === principal.schoolId &&
        String(other.classId) === String(klass.classId) && sksTenantActive_(other.status);
    }).length === 1;
  }).map(function(klass) {
    return { classId: String(klass.classId), name: String(klass.name || '') };
  });

  classes.sort(function(a, b) { return a.name.localeCompare(b.name); });
  return {
    ok: true,
    data: {
      school: { schoolId: principal.schoolId, name: String(schools[0].name || '') },
      principal: { uid: principal.uid, role: principal.role, email: principal.email },
      classes: classes
    }
  };
}

// Secure v2 action dispatcher. It is deliberately separate from the legacy
// handleRequest_() and must never fall through to legacy username/role handlers.
function sksHandleSecureAction_(params) {
  var input = params && typeof params === 'object' && !Array.isArray(params) ? params : {};
  var action = String(input.action || '').trim();
  try {
    if (action === 'ping') {
      return { ok: true, data: { service: 'siskor-gas-v2', status: 'available' } };
    }
    if (action === 'isolation_test_write' || action === 'isolation_test_read' || action === 'isolation_test_cleanup') {\n      return sksIsolationTestAction_(input);\n    }\n    if (action === 'identity_self') {
      // Self-only identity check: UID is derived exclusively from the verified token.
      // No caller-supplied UID, role, or school identifier is accepted here.
      var self = requireFirebasePrincipal_(input);
      return { ok: true, data: {
        uid: self.uid,
        email: self.email,
        emailVerified: self.emailVerified,
        providerIds: self.providerIds
      } };
    }
    if (action === 'tenant_context') {
      return sksBuildTenantContext_(input);
    }
    if (action === 'tenant_tasks_submissions') {
      var readPrincipal = sksRequireTenantContext_(input);
      return sksListTenantTasksAndSubmissions_(readPrincipal);
    }
    if (action === 'grade_update') {
      // The principal is resolved from the verified Firebase token and active
      // school membership. Client-supplied uid/role fields are never authority.
      var principal = sksRequireTenantContext_(input);
      var gradeResult = sksUpdateTenantSubmissionGrade_(principal, input);
      return { ok: true, data: gradeResult };
    }
    return { ok: false, error: { code: 'ACTION_NOT_MIGRATED', message: 'Aksi belum tersedia pada router aman.' } };
  } catch (err) {
    var raw = String(err && err.message || 'INTERNAL_ERROR');
    var match = raw.match(/^([A-Z_]+):/);
    var code = match ? match[1] : 'REQUEST_REJECTED';
    var safeMessage = code === 'UNAUTHENTICATED' ? 'Identitas tidak valid atau sesi telah berakhir.' :
      code === 'FORBIDDEN' ? 'Akses tidak diizinkan untuk akun ini.' :
      code === 'NOT_FOUND' ? 'Data yang diminta tidak ditemukan.' :
      code === 'BAD_REQUEST' ? 'Parameter permintaan tidak valid.' :
      code === 'BACKEND_NOT_CONFIGURED' || code === 'TENANT_DATABASE_NOT_CONFIGURED' || code === 'TENANT_DATABASE_UNAVAILABLE' ? 'Layanan belum dikonfigurasi oleh pengelola.' :
      'Permintaan tidak dapat diproses.';
    return { ok: false, error: { code: code, message: safeMessage } };
  }
}

// Parse only a bounded JSON POST body or ordinary GET parameters. This helper
// returns data only; deployment adapters must serialize it without enabling CORS
// wildcards or exposing legacy routes.
function sksParseSecureRequest_(event) {
  var e = event && typeof event === 'object' ? event : {};
  var params = e.parameter && typeof e.parameter === 'object' ? e.parameter : {};
  // Apps Script Web App event objects do not reliably expose httpMethod.
  // Infer POST from postData when the entrypoint does not pass an explicit method.
  var inferredMethod = e.httpMethod || e.method || (e.postData && typeof e.postData.contents === 'string' ? 'POST' : 'GET');
  var method = String(inferredMethod).toUpperCase();
  if (method === 'GET') return params;
  if (method !== 'POST') throw new Error('BAD_REQUEST: Metode permintaan tidak didukung.');
  var contents = e.postData && typeof e.postData.contents === 'string' ? e.postData.contents : '';
  if (!contents || contents.length > 50000) throw new Error('BAD_REQUEST: Isi permintaan kosong atau terlalu besar.');
  var parsed;
  try { parsed = JSON.parse(contents); }
  catch (_) { throw new Error('BAD_REQUEST: Isi POST harus berupa JSON yang valid.'); }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('BAD_REQUEST: Bentuk JSON tidak valid.');
  return parsed;
}

function sksHandleSecureEvent_(event) {
  try {
    var method = String(event && (event.httpMethod || event.method) ||
    (event && event.postData && typeof event.postData.contents === 'string' ? 'POST' : 'GET')).toUpperCase();
    var params = sksParseSecureRequest_(event);
    // Legacy Code.gs can forward a namespaced action without colliding with
    // its existing action names. The secureAction value is still allowlisted below.
    if (String(params.action || '') === 'secure_v2') {
      params.action = String(params.secureAction || '').trim();
      delete params.secureAction;
    }
    if (method === 'GET' && String(params.action || '') !== 'ping') {
      return { ok: false, error: { code: 'METHOD_NOT_ALLOWED', message: 'Aksi terautentikasi harus menggunakan POST.' } };
    }
    return sksHandleSecureAction_(params);
  } catch (err) {
    var raw = String(err && err.message || 'BAD_REQUEST');
    var match = raw.match(/^([A-Z_]+):/);
    return { ok: false, error: { code: match ? match[1] : 'BAD_REQUEST', message: 'Permintaan tidak valid.' } };
  }
}



/* ================= gas/LegacyIdentityBridge.gs ================= */

/**
 * SISKOR-SKI GAS legacy identity bridge — additive, read-only.
 *
 * Bridges a verified Firebase principal to one legacy Users row without using
 * legacy passwords or browser-supplied usernames as identity. This module is
 * intentionally not wired to doGet/doPost or legacy handlers.
 *
 * Provisioning of LegacyIdentityLinks is an operator-only migration task.
 * Never create links from a browser request.
 */
var SISKOR_LEGACY_IDENTITY_LINK_HEADERS_ = [
  'schoolId', 'uid', 'legacyUserId', 'status', 'createdAt', 'createdBy'
];

function sksResolveLegacyIdentityLink_(principal) {
  if (!principal || !principal.uid || !principal.schoolId || !principal.role) {
    throw new Error('UNAUTHENTICATED: Principal tenant wajib terverifikasi.');
  }
  var linksSheet = sksGetConfiguredTenantSpreadsheet_().getSheetByName('LegacyIdentityLinks');
  if (!linksSheet || linksSheet.getLastRow() < 2) {
    throw new Error('NOT_FOUND: Pemetaan akun lama belum tersedia.');
  }
  var links = sksReadSheetObjects_(linksSheet).filter(function(row) {
    return String(row.schoolId) === String(principal.schoolId) &&
      String(row.uid) === String(principal.uid) &&
      String(row.status || '').toUpperCase() === 'ACTIVE';
  });
  if (links.length !== 1) {
    throw new Error('FORBIDDEN: Pemetaan akun lama tidak ditemukan atau ambigu.');
  }
  return links[0];
}

function sksReadSheetObjects_(sheet) {
  var lastRow = sheet.getLastRow();
  var lastCol = sheet.getLastColumn();
  if (lastRow < 2 || lastCol < 1) return [];
  var headers = sheet.getRange(1, 1, 1, lastCol).getValues()[0].map(String);
  return sheet.getRange(2, 1, lastRow - 1, lastCol).getValues().map(function(values, index) {
    var row = { _rowIndex: index + 2 };
    headers.forEach(function(header, column) { row[header] = values[column]; });
    return row;
  });
}

/**
 * Returns only the caller's own sanitized legacy profile.
 * Requires prior tenant principal resolution and a unique operator-provisioned
 * UID-to-legacyUserId link. Never returns password or settings/secrets.
 */
function sksGetOwnLegacyProfile_(principal) {
  var link = sksResolveLegacyIdentityLink_(principal);
  var usersSheet = sksGetConfiguredTenantSpreadsheet_().getSheetByName('Users');
  if (!usersSheet) throw new Error('NOT_FOUND: Data akun lama belum tersedia.');
  var matches = sksReadSheetObjects_(usersSheet).filter(function(user) {
    return String(user.id) === String(link.legacyUserId);
  });
  if (matches.length !== 1) {
    throw new Error('FORBIDDEN: Data akun lama tidak ditemukan atau ambigu.');
  }
  var user = matches[0];
  var legacyRole = String(user.role || '').toUpperCase();
  var expectedRole = principal.role === 'school_admin' ? 'ADMIN' :
    principal.role === 'teacher' ? 'TEACHER' : 'STUDENT';
  if (legacyRole !== expectedRole) {
    throw new Error('FORBIDDEN: Peran akun lama tidak cocok dengan membership sekolah.');
  }
  return {
    ok: true,
    data: {
      id: String(user.id || ''),
      username: String(user.username || ''),
      role: legacyRole,
      name: String(user.name || ''),
      nisn: String(user.nisn || ''),
      className: String(user.className || ''),
      subjects: String(user.subjects || ''),
      mustChangePass: String(user.mustChangePass || 'false') === 'true'
    }
  };
}


/**
 * Lists sanitized school profiles with strict role scope.
 * Admin: active school members. Teacher: self + active students in assigned
 * classes. Student: self only. Every returned profile requires a unique active
 * UID-to-legacy-user mapping; unmapped/ambiguous identities are omitted.
 */
function sksListTenantProfiles_(principal) {
  if (!principal || !principal.uid || !principal.schoolId ||
      ['school_admin','teacher','student'].indexOf(principal.role) < 0) {
    throw new Error('UNAUTHENTICATED: Principal tenant wajib terverifikasi.');
  }
  var members = sksTenantRows_('SchoolMembers').filter(function(member) {
    return String(member.schoolId) === principal.schoolId &&
      String(member.status || '').toUpperCase() === 'ACTIVE';
  });
  var activeStudentUids = {};
  members.forEach(function(member) {
    if (String(member.role || '').toLowerCase() === 'student') activeStudentUids[String(member.uid)] = true;
  });
  var allowedUids = {};
  if (principal.role === 'school_admin') {
    members.forEach(function(member) { allowedUids[String(member.uid)] = true; });
  } else if (principal.role === 'teacher') {
    allowedUids[principal.uid] = true;
    var assignedClassIds = {};
    sksTenantRows_('ClassAssignments').forEach(function(row) {
      if (String(row.schoolId) === principal.schoolId &&
          String(row.teacherUid) === principal.uid &&
          String(row.status || '').toUpperCase() === 'ACTIVE') {
        assignedClassIds[String(row.classId)] = true;
      }
    });
    sksTenantRows_('StudentEnrollments').forEach(function(row) {
      if (String(row.schoolId) === principal.schoolId &&
          assignedClassIds[String(row.classId)] &&
          String(row.status || '').toUpperCase() === 'ACTIVE' &&
          activeStudentUids[String(row.studentUid)]) {
        allowedUids[String(row.studentUid)] = true;
      }
    });
  } else {
    allowedUids[principal.uid] = true;
  }

  var spreadsheet = sksGetConfiguredTenantSpreadsheet_();
  var linksSheet = spreadsheet.getSheetByName('LegacyIdentityLinks');
  var usersSheet = spreadsheet.getSheetByName('Users');
  if (!linksSheet || !usersSheet) return { ok: true, data: { profiles: [] } };
  var links = sksReadSheetObjects_(linksSheet);
  var users = sksReadSheetObjects_(usersSheet);
  var profiles = [];
  Object.keys(allowedUids).forEach(function(uid) {
    var memberMatches = members.filter(function(member) { return String(member.uid) === uid; });
    if (memberMatches.length !== 1) return;
    var linkMatches = links.filter(function(link) {
      return String(link.schoolId) === principal.schoolId && String(link.uid) === uid &&
        String(link.status || '').toUpperCase() === 'ACTIVE';
    });
    if (linkMatches.length !== 1) return;
    var userMatches = users.filter(function(user) {
      return String(user.id) === String(linkMatches[0].legacyUserId);
    });
    if (userMatches.length !== 1) return;
    var user = userMatches[0];
    var memberRole = String(memberMatches[0].role || '').toLowerCase();
    var expectedRole = memberRole === 'school_admin' ? 'ADMIN' :
      memberRole === 'teacher' ? 'TEACHER' : memberRole === 'student' ? 'STUDENT' : '';
    if (!expectedRole || String(user.role || '').toUpperCase() !== expectedRole) return;
    profiles.push({
      uid: uid,
      role: memberRole,
      id: String(user.id || ''),
      username: String(user.username || ''),
      name: String(user.name || ''),
      nisn: String(user.nisn || ''),
      className: String(user.className || ''),
      subjects: String(user.subjects || ''),
      mustChangePass: String(user.mustChangePass || 'false') === 'true'
    });
  });
  profiles.sort(function(a, b) {
    if (a.role !== b.role) return a.role.localeCompare(b.role);
    return a.name.localeCompare(b.name);
  });
  return { ok: true, data: { profiles: profiles } };
}


/**
 * Read-only task/submission bridge. Ownership links are operator-provisioned
 * after review; legacy username/className fields are never authorization data.
 *
 * Required sheets:
 * AssignmentTenantLinks(schoolId,assignmentId,classId,teacherUid,status)
 * SubmissionTenantLinks(schoolId,submissionId,assignmentId,classId,studentUid,status)
 */
function sksListTenantTasksAndSubmissions_(principal) {
  if (!principal || !principal.uid || !principal.schoolId ||
      ['school_admin','teacher','student'].indexOf(principal.role) < 0) {
    throw new Error('UNAUTHENTICATED: Principal tenant wajib terverifikasi.');
  }
  var ss = sksGetConfiguredTenantSpreadsheet_();
  var assignmentLinksSheet = ss.getSheetByName('AssignmentTenantLinks');
  var submissionLinksSheet = ss.getSheetByName('SubmissionTenantLinks');
  if (!assignmentLinksSheet || !submissionLinksSheet) {
    return { ok: true, data: { assignments: [], submissions: [], migrationReady: false } };
  }
  var assignmentsSheet = ss.getSheetByName('Assignments');
  var submissionsSheet = ss.getSheetByName('Submissions');
  if (!assignmentsSheet || !submissionsSheet) {
    return { ok: true, data: { assignments: [], submissions: [], migrationReady: false } };
  }
  var allAssignmentLinks = sksReadSheetObjects_(assignmentLinksSheet).filter(function(link) {
    return String(link.status || '').toUpperCase() === 'ACTIVE';
  });
  var allSubmissionLinks = sksReadSheetObjects_(submissionLinksSheet).filter(function(link) {
    return String(link.status || '').toUpperCase() === 'ACTIVE';
  });
  var assignmentLinks = allAssignmentLinks.filter(function(link) {
    return String(link.schoolId) === principal.schoolId;
  });
  var submissionLinks = allSubmissionLinks.filter(function(link) {
    return String(link.schoolId) === principal.schoolId;
  });
  var classIds = {};
  if (principal.role === 'school_admin') {
    sksTenantRows_('SchoolClasses').forEach(function(klass) {
      if (String(klass.schoolId) === principal.schoolId && sksTenantActive_(klass.status)) classIds[String(klass.classId)] = true;
    });
  } else if (principal.role === 'teacher') {
    sksTenantRows_('ClassAssignments').forEach(function(row) {
      if (String(row.schoolId) === principal.schoolId && String(row.teacherUid) === principal.uid &&
          sksTenantActive_(row.status)) classIds[String(row.classId)] = true;
    });
  } else {
    sksTenantRows_('StudentEnrollments').forEach(function(row) {
      if (String(row.schoolId) === principal.schoolId && String(row.studentUid) === principal.uid &&
          sksTenantActive_(row.status)) classIds[String(row.classId)] = true;
    });
  }

  var allowedAssignmentIds = {};
  assignmentLinks.forEach(function(link) {
    var id = String(link.assignmentId || '');
    var classId = String(link.classId || '');
    if (!id || !classId || !classIds[classId]) return;
    if (principal.role === 'teacher' && String(link.teacherUid) !== principal.uid) return;
    if (principal.role === 'student') {
      var enrollment = sksTenantRows_('StudentEnrollments').filter(function(row) {
        return String(row.schoolId) === principal.schoolId && String(row.classId) === classId &&
          String(row.studentUid) === principal.uid && sksTenantActive_(row.status);
      });
      if (enrollment.length !== 1) return;
    }
    allowedAssignmentIds[id] = link;
  });
  var assignmentRows = sksReadSheetObjects_(assignmentsSheet);
  var assignments = [];
  Object.keys(allowedAssignmentIds).forEach(function(id) {
    var mapped = allAssignmentLinks.filter(function(link) { return String(link.assignmentId) === id; });
    var records = assignmentRows.filter(function(row) { return String(row.id) === id; });
    if (mapped.length !== 1 || String(mapped[0].schoolId) !== principal.schoolId || records.length !== 1) return;
    var row = records[0];
    assignments.push({
      id: String(row.id || ''), title: String(row.title || ''), type: String(row.type || ''),
      classId: String(mapped[0].classId || ''), subject: String(row.subject || ''),
      dueDate: String(row.dueDate || ''), maxScore: Number(row.maxScore || 100),
      rubric: String(row.rubric || ''), formUrl: String(row.formUrl || ''),
      questionsJson: String(row.questionsJson || '[]'), createdAt: String(row.createdAt || '')
    });
  });

  // A submission is visible only when its parent assignment passed every
  // ownership and global-uniqueness check above.
  var assignmentSet = {};
  assignments.forEach(function(assignment) { assignmentSet[assignment.id] = assignment; });
  var submissionRows = sksReadSheetObjects_(submissionsSheet);
  var submissions = [];
  submissionLinks.forEach(function(link) {
    var submissionId = String(link.submissionId || '');
    var assignmentId = String(link.assignmentId || '');
    var classId = String(link.classId || '');
    var studentUid = String(link.studentUid || '');
    if (!submissionId || !assignmentSet[assignmentId] || !classIds[classId]) return;
    if (String(assignmentSet[assignmentId].classId) !== classId) return;
    if (principal.role === 'student' && studentUid !== principal.uid) return;
    if (principal.role === 'teacher') {
      var enrolled = sksTenantRows_('StudentEnrollments').filter(function(row) {
        return String(row.schoolId) === principal.schoolId && String(row.classId) === classId &&
          String(row.studentUid) === studentUid && sksTenantActive_(row.status);
      });
      if (enrolled.length !== 1) return;
    }
    var sameIdLinks = allSubmissionLinks.filter(function(other) { return String(other.submissionId) === submissionId; });
    var sameIdRows = submissionRows.filter(function(row) { return String(row.id) === submissionId; });
    if (sameIdLinks.length !== 1 || String(sameIdLinks[0].schoolId) !== principal.schoolId || sameIdRows.length !== 1 ||
        String(sameIdRows[0].assignmentId) !== assignmentId) return;
    var row = sameIdRows[0];
    submissions.push({
      id: submissionId, assignmentId: assignmentId, studentUid: studentUid,
      studentName: String(row.studentName || ''), classId: classId,
      answerText: String(row.answerText || ''), fileUrl: String(row.fileUrl || ''),
      fileName: String(row.fileName || ''), fileSize: Number(row.fileSize || 0),
      score: row.score === '' ? null : Number(row.score), feedback: String(row.feedback || ''),
      status: String(row.status || ''), submittedAt: String(row.submittedAt || ''),
      gradedAt: String(row.gradedAt || '')
    });
  });
  return { ok: true, data: { assignments: assignments, submissions: submissions, migrationReady: true } };
}


/**
 * Secure grade mutation for the legacy Submissions sheet.
 * This is an additive helper only: it is not routed from doPost and is not deployed.
 * It never trusts browser-supplied role, UID, class, student, or teacher identity.
 */
function sksUpdateTenantSubmissionGrade_(principal, input) {
  if (!principal || principal.role !== 'teacher' || !principal.uid || !principal.schoolId) {
    throw new Error('FORBIDDEN: Hanya guru dengan identitas tenant terverifikasi yang boleh mengubah nilai.');
  }
  var data = input && typeof input === 'object' ? input : {};
  var submissionId = String(data.submissionId || '').trim();
  var requestId = String(data.requestId || '').trim();
  if (data.score === null || data.score === undefined || String(data.score).trim() === '') {
    throw new Error('BAD_REQUEST: Nilai wajib diisi dengan angka.');
  }
  var score = Number(data.score);
  var feedback = String(data.feedback || '').trim();
  if (!submissionId || submissionId.length > 160) throw new Error('BAD_REQUEST: Submission ID tidak valid.');
  if (!/^[A-Za-z0-9._:-]{8,128}$/.test(requestId)) throw new Error('BAD_REQUEST: Request ID idempotensi wajib valid.');
  if (!isFinite(score) || score < 0) throw new Error('BAD_REQUEST: Nilai harus berupa angka nol atau lebih.');
  if (feedback.length > 5000) throw new Error('BAD_REQUEST: Umpan balik terlalu panjang.');

  var lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    var ss = sksGetConfiguredTenantSpreadsheet_();
    var required = ['AssignmentTenantLinks','SubmissionTenantLinks','Assignments','Submissions',
      'SchoolClasses','ClassAssignments','StudentEnrollments','SchoolMembers','GradeAudit','GradeMutationRequests'];
    var sheets = {};
    required.forEach(function(name) {
      sheets[name] = ss.getSheetByName(name);
      if (!sheets[name]) throw new Error('BACKEND_NOT_CONFIGURED: Data penilaian tenant belum disiapkan.');
    });

    var requests = sksReadSheetObjects_(sheets.GradeMutationRequests).filter(function(row) {
      return String(row.requestId) === requestId;
    });
    if (requests.length) {
      if (requests.length !== 1 || String(requests[0].schoolId) !== principal.schoolId ||
          String(requests[0].actorUid) !== principal.uid ||
          String(requests[0].submissionId) !== submissionId) {
        throw new Error('FORBIDDEN: Request ID sudah digunakan untuk operasi lain.');
      }
      if (String(requests[0].status) === 'COMMITTED') {
        var priorAfter = {};
        try { priorAfter = JSON.parse(String(requests[0].afterJson || '{}')); } catch (_) {}
        if (Number(priorAfter.score) !== score || String(priorAfter.feedback || '') !== feedback) {
          throw new Error('CONFLICT: Request ID yang sama dikirim dengan isi penilaian berbeda.');
        }
        return { ok: true, idempotent: true, submissionId: submissionId, score: score };
      }
      throw new Error('CONFLICT: Permintaan nilai sebelumnya belum selesai dan perlu verifikasi.');
    }

    var submissionLinks = sksReadSheetObjects_(sheets.SubmissionTenantLinks).filter(function(row) {
      return String(row.submissionId) === submissionId && sksTenantActive_(row.status);
    });
    if (submissionLinks.length !== 1 || String(submissionLinks[0].schoolId) !== principal.schoolId) {
      throw new Error('FORBIDDEN: Submission tidak terpetakan secara unik ke sekolah ini.');
    }
    var link = submissionLinks[0];
    var assignmentId = String(link.assignmentId || '');
    var classId = String(link.classId || '');
    var studentUid = String(link.studentUid || '');
    if (!assignmentId || !classId || !studentUid) throw new Error('FORBIDDEN: Pemetaan submission tidak lengkap.');

    var allAssignmentLinks = sksReadSheetObjects_(sheets.AssignmentTenantLinks).filter(function(row) {
      return String(row.assignmentId) === assignmentId && sksTenantActive_(row.status);
    });
    if (allAssignmentLinks.length !== 1 || String(allAssignmentLinks[0].schoolId) !== principal.schoolId ||
        String(allAssignmentLinks[0].classId) !== classId || String(allAssignmentLinks[0].teacherUid) !== principal.uid) {
      throw new Error('FORBIDDEN: Tugas bukan milik guru pengampu pada kelas ini.');
    }
    var classes = sksTenantRows_('SchoolClasses').filter(function(row) {
      return String(row.schoolId) === principal.schoolId && String(row.classId) === classId && sksTenantActive_(row.status);
    });
    var assignments = sksReadSheetObjects_(sheets.Assignments).filter(function(row) {
      return String(row.id) === assignmentId;
    });
    var submissions = sksReadSheetObjects_(sheets.Submissions).filter(function(row) {
      return String(row.id) === submissionId && String(row.assignmentId) === assignmentId;
    });
    var teacherAssignments = sksTenantRows_('ClassAssignments').filter(function(row) {
      return String(row.schoolId) === principal.schoolId && String(row.classId) === classId &&
        String(row.teacherUid) === principal.uid && sksTenantActive_(row.status);
    });
    var studentMemberships = sksTenantRows_('SchoolMembers').filter(function(row) {
      return String(row.schoolId) === principal.schoolId && String(row.uid) === studentUid &&
        String(row.role).toLowerCase() === 'student' && sksTenantActive_(row.status);
    });
    var enrollments = sksTenantRows_('StudentEnrollments').filter(function(row) {
      return String(row.schoolId) === principal.schoolId && String(row.classId) === classId &&
        String(row.studentUid) === studentUid && sksTenantActive_(row.status);
    });
    if (classes.length !== 1 || assignments.length !== 1 || submissions.length !== 1 ||
        teacherAssignments.length !== 1 || studentMemberships.length !== 1 || enrollments.length !== 1) {
      throw new Error('FORBIDDEN: Kepemilikan tugas, guru, siswa, atau kelas tidak valid/ambigu.');
    }
    var maxScore = Number(assignments[0].maxScore || 100);
    if (!isFinite(maxScore) || maxScore <= 0 || score > maxScore) {
      throw new Error('BAD_REQUEST: Nilai melebihi batas maksimal tugas.');
    }

    var submissionSheet = sheets.Submissions;
    var headers = submissionSheet.getRange(1, 1, 1, submissionSheet.getLastColumn()).getValues()[0].map(String);
    var columns = {};
    ['score','feedback','status','gradedAt'].forEach(function(name) {
      var positions = [];
      headers.forEach(function(header, index) { if (header === name) positions.push(index + 1); });
      if (positions.length !== 1) throw new Error('BACKEND_NOT_CONFIGURED: Kolom penilaian legacy tidak sesuai.');
      columns[name] = positions[0];
    });
    var before = {
      score: submissions[0].score === '' ? null : Number(submissions[0].score),
      feedback: String(submissions[0].feedback || ''),
      status: String(submissions[0].status || ''),
      gradedAt: String(submissions[0].gradedAt || '')
    };
    var now = new Date().toISOString();
    var after = { score: score, feedback: feedback, status: 'GRADED', gradedAt: now };
    var requestSheet = sheets.GradeMutationRequests;
    requestSheet.appendRow([requestId, principal.schoolId, submissionId, principal.uid, 'PENDING',
      JSON.stringify(before), JSON.stringify(after), now, now]);
    var requestRow = requestSheet.getLastRow();

    submissionSheet.getRange(submissions[0]._rowIndex, columns.score).setValue(score);
    submissionSheet.getRange(submissions[0]._rowIndex, columns.feedback).setValue(feedback);
    submissionSheet.getRange(submissions[0]._rowIndex, columns.status).setValue('GRADED');
    submissionSheet.getRange(submissions[0]._rowIndex, columns.gradedAt).setValue(now);

    sksAppendGradeAudit_(principal, {
      classId: classId, studentUid: studentUid, submissionId: submissionId,
      action: 'GRADE_UPDATE', before: before, after: after
    });
    var requestHeaders = requestSheet.getRange(1, 1, 1, requestSheet.getLastColumn()).getValues()[0].map(String);
    var statusColumn = requestHeaders.indexOf('status') + 1;
    var updatedAtColumn = requestHeaders.indexOf('updatedAt') + 1;
    if (statusColumn < 1 || updatedAtColumn < 1) {
      throw new Error('BACKEND_NOT_CONFIGURED: Kolom idempotensi tidak sesuai.');
    }
    requestSheet.getRange(requestRow, statusColumn).setValue('COMMITTED');
    requestSheet.getRange(requestRow, updatedAtColumn).setValue(new Date().toISOString());
    return { ok: true, idempotent: false, submissionId: submissionId, score: score, gradedAt: now };
  } finally {
    lock.releaseLock();
  }
}
