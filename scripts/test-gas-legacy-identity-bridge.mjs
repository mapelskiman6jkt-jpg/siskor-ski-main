import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const source = fs.readFileSync(new URL('../gas/LegacyIdentityBridge.gs', import.meta.url), 'utf8');
function harness({ links = [], users = [] } = {}) {
  const sheets = {
    LegacyIdentityLinks: makeSheet(['schoolId','uid','legacyUserId','status','createdAt','createdBy'], links),
    Users: makeSheet(['id','username','password','role','name','nisn','className','subjects','mustChangePass','createdAt'], users)
  };
  const context = {
    String, Array, Error,
    sksGetConfiguredTenantSpreadsheet_: () => ({ getSheetByName: name => sheets[name] || null })
  };
  vm.createContext(context);
  vm.runInContext(source, context);
  return context;
}
function makeSheet(headers, records) {
  const rows = [headers, ...records.map(record => headers.map(key => record[key] ?? ''))];
  return {
    getLastRow: () => rows.length,
    getLastColumn: () => headers.length,
    getRange: (r, c, nr, nc) => ({
      getValues: () => rows.slice(r - 1, r - 1 + nr).map(row => row.slice(c - 1, c - 1 + nc))
    })
  };
}
const principal = { uid: 'firebase-u1', schoolId: 'school-a', role: 'teacher' };
const link = { schoolId: 'school-a', uid: 'firebase-u1', legacyUserId: 'legacy-1', status: 'ACTIVE' };
const user = { id: 'legacy-1', username: 'guru01', password: 'do-not-return', role: 'TEACHER',
  name: 'Guru Satu', nisn: '', className: '', subjects: 'SKI', mustChangePass: 'false' };

test('resolves exactly one active identity link scoped to verified UID and school', () => {
  const c = harness({ links: [link], users: [user] });
  const resolved = c.sksResolveLegacyIdentityLink_(principal);
  assert.equal(resolved.legacyUserId, 'legacy-1');
  assert.throws(() => c.sksResolveLegacyIdentityLink_({ ...principal, uid: 'firebase-u2' }), /pemetaan akun lama/i);
  assert.throws(() => c.sksResolveLegacyIdentityLink_({ ...principal, schoolId: 'school-b' }), /pemetaan akun lama/i);
});

test('fails closed when identity link is duplicated or inactive', () => {
  const duplicate = harness({ links: [link, link], users: [user] });
  assert.throws(() => duplicate.sksResolveLegacyIdentityLink_(principal), /ambigu/i);
  const inactive = harness({ links: [{ ...link, status: 'SUSPENDED' }], users: [user] });
  assert.throws(() => inactive.sksResolveLegacyIdentityLink_(principal), /pemetaan akun lama/i);
});

test('returns only caller profile fields and never legacy password', () => {
  const c = harness({ links: [link], users: [user] });
  const result = c.sksGetOwnLegacyProfile_(principal);
  assert.equal(result.data.username, 'guru01');
  assert.equal(result.data.role, 'TEACHER');
  assert.equal(Object.hasOwn(result.data, 'password'), false);
  assert.equal(JSON.stringify(result).includes('do-not-return'), false);
});

test('rejects legacy role mismatch and ambiguous legacy user records', () => {
  const mismatch = harness({ links: [link], users: [{ ...user, role: 'ADMIN' }] });
  assert.throws(() => mismatch.sksGetOwnLegacyProfile_(principal), /peran akun lama tidak cocok/i);
  const duplicate = harness({ links: [link], users: [user, user] });
  assert.throws(() => duplicate.sksGetOwnLegacyProfile_(principal), /tidak ditemukan atau ambigu/i);
});

test('rejects missing verified principal context', () => {
  const c = harness({ links: [link], users: [user] });
  assert.throws(() => c.sksResolveLegacyIdentityLink_({ uid: 'firebase-u1' }), /principal tenant/i);
});
