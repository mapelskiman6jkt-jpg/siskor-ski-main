/**
 * SISKOR-SKI — STANDALONE GAS ISOLATION TEST SERVER
 * This file is a complete, independent Apps Script Web App.
 * It does not depend on any production SISKOR .gs file or function.
 *
 * Required Script Properties:
 * FIREBASE_WEB_API_KEY
 * FIREBASE_PROJECT_ID
 * SISKOR_ISOLATION_TEST_ENABLED = true
 * SISKOR_ISOLATION_TEST_SPREADSHEET_ID = dedicated empty test spreadsheet ID
 * SISKOR_PRODUCTION_SPREADSHEET_ID = production spreadsheet ID (guard only)
 *
 * Supported POST envelope:
 * { action:"secure_v2", secureAction:"isolation_test_write|isolation_test_read|isolation_test_cleanup",
 *   idToken:"Firebase ID token", testKey:"...", targetUid:"...", testValue:"..." }
 */
var SKS_TEST_HEADERS = ['uid', 'testKey', 'testValue', 'updatedAt'];

function doGet() {
  return sksJson_({ ok: true, data: { service: 'SISKOR isolated test server', status: 'READY', method: 'POST_REQUIRED' } });
}

function doPost(e) {
  try {
    var raw = e && e.postData && e.postData.contents ? e.postData.contents : '';
    if (!raw || raw.length > 20000) throw sksError_('BAD_REQUEST', 'Body POST kosong atau terlalu besar.');
    var input;
    try { input = JSON.parse(raw); } catch (_) { throw sksError_('BAD_REQUEST', 'Body harus JSON yang valid.'); }
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw sksError_('BAD_REQUEST', 'Format permintaan tidak valid.');
    if (String(input.action || '') !== 'secure_v2') throw sksError_('BAD_REQUEST', 'Envelope secure_v2 wajib digunakan.');
    var operation = String(input.secureAction || '').trim();
    if (operation === 'ping') return sksJson_({ ok: true, data: { service: 'SISKOR isolated test server', status: 'READY' } });
    var principal = sksVerifyFirebaseToken_(String(input.idToken || ''));
    if (operation === 'identity_self') {
      return sksJson_({ ok: true, data: { uid: principal.uid, email: principal.email || null, emailVerified: !!principal.emailVerified, providerIds: principal.providerIds || [] } });
    }
    if (['isolation_test_write', 'isolation_test_read', 'isolation_test_cleanup'].indexOf(operation) < 0) {
      throw sksError_('BAD_REQUEST', 'Operasi tidak didukung oleh server pengujian mandiri.');
    }
    return sksJson_(sksRunIsolation_(operation, input, principal));
  } catch (err) {
    var code = err && err.code ? err.code : 'INTERNAL_ERROR';
    var message = err && err.message ? err.message : 'Terjadi kesalahan pada server pengujian.';
    return sksJson_({ ok: false, error: { code: code, message: message } });
  }
}

function sksVerifyFirebaseToken_(idToken) {
  if (!idToken || idToken.length < 100 || idToken.length > 10000) throw sksError_('UNAUTHENTICATED', 'Firebase ID token tidak tersedia atau tidak valid.');
  var props = PropertiesService.getScriptProperties();
  var apiKey = String(props.getProperty('FIREBASE_WEB_API_KEY') || '').trim();
  var projectId = String(props.getProperty('FIREBASE_PROJECT_ID') || '').trim();
  if (!apiKey || !projectId) throw sksError_('SERVER_CONFIG_ERROR', 'Konfigurasi Firebase pada Script Properties belum lengkap.');
  var endpoint = 'https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=' + encodeURIComponent(apiKey);
  var response;
  try {
    response = UrlFetchApp.fetch(endpoint, {
      method: 'post',
      contentType: 'application/json',
      payload: JSON.stringify({ idToken: idToken }),
      muteHttpExceptions: true
    });
  } catch (_) {
    throw sksError_('AUTH_SERVICE_UNAVAILABLE', 'Layanan verifikasi Firebase tidak dapat dihubungi.');
  }
  var status = response.getResponseCode();
  var body = {};
  try { body = JSON.parse(response.getContentText() || '{}'); } catch (_) {}
  if (status !== 200 || !body.users || !body.users.length || !body.users[0].localId) {
    throw sksError_('UNAUTHENTICATED', 'Firebase menolak ID token atau token sudah kedaluwarsa.');
  }
  var user = body.users[0];
  // Check project claims as well as relying on Identity Toolkit to validate the token signature/expiry.
  var tokenParts = idToken.split('.');
  if (tokenParts.length !== 3) throw sksError_('UNAUTHENTICATED', 'Format Firebase ID token tidak valid.');
  var claims;
  try {
    claims = JSON.parse(Utilities.newBlob(Utilities.base64DecodeWebSafe(tokenParts[1])).getDataAsString());
  } catch (_) {
    throw sksError_('UNAUTHENTICATED', 'Klaim Firebase ID token tidak dapat dibaca.');
  }
  if (String(claims.aud || '') !== projectId ||
      String(claims.iss || '') !== 'https://securetoken.google.com/' + projectId ||
      String(claims.sub || '') !== String(user.localId)) {
    throw sksError_('UNAUTHENTICATED', 'Token bukan berasal dari project Firebase SISKOR yang dikonfigurasi.');
  }
  return {
    uid: String(user.localId),
    email: user.email || null,
    emailVerified: !!user.emailVerified,
    providerIds: (user.providerUserInfo || []).map(function(p) { return String(p.providerId || ''); }).filter(Boolean)
  };
}

