import assert from 'node:assert/strict';

const baseUrl = String(process.env.TEST_API_BASE_URL || '').replace(/\/+$/, '');
const adminAToken = process.env.TEST_SCHOOL_ADMIN_A_TOKEN || '';
const adminBToken = process.env.TEST_SCHOOL_ADMIN_B_TOKEN || '';
const memberToken = process.env.TEST_NEW_MEMBER_TOKEN || '';
if (!baseUrl || !adminAToken || !adminBToken || !memberToken) {
  throw new Error('Set TEST_API_BASE_URL, TEST_SCHOOL_ADMIN_A_TOKEN, TEST_SCHOOL_ADMIN_B_TOKEN, and TEST_NEW_MEMBER_TOKEN. Never commit tokens.');
}

async function request(path: string, token: string, init: RequestInit = {}) {
  const headers = new Headers(init.headers || {});
  headers.set('Accept', 'application/json');
  if (init.body) headers.set('Content-Type', 'application/json');
  headers.set('Authorization', `Bearer ${token}`);
  const response = await fetch(`${baseUrl}${path}`, { ...init, headers });
  return { status: response.status, body: await response.json().catch(() => ({})) as any };
}

const created: string[] = [];
try {
  const contextA = await request('/api/school-tenant/me', adminAToken);
  const contextB = await request('/api/school-tenant/me', adminBToken);
  assert.equal(contextA.status, 200, 'School Admin A must have active membership.');
  assert.equal(contextB.status, 200, 'School Admin B must have active membership.');
  assert.notEqual(contextA.body.data.schoolId, contextB.body.data.schoolId, 'Test admins must belong to different schools.');
  assert.equal(contextA.body.data.role, 'school_admin');
  assert.equal(contextB.body.data.role, 'school_admin');

  const create = await request('/api/school-tenant/invites', adminAToken, {
    method: 'POST', body: JSON.stringify({ role: 'teacher', expiresInDays: 2, maxUses: 1 })
  });
  assert.equal(create.status, 201, `School A invite creation failed: ${create.status}`);
  const invite = create.body.data;
  assert.ok(invite.inviteId && invite.url, 'Invite must return an ID and shareable URL.');
  created.push(invite.inviteId);

  const bList = await request('/api/school-tenant/invites', adminBToken);
  assert.equal(bList.status, 200);
  assert.ok(!bList.body.data.some((row: any) => row.inviteId === invite.inviteId), 'School B must not list School A invite.');

  const bRegenerate = await request(`/api/school-tenant/invites/${invite.inviteId}/regenerate`, adminBToken, { method: 'POST', body: '{}' });
  assert.equal(bRegenerate.status, 404, 'School B must not regenerate School A invite.');

  const bRevoke = await request(`/api/school-tenant/invites/${invite.inviteId}/revoke`, adminBToken, { method: 'POST', body: '{}' });
  assert.equal(bRevoke.status, 404, 'School B must not revoke School A invite.');

  const url = new URL(invite.url);
  const redeemed = await request('/api/school-tenant/redeem', memberToken, {
    method: 'POST', body: JSON.stringify({ inviteId: invite.inviteId, token: url.hash.startsWith('#token=') ? decodeURIComponent(url.hash.slice(7)) : '' })
  });
  assert.equal(redeemed.status, 200, `Member redemption failed: ${redeemed.status}`);
  assert.equal(redeemed.body.data.schoolId, contextA.body.data.schoolId);
  assert.equal(redeemed.body.data.role, 'teacher');

  const replay = await request('/api/school-tenant/redeem', memberToken, {
    method: 'POST', body: JSON.stringify({ inviteId: invite.inviteId, token: (url.hash.startsWith('#token=') ? decodeURIComponent(url.hash.slice(7)) : '') })
  });
  assert.equal(replay.status, 200, 'Same member retry must be idempotent.');

  console.log('PASS: school invite isolation, cross-school regenerate/revoke denial, membership binding, and idempotent redemption.');
} finally {
  for (const inviteId of created) {
    await request(`/api/school-tenant/invites/${inviteId}/revoke`, adminAToken, { method: 'POST', body: '{}' }).catch(() => undefined);
  }
}
