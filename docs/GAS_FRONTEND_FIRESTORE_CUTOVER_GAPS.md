# GAS / Firestore cutover gap — staging branch

Branch: `work/school-links-tenant-scale`

This note records the verified cutover blockers after inspecting the current frontend entry points, GAS files supplied for audit, and the existing Firestore data model. It is not a production change or a deployment instruction.

## 1. The current public root page is still legacy

The root `index.html` contains a `callGas(action, payload)` helper that sends:

```json
{ "action": "<legacy-action>", "...payload": "..." }
```

It does not send a Firebase ID token or the `secure_v2` envelope. The supplied `Kode.gs` routes only `secure_v2` and rejects legacy actions with `LEGACY_ENDPOINT_DISABLED`. Therefore the root page and the current secure-only GAS entry point are not compatible.

The root page also embeds a production GAS URL. It must not be used as a staging endpoint.

## 2. The secondary React workspace is also not ready for the secure router

`src/App.tsx` no longer embeds or falls back to a production GAS URL. It now requires `VITE_GAS_WEB_APP_URL`, sends the `secureAction` envelope, and uses POST for the ping. This is a safety improvement only: the app still calls `bootstrap_workspace`, `create_assignment`, and `grade_submission`, which are not implemented by the staging dispatcher. Those requests must remain closed until their complete server-side handlers are ported and tested.

It also calls `bootstrap_workspace`, `create_assignment`, and `grade_submission`. Those actions are not present in the supplied GAS dispatcher. They cannot safely be renamed to existing actions:
- `tenant_tasks_submissions` requires a server-resolved school context.
- `grade_update` is a teacher-authorized score mutation with an idempotency request ID; it is not an AI grading endpoint.
- No create-assignment action is present.

`src/lib/gasSecureClient.ts` already implements the correct `secureAction` envelope and fresh Firebase ID token handling. It is currently used by the GAS diagnostic pages, not by the legacy root page.

## 3. School tenant UI currently depends on the Node/Express API

`src/SchoolTenantPages.tsx` uses `src/lib/apiClient.ts` and calls `/api/school-tenant/*`. The current backend implementation of these routes is `server/schoolTenantService.ts`, which uses Firebase Admin SDK transactions.

Under the selected GitHub Pages → GAS → Firestore architecture, those routes need a GAS implementation with equivalent authorization and atomic transaction behavior. Merely changing the URL or wrapping the requests in `secure_v2` would not implement the operations.

## 4. Firestore data paths confirmed in the current server code

The existing Firestore model includes:
- `schools/{schoolId}`
- `schoolMemberships/{uid}`
- `schoolInvites/{inviteId}`
- `schools/{schoolId}/auditLogs/{auditId}`
- `schools/{schoolId}/classes/{classId}`
- `schools/{schoolId}/classAssignments/{classId}_{teacherUid}`
- `schools/{schoolId}/students/{studentId}`

Student membership documents contain `studentId`; roster student records bind `uid`, `classId`, `status`, and `activationStatus`.

The supplied GAS tenant module still uses Sheets tabs for schools, memberships, classes, assignments, enrollments, assignment links, and submission links. It must not be partially switched to Firestore while task/submission/grade ownership still depends on the Sheets data.

## 5. Staging artifacts added

- `gas/SISKOR_GAS_FirestoreRest.gs`: Firestore REST transport using the GAS execution identity; no service-account private key.
- `gas/SISKOR_GAS_FirestoreTenantModules.gs`: read-only resolver for existing Firestore school membership, class assignment, and activated student records. It is not wired into the dispatcher.
- `docs/GAS_FIRESTORE_REST_ADAPTER.md`: manifest scope, IAM, setup, and safety requirements.
- `scripts/test-gas-firestore-rest-adapter.cjs`: mocked REST adapter contract tests.
- `scripts/test-gas-firestore-tenant-modules.cjs`: mocked school/class authorization tests.
- `.github/workflows/validate-gas-firestore-adapter.yml`: non-deploying validation workflow.

The new helper files are additive. No supplied GAS files, Firebase rules, Script Properties, IAM roles, database documents, production deployment, or GitHub `main` branch were changed.

## 6. Safe completion order

1. Add and authorize the Firestore REST adapter in the GAS COPY project only; confirm the exact named database and owner execution identity.
2. Implement and test Firestore REST transaction support before porting operations that require atomic multi-document writes (invite redemption, activation, grade idempotency, durable queue claims).
3. Port the school invitation, roster, activation, and membership APIs to GAS while preserving their existing Firestore document paths and transaction semantics.
4. Port tenant workspace read/write operations and durable submission intake; keep submission persistence separate from AI grading.
5. Replace the public root legacy frontend and secondary workspace calls with the canonical `gasSecureClient` protocol. Do not map unsupported legacy actions to unrelated secure actions.
6. Add GAS staging integration tests for School A/School B, teacher class assignment, student roster binding, replay, idempotency, and concurrent writes.
7. Only after all staging checks pass, prepare a separate release review. No production deployment is implied by this work.

## Acceptance boundary

A successful mocked adapter test or TypeScript build does not prove that GAS has the required OAuth scopes/IAM permissions, that the live Firestore database can be reached, or that the whole SISKOR UI is compatible with the secure router. The system must not be described as cut over, production-ready, or validated for 5,000 concurrent users until the corresponding live tests have passed.
