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
