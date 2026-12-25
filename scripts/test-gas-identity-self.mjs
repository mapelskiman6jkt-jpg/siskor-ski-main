import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { Buffer } from 'node:buffer';

const identitySource = fs.readFileSync(new URL('../gas/Identity.gs', import.meta.url), 'utf8');
const secureSource = fs.readFileSync(new URL('../gas/SISKOR_GAS_SecureModules.gs', import.meta.url), 'utf8');
const now = Math.floor(Date.now() / 1000);

function encode(value) {
  return Buffer.from(JSON.stringify(value)).toString('base64url');
}
function tokenFor(uid = 'verified-uid') {
  const claims = {
    aud: 'siskor-ski',
    iss: 'https://securetoken.google.com/siskor-ski',
    sub: uid,
    exp: now + 3600,
    iat: now - 60,
    auth_time: now - 120
  };
  return encode({ alg: 'RS256', typ: 'JWT' }) + '.' + encode(claims) + '.signature';
}
function createContext() {
  const verifiedUser = {
    localId: 'verified-uid',
    email: 'verified@example.com',
    emailVerified: true,
    displayName: 'Verified User',
    providerUserInfo: [{ providerId: 'google.com' }],
    validSince: String(now - 3600),
    disabled: false
  };
  const context = {
    Date, JSON, String, Number, Array, Object, Error, Math, encodeURIComponent,
    PropertiesService: { getScriptProperties: () => ({
      getProperty: key => key === 'FIREBASE_WEB_API_KEY' ? 'test-key' :
        key === 'FIREBASE_PROJECT_ID' ? 'siskor-ski' : null
    }) },
    UrlFetchApp: { fetch: () => ({
      getResponseCode: () => 200,
      getContentText: () => JSON.stringify({ users: [verifiedUser] })
    }) },
    Utilities: {
      base64Decode: value => Array.from(Buffer.from(value, 'base64')),
      newBlob: bytes => ({ getDataAsString: () => Buffer.from(bytes).toString('utf8') })
    }
  };
  vm.createContext(context);
  vm.runInContext(identitySource, context);
  vm.runInContext(secureSource, context);
  return context;
}

test('identity_self returns only identity derived from the verified token', () => {
  const context = createContext();
  const result = context.sksHandleSecureAction_({
    action: 'identity_self',
    idToken: tokenFor(),
    uid: 'attacker-selected-uid',
    role: 'school_admin',
    schoolId: 'attacker-selected-school'
  });
  assert.equal(result.ok, true);
  assert.equal(result.data.uid, 'verified-uid');
  assert.equal(result.data.email, 'verified@example.com');
  assert.equal(result.data.emailVerified, true);
  assert.deepEqual(Array.from(result.data.providerIds), ['google.com']);
  assert.equal('role' in result.data, false);
  assert.equal('schoolId' in result.data, false);
});

test('identity_self rejects a missing token and does not fall through to legacy actions', () => {
  const context = createContext();
  const result = context.sksHandleSecureAction_({ action: 'identity_self', uid: 'forged-uid' });
  assert.equal(result.ok, false);
  assert.equal(result.error.code, 'UNAUTHENTICATED');
});
test('identity_self accepts a POST body when Apps Script omits httpMethod', () => {
  const context = createContext();
  const result = context.sksHandleSecureEvent_({
    postData: {
      contents: JSON.stringify({
        action: 'secure_v2',
        secureAction: 'identity_self',
        idToken: tokenFor()
      })
    }
  });
  assert.equal(result.ok, true);
  assert.equal(result.data.uid, 'verified-uid');
  assert.equal(result.data.email, 'verified@example.com');
});

test('authenticated secure actions are not accepted through GET', () => {
  const context = createContext();
  const result = context.sksHandleSecureEvent_({
    httpMethod: 'GET',
    parameter: { action: 'secure_v2', secureAction: 'identity_self', idToken: tokenFor() }
  });
  assert.equal(result.ok, false);
  assert.equal(result.error.code, 'METHOD_NOT_ALLOWED');
});
