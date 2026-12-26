# Legacy Identity Bridge — Review / Installation Notes

## Scope
This is an additive, read-only GAS module. It does not change the legacy login
handler, create/update tenant rows, or modify the spreadsheet schema.

## Install
1. Add `SISKOR_GAS_LegacyIdentityBridge.gs` as a new file in the existing GAS
   project. Do not replace `Code.gs` or `SISKOR_GAS_SecureModules.gs`.
2. In `sksHandleSecureAction_(input)`, add this branch inside the try block,
   before the unknown-action fallback:

   ```js
   if (action === 'legacy_identity_verify') {
     return sksVerifyLegacyIdentityLink_(input);
   }
   ```

3. Save first in a non-production/test GAS project. Do not run
   `sksTenantEnsureSchema_()`; this feature requires the existing schema only.
4. Deploy/test the test project before considering production deployment.

## Request contract (confirmed from the existing frontend client)
The frontend secure transport sends a JSON POST envelope:
- `action: "secure_v2"`
- `secureAction: "legacy_identity_verify"`
- `idToken: <fresh Firebase ID token>`
- `schoolId`, `username`, and `password`

The GAS secure-event dispatcher must normalize `secureAction` to the action
consumed by `sksHandleSecureAction_()` while preserving `idToken`. The
existing client obtains the token through `getFreshIdToken()`. Never put the
token or password in the URL or logs.

Do not use anonymous test UIDs as real staff/student identities.

## Enforced checks
- Valid Firebase principal is verified server-side from the ID token.
- Exactly one legacy Users row matches username + password.
- The matched legacy row has a non-empty stable `id`.
- Exactly one ACTIVE link exists for this school + Firebase UID.
- Exactly one ACTIVE link exists for this school + legacy user ID, and both
  lookups resolve to the same row.
- Exactly one ACTIVE SchoolMembers row exists for this school + UID.
- The active membership role must match the legacy role mapping.

## Explicit non-features
- No automatic insertion into `LegacyIdentityLinks`.
- No automatic insertion into `SchoolMembers`.
- No password logging, token logging, or password return.
- No change to the existing legacy login endpoint.
- No change to production GAS or spreadsheet by this GitHub change.

## Test matrix (use dedicated test data only)
1. Valid token + valid credentials + matching ACTIVE link + matching ACTIVE
   membership => verified true.
2. Wrong password => UNAUTHENTICATED.
3. Unknown Firebase token => UNAUTHENTICATED.
4. Correct legacy credentials but no link => FORBIDDEN.
5. Link for a different UID => FORBIDDEN.
6. Duplicate active link by UID or legacyUserId => FORBIDDEN.
7. Missing/inactive school or membership => NOT_FOUND / FORBIDDEN.
8. Legacy role and tenant role mismatch => FORBIDDEN.
9. Ensure failed verification creates no rows and changes no existing rows.
10. Confirm old `login` and `change_credentials` actions still behave exactly
    as before.

## Known security follow-up
Legacy passwords are currently compared as plaintext by the existing system.
This bridge does not worsen or migrate that storage. A separate backward-
compatible password-hash migration should be planned before broader rollout.
