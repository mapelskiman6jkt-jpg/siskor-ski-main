import assert from 'node:assert/strict';
import { withClassWriteLock } from '../server/workspaceStore.ts';

async function main() {
  let active = 0;
  let maxActive = 0;
  const completed: number[] = [];

  await Promise.all(
    Array.from({ length: 30 }, (_, index) =>
      withClassWriteLock('teacher_uid_01', 'X-A', async () => {
        active += 1;
        maxActive = Math.max(maxActive, active);
        await new Promise((resolve) => setTimeout(resolve, 2));
        completed.push(index);
        active -= 1;
      })
    )
  );

  assert.equal(maxActive, 1, 'writes for the same teacher/class must be serialized');
  assert.equal(completed.length, 30, 'every queued write must finish');
  assert.deepEqual([...completed].sort((a, b) => a - b), Array.from({ length: 30 }, (_, i) => i));

  let crossTenantActive = 0;
  let crossTenantMax = 0;
  await Promise.all([
    withClassWriteLock('teacher_uid_01', 'X-A', async () => {
      crossTenantActive += 1;
      crossTenantMax = Math.max(crossTenantMax, crossTenantActive);
      await new Promise((resolve) => setTimeout(resolve, 10));
      crossTenantActive -= 1;
    }),
    withClassWriteLock('teacher_uid_02', 'X-A', async () => {
      crossTenantActive += 1;
      crossTenantMax = Math.max(crossTenantMax, crossTenantActive);
      await new Promise((resolve) => setTimeout(resolve, 10));
      crossTenantActive -= 1;
    }),
  ]);
  assert.equal(crossTenantMax, 2, 'different teacher workspaces must not share a class lock');

  console.log('PASS: class write lock serializes same-workspace writes and isolates different workspaces.');
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
