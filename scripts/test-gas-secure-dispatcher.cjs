const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const source = fs.readFileSync('gas/SISKOR_GAS_SecureDispatcher.gs', 'utf8');
const calls = [];
const context = {
  requireFirebasePrincipal_: (input) => {
    calls.push({ type: 'identity', input });
    if (input.idToken !== 'valid-token') throw new Error('UNAUTHENTICATED: bad token');
    return { uid: 'uid-1', email: 'teacher@example.test', emailVerified: true, providerIds: ['google.com'] };
  },
  sksFirestoreResolveTenantPrincipal_: (verified, requested) => {
    calls.push({ type: 'membership', verified, requested });
    return { uid: verified.uid, schoolId: 'school-a', role: 'school_admin' };
  },
  sksFirestoreGetDocument_: (path) => ({ fields: { name: 'Sekolah Uji' } }),
  sksFirestoreBuildTenantContext_: (input) => {
    calls.push({ type: 'tenant', input });
    if (input.idToken !== 'valid-token') throw new Error('UNAUTHENTICATED: bad token');
    return { ok: true, data: { school: { schoolId: input.schoolId }, classes: [] } };
  },
  String, Object, Array, JSON, Error
};
vm.createContext(context);
vm.runInContext(source, context);

const send = (body, method = 'POST') => context.sksHandleSecureEvent_({
  httpMethod: method,
  postData: { contents: JSON.stringify(body) }
});

assert.equal(send({ action: 'secure_v2', secureAction: 'ping' }).ok, true);
const identity = send({
  action: 'secure_v2', secureAction: 'identity_self', idToken: 'valid-token'
});
assert.equal(identity.data.uid, 'uid-1');
assert.equal(identity.data.emailVerified, true);

const tenant = send({
  action: 'secure_v2', secureAction: 'tenant_context',
  idToken: 'valid-token', schoolId: 'school-a'
});
assert.equal(tenant.data.school.schoolId, 'school-a');

const membership = send({ action: 'secure_v2', secureAction: 'school_membership_self', idToken: 'valid-token' });
assert.equal(membership.ok, true);
assert.equal(membership.data.schoolId, 'school-a');
assert.equal(membership.data.schoolName, 'Sekolah Uji');
assert.equal(membership.data.role, 'school_admin');

assert.equal(send({
  action: 'secure_v2', secureAction: 'identity_self', idToken: 'bad'
}).error.code, 'UNAUTHENTICATED');
assert.equal(send({
  action: 'secure_v2', secureAction: 'grade_update', idToken: 'valid-token'
}).error.code, 'ACTION_NOT_MIGRATED');
assert.equal(context.sksHandleSecureEvent_({
  httpMethod: 'GET', postData: { contents: '{}' }
}).error.code, 'BAD_REQUEST');
assert.equal(context.sksHandleSecureEvent_({
  httpMethod: 'POST', postData: { contents: '{' }
}).error.code, 'BAD_REQUEST');
assert.equal(send({
  action: 'secure_v2', secureAction: 'tenant_context',
  idToken: 'valid-token', schoolId: 'school-a', action: 'spoof'
}).error.code, 'BAD_REQUEST');

console.log('GAS secure_v2 dispatcher contract tests passed');
