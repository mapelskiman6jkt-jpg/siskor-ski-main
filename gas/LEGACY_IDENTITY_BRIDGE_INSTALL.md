# Secure GAS Dispatcher + Legacy Identity Bridge — Review / Installation Notes

## Scope
These are additive GAS modules. They do not change legacy login handlers, create
tenant rows, alter the spreadsheet schema, or modify production deployment.

## Files
1. `SISKOR_GAS_SecureDispatcher.gs` — receives the frontend `secure_v2`
   envelope, normalizes `secureAction`, and routes only explicitly supported
   secure actions.
2. `SISKOR_GAS_LegacyIdentityBridge.gs` — verifies an existing legacy account
   against a pre-provisioned Firebase UID link. It is read-only.

## Install order (test GAS project first)
1. Confirm the existing GAS project contains the Firebase verification helpers:
   `verifyFirebaseIdToken_()`, `requireFirebasePrincipal_()`, and tenant
   helpers such as `sksRequireTenantContext_()`,
   `sksBuildTenantContext_()`, `sksListTenantTasksAndSubmissions_()`, and
   `sksUpdateTenantSubmissionGrade_()`.
2. Add `SISKOR_GAS_SecureDispatcher.gs` as a NEW file.
3. Add `SISKOR_GAS_LegacyIdentityBridge.gs` as a NEW file.
4. Do not replace `Code.gs` or `SISKOR_GAS_SecureModules.gs`.
5. Do not run `sksTenantEnsureSchema_()` as part of this installation.
6. Save and test in a dedicated copy of the main GAS project and a dedicated
   test spreadsheet. Do not install into production until the tests pass and
   the owner explicitly approves.

## Existing Code.gs hook
The supplied `handleRequest_()` already contains this dispatch:
```js
if (action === 'secure_v2') {
  const secureEvent = {
    httpMethod: String(requestMethod || 'GET').toUpperCase(),
    parameter: (e && e.parameter) ? e.parameter : {},
    postData: (e && e.postData) ? e.postData : null
  };
  return jsonOut_(sksHandleSecureEvent_(secureEvent));
}
```
The new dispatcher is designed for this hook. It accepts POST JSON only,
requires `action: "secure_v2"`, maps `secureAction` to the router's `action`,
and reads the ID token only from the JSON body (not the URL).

## Supported secure actions
- `ping` — transport smoke test; no school data.
- `identity_self` — verifies and returns the caller's Firebase identity.
- `legacy_identity_verify` — verifies credentials against a pre-provisioned
  one-to-one identity link and active school membership; read-only.
- `tenant_context` — delegates to the existing tenant-context helper.
- `tenant_tasks_submissions` — delegates to the existing tenant read helper.
- `grade_update` — delegates to the existing audited grade-mutation helper.

The last three actions are usable only if their corresponding tenant helpers
and required sheet schemas/mappings are present. This dispatcher does not
create those dependencies. Legacy app actions outside this list remain on the
old compatibility route and are NOT thereby secured.

## Legacy identity bridge request
The frontend secure transport sends a JSON POST envelope:
- `action: "secure_v2"`
- `secureAction: "legacy_identity_verify"`
- `idToken: <fresh Firebase ID token>`
- `schoolId`, `username`, and `password`

Never put the token or password in the URL or logs. Do not use anonymous test
UIDs as real staff/student identities.

## Enforced checks
- Valid Firebase principal is verified server-side from the ID token.
- Exactly one legacy Users row matches username + password.
- The matched legacy row has a non-empty stable `id`.
- Exactly one ACTIVE link exists for this school + Firebase UID.
- Exactly one ACTIVE link exists for this school + legacy user ID, and both
  lookups resolve to the same row.
- Exactly one ACTIVE SchoolMembers row exists for this school + UID.
- The active membership role must match the legacy role mapping.
- No automatic insertion into `LegacyIdentityLinks` or `SchoolMembers`.

## Test matrix (dedicated test data only)
1. POST secure_v2 ping => available.
2. POST secure_v2 identity_self with a valid test token => returns only own UID.
3. Valid token + valid credentials + matching ACTIVE link + matching ACTIVE
   membership => verified true.
4. Wrong password or invalid token => UNAUTHENTICATED.
5. Correct legacy credentials but no link => FORBIDDEN.
6. Link for a different UID, duplicate link, inactive school/membership, or
   role mismatch => rejected.
7. Failed verification creates no rows and changes no existing rows.
8. Existing legacy `login` and `change_credentials` actions still behave as
   before.
9. Verify tenant read and grade actions only after confirming all tenant
   helper functions and mappings exist.

## Known security limitations / follow-up
- Legacy passwords are currently compared as plaintext by the existing system.
  This bridge does not migrate or change that storage.
- The legacy bridge verifies the account/link but does not automatically
  provision a Firebase UID link or school membership.
- This change does not secure legacy actions such as class/user CRUD,
  assignment submission, AI queue, exam package operations, or old grade
  endpoints. Those require separate server-side authorization migrations.
- The existing grade mutation recovery path must be reviewed before production
  activation: a failure after the legacy grade write but before audit commit
  can leave a PENDING request requiring safe recovery.
