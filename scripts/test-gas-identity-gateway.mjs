import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { Buffer } from 'node:buffer';

const source = fs.readFileSync(new URL('../gas/Identity.gs', import.meta.url), 'utf8');
const projectId = 'siskor-ski';
const now = Math.floor(Date.now() / 1000);

function encode(value) {
  return Buffer.from(JSON.stringify(value)).toString('base64url');
}
function makeToken(overrides = {}) {
  const claims = {
    aud: projectId,
    iss: 'https://securetoken.google.com/' + projectId,
    sub: 'uid-A',
    exp: now + 3600,
    iat: now - 60,
    auth_time: now - 120,
    ...overrides,
  };
  return encode({ alg: 'RS256', typ: 'JWT', kid: 'test-key' }) + '.' + encode(claims) + '.signature';
}

function createContext(options = {}) {
  let fetchCalls = 0;
  const user = options.user || {
    localId: 'uid-A', email: 'a@example.com', emailVerified: true,
    displayName: 'Teacher A', providerUserInfo: [{ providerId: 'google.com' }],
    validSince: String(now - 3600), disabled: false,
  };
  const context = {
    Date, JSON, String, Number, Array, Object, Error, Math, encodeURIComponent,
    PropertiesService: { getScriptProperties: () => ({
      getProperty: (key) => key === 'FIREBASE_WEB_API_KEY' ? (options.apiKey ?? 'test-web-api-key') :
        key === 'FIREBASE_PROJECT_ID' ? (options.projectId ?? projectId) : null
    }) },
    UrlFetchApp: { fetch: () => {
      fetchCalls++;
      return {
        getResponseCode: () => options.status ?? 200,
        getContentText: () => JSON.stringify(options.response ?? { users: [user] })
      };
    } },
    Utilities: {
      base64Decode: (value) => Array.from(Buffer.from(value, 'base64')),
      newBlob: (bytes) => ({ getDataAsString: () => Buffer.from(bytes).toString('utf8') })
    }
  };
  vm.createContext(context);
  vm.runInContext(source, context);
  return { context, getFetchCalls: () => fetchCalls };
}

test('rejects missing token before making a network request', () => {
  const env = createContext();
  assert.throws(() => env.context.verifyFirebaseIdToken_(''), /UNAUTHENTICATED/);
  assert.equal(env.getFetchCalls(), 0);
});

test('fails closed when the Firebase Web API key is not configured', () => {
  const env = createContext({ apiKey: '' });
  assert.throws(() => env.context.verifyFirebaseIdToken_(makeToken()), /BACKEND_NOT_CONFIGURED/);
  assert.equal(env.getFetchCalls(), 0);
});

test('returns the UID only after successful Firebase account lookup and claim checks', () => {
  const env = createContext();
  const principal = env.context.verifyFirebaseIdToken_(makeToken());
  assert.equal(principal.uid, 'uid-A');
  assert.equal(principal.email, 'a@example.com');
  assert.deepEqual(Array.from(principal.providerIds), ['google.com']);
  assert.equal(env.getFetchCalls(), 1);
});

test('rejects token from a different Firebase project', () => {
  const env = createContext();
  assert.throws(() => env.context.verifyFirebaseIdToken_(makeToken({ aud: 'other-project' })), /UNAUTHENTICATED/);
});

test('rejects expired token', () => {
  const env = createContext();
  assert.throws(() => env.context.verifyFirebaseIdToken_(makeToken({ exp: now - 1 })), /UNAUTHENTICATED/);
});

test('rejects UID mismatch and disabled Firebase account', () => {
  const mismatch = createContext();
  assert.throws(() => mismatch.context.verifyFirebaseIdToken_(makeToken({ sub: 'uid-B' })), /UNAUTHENTICATED/);
  const disabled = createContext({ user: { localId: 'uid-A', disabled: true, validSince: String(now - 10) } });
  assert.throws(() => disabled.context.verifyFirebaseIdToken_(makeToken()), /dinonaktifkan/);
});

test('rejects tokens issued before Firebase revocation boundary', () => {
  const env = createContext({ user: {
    localId: 'uid-A', validSince: String(now - 30), disabled: false,
    providerUserInfo: []
  } });
  assert.throws(() => env.context.verifyFirebaseIdToken_(makeToken({ iat: now - 60 })), /dicabut/);
});

test('rejects Firebase lookup errors', () => {
  const env = createContext({ status: 400 });
  assert.throws(() => env.context.verifyFirebaseIdToken_(makeToken()), /UNAUTHENTICATED/);
});

test('workspace guard rejects a caller-supplied UID that differs from verified UID', () => {
  const env = createContext();
  assert.throws(() => env.context.assertWorkspaceUid_({ uid: 'uid-A' }, 'uid-B'), /FORBIDDEN/);
  assert.equal(env.context.assertWorkspaceUid_({ uid: 'uid-A' }, 'uid-A'), true);
});
