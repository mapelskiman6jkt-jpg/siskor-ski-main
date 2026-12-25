import test from 'node:test';
import assert from 'node:assert/strict';
import { isValidGoogleEmail } from '../server/googleIntegrationStore.ts';

test('accepts ordinary Google email addresses', () => {
  for (const email of [
    'teacher@gmail.com',
    'user.name+school@gmail.com',
    'admin@man6jakarta.sch.id',
  ]) {
    assert.equal(isValidGoogleEmail(email), true, email);
  }
});

test('trims surrounding whitespace but rejects malformed addresses', () => {
  assert.equal(isValidGoogleEmail('  teacher@gmail.com  '), true);
  for (const email of [
    undefined,
    '',
    'not-an-email',
    'teacher@',
    '@gmail.com',
    'teacher@gmail',
    'teacher name@gmail.com',
  ]) {
    assert.equal(isValidGoogleEmail(email), false, String(email));
  }
});
