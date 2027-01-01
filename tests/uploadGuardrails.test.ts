import assert from 'node:assert/strict';
import { setAuthTokenVerifierForTests } from '../server/authMiddleware.ts';

process.env.NODE_ENV = 'test';
process.env.NETLIFY = 'true';
setAuthTokenVerifierForTests(async token => {
  if (token !== 'upload_guardrail_test_token') throw new Error('invalid test token');
  return { uid: 'upload_guardrail_test_uid', aud: 'siskor-ski', email: 'upload-guardrail@example.test' };
});

const { app } = await import('../server.ts');
const server = app.listen(0, '127.0.0.1');
await new Promise<void>(resolve => server.once('listening', resolve));
const address = server.address();
if (!address || typeof address === 'string') throw new Error('Upload guardrail test server did not bind.');
const baseUrl = 'http://127.0.0.1:' + address.port;

async function submitFiles(files: Array<{ name: string; blob: Blob }>) {
  const form = new FormData();
  for (const file of files) form.append('files', file.blob, file.name);
  const response = await fetch(baseUrl + '/api/__test/legacy-upload-guardrails', {
    method: 'POST',
    headers: { Authorization: 'Bearer upload_guardrail_test_token' },
    body: form,
  });
  const text = await response.text();
  let body: any = null;
  try { body = text ? JSON.parse(text) : null; } catch { body = text; }
  return { status: response.status, body };
}

const makeBlob = (size: number) => new Blob([new Uint8Array(size)], { type: 'application/octet-stream' });

async function main() {
  try {
    // The 11th file must be rejected by Multer's files limit.
    const tooMany = await submitFiles(Array.from({ length: 11 }, (_, i) => ({
      name: 'small-' + i + '.bin', blob: makeBlob(1),
    })));
    assert.equal(tooMany.status, 413, 'An 11th multipart file must return HTTP 413.');
    assert.match(String(tooMany.body?.error || ''), /Too many files|Unexpected field|File count/i);

    // Every file is individually below 25 MiB, but the aggregate exceeds 100 MiB.
    const aggregateFile = makeBlob(20 * 1024 * 1024 + 1);
    const aggregate = await submitFiles(Array.from({ length: 5 }, (_, i) => ({
      name: 'aggregate-' + i + '.bin', blob: aggregateFile,
    })));
    assert.equal(aggregate.status, 413, 'Aggregate multipart file bytes above 100 MiB must return HTTP 413.');

    // A single file above the 25 MiB per-file limit must return HTTP 413.
    const oversized = await submitFiles([{ name: 'oversized.bin', blob: makeBlob(25 * 1024 * 1024 + 1) }]);
    assert.equal(oversized.status, 413, 'A single file above 25 MiB must return HTTP 413.');

    console.log('PASS legacy multipart guardrails: 11th file => HTTP 413; aggregate >100 MiB => HTTP 413; single file >25 MiB => HTTP 413.');
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
    setAuthTokenVerifierForTests(null);
  }
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
  server.close();
});
