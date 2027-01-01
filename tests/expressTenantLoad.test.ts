import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import { setAuthTokenVerifierForTests } from '../server/authMiddleware.ts';

process.env.NODE_ENV = 'test';
process.env.NETLIFY = 'true';

const SCHOOL_ID = 'school_loadtest_2027';
const USER_COUNT = 200;
const stageSizes = [25, 50, 100, 200];
const tokenMap = new Map<string, { uid: string; aud: string; email: string }>();
for (let i = 0; i < USER_COUNT; i++) {
  const uid = 'load_teacher_' + String(i).padStart(4, '0');
  tokenMap.set('load_token_' + i, { uid, aud: 'siskor-ski', email: uid + '@example.test' });
}
setAuthTokenVerifierForTests(async token => {
  const decoded = tokenMap.get(token);
  if (!decoded) throw new Error('Unknown synthetic load-test token');
  return decoded;
});

const [{ app }, { getAdminFirestore }] = await Promise.all([
  import('../server.ts'),
  import('../server/firebaseAdmin.ts'),
]);
const db = getAdminFirestore();
const server = app.listen(0, '127.0.0.1');
await new Promise<void>(resolve => server.once('listening', resolve));
const address = server.address();
if (!address || typeof address === 'string') throw new Error('Load-test Express server did not bind.');
const baseUrl = 'http://127.0.0.1:' + address.port;

type Sample = { status: number; ms: number; ok: boolean };
async function hit(index: number): Promise<Sample> {
  const started = performance.now();
  try {
    const response = await fetch(baseUrl + '/api/school-tenant/me', {
      headers: {
        Authorization: 'Bearer load_token_' + index,
        // Give each synthetic user a distinct source IP so this test measures
        // concurrent route + Firestore reads, not the intentionally configured
        // 600 requests/minute per-IP guard.
        'x-forwarded-for': '198.51.' + Math.floor(index / 250) + '.' + ((index % 250) + 1),
      },
    });
    const body = await response.json() as any;
    return { status: response.status, ms: performance.now() - started,
      ok: response.status === 200 && body?.data?.schoolId === SCHOOL_ID };
  } catch {
    return { status: 0, ms: performance.now() - started, ok: false };
  }
}
function percentile(values: number[], p: number) {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * p) - 1)] || 0;
}

async function main() {
  if (!process.env.FIRESTORE_EMULATOR_HOST) {
    throw new Error('Load test is restricted to Firestore Emulator; no production endpoint is allowed.');
  }
  const schoolRef = db.collection('schools').doc(SCHOOL_ID);
  const membershipRefs = Array.from({ length: USER_COUNT }, (_, i) =>
    db.collection('schoolMemberships').doc('load_teacher_' + String(i).padStart(4, '0')));
  try {
    await schoolRef.set({ name: 'Synthetic Load Test School', status: 'active', testOnly: true });
    // Seed memberships in bounded batches to avoid an artificial write burst
    // dominating the route-read measurements.
    for (let offset = 0; offset < membershipRefs.length; offset += 40) {
      const batch = db.batch();
      membershipRefs.slice(offset, offset + 40).forEach((ref) =>
        batch.set(ref, { uid: ref.id, schoolId: SCHOOL_ID, role: 'teacher', status: 'active', testOnly: true }));
      await batch.commit();
    }

    console.log('STAGE,CONCURRENCY,REQUESTS,HTTP_200,HTTP_429,HTTP_5XX,OTHER,ERRORS,P50_MS,P95_MS,MAX_MS,REQ_PER_SEC');
    for (const concurrency of stageSizes) {
      const samples = await Promise.all(Array.from({ length: concurrency }, (_, i) => hit(i)));
      const latencies = samples.map(s => s.ms);
      const counts = {
        ok: samples.filter(s => s.status === 200 && s.ok).length,
        rateLimited: samples.filter(s => s.status === 429).length,
        serverErrors: samples.filter(s => s.status >= 500 || s.status === 0).length,
        other: samples.filter(s => s.status !== 200 && s.status !== 429 && s.status < 500 && s.status !== 0).length,
        invalid: samples.filter(s => s.status === 200 && !s.ok).length,
      };
      const elapsed = Math.max(...latencies, 1);
      console.log(['local-emulator', concurrency, samples.length, counts.ok, counts.rateLimited,
        counts.serverErrors, counts.other, counts.invalid, percentile(latencies, .5).toFixed(1),
        percentile(latencies, .95).toFixed(1), Math.max(...latencies).toFixed(1),
        (samples.length / (elapsed / 1000)).toFixed(1)].join(','));
      assert.equal(counts.ok, concurrency, 'Every synthetic teacher must receive their own school context.');
      assert.equal(counts.serverErrors, 0, 'No network/5xx errors are allowed in the staged test.');
      assert.equal(counts.rateLimited, 0, 'Distinct synthetic users/IPs should not hit rate limits in this test.');
      assert.equal(counts.other + counts.invalid, 0, 'Unexpected API response detected.');
    }
    console.log('PASS staged Express route load test: concurrency 25, 50, 100, 200; Firestore Emulator only.');
    console.log('LIMIT: this is a local emulator smoke/load test, not a production capacity benchmark or proof of 5,000 concurrent users.');
  } finally {
    await Promise.all(membershipRefs.map(ref => ref.delete().catch(() => {})));
    await schoolRef.delete().catch(() => {});
    await new Promise<void>(resolve => server.close(() => resolve()));
    setAuthTokenVerifierForTests(null);
  }
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
  server.close();
});
