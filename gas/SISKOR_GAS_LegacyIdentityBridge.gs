/**
 * SISKOR-SKI — Legacy account ↔ Firebase identity verification (additive).
 *
 * Install as a NEW .gs file in the existing production GAS project only after
 * reviewing this file. This module performs NO writes and never creates tenant
 * membership or identity-link rows.
 *
 * Dependencies already present in the project:
 *   requireFirebasePrincipal_(input)
 *   sksTenantRows_(sheetName)
 *   sksTenantActive_(value)
 *   getSpreadsheet_(), SHEET_NAMES.USERS, readSheetAsObjects_()
 *
 * Router integration (inside sksHandleSecureAction_ try block):
 *   if (action === 'legacy_identity_verify') {
 *     return sksVerifyLegacyIdentityLink_(input);
 *   }
 *
 * Request fields: action, idToken (or the token field expected by
 * requireFirebasePrincipal_), schoolId, username, password.
 * Never log input or credentials.
 */

function sksVerifyLegacyIdentityLink_(input) {
  var data = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
  var principal = requireFirebasePrincipal_(data);
  var schoolId = String(data.schoolId || '').trim();
  var username = String(data.username || '').trim();
  var password = String(data.password || '');

  if (!schoolId || !username || !password) {
    throw new Error('BAD_REQUEST: School ID, username, dan password wajib diisi.');
  }
  if (!principal || !principal.uid) {
    throw new Error('UNAUTHENTICATED: Identitas Firebase tidak valid.');
  }

  // Verify the legacy credentials server-side. Never return or log the password.
  var usersSheet = getSpreadsheet_().getSheetByName(SHEET_NAMES.USERS);
  if (!usersSheet) throw new Error('BACKEND_NOT_CONFIGURED: Sheet Users tidak tersedia.');

  var matchingUsers = readSheetAsObjects_(usersSheet).filter(function(user) {
    return String(user.username || '').trim().toLowerCase() === username.toLowerCase() &&
      String(user.password || '') === password;
  });
  if (matchingUsers.length !== 1) {
    throw new Error('UNAUTHENTICATED: Kredensial lama tidak valid atau ambigu.');
  }

  var legacyUser = matchingUsers[0];
  var legacyUserId = String(legacyUser.id || '').trim();
  if (!legacyUserId) {
    throw new Error('FORBIDDEN: Akun lama belum memiliki ID yang valid.');
  }

  // Enforce a one-to-one active link within this school.
  var activeLinks = sksTenantRows_('LegacyIdentityLinks').filter(function(link) {
    return String(link.schoolId || '').trim() === schoolId &&
      sksTenantActive_(link.status);
  });

  var byUid = activeLinks.filter(function(link) {
    return String(link.uid || '').trim() === String(principal.uid);
  });
  var byLegacyId = activeLinks.filter(function(link) {
    return String(link.legacyUserId || '').trim() === legacyUserId;
  });

  if (byUid.length !== 1 || byLegacyId.length !== 1 ||
      byUid[0] !== byLegacyId[0]) {
    throw new Error('FORBIDDEN: Pemetaan akun belum tersedia, tidak aktif, atau ambigu.');
  }

  // The UID must independently be an active member of the same school.
  var schools = sksTenantRows_('Schools').filter(function(row) {
    return String(row.schoolId || '').trim() === schoolId &&
      sksTenantActive_(row.status);
  });
  if (schools.length !== 1) {
    throw new Error('NOT_FOUND: Sekolah tidak ditemukan atau tidak aktif.');
  }

  var memberships = sksTenantRows_('SchoolMembers').filter(function(row) {
    return String(row.schoolId || '').trim() === schoolId &&
      String(row.uid || '').trim() === String(principal.uid) &&
      sksTenantActive_(row.status);
  });
  if (memberships.length !== 1) {
    throw new Error('FORBIDDEN: Keanggotaan sekolah tidak ditemukan atau ambigu.');
  }

  var legacyRole = String(legacyUser.role || '').trim().toUpperCase();
  var expectedTenantRole = ({
    ADMIN: 'school_admin',
    SCHOOL_ADMIN: 'school_admin',
    TEACHER: 'teacher',
    GURU: 'teacher',
    STUDENT: 'student',
    SISWA: 'student'
  })[legacyRole];

  var tenantRole = String(memberships[0].role || '').trim().toLowerCase();
  if (!expectedTenantRole || tenantRole !== expectedTenantRole) {
    throw new Error('FORBIDDEN: Peran akun lama tidak cocok dengan keanggotaan sekolah.');
  }

  // Return only the minimum profile required by the caller.
  return {
    ok: true,
    data: {
      verified: true,
      uid: String(principal.uid),
      schoolId: schoolId,
      role: tenantRole,
      legacyUser: {
        id: legacyUserId,
        username: String(legacyUser.username || ''),
        name: String(legacyUser.name || ''),
        className: String(legacyUser.className || ''),
        subjects: String(legacyUser.subjects || '')
      }
    }
  };
}
