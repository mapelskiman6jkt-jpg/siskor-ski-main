const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const source = fs.readFileSync('gas/SISKOR_GAS_FirestoreTransactions.gs', 'utf8');
const calls = [];
const context = {
  SKS_FIRESTORE_API_ROOT_: 'https://firestore.googleapis.com/v1',
  sksFirestoreConfig_: () => ({ projectId: 'siskor-ski', databaseId: '(default)' }),
  sksFirestorePathSegments_: (path) => {
    const parts = String(path).split('/');
    if (!parts.length || parts.some((p) => !p)) throw new Error('bad path');
    return parts;
  },
  sksFirestoreDocumentUrl_: (config, path) =>
    'https://firestore.googleapis.com/v1/projects/' + config.projectId +
    '/databases/' + config.databaseId + '/documents/' + path,
  sksFirestoreValueEncode_: (value) => {
    if (typeof value === 'string') return { stringValue: value };
    if (typeof value === 'number') return { integerValue: String(value) };
    if (typeof value === 'boolean') return { booleanValue: value };
    return { nullValue: null };
  },
  sksFirestoreRequest_: (method, url, payload) => {
    calls.push({ method, url, payload });
    if (url.endsWith(':beginTransaction')) return { transaction: 'tx-test' };
    if (url.includes(':commit')) return { writeResults: [] };
    if (url.includes(':rollback')) return {};
    return null;
  },
  sksFirestoreDecodeDocument_: (doc) => doc,
  encodeURIComponent,
  Error,
  String,
  Object,
  Array
};
vm.createContext(context);
vm.runInContext(source, context);

const tx = context.sksFirestoreBeginTransaction_();
assert.equal(tx.token, 'tx-test');
assert.equal(tx.state, 'ACTIVE');

const create = context.sksFirestoreBuildTransactionWrite_({
  type: 'create', path: 'schools/s1', data: { schoolId: 's1', active: true }
});
assert.equal(create.currentDocument.exists, false);
assert.equal(create.update.fields.schoolId.stringValue, 's1');

const patch = context.sksFirestoreBuildTransactionWrite_({
  type: 'patch', path: 'schools/s1', data: { status: 'active' }
});
assert.equal(patch.currentDocument.exists, true);
assert.deepEqual(Array.from(patch.updateMask.fieldPaths), ['status']);

const del = context.sksFirestoreBuildTransactionWrite_({
  type: 'delete', path: 'schools/s1'
});
assert.equal(del.currentDocument.exists, true);

context.sksFirestoreCommitTransaction_(tx, [
  { type: 'patch', path: 'schools/s1', data: { status: 'active' } }
]);
assert.equal(tx.state, 'COMMITTED');
assert.throws(() => context.sksFirestoreCommitTransaction_(tx, [
  { type: 'delete', path: 'schools/s1' }
]), /Transaksi tidak aktif/);

const tx2 = context.sksFirestoreBeginTransaction_();
assert.equal(context.sksFirestoreRollbackTransaction_(tx2), true);
assert.equal(tx2.state, 'ROLLED_BACK');

assert.throws(() => context.sksFirestoreBuildTransactionWrite_({
  type: 'patch', path: 'schools/s1', data: {}
}), /Data write kosong/);
assert.throws(() => context.sksFirestoreBuildTransactionWrite_({
  type: 'unknown', path: 'schools/s1', data: { a: 1 }
}), /Jenis write tidak dikenal/);

console.log('Firestore transaction primitive tests passed');
