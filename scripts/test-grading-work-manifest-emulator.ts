import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { getAdminFirestore } from '../server/firebaseAdmin.ts';
import { createGradingWorkManifest, getGradingWorkManifest } from '../server/gradingWorkManifestStore.ts';

async function main() {
  if (!process.env.FIRESTORE_EMULATOR_HOST) throw new Error('Tes wajib memakai Firestore Emulator.');
  const uid = 'manifest-test-' + crypto.randomUUID().replace(/-/g, '');
  const manifestId = 'manifest-' + crypto.randomUUID().replace(/-/g, '');
  const requestId = 'request-' + crypto.randomUUID().replace(/-/g, '');
  const input = {
    uid, manifestId, requestId, assignmentId: 'assignment-123',
    schoolId: 'school-12345678',
    files: [{
      objectKey: `workspaces/${uid}/incoming/123e4567-e89b-42d3-a456-426614174000`,
      originalName: 'tugas.pdf', contentType: 'application/pdf',
      sizeBytes: 4096, sha256: 'a'.repeat(64),
    }],
    snapshots: [
      { kind: 'roster' as const, snapshotId: 'roster-v1-123', sha256: 'b'.repeat(64) },
      { kind: 'rubric' as const, snapshotId: 'rubric-v1-123', sha256: 'c'.repeat(64) },
      { kind: 'deadline' as const, snapshotId: 'deadline-v1-123', sha256: 'd'.repeat(64) },
      { kind: 'assignment' as const, snapshotId: 'assignment-v1-123', sha256: 'e'.repeat(64) },
    ],
    nowMs: 1000,
  };
  const ref = getAdminFirestore().doc(`workspaces/${uid}/gradingWorkManifests/${manifestId}`);
  try {
    const first = await createGradingWorkManifest(input);
    assert.equal(first.duplicate, false);
    assert.equal(first.manifest.files[0].sizeBytes, 4096);
    assert.equal(first.manifest.manifestHash.length, 64);

    const replay = await createGradingWorkManifest({ ...input, nowMs: 2000 });
    assert.equal(replay.duplicate, true);
    assert.equal(replay.manifest.createdAtMs, 1000, 'replay tidak boleh mengubah manifest awal');

    const loaded = await getGradingWorkManifest(uid, manifestId);
    assert.equal(loaded?.manifestHash, first.manifest.manifestHash);

    await assert.rejects(
      () => createGradingWorkManifest({ ...input, files: [{ ...input.files[0], objectKey: '../private/other.pdf' }] }),
      /Object key/
    );
    await assert.rejects(
      () => createGradingWorkManifest({
        ...input,
        manifestId: 'manifest-cross-tenant-123',
        files: [{ ...input.files[0], objectKey: 'workspaces/another-user-123456/incoming/123e4567-e89b-42d3-a456-426614174000' }],
      }),
      /ruang kerja pemilik/
    );
    await assert.rejects(
      () => createGradingWorkManifest({
        ...input,
        manifestId: 'manifest-nested-object-123',
        files: [{ ...input.files[0], objectKey: `workspaces/${uid}/incoming/folder/123e4567-e89b-42d3-a456-426614174000` }],
      }),
      /format objek privat/
    );
    await assert.rejects(
      () => createGradingWorkManifest({ ...input, manifestId, files: [{ ...input.files[0], sha256: 'f'.repeat(64) }] }),
      /Manifest ID sudah digunakan/
    );
    await assert.rejects(
      () => createGradingWorkManifest({ ...input, manifestId: 'manifest-oversize-123', files: [{ ...input.files[0], sizeBytes: 101 * 1024 * 1024 }] }),
      /Ukuran file/
    );
    console.log('PASS: immutable manifest, duplicate replay, payload conflict, tenant-scoped read, object-key traversal guard, file-size validation.');
  } finally {
    await ref.delete().catch(() => {});
    await getAdminFirestore().doc(`workspaces/${uid}/gradingWorkManifests/manifest-oversize-123`).delete().catch(() => {});
  }
}
main().catch((error) => { console.error(error); process.exitCode = 1; });
