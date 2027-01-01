const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

const sourcePath = path.resolve(__dirname, '../gas/SISKOR_GAS_FirestoreRest.gs');
const source = fs.readFileSync(sourcePath, 'utf8');
const calls = [];
let nextResponse = { status: 200, body: '{}' };

const context = {
  PropertiesService: {
    getScriptProperties() {
      return {
        getProperty(name) {
          return {
            SISKOR_FIREBASE_PROJECT_ID: 'siskor-ski',
            SISKOR_FIRESTORE_DATABASE_ID: 'staging-db-123',
          }[name] || '';
        },
      };
    },
  },
  ScriptApp: { getOAuthToken: () => 'mock-oauth-token' },
  UrlFetchApp: {
    fetch(url, options) {
      calls.push({ url, options });
      return {
        getResponseCode: () => nextResponse.status,
        getContentText: () => nextResponse.body,
      };
    },
  },
};
vm.runInNewContext(source, context, { filename: sourcePath });

function response(status, body) {
  nextResponse = { status, body: JSON.stringify(body) };
}

function test(name, fn) {
  try {
    fn();
    process.stdout.write('PASS ' + name + '\n');
  } catch (error) {
    process.stderr.write('FAIL ' + name + ': ' + (error.stack || error) + '\n');
    process.exitCode = 1;
  }
}

test('decodes Firestore scalar, map, and array values', () => {
  const value = context.sksFirestoreValueDecode_({
    mapValue: { fields: {
      label: { stringValue: 'SKI' },
      active: { booleanValue: true },
      count: { integerValue: '12' },
      tags: { arrayValue: { values: [{ stringValue: 'X' }, { stringValue: 'XI' }] } },
    } },
  });
  assert.deepEqual(JSON.parse(JSON.stringify(value)), {
    label: 'SKI', active: true, count: 12, tags: ['X', 'XI'],
  });
});

test('encodes nested values and rejects non-finite numbers', () => {
  const encoded = context.sksFirestoreValueEncode_({ score: 92, passed: true });
  assert.equal(encoded.mapValue.fields.score.integerValue, '92');
  assert.equal(encoded.mapValue.fields.passed.booleanValue, true);
  assert.throws(() => context.sksFirestoreValueEncode_(NaN), /FIRESTORE_VALUE_INVALID/);
});

test('rejects malformed and odd-segment document paths', () => {
  assert.throws(() => context.sksFirestoreDocumentUrl_(context.sksFirestoreConfig_(), 'schools'), /FIRESTORE_PATH_INVALID/);
  assert.throws(() => context.sksFirestoreDocumentUrl_(context.sksFirestoreConfig_(), 'schools/a/../x'), /FIRESTORE_PATH_INVALID/);
});

test('reads a document using the configured named database', () => {
  calls.length = 0;
  response(200, {
    name: 'projects/siskor-ski/databases/staging-db-123/documents/schools/sch-a',
    fields: { name: { stringValue: 'Sekolah A' } },
  });
  const result = context.sksFirestoreGetDocument_('schools/sch-a');
  assert.equal(result.id, 'sch-a');
  assert.equal(result.fields.name, 'Sekolah A');
  assert.match(calls[0].url, /databases\/staging-db-123\/documents\/schools\/sch-a$/);
  assert.equal(calls[0].options.headers.Authorization, 'Bearer mock-oauth-token');
});

test('returns null for a missing document', () => {
  response(404, { error: { message: 'missing' } });
  assert.equal(context.sksFirestoreGetDocument_('schools/missing'), null);
});

test('creates a document without leaking fields into query or URL', () => {
  calls.length = 0;
  response(200, {
    name: 'projects/siskor-ski/databases/staging-db-123/documents/schools/sch-b',
    fields: { status: { stringValue: 'active' } },
  });
  const result = context.sksFirestoreCreateDocument_('schools', 'sch-b', { status: 'active' });
  assert.equal(result.id, 'sch-b');
  assert.match(calls[0].url, /documents\/schools\?documentId=sch-b$/);
  assert.equal(calls[0].options.method, 'post');
  assert.equal(JSON.parse(calls[0].options.payload).fields.status.stringValue, 'active');
});

test('patches only explicitly supplied fields', () => {
  calls.length = 0;
  response(200, {
    name: 'projects/siskor-ski/databases/staging-db-123/documents/schools/sch-a',
    fields: { status: { stringValue: 'suspended' } },
  });
  context.sksFirestorePatchDocument_('schools/sch-a', { status: 'suspended' });
  assert.match(calls[0].url, /updateMask\.fieldPaths=status/);
  assert.equal(calls[0].options.method, 'patch');
});

test('queries a collection with structured equality filters', () => {
  calls.length = 0;
  response(200, [{
    document: {
      name: 'projects/siskor-ski/databases/staging-db-123/documents/schoolMemberships/uid-a',
      fields: { role: { stringValue: 'teacher' } },
    },
  }]);
  const rows = context.sksFirestoreQueryCollection_(
    'schoolMemberships',
    [{ field: 'schoolId', op: 'EQUAL', value: 'sch-a' }],
    10,
  );
  assert.equal(rows.length, 1);
  assert.equal(rows[0].fields.role, 'teacher');
  const query = JSON.parse(calls[0].options.payload);
  assert.equal(query.structuredQuery.from[0].collectionId, 'schoolMemberships');
  assert.equal(query.structuredQuery.where.fieldFilter.field.fieldPath, 'schoolId');
});

test('maps IAM failures to a stable permission error', () => {
  response(403, { error: { message: 'permission denied' } });
  assert.throws(() => context.sksFirestoreGetDocument_('schools/sch-a'), /FIRESTORE_PERMISSION_DENIED/);
});

if (process.exitCode) process.exit(process.exitCode);
