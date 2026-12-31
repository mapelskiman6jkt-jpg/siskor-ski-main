import assert from 'node:assert/strict';
import { isVerifiedHumanIdentity } from '../server/verifiedHumanIdentity.ts';

assert.equal(isVerifiedHumanIdentity({
  uid: 'uid-1', email: 'student@example.com', email_verified: true,
  firebase: { sign_in_provider: 'google.com' },
}), true);

assert.equal(isVerifiedHumanIdentity({
  uid: 'uid-2', email: null, email_verified: false,
  firebase: { sign_in_provider: 'anonymous' },
}), false);

assert.equal(isVerifiedHumanIdentity({
  uid: 'uid-3', email: 'student@example.com', email_verified: false,
  firebase: { sign_in_provider: 'google.com' },
}), false);

assert.equal(isVerifiedHumanIdentity({
  uid: 'uid-4', email: 'student@example.com', email_verified: true,
  firebase: { sign_in_provider: 'password' },
}), false);

assert.equal(isVerifiedHumanIdentity(null), false);
console.log('Verified human identity checks passed.');
