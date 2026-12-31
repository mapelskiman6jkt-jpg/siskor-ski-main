import assert from 'node:assert/strict';
import {
  isActivationExpiryValid,
  isStudentActivationCodeFormat,
} from '../server/studentActivationService.ts';

const validCode = 'A'.repeat(32);
assert.equal(isStudentActivationCodeFormat(validCode), true);
assert.equal(isStudentActivationCodeFormat('short'), false);
assert.equal(isStudentActivationCodeFormat('A'.repeat(31)), false);
assert.equal(isStudentActivationCodeFormat('A'.repeat(33)), false);
assert.equal(isStudentActivationCodeFormat('A'.repeat(31) + '!'), false);
assert.equal(isStudentActivationCodeFormat(null), false);

const now = 1_800_000_000_000;
assert.equal(isActivationExpiryValid({ toMillis: () => now + 1 }, now), true);
assert.equal(isActivationExpiryValid({ toMillis: () => now }, now), false);
assert.equal(isActivationExpiryValid({ toMillis: () => now - 1 }, now), false);
assert.equal(isActivationExpiryValid(null, now), false);
assert.equal(isActivationExpiryValid({}, now), false);
assert.equal(isActivationExpiryValid({ toMillis: 'not-a-function' }, now), false);

console.log('Student activation format and expiry checks passed.');
