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
