/**
 * SISKOR-SKI — Isolated GAS workspace access test harness.
 *
 * TEST ONLY. Add this as a NEW .gs file alongside SISKOR_GAS_SecureModules.gs.
 * It is disabled unless both Script Properties are explicitly configured:
 *   SISKOR_ISOLATION_TEST_ENABLED = true
 *   SISKOR_ISOLATION_TEST_SPREADSHEET_ID = ID of a NEW, EMPTY test spreadsheet
 *
 * The test spreadsheet ID must differ from SISKOR_SPREADSHEET_ID.
 * This module never reads or writes the production SISKOR spreadsheet.
 *
 * Supported operations (called only through authenticated secure_v2 POST):
 *   isolation_test_write  { testKey, targetUid, testValue }
 *   isolation_test_read   { testKey, targetUid }
 *   isolation_test_cleanup { testKey }
 *
 * targetUid is only a requested target, never an identity credential.
 * The actual actor UID is derived from verifyFirebaseIdToken_().
 */
var SKS_ISOLATION_TEST_HEADERS_ = ['uid', 'testKey', 'testValue', 'updatedAt'];

function sksIsolationTestSpreadsheet_() {
  var props = PropertiesService.getScriptProperties();
  if (String(props.getProperty('SISKOR_ISOLATION_TEST_ENABLED') || '').toLowerCase() !== 'true') {
    throw new Error('TEST_DISABLED: Pengujian isolasi belum diaktifkan secara eksplisit.');
  }
  var testId = String(props.getProperty('SISKOR_ISOLATION_TEST_SPREADSHEET_ID') || '').trim();
  var productionId = String(props.getProperty('SISKOR_SPREADSHEET_ID') || '').trim();
  // Fail closed: both IDs must be configured. An unset production ID is not proof
  // that the test target is separate from production.
  if (!productionId) {
    throw new Error('PRODUCTION_DATABASE_ID_REQUIRED: ID spreadsheet SISKOR utama harus ditetapkan sebelum pengujian isolasi.');
  }
  if (!testId || testId === productionId) {
    throw new Error('TEST_DATABASE_NOT_SAFE: Spreadsheet uji wajib terpisah dari database produksi.');
  }
  if (!/^[A-Za-z0-9_-]{20,}$/.test(testId) || !/^[A-Za-z0-9_-]{20,}$/.test(productionId)) {
    throw new Error('TEST_DATABASE_ID_INVALID: ID spreadsheet uji atau utama tidak valid.');
  }
  try {
    return SpreadsheetApp.openById(testId);
  } catch (_) {
    throw new Error('TEST_DATABASE_UNAVAILABLE: Spreadsheet uji tidak dapat dibuka.');
  }
}

function sksIsolationTestSheet_() {
  var ss = sksIsolationTestSpreadsheet_();
  var name = 'SISKOR_ISOLATION_TEST';
  var sheet = ss.getSheetByName(name);
  if (!sheet) {
    sheet = ss.insertSheet(name);
    sheet.getRange(1, 1, 1, SKS_ISOLATION_TEST_HEADERS_.length)
      .setValues([SKS_ISOLATION_TEST_HEADERS_]);
    return sheet;
  }
  if (sheet.getLastRow() === 0) {
    sheet.getRange(1, 1, 1, SKS_ISOLATION_TEST_HEADERS_.length)
      .setValues([SKS_ISOLATION_TEST_HEADERS_]);
    return sheet;
  }
  var headers = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0].map(String);
  if (headers.length !== SKS_ISOLATION_TEST_HEADERS_.length ||
      SKS_ISOLATION_TEST_HEADERS_.some(function(h, i) { return headers[i] !== h; })) {
    throw new Error('TEST_SCHEMA_MISMATCH: Header sheet uji tidak sesuai; tidak ada data yang diubah.');
  }
  return sheet;
}

function sksIsolationTestAction_(params) {
  var input = params && typeof params === 'object' ? params : {};
  // Identity is always verified server-side; never use input.uid as the actor.
  var principal = requireFirebasePrincipal_(input);
  var operation = String(input.action || '').trim();
  var testKey = String(input.testKey || '').trim();
  if (!/^[A-Za-z0-9_-]{8,80}$/.test(testKey)) {
    throw new Error('BAD_REQUEST: Kunci pengujian harus 8-80 karakter alfanumerik.');
  }

  // Cross-user read/write requests are rejected before opening the test spreadsheet.
  if (operation === 'isolation_test_write' || operation === 'isolation_test_read') {
    assertWorkspaceUid_(principal, input.targetUid);
  }

  var lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    var sheet = sksIsolationTestSheet_();
    var values = sheet.getDataRange().getValues();
    var matches = [];
    for (var i = 1; i < values.length; i++) {
      if (String(values[i][0]) === principal.uid && String(values[i][1]) === testKey) {
        matches.push(i + 1);
      }
    }

    if (operation === 'isolation_test_write') {
      var testValue = String(input.testValue || '');
      if (!testValue || testValue.length > 500) {
        throw new Error('BAD_REQUEST: Nilai uji wajib 1-500 karakter.');
      }
      if (matches.length > 1) {
        throw new Error('TEST_DATA_AMBIGUOUS: Data uji pengguna ganda; tidak ditimpa.');
      }
      var row = [principal.uid, testKey, testValue, new Date().toISOString()];
      if (matches.length === 1) {
        sheet.getRange(matches[0], 1, 1, row.length).setValues([row]);
      } else {
        sheet.appendRow(row);
      }
      return { ok: true, data: { operation: operation, actorUid: principal.uid, saved: true } };
    }

    if (operation === 'isolation_test_read') {
      if (matches.length > 1) {
        throw new Error('TEST_DATA_AMBIGUOUS: Data uji pengguna ganda.');
      }
      if (matches.length === 0) {
        return { ok: true, data: { operation: operation, actorUid: principal.uid, found: false, value: null } };
      }
      return { ok: true, data: {
        operation: operation, actorUid: principal.uid, found: true,
        value: String(sheet.getRange(matches[0], 3).getValue())
      } };
    }

    if (operation === 'isolation_test_cleanup') {
      // Cleanup is owner-scoped. A user can only delete their own test row.
      matches.reverse().forEach(function(rowNumber) { sheet.deleteRow(rowNumber); });
      return { ok: true, data: { operation: operation, actorUid: principal.uid, deleted: matches.length } };
    }

    throw new Error('BAD_REQUEST: Operasi pengujian tidak dikenal.');
  } finally {
    lock.releaseLock();
  }
}