function sksRunIsolation_(operation, input, principal) {
  var testKey = String(input.testKey || '').trim();
  if (!/^[A-Za-z0-9_-]{8,80}$/.test(testKey)) throw sksError_('BAD_REQUEST', 'Kunci uji harus 8-80 karakter alfanumerik.');
  if (operation === 'isolation_test_write' || operation === 'isolation_test_read') {
    var targetUid = String(input.targetUid || '').trim();
    if (!targetUid || targetUid !== principal.uid) throw sksError_('FORBIDDEN', 'Akses lintas UID ditolak. Pengguna hanya boleh mengakses ruang kerjanya sendiri.');
  }
  var lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    var sheet = sksTestSheet_();
    var rows = sheet.getDataRange().getValues();
    var found = [];
    for (var i = 1; i < rows.length; i++) {
      // Normalize accidental leading/trailing whitespace from sheet values.
      if (String(rows[i][0] == null ? '' : rows[i][0]).trim() === principal.uid.trim() &&
          String(rows[i][1] == null ? '' : rows[i][1]).trim() === testKey.trim()) {
        found.push(i + 1);
      }
    }
    if (operation === 'isolation_test_write') {
      var value = String(input.testValue || '');
      if (!value || value.length > 500) throw sksError_('BAD_REQUEST', 'Nilai uji wajib 1-500 karakter.');
      if (found.length > 1) throw sksError_('TEST_DATA_AMBIGUOUS', 'Ditemukan data uji ganda; data tidak ditimpa.');
      var record = [principal.uid, testKey, value, new Date().toISOString()];
      if (found.length) sheet.getRange(found[0], 1, 1, record.length).setValues([record]);
      else sheet.appendRow(record);
      return { ok: true, data: { operation: operation, actorUid: principal.uid, saved: true } };
    }
    if (operation === 'isolation_test_read') {
      if (found.length > 1) throw sksError_('TEST_DATA_AMBIGUOUS', 'Ditemukan data uji ganda.');
      if (!found.length) return { ok: true, data: { operation: operation, actorUid: principal.uid, found: false, value: null } };
      return { ok: true, data: { operation: operation, actorUid: principal.uid, found: true, value: String(sheet.getRange(found[0], 3).getValue()) } };
    }
    if (operation === 'isolation_test_cleanup') {
      var matchedRows = found.length;
      found.reverse().forEach(function(rowNo) { sheet.deleteRow(rowNo); });
      return {
        ok: true,
        data: {
          operation: operation,
          actorUid: principal.uid,
          testKey: testKey,
          scannedRows: Math.max(0, rows.length - 1),
          matchedRows: matchedRows,
          deleted: matchedRows
        }
      };
    }
    throw sksError_('BAD_REQUEST', 'Operasi pengujian tidak dikenal.');
  } finally {
    lock.releaseLock();
  }
}

function sksTestSheet_() {
  var props = PropertiesService.getScriptProperties();
  if (String(props.getProperty('SISKOR_ISOLATION_TEST_ENABLED') || '').toLowerCase() !== 'true') {
    throw sksError_('TEST_DISABLED', 'Pengujian isolasi belum diaktifkan.');
  }
  var testId = String(props.getProperty('SISKOR_ISOLATION_TEST_SPREADSHEET_ID') || '').trim();
  var productionId = String(props.getProperty('SISKOR_PRODUCTION_SPREADSHEET_ID') || '').trim();
  if (!testId || !productionId || testId === productionId) {
    throw sksError_('TEST_DATABASE_NOT_SAFE', 'ID spreadsheet uji dan ID produksi wajib diisi serta harus berbeda.');
  }
  var ss;
  try { ss = SpreadsheetApp.openById(testId); } catch (_) {
    throw sksError_('TEST_DATABASE_UNAVAILABLE', 'Spreadsheet khusus pengujian tidak dapat dibuka.');
  }
  var sheet = ss.getSheetByName('SISKOR_ISOLATION_TEST');
  if (!sheet) {
    sheet = ss.insertSheet('SISKOR_ISOLATION_TEST');
    sheet.getRange(1, 1, 1, SKS_TEST_HEADERS.length).setValues([SKS_TEST_HEADERS]);
    return sheet;
  }
  if (sheet.getLastRow() === 0) {
    sheet.getRange(1, 1, 1, SKS_TEST_HEADERS.length).setValues([SKS_TEST_HEADERS]);
    return sheet;
  }
  var headers = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0].map(String);
  if (headers.length !== SKS_TEST_HEADERS.length || SKS_TEST_HEADERS.some(function(h, i) { return headers[i] !== h; })) {
    throw sksError_('TEST_SCHEMA_MISMATCH', 'Header sheet pengujian tidak sesuai; tidak ada perubahan dilakukan.');
  }
  return sheet;
}

function sksJson_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}
function sksError_(code, message) {
  var err = new Error(message);
  err.code = code;
  return err;
}
