# School tenant invitations — implementation notes

## Data model

This first implementation introduces two server-owned collections:

- `schools/{schoolId}`: canonical school record. Required fields: `name`, `status: "active" | "suspended"`.
- `schoolMemberships/{firebaseUid}`: one active school membership per Firebase UID. Required fields: `uid`, `schoolId`, `role`, `status`.
- `schoolInvites/{inviteId}`: invite metadata, SHA-256 token hash, school, permitted role, expiry, usage limit and counters.
- `schools/{schoolId}/auditLogs/{eventId}`: create, regenerate, revoke and redeem audit events.

The API uses Firebase Admin SDK only. Existing Firestore client rules remain default-deny. Client-supplied `schoolId` is never used to decide the caller's school; it is read from `schoolMemberships/{verifiedFirebaseUid}`.

## Provisioning prerequisite

A trusted platform operator must provision the school record and the first School Admin membership through a controlled Admin SDK process. Do not let a public registration endpoint create `school_admin` memberships. Example documents:

```json
// schools/{schoolId}
{ "name": "Nama Sekolah", "status": "active", "createdAt": "server timestamp" }

// schoolMemberships/{firebaseUid}
{ "uid": "verified Firebase UID", "schoolId": "schoolId", "role": "school_admin", "status": "active" }
```

This PR intentionally does not add a self-service School Admin promotion route. Such a route would allow privilege escalation unless it is protected by an already-established platform Super Admin authority.

## Environment

Set `APP_PUBLIC_URL` to the exact public frontend origin/base path, including any deployment subpath. Example for GitHub Pages:

```
APP_PUBLIC_URL=https://OWNER.github.io/siskor-ski-main
```

Use the actual deployment URL, not the example placeholder. It must be HTTPS outside localhost.

## API

All endpoints require a valid Firebase ID token in the Authorization Bearer header:

- `GET /api/school-tenant/me`
- `POST /api/school-tenant/invites` — body: `{ "role": "teacher" | "student", "expiresInDays": 1..30, "maxUses": 1..5000 }`
- `GET /api/school-tenant/invites`
- `POST /api/school-tenant/invites/:inviteId/regenerate`
- `POST /api/school-tenant/invites/:inviteId/revoke`
- `POST /api/school-tenant/redeem` — body: `{ "inviteId": "...", "token": "..." }`

Invite bearer token is returned only at creation/regeneration and placed in the URL fragment (`#token=...`) so it is not sent in the HTTP request to the hosting server or ordinary referrer headers. The join page must read the fragment and submit the token to the authenticated redeem endpoint. The token itself is never stored in Firestore; only its SHA-256 hash is stored.

An invite is not authentication. Redeeming it requires a verified Firebase account. An account already actively bound to a different school is rejected. Repeated redemption by the same already-active member is idempotent and does not consume another use or change the member's role.

## Verification

Run `npm run lint` and `npm run build`. For live integration isolation tests, provision two School Admin accounts in different schools and a new Firebase account, then set:

- `TEST_API_BASE_URL`
- `TEST_SCHOOL_ADMIN_A_TOKEN`
- `TEST_SCHOOL_ADMIN_B_TOKEN`
- `TEST_NEW_MEMBER_TOKEN`

Run `npm run test:school-tenant-isolation`. The test creates a temporary invite in School A, checks School B cannot list/regenerate/revoke it, redeems it using the new account, and verifies idempotent retry. Use a non-production test environment and revoke/delete test records afterward.

## Important scope boundary

This adds school membership and invite APIs. It does not yet migrate existing user workspaces, roster/assessment records, GAS tenant records, or the frontend into school-scoped storage. Do not deploy this as a complete multi-school migration until all data access paths have been changed to derive and enforce the same server-verified school membership. It also does not prove 5,000 concurrent active users; that requires separate load testing.

## Existing grading queue recovery gap (separate follow-up)

The current `server/jobQueueManager.ts` keeps active worker state and remaining task units in process memory. On a new process, persisted job summaries with `running`, `queued`, or `waiting_quota_reset` are normalized to `cancelled`; remaining task units are not reconstructed. Therefore, the current queue is not a durable, restart-resumable queue. Completed student submission writes are saved independently as they finish, but unprocessed queue items must not be described as guaranteed to resume after a server restart.

A safe fix requires persisting a durable task manifest and input artifacts (including uploaded binary files in object storage), then using transactional task claiming/leases, idempotent result writes, retry/backoff, and stale-lease recovery. This is intentionally not patched by this invite PR because changing the grading worker's lifecycle without a full artifact-persistence and replay test could cause duplicate grades or lost source files.
