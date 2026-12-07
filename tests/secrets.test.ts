import { test } from 'node:test';
import assert from 'node:assert/strict';
import { scrubSecrets } from '../collector/collect.ts';

test('scrubSecrets removes secret env values (raw and URL-encoded)', () => {
  const env = { LAMBDA_API_KEY: 'abc123/secret+value', PATH: '/usr/bin', SHORT_TOKEN: 'x' };
  const msg = 'HTTP 401 for https://x.test/?k=abc123%2Fsecret%2Bvalue body: abc123/secret+value /usr/bin';
  const out = scrubSecrets(msg, env);
  assert.ok(!out.includes('abc123'));
  assert.ok(out.includes('/usr/bin'), 'non-secret env values are untouched');
});
