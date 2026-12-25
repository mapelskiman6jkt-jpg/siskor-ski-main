import assert from 'node:assert/strict';

const baseUrl = String(process.env.TEST_API_BASE_URL || '').replace(/\/+$/, '');
const tokenA = process.env.TEST_USER_A_TOKEN || '';
const tokenB = process.env.TEST_USER_B_TOKEN || '';

if (!baseUrl || !tokenA || !tokenB) {
  throw new Error('Set TEST_API_BASE_URL, TEST_USER_A_TOKEN, and TEST_USER_B_TOKEN in the local environment. Do not commit or share tokens.');
}

function tokenUid(token: string): string {
  const payload = token.split('.')[1];
  if (!payload) throw new Error('A supplied Firebase ID token is malformed.');
  const parsed = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
  return String(parsed.user_id || parsed.sub || '');
}

const uidA = tokenUid(tokenA);
const uidB = tokenUid(tokenB);
assert.ok(uidA && uidB && uidA !== uidB, 'The two Firebase tokens must belong to different users.');

async function request(path: string, token?: string, init: RequestInit = {}) {
  const headers = new Headers(init.headers || {});
  headers.set('Accept', 'application/json');
  if (init.body) headers.set('Content-Type', 'application/json');
  if (token) headers.set('Authorization', `Bearer ${token}`);
  const response = await fetch(`${baseUrl}${path}`, { ...init, headers });
  const body = await response.json().catch(() => ({}));
  return { status: response.status, body };
}

function testRubric(title: string, rubricId: string) {
  return {
    rubricId,
    title,
    description: 'Temporary automated tenant-isolation test; safe to delete.',
    criteria: [{
      id: 'isolation_test',
      name: 'Kriteria uji isolasi',
      description: 'Kriteria sementara untuk pengujian pemisahan data.',
      weight: 100,
      scaleMin: 0,
      scaleMax: 100,
      levels: [{ score: 100, label: 'Lulus', description: 'Data hanya terlihat pemilik.' }],
    }],
    version: 1,
  };
}

const suffix = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
const idA = `tenant_test_a_${suffix}`;
const idB = `tenant_test_b_${suffix}`;
const created: Array<{ id: string; token: string }> = [];

try {
  const unauth = await request('/api/workspace/bootstrap');
  assert.equal(unauth.status, 401, 'Unauthenticated workspace access must be rejected.');

  const createA = await request('/api/rubrics', tokenA, {
    method: 'POST',
    body: JSON.stringify(testRubric(`Tenant Test A ${suffix}`, idA)),
  });
  assert.equal(createA.status, 201, `User A rubric creation failed: ${createA.status}`);
  created.push({ id: idA, token: tokenA });

  const bListBefore = await request('/api/rubrics', tokenB);
  assert.equal(bListBefore.status, 200);
  assert.ok(!bListBefore.body.some((row: any) => row.rubricId === idA), 'User B must not list User A rubric.');

  const bDirectA = await request(`/api/rubrics/${encodeURIComponent(idA)}`, tokenB);
  assert.equal(bDirectA.status, 404, 'User B must not read User A rubric by direct ID.');

  const createB = await request('/api/rubrics', tokenB, {
    method: 'POST',
    body: JSON.stringify(testRubric(`Tenant Test B ${suffix}`, idB)),
  });
  assert.equal(createB.status, 201, `User B rubric creation failed: ${createB.status}`);
  created.push({ id: idB, token: tokenB });

  const aListAfter = await request('/api/rubrics', tokenA);
  assert.equal(aListAfter.status, 200);
  assert.ok(!aListAfter.body.some((row: any) => row.rubricId === idB), 'User A must not list User B rubric.');

  const aDirectB = await request(`/api/rubrics/${encodeURIComponent(idB)}`, tokenA);
  assert.equal(aDirectB.status, 404, 'User A must not read User B rubric by direct ID.');

  console.log('PASS: unauthenticated access rejected; User A and User B cannot list or read each other\'s rubric.');
} finally {
  for (const item of created) {
    await request(`/api/rubrics/${encodeURIComponent(item.id)}`, item.token, { method: 'DELETE' }).catch(() => undefined);
  }
}
