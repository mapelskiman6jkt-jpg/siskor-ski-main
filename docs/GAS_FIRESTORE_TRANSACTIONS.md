# SISKOR GAS Firestore transaction primitives

This module is staging-only and is not wired to the public `secure_v2` dispatcher.

## Files

- `gas/SISKOR_GAS_FirestoreRest.gs` — shared REST transport, value encoding, document paths and reads.
- `gas/SISKOR_GAS_FirestoreTransactions.gs` — begin, transactional document read, commit and rollback primitives.
- `scripts/test-gas-firestore-transactions.cjs` — mocked contract tests run in CI.

## Transaction usage

A caller must authenticate the Firebase ID token and complete tenant/resource authorization before beginning a transaction. Then it must read all documents whose current state determines the decision using `sksFirestoreGetDocumentInTransaction_` and commit all related writes together.

Supported write descriptors are `create`, `patch` and `delete`. Create and patch/delete use Firestore existence preconditions. Patch descriptors update only the listed top-level fields. Maximum write count is 500.

## Important limitations

- The module does not retry aborted/conflicted transactions. A caller must start a new transaction, re-read state and re-evaluate every business invariant before retrying.
- The transaction token is single-use. Do not replay a commit after an ambiguous transport failure; resolve the resulting state by reading the affected documents and using an application-level idempotency key.
- Nested field paths, transforms, query-in-transaction and batch writes are not implemented.
- These primitives have only mocked contract coverage; no live Firestore IAM request has been run.
- Firestore REST calls made with the GAS execution OAuth token bypass Firestore Security Rules. Server-side authorization is mandatory.
- Do not use this module for invitation redemption, role changes, grade writes or queue claims until the business operation has a complete transactional implementation and staging concurrency tests.

## Deployment boundary

No GAS project, manifest, Script Properties, Firestore database, IAM policy, production deployment or school data was changed by adding these files to the GitHub work branch.
