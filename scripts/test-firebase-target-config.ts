import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { resolveTargetConfig } from '../server/firebaseAdmin.ts';

const envKeys = [
  'FIREBASE_EMULATOR_MODE',
  'FIREBASE_PROJECT_ID',
  'FIREBASE_AUTH_EMULATOR_HOST',
  'FIRESTORE_EMULATOR_HOST',
  'FIREBASE_SERVICE_ACCOUNT_JSON',
];
const originalEnv = new Map(envKeys.map((key) => [key, process.env[key]]));

function resetTargetEnv(): void {
  for (const key of envKeys) delete process.env[key];
}

afterEach(() => {
  for (const key of envKeys) {
    const value = originalEnv.get(key);
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

test('production target remains locked to siskor-ski by default', () => {
  resetTargetEnv();
  assert.deepEqual(resolveTargetConfig(), {
    projectId: 'siskor-ski',
    databaseId: 'ai-studio-siskorskimain-e1d62ea7-0f66-45b6-b3a1-3f3729b68549',
    emulator: false,
  });
});

test('production mode rejects every project other than siskor-ski', () => {
  resetTargetEnv();
  process.env.FIREBASE_PROJECT_ID = 'another-project';
  assert.throws(() => resolveTargetConfig(), /tidak sesuai target/);
});

test('emulator mode fails closed unless both local emulators are configured', () => {
  resetTargetEnv();
  process.env.FIREBASE_EMULATOR_MODE = 'true';
  assert.throws(() => resolveTargetConfig(), /Auth dan Firestore emulator/);
});

test('emulator mode rejects production project ID and service-account credentials', () => {
  resetTargetEnv();
  process.env.FIREBASE_EMULATOR_MODE = 'true';
  process.env.FIREBASE_PROJECT_ID = 'siskor-ski';
  process.env.FIREBASE_AUTH_EMULATOR_HOST = '127.0.0.1:9099';
  process.env.FIRESTORE_EMULATOR_HOST = '127.0.0.1:8080';
  assert.throws(() => resolveTargetConfig(), /hanya boleh memakai/);

  process.env.FIREBASE_PROJECT_ID = 'siskor-ski-emulator';
  process.env.FIREBASE_SERVICE_ACCOUNT_JSON = '{"type":"service_account"}';
  assert.throws(() => resolveTargetConfig(), /dilarang pada mode emulator/);
});

test('valid emulator target uses a dedicated non-production project and local hosts', () => {
  resetTargetEnv();
  process.env.FIREBASE_EMULATOR_MODE = 'true';
  process.env.FIREBASE_PROJECT_ID = 'siskor-ski-emulator';
  process.env.FIREBASE_AUTH_EMULATOR_HOST = '127.0.0.1:9099';
  process.env.FIRESTORE_EMULATOR_HOST = 'localhost:8080';
  assert.deepEqual(resolveTargetConfig(), {
    projectId: 'siskor-ski-emulator',
    databaseId: '(default)',
    emulator: true,
  });
});
