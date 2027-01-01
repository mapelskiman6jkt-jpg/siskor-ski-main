# GAS Firestore REST adapter — staging setup and safety contract

## Purpose

`gas/SISKOR_GAS_FirestoreRest.gs` is a transport adapter for Google Apps Script. It calls the existing Firestore database through the Firestore REST API using the Apps Script execution identity (`ScriptApp.getOAuthToken()`). It does not use a service-account private key and does not expose credentials to the browser.

This is only a connector foundation. It does not migrate the existing Sheets-backed tenant modules, create a database, or automatically authorize any secure_v2 action.

## Target configuration

The repository's Firebase app configuration identifies project `siskor-ski` and a named Firestore database. In the GAS COPY project, set these Script Properties only after confirming the exact database ID:

- `SISKOR_FIREBASE_PROJECT_ID` = `siskor-ski`
- `SISKOR_FIRESTORE_DATABASE_ID` = the exact database ID from the Firebase project configuration

Do not put access tokens, private keys, or API secrets in source files or frontend environment variables.

## Manifest scopes

Merge these scopes into the existing Apps Script manifest's `oauthScopes` array. Do not replace or remove scopes already required by the project:

```json
[
  "https://www.googleapis.com/auth/datastore",
  "https://www.googleapis.com/auth/script.external_request"
]
```

If the existing GAS project also uses Sheets, preserve its existing spreadsheet scope. After editing scopes, the script owner must authorize the updated staging project.

## Google Cloud IAM

The Google account under which the Web App executes must have the minimum Firestore IAM permission needed for the operations being used (normally a narrowly scoped custom role, or the predefined Datastore User role if custom roles are not practical). The Web App must execute as the trusted script owner, not as an arbitrary visitor. Confirm Firestore API availability and IAM in the intended project before testing.

The adapter uses OAuth/IAM access. These requests bypass Firestore Security Rules. Therefore:
- never expose raw adapter functions as public dispatcher actions;
- verify the Firebase ID token in GAS first;
- derive UID from the verified token;
- resolve active school membership from server-owned Firestore records;
- enforce role, school, class, and resource ownership on every operation;
- do not trust a browser-supplied UID, role, or schoolId as authority.

## Existing Firestore tenant records

The current school invitation backend uses these established top-level records:
- `schools/{schoolId}`
- `schoolMemberships/{uid}`
- `schoolInvites/{inviteId}`
- `schools/{schoolId}/auditLogs/{auditId}`

The new adapter can read these paths, but the current GAS TenantModules file still reads Sheets tabs such as `Schools`, `SchoolMembers`, `SchoolClasses`, and `ClassAssignments`. Do not switch those modules to Firestore until the canonical class, enrollment, assignment, submission, and grade document paths have been agreed and tested against existing records. Do not copy, delete, or migrate live data as part of connector setup.

## Adapter API

- `sksFirestoreGetDocument_(documentPath)`: read one document; returns null when missing.
- `sksFirestoreCreateDocument_(collectionPath, documentId, data)`: create only; does not overwrite an existing document.
- `sksFirestorePatchDocument_(documentPath, data)`: patch supplied top-level fields.
- `sksFirestoreDeleteDocument_(documentPath)`: delete one document; keep internal and never route directly from the browser.
- `sksFirestoreQueryCollection_(collectionPath, filters, limit)`: query a collection using equality/comparison filters.
- `sksFirestoreConnectionCheck_(documentPath)`: read-only connectivity check for a known document path.

`gas/SISKOR_GAS_FirestoreTransactions.gs` adds explicit transaction primitives:
- begin a read/write transaction;
- read a document in the transaction snapshot;
- query a collection in the same transaction snapshot (equality filters only);
- commit create/patch/delete writes with existence preconditions;
- rollback an active transaction.

These are low-level primitives only. They are not yet wired to invitation redemption, class activation, grade idempotency, queue claims, or any public `secure_v2` action. There is no automatic retry or transaction callback/re-evaluation framework. A caller must re-read and re-check every business invariant after a transaction conflict; never retry a failed commit blindly. The current Node/Firestore invitation implementation uses transactions, so replacing it with multiple independent REST requests would weaken its guarantees.

## Required verification before wiring

1. Add this file to the GAS COPY project only.
2. Merge the manifest scopes and authorize the staging script.
3. Configure the two Script Properties with the exact target database.
4. Confirm the Web App executes as the trusted owner.
5. Run a read-only connection check against a known, non-sensitive test document.
6. Add automated codec/REST contract tests and a two-school emulator/integration test.
7. Only then design the Firestore-backed tenant adapter and dispatcher actions.

No production Script Properties, deployments, Firestore rules, IAM, or data were changed by adding this repository file.
