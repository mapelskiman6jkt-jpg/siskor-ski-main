# GAS secure_v2 dispatcher staging contract

`gas/SISKOR_GAS_SecureDispatcher.gs` is the canonical dispatcher for the staged Firestore identity bootstrap.

## Envelope

```json
{
  "action": "secure_v2",
  "secureAction": "tenant_context",
  "idToken": "<Firebase ID token>",
  "schoolId": "<requested school>"
}
```

The dispatcher accepts POST only, requires a JSON object with `action=secure_v2`, requires `secureAction`, and copies the envelope into an internal input object without allowing the action field to be changed by payload data.

## Enabled actions

- `ping`: transport-only check; no identity or school data is read.
- `identity_self`: verifies the Firebase ID token and returns only the verified caller identity.
- `tenant_context`: verifies the Firebase ID token and resolves the caller's active school membership using the Firestore-backed tenant module.

## Closed actions

Task/submission listing, grade mutations, legacy identity linking and isolation test actions remain `ACTION_NOT_MIGRATED`. They are not forwarded to legacy handlers or Sheets-backed code. This is intentional until their data source, ownership rules, idempotency and recovery behavior are ported together.

## Required GAS copy files

- `SISKOR_GAS_FirestoreRest.gs`
- `SISKOR_GAS_FirestoreTransactions.gs`
- `SISKOR_GAS_FirestoreTenantModules.gs`
- `SISKOR_GAS_SecureDispatcher.gs`
- Existing Firebase verification functions, including `requireFirebasePrincipal_`.

No production deployment or Script Properties changes are performed by this repository change.