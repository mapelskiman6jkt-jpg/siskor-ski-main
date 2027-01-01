# SISKOR private object storage (free-tier-first)

## Provider decision

Do not use Firebase Cloud Storage while the Firebase project must remain on Spark. Firebase documents that Cloud Storage access requires Blaze, including access to existing buckets after 3 February 2026. The app must not upgrade Firebase billing automatically.

The adapter in `server/objectStorage.ts` uses the S3-compatible API and is suitable for Cloudflare R2 Standard. Cloudflare currently documents a free monthly allowance of 10 GB-month storage, 1 million Class A operations, 10 million Class B operations, and free egress. Usage above the allowance is billable; keep account billing disabled/controlled and monitor usage. Free quota is not a promise of unlimited free use.

## Adapter contract implemented

- Tenant-scoped private object keys: `workspaces/{verifiedFirebaseUid}/incoming/{randomUUID}`.
- 5-minute presigned PUT URL; no storage credentials are returned to the browser.
- Upload intents enforce a 100 MiB per-object maximum and require a SHA-256 digest.
- Server-side verification downloads the object and hashes the actual bytes. Client metadata is not trusted as proof of integrity.
- Presigned private download URLs are tenant-path checked and expire after 5 minutes.
- No public bucket or public object URL is generated.
- Adapter is provider-neutral for S3-compatible storage; R2 uses region `auto`.

## Environment variables (server only)

Set these only in the eventual server deployment secret manager; never in frontend variables or Git:

- `OBJECT_STORAGE_ENDPOINT=https://<account-id>.r2.cloudflarestorage.com`
- `OBJECT_STORAGE_BUCKET=<private-bucket-name>`
- `OBJECT_STORAGE_ACCESS_KEY_ID=<R2-access-key-id>`
- `OBJECT_STORAGE_SECRET_ACCESS_KEY=<R2-secret-access-key>`
- `OBJECT_STORAGE_REGION=auto`

Do not create a bucket, issue credentials, or set production secrets as part of this code change. The adapter fails closed with HTTP 503 when configuration is absent.

## Not yet production-integrated

This commit deliberately does not replace the existing multipart grading route. The current upload route still uses Multer memory storage. Before enabling student uploads through object storage, the following must be completed:

1. Authenticated upload-intent and finalize API routes with Firestore one-time intent records.
2. Browser upload client with resumable/retry handling and idempotency keys.
3. Finalize must verify actual object size and SHA-256, then atomically mark the intent finalized.
4. The immutable grading manifest must only be created from finalized intents.
5. Durable queue payload must reference the manifest; worker must rehydrate exact roster/rubric/deadline snapshots and download verified objects.
6. Add cleanup for expired/unfinalized uploads and abandoned multipart sessions.
7. Run emulator tests and an end-to-end test before switching the current grading route.

The existing memory-based route remains in place until the complete path is proven. Do not claim restart recovery or 5,000-user readiness based on this adapter alone.
