import { test } from 'node:test';
import assert from 'node:assert/strict';
import { backoffDelay, fetchJson, fetchWithRetry, HttpError, isRetryableStatus, USER_AGENT } from '../collector/http.ts';

function fakeFetch(responses: Array<() => Response | Promise<Response>>) {
  const seen: { url: string; headers: Headers }[] = [];
  let i = 0;
  const impl = (async (url: any, init: any) => {
    seen.push({ url: String(url), headers: new Headers(init?.headers) });
    const r = responses[Math.min(i++, responses.length - 1)];
    return r();
  }) as typeof fetch;
  return { impl, seen };
}

test('retries 429/5xx then succeeds; sends UA + gzip', async () => {
  const { impl, seen } = fakeFetch([
    () => new Response('slow down', { status: 429 }),
    () => new Response('oops', { status: 503 }),
    () => new Response('{"ok":true}', { status: 200 }),
  ]);
  const body = await fetchJson('https://example.test/x', {}, { fetchImpl: impl, baseDelayMs: 1, retries: 3 });
  assert.deepEqual(body, { ok: true });
  assert.equal(seen.length, 3);
  assert.equal(seen[0].headers.get('user-agent'), USER_AGENT);
  assert.match(seen[0].headers.get('accept-encoding') ?? '', /gzip/);
});

test('does not retry 4xx (other than 408/425/429)', async () => {
  const { impl, seen } = fakeFetch([() => new Response('nope', { status: 401 })]);
  await assert.rejects(fetchWithRetry('https://example.test/y', {}, { fetchImpl: impl, baseDelayMs: 1 }), (e: any) => e instanceof HttpError && e.status === 401);
  assert.equal(seen.length, 1);
});

test('retries network errors and gives up after retries', async () => {
  const { impl, seen } = fakeFetch([() => { throw new TypeError('fetch failed'); }]);
  await assert.rejects(fetchWithRetry('https://example.test/z?token=secret', {}, { fetchImpl: impl, baseDelayMs: 1, retries: 2 }), (e: any) => /network error/.test(e.message) && !/secret/.test(e.message));
  assert.equal(seen.length, 3);
});

test('outer abort signal stops immediately', async () => {
  const ctrl = new AbortController();
  ctrl.abort(new Error('adapter timeout'));
  const { impl } = fakeFetch([() => new Response('{}')]);
  await assert.rejects(fetchWithRetry('https://example.test/', {}, { fetchImpl: impl, signal: ctrl.signal }), /adapter timeout/);
});

test('invalid JSON is reported', async () => {
  const { impl } = fakeFetch([() => new Response('<html>')]);
  await assert.rejects(fetchJson('https://example.test/', {}, { fetchImpl: impl }), /invalid JSON/);
});

test('backoff grows and is capped', () => {
  assert.equal(backoffDelay(0, 500, 8000, () => 0), 250);
  assert.equal(backoffDelay(3, 500, 8000, () => 1), 4000);
  assert.equal(backoffDelay(10, 500, 8000, () => 1), 8000);
  assert.ok(isRetryableStatus(429) && isRetryableStatus(502) && !isRetryableStatus(404));
});
