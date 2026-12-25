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

var SISKOR_TENANT_SHEETS_ = {
  Schools: ['schoolId','name','status','createdAt'],
  SchoolMembers: ['schoolId','uid','role','status','email','createdAt'],
  SchoolClasses: ['schoolId','classId','name','status','createdAt'],
  ClassAssignments: ['schoolId','classId','teacherUid','status','createdAt'],
  StudentEnrollments: ['schoolId','classId','studentUid','status','effectiveFrom','effectiveTo','createdAt'],
  GradeAudit: ['eventId','schoolId','classId','studentUid','submissionId','actorUid','action','beforeJson','afterJson','createdAt'],
  GradeMutationRequests: ['requestId','schoolId','submissionId','actorUid','status','beforeJson','afterJson','createdAt','updatedAt'],
  PlatformOperators: ['uid','status','createdAt','createdBy']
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
  var method = String(e.httpMethod || 'GET').toUpperCase();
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
    var method = String(event && event.httpMethod || 'GET').toUpperCase();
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

