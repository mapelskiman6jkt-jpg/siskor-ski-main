const assert = require('node:assert/strict');
const fs = require('node:fs');
const service = fs.readFileSync('gas/SISKOR_GAS_SchoolInvitesActivation.gs', 'utf8');
const dispatcher = fs.readFileSync('gas/SISKOR_GAS_SecureDispatcher.gs', 'utf8');

for (const fn of [
  'sksTenantCreateInvite_', 'sksTenantListInvites_', 'sksTenantRegenerateInvite_',
  'sksTenantRevokeInvite_', 'sksTenantRedeemInvite_', 'sksTenantIssueStudentCode_',
  'sksTenantRedeemStudentCode_'
]) assert.match(service, new RegExp('function\\s+' + fn.replace(/[.*+?^${}()|[\\]\\\\]/g, '\\$&') + '\\s*\\('), fn + ' must exist');

for (const action of [
  'school_invite_create', 'school_invite_list', 'school_invite_regenerate',
  'school_invite_revoke', 'school_invite_redeem', 'student_activation_issue',
  'student_activation_redeem'
]) assert.match(dispatcher, new RegExp("action === '" + action + "'"), action + ' must be wired');

assert.match(service, /providerIds\.indexOf\('google\.com'\)/, 'Google provider required for human account');
assert.match(service, /emailVerified !== true/, 'verified email required');
assert.match(service, /confirmRosterIdentity !== true/, 'manual roster confirmation required');
assert.match(service, /expiresAt = new Date\(now\.getTime\(\) \+ 86400000\)/, 'student code must expire in 24 hours');
assert.match(service, /schoolMemberships\/\' \+ uid/, 'membership is UID-bound');
assert.match(service, /tokenHash: sksTenantSha256_\(token\)/, 'invite token stored as hash');
assert.match(service, /sksFirestoreCommitTransaction_/, 'business mutations use Firestore transactions');
assert.match(service, /role: 'teacher'/, 'generic invites are teacher-only');
assert.match(service, /role: 'student'/, 'student role is created only by roster activation');
console.log('GAS school invite and student activation contract tests passed');
