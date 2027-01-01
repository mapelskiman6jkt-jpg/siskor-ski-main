const assert = require('node:assert/strict');
const fs = require('node:fs');
const roster = fs.readFileSync('gas/SISKOR_GAS_SchoolRoster.gs','utf8');
const dispatcher = fs.readFileSync('gas/SISKOR_GAS_SecureDispatcher.gs','utf8');
for (const fn of ['sksRosterPreviewAction_','sksRosterCreateImport_','sksRosterListImports_','sksRosterGetImport_','sksRosterCorrectImport_','sksRosterDecideImport_','sksRosterPublishImport_','sksRosterActivationCandidates_','sksRosterPreview_']) {
  assert.match(roster,new RegExp('function\\s+'+fn+'\\s*\\('),fn+' must exist');
}
for (const action of ['school_roster_preview','school_roster_import_create','school_roster_import_list','school_roster_import_get','school_roster_import_correct','school_roster_import_decide','school_roster_import_publish','school_roster_activation_candidates']) {
  assert.match(dispatcher,new RegExp("action === '"+action+"'"),action+' must be wired');
}
assert.match(roster,/sksTenantRequireAdmin_/, 'all roster reads and writes require server-derived school-admin membership');
assert.match(roster,/canWriteFirestore:false/, 'preview is read-only');
assert.match(roster,/canIssueActivationCodes:false/, 'preview cannot issue activation codes');
assert.match(roster,/sourcePayloadHash:payloadHash/, 'idempotent payload hash is persisted');
assert.match(roster,/admin\.schoolId/, 'import paths use the authenticated school id');
assert.match(roster,/rosterImports/, 'imports use the school rosterImports collection');
assert.match(roster,/700\*1024/, 'preview snapshot size is bounded');
assert.match(roster,/correctionHistory/, 'detail includes correction history');

assert.match(roster,/expectedRevision/, 'corrections use optimistic revision checks');
assert.match(roster,/original_source_preview/, 'first correction preserves original source preview');
assert.match(roster,/school_roster_import_corrected/, 'corrections are audited');
assert.match(roster,/sksRosterPreviewApprovable_/, 'approval requires a clean revalidated preview');
assert.match(roster,/school_roster_import_approved/, 'decisions are audited');

console.log('GAS school roster preview and review snapshot contract tests passed');

assert.match(roster,/SISKOR_STUDENT_IDENTITY_PEPPER/, 'publication requires a configured secret');
assert.match(roster,/sksFirestoreQueryCollectionInTransaction_/, 'publication checks canonical collections in transaction');
assert.match(roster,/rosterPublicationGuards/, 'publication is first-publication-only');
assert.match(roster,/school_roster_published/, 'publication is audited');
assert.match(roster,/nisHash/, 'raw NIS is not stored in canonical student records');

assert.match(roster,/school-scoped activation candidates/);
assert.match(roster,/activationStatus!=='activated'/);
