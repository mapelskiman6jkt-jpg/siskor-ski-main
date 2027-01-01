import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {
  createObjectUploadIntent,
  createPrivateObjectDownloadUrl,
  createPrivateObjectKey,
  verifyPrivateObject,
  ObjectStorageError,
} from '../server/objectStorage.ts';

async function main() {
  const saved = {
    endpoint: process.env.OBJECT_STORAGE_ENDPOINT,
    bucket: process.env.OBJECT_STORAGE_BUCKET,
    access: process.env.OBJECT_STORAGE_ACCESS_KEY_ID,
    secret: process.env.OBJECT_STORAGE_SECRET_ACCESS_KEY,
  };
  delete process.env.OBJECT_STORAGE_ENDPOINT;
  delete process.env.OBJECT_STORAGE_BUCKET;
  delete process.env.OBJECT_STORAGE_ACCESS_KEY_ID;
  delete process.env.OBJECT_STORAGE_SECRET_ACCESS_KEY;
  assert.throws(() => createObjectUploadIntent({
    uid: 'firebase-user-123456789', sizeBytes: 1, sha256: 'a'.repeat(64), contentType: 'application/pdf',
  }), (error: unknown) => error instanceof ObjectStorageError && error.statusCode === 503);

  process.env.OBJECT_STORAGE_ENDPOINT = 'https://account-id.r2.cloudflarestorage.com';
  process.env.OBJECT_STORAGE_BUCKET = 'siskor-private';
  process.env.OBJECT_STORAGE_ACCESS_KEY_ID = 'test-access-key';
  process.env.OBJECT_STORAGE_SECRET_ACCESS_KEY = 'test-secret-key-never-returned';
  const now = new Date('2026-12-31T00:00:00.000Z');
  const bytes = Buffer.from('private grading evidence');
  const hash = crypto.createHash('sha256').update(bytes).digest('hex');
  const uid = 'firebase-user-123456789';
  try {
    const intent = createObjectUploadIntent({
      uid, sizeBytes: bytes.length, sha256: hash, contentType: 'application/pdf', now,
    });
    assert.equal(intent.method, 'PUT');
    assert.equal(intent.expiresInSeconds, 300);
    assert.match(intent.objectKey, new RegExp('^workspaces/' + uid + '/incoming/'));
    const signed = new URL(intent.uploadUrl);
    assert.equal(signed.protocol, 'https:');
    assert.equal(signed.searchParams.get('X-Amz-Expires'), '300');
    assert.equal(signed.searchParams.get('X-Amz-Algorithm'), 'AWS4-HMAC-SHA256');
    assert.ok(signed.searchParams.get('X-Amz-Signature'));
    assert.equal(intent.headers['x-amz-meta-sha256'], hash);
    assert.ok(!intent.uploadUrl.includes('test-secret-key-never-returned'));

    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async () => new Response(bytes, {
      status: 200,
      headers: { 'content-length': String(bytes.length) },
    })) as typeof fetch;
    try {
      const verified = await verifyPrivateObject({
        uid, objectKey: intent.objectKey, expectedSizeBytes: bytes.length, expectedSha256: hash, now,
      });
      assert.deepEqual(verified, { sizeBytes: bytes.length, sha256: hash });
      await assert.rejects(() => verifyPrivateObject({
        uid, objectKey: intent.objectKey, expectedSizeBytes: bytes.length, expectedSha256: 'a'.repeat(64), now,
      }), /Hash file yang tersimpan tidak cocok/);
    } finally {
      globalThis.fetch = originalFetch;
    }

    assert.throws(() => createPrivateObjectKey(uid, '../escape'), ObjectStorageError);
    const nestedObjectKey = intent.objectKey + '/nested';
    assert.throws(() => createPrivateObjectDownloadUrl({
      uid, objectKey: nestedObjectKey,
    }), /ruang kerja pemilik/);
    await assert.rejects(() => verifyPrivateObject({
      uid, objectKey: nestedObjectKey, expectedSizeBytes: bytes.length, expectedSha256: hash, now,
    }), /ruang kerja pemilik/);
    assert.throws(() => createPrivateObjectDownloadUrl({
      uid: 'another-user-123456', objectKey: intent.objectKey,
    }), /ruang kerja pemilik/);
    await assert.rejects(() => verifyPrivateObject({
      uid, objectKey: 'workspaces/another-user-123456/incoming/file', expectedSizeBytes: bytes.length,
      expectedSha256: hash, now,
    }), /ruang kerja pemilik/);
    assert.throws(() => createObjectUploadIntent({
      uid, sizeBytes: 100 * 1024 * 1024 + 1, sha256: hash, contentType: 'application/pdf', now,
    }), /100 MiB/);

    console.log('PASS: private tenant-scoped object keys, SigV4 presigned URL shape, short expiry, secret isolation, actual-byte SHA-256 verification, size validation, and cross-tenant path rejection.');
  } finally {
    if (saved.endpoint === undefined) delete process.env.OBJECT_STORAGE_ENDPOINT; else process.env.OBJECT_STORAGE_ENDPOINT = saved.endpoint;
    if (saved.bucket === undefined) delete process.env.OBJECT_STORAGE_BUCKET; else process.env.OBJECT_STORAGE_BUCKET = saved.bucket;
    if (saved.access === undefined) delete process.env.OBJECT_STORAGE_ACCESS_KEY_ID; else process.env.OBJECT_STORAGE_ACCESS_KEY_ID = saved.access;
    if (saved.secret === undefined) delete process.env.OBJECT_STORAGE_SECRET_ACCESS_KEY; else process.env.OBJECT_STORAGE_SECRET_ACCESS_KEY = saved.secret;
  }
}
main().catch((error) => { console.error(error); process.exitCode = 1; });
