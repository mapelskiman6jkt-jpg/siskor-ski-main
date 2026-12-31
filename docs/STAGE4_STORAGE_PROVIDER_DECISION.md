# Stage 4 — Storage provider and zero-cost gate

Date: 2026-12-31
Branch: `work/school-links-tenant-scale`
Status: design decision required; no provider provisioned.

## User constraint

The user authorized continuing the Firebase Cloud Storage design only on the condition that no paid service is enabled, no bucket is created, and no production configuration is changed without separate approval. The target remains zero-cost.

## Verified Firebase constraint

As of 2026-12-31, Cloud Storage for Firebase requires the Firebase project to use the Blaze pay-as-you-go plan. Since 2026-02-03, projects on Spark cannot access Cloud Storage buckets, including existing default buckets. Provisioning a new default bucket also requires Blaze. Therefore Firebase Cloud Storage cannot be made operational while preserving the current Spark/no-billing constraint.

Official documentation:
- https://firebase.google.com/docs/storage/faqs-storage-changes-announced-sept-2024
- https://firebase.google.com/docs/projects/billing/firebase-pricing-plans

No Firebase billing plan, bucket, API, IAM, or production setting was changed.

## Existing repository implementation

- `server/objectStorage.ts` is a generic S3-compatible presigned URL adapter. Its test fixture uses a Cloudflare R2-style endpoint, but this does not mean an R2 account, bucket, credentials, or live integration exists.
- `scripts/test-object-storage.ts` tests URL signing shape, tenant-scoped object keys, secret non-disclosure, size bounds, and downloaded-byte SHA-256 verification with a mocked fetch.
- The object-storage adapter is not connected to upload routes, grading finalization, or durable queue processing.
- The existing Google OAuth integration currently requests `drive.readonly`; it is not yet a file-upload storage provider.

## Zero-cost alternative for consideration

Cloudflare R2 Standard currently includes monthly no-cost usage of 10 GB-month storage, 1 million Class A operations, 10 million Class B operations, and free egress. Usage beyond those allowances is billable. This is a free allowance, not a guarantee that all future usage remains free.

Official pricing:
- https://developers.cloudflare.com/r2/pricing/

Before any R2 live use, the implementation must include enforced quotas and fail-closed behavior at the configured free limits, plus monitoring and retention. No R2 account, bucket, credentials, or billing configuration has been created or changed.

## Decision gate

Do not wire live upload/finalize routes to a provider until the user explicitly approves a provider. The safe next code work can continue with emulator-only queue/manifest integration and provider contract tests, but real student file uploads must remain disabled until storage is provisioned and verified.

## Safety

- No bucket or paid service provisioned.
- No secrets or credentials added.
- No production Firebase/GAS/Firestore data modified.
- `main` untouched; PR #11 remains draft and unmerged.
