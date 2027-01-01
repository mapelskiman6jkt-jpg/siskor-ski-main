import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { getAdminFirestore } from '../server/firebaseAdmin.ts';
import {
  createPrivateUploadIntentRecord,
  finalizePrivateUploadIntent,
  PrivateUploadIntentError,
} from '../server/privateUploadIntentStore.ts';

async function main() {
  if (!process.env.FIRESTORE_EMULATOR_HOST) throw new Error('Tes wajib memakai Firestore Emulator.');
  const saved = {
    endpoint: process.env.OBJECT_STORAGE_ENDPOINT,
    bucket: process.env.OBJECT_STORAGE_BUCKET,
    access: process.env.OBJECT_STORAGE_ACCESS_KEY_ID,
    secret: process.env.OBJECT_STORAGE_SECRET_ACCESS_KEY,
  };
  process.env.OBJECT_STORAGE_ENDPOINT = 'https://test-account.r2.cloudflarestorage.com';
  process.env.OBJECT_STORAGE_BUCKET = 'siskor-test-private';
  process.env.OBJECT_STORAGE_ACCESS_KEY_ID = 'test-access-key';
  process.env.OBJECT_STORAGE_SECRET_ACCESS_KEY = 'test-secret-never-returned';

  const uid = 'upload-test-' + crypto.randomUUID().replace(/-/g, '');
  const bytes = Buffer.from('verified private assignment evidence');
  const sha256 = crypto.createHash('sha256').update(bytes).digest('hex');
  const originalFetch = globalThis.fetch;
  const createdPaths: string[] = [];

  try {
    // Filename validation must accept ordinary Indonesian filenames and reject path/control characters.
    for (const invalidName of ['../rahasia.pdf', 'folder\\\\file.pdf', 'baris\\nbaru.pdf', '']) {
      await assert.rejects(
        () => createPrivateUploadIntentRecord({
          uid,
          originalName: invalidName,
          contentType: 'application/pdf',
          sizeBytes: bytes.length,
          sha256,
        }),
        (error: unknown) => error instanceof PrivateUploadIntentError && error.statusCode === 400
      );
    }

    const intent = await createPrivateUploadIntentRecord({
      uid,
      originalName: 'tugas-infografis.pdf',
      contentType: 'application/pdf',
      sizeBytes: bytes.length,
      sha256,
    });
    assert.equal(intent.method, 'PUT');
    assert.equal(intent.expiresInSeconds, 300);
    assert.ok(intent.uploadUrl.startsWith('https://'));
    assert.ok(!intent.uploadUrl.includes('test-secret-never-returned'));
    assert.match(intent.objectKey, new RegExp('^workspaces/' + uid + '/incoming/'));

    const objectId = intent.objectKey.split('/').pop()!;
    const ref = getAdminFirestore().doc(`workspaces/${uid}/uploadIntents/${objectId}`);
    createdPaths.push(ref.path);
    const issued = await ref.get();
    assert.equal(issued.data()?.status, 'issued');
    assert.equal(issued.data()?.sha256, sha256);

    globalThis.fetch = (async () => new Response(bytes, {
      status: 200,
      headers: { 'content-length': String(bytes.length) },
    })) as typeof fetch;

    const finalized = await finalizePrivateUploadIntent({ uid, objectKey: intent.objectKey });
    assert.equal(finalized.duplicate, false);
    assert.equal(finalized.file.status, 'finalized');
    assert.equal(finalized.file.originalName, 'tugas-infografis.pdf');
    assert.equal(finalized.file.sha256, sha256);

    const replay = await finalizePrivateUploadIntent({ uid, objectKey: intent.objectKey });
    assert.equal(replay.duplicate, true);
    assert.equal(replay.file.status, 'finalized');

    await assert.rejects(
      () => finalizePrivateUploadIntent({ uid: 'another-upload-user-123456', objectKey: intent.objectKey }),
      (error: unknown) => error instanceof PrivateUploadIntentError && error.statusCode === 403
    );

    const expired = await createPrivateUploadIntentRecord({
      uid,
      originalName: 'expired.pdf',
      contentType: 'application/pdf',
      sizeBytes: bytes.length,
      sha256,
      nowMs: 1000,
    });
    const expiredId = expired.objectKey.split('/').pop()!;
    const expiredRef = getAdminFirestore().doc(`workspaces/${uid}/uploadIntents/${expiredId}`);
    createdPaths.push(expiredRef.path);
    await assert.rejects(
      () => finalizePrivateUploadIntent({ uid, objectKey: expired.objectKey, nowMs: 400_000 }),
      (error: unknown) => error instanceof PrivateUploadIntentError && error.statusCode === 410
    );

    console.log('PASS: authenticated upload-intent record, tenant-scoped object key, private checksum finalization, idempotent finalize, cross-tenant rejection, and expiry.');
  } finally {
    globalThis.fetch = originalFetch;
    for (const path of createdPaths) await getAdminFirestore().doc(path).delete().catch(() => {});
    if (saved.endpoint === undefined) delete process.env.OBJECT_STORAGE_ENDPOINT; else process.env.OBJECT_STORAGE_ENDPOINT = saved.endpoint;
    if (saved.bucket === undefined) delete process.env.OBJECT_STORAGE_BUCKET; else process.env.OBJECT_STORAGE_BUCKET = saved.bucket;
    if (saved.access === undefined) delete process.env.OBJECT_STORAGE_ACCESS_KEY_ID; else process.env.OBJECT_STORAGE_ACCESS_KEY_ID = saved.access;
    if (saved.secret === undefined) delete process.env.OBJECT_STORAGE_SECRET_ACCESS_KEY; else process.env.OBJECT_STORAGE_SECRET_ACCESS_KEY = saved.secret;
  }
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
