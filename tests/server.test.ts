import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { request } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createApp, inlineScriptHashes, safeJoin } from '../server/server.ts';
import type { AppServer } from '../server/server.ts';
import type { Snapshot } from '../collector/types.ts';

let dir: string;
let app: AppServer;
let base: string;
let collectCalls = 0;
let release: (() => void) | undefined;

const SNAP: Snapshot = {
  schema_version: 1, generated_at: new Date().toISOString(),
  sources: [{ id: 'vast', name: 'Vast.ai', kind: 'marketplace', status: 'ok', fetched_at: new Date().toISOString(), latency_ms: 5, record_count: 3 }],
  gpu_prices: [], summary: [], forward_curve: [], prediction_markets: [],
};

function http(method: string, path: string, headers: Record<string, string> = {}): Promise<{ status: number; headers: Record<string, any>; body: string }> {
  return new Promise((resolve, reject) => {
    // raw path (no URL normalisation) so traversal attempts reach the server verbatim
    const req = request(`${base}/`, { method, path, headers }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (c) => (body += c));
      res.on('end', () => resolve({ status: res.statusCode!, headers: res.headers, body }));
    });
    req.on('error', reject);
    req.end();
  });
}

before(async () => {
  dir = await mkdtemp(join(tmpdir(), 'gfd-server-'));
  await mkdir(join(dir, 'web', 'js'), { recursive: true });
  await mkdir(join(dir, 'data'), { recursive: true });
  await writeFile(join(dir, 'web', 'index.html'), '<!doctype html><html><head><script>document.documentElement.dataset.theme="dark"</script><script src="js/app.js"></script></head><body>hi</body></html>');
  await writeFile(join(dir, 'web', 'js', 'app.js'), 'console.log(1)');
  await writeFile(join(dir, 'web', '.secret'), 'nope');
  await writeFile(join(dir, 'secret.txt'), 'outside web root');
  await writeFile(join(dir, 'data', 'latest.json'), JSON.stringify(SNAP));
  await writeFile(join(dir, 'data', 'history.json'), JSON.stringify({ schema_version: 1, updated_at: SNAP.generated_at, points: [], markets: [], curve: [] }));
  app = createApp({
    webDir: join(dir, 'web'),
    dataDir: join(dir, 'data'),
    cooldownMs: 60_000,
    scheduleIntervalMs: 0,
    log: () => {},
    collect: async () => {
      collectCalls++;
      if (release === undefined) await new Promise<void>((r) => (release = r));
      return { snapshot: { ...SNAP, generated_at: new Date().toISOString() }, ok: true };
    },
  });
  await new Promise<void>((r) => app.server.listen(0, '127.0.0.1', () => r()));
  base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
});

after(async () => {
  release?.();
  await app.stop();
  await rm(dir, { recursive: true, force: true });
});

test('serves index.html with security headers and hashed inline-script CSP', async () => {
  const r = await http('GET', '/');
  assert.equal(r.status, 200);
  assert.match(r.headers['content-type'], /text\/html/);
  assert.equal(r.headers['x-content-type-options'], 'nosniff');
  assert.equal(r.headers['referrer-policy'], 'no-referrer');
  assert.match(r.headers['content-security-policy'], /default-src 'self'/);
  assert.match(r.headers['content-security-policy'], /script-src 'self' 'sha256-[A-Za-z0-9+/=]+'/);
  assert.ok(r.headers['etag']);
  assert.ok(r.headers['last-modified']);
  assert.match(r.body, /hi/);
});

test('static: MIME types, ETag → 304, 404s', async () => {
  const js = await http('GET', '/js/app.js');
  assert.equal(js.status, 200);
  assert.match(js.headers['content-type'], /text\/javascript/);
  const again = await http('GET', '/js/app.js', { 'if-none-match': js.headers['etag'] });
  assert.equal(again.status, 304);
  assert.equal((await http('GET', '/nope.css')).status, 404);
  assert.equal((await http('GET', '/.secret')).status, 404);
});

test('data/ served with no-cache', async () => {
  const r = await http('GET', '/data/latest.json');
  assert.equal(r.status, 200);
  assert.equal(r.headers['cache-control'], 'no-cache');
  assert.match(r.headers['content-type'], /application\/json/);
  assert.equal(JSON.parse(r.body).schema_version, 1);
});

test('path traversal is blocked', async () => {
  for (const p of ['/../secret.txt', '/%2e%2e/secret.txt', '/js/..%2f..%2fsecret.txt', '/data/..%2f..%2fsecret.txt', '/%2e%2e%5csecret.txt', '/a%00b']) {
    const r = await http('GET', p);
    assert.ok(r.status === 400 || r.status === 404, `${p} → ${r.status}`);
    assert.doesNotMatch(r.body, /outside web root/);
  }
  assert.equal(safeJoin('/srv/web', '/../etc/passwd'), undefined);
  assert.equal(safeJoin('/srv/web', '/%2e%2e/etc/passwd'), undefined);
  assert.equal(safeJoin('/srv/web', '/a/b.js'), join('/srv/web', 'a', 'b.js'));
});

test('GET /api/snapshot, /api/history, /api/health', async () => {
  const s = await http('GET', '/api/snapshot');
  assert.equal(s.status, 200);
  assert.equal(JSON.parse(s.body).sources[0].id, 'vast');
  const h = await http('GET', '/api/history');
  assert.equal(h.status, 200);
  assert.deepEqual(JSON.parse(h.body).points, []);
  const health = JSON.parse((await http('GET', '/api/health')).body);
  assert.equal(health.status, 'ok');
  assert.equal(health.refreshing, false);
  assert.ok(health.data_age_s >= 0);
  assert.equal((await http('GET', '/api/nope')).status, 404);
  assert.equal((await http('POST', '/api/snapshot')).status, 405);
  assert.equal((await http('GET', '/api/refresh')).status, 405);
});

test('POST /api/refresh: single-flight, then cooldown with Retry-After', async () => {
  const first = http('POST', '/api/refresh');
  await new Promise((r) => setTimeout(r, 30));
  const concurrent = await http('POST', '/api/refresh');
  assert.equal(concurrent.status, 429); // busy
  assert.ok(Number(concurrent.headers['retry-after']) > 0);
  release!();
  const r = await first;
  assert.equal(r.status, 200);
  assert.equal(JSON.parse(r.body).schema_version, 1);
  assert.equal(collectCalls, 1);
  const cooled = await http('POST', '/api/refresh');
  assert.equal(cooled.status, 429);
  const ra = Number(cooled.headers['retry-after']);
  assert.ok(ra > 0 && ra <= 60, String(ra));
  assert.equal(collectCalls, 1);
});

test('inlineScriptHashes ignores external scripts', () => {
  assert.equal(inlineScriptHashes('<script src="a.js"></script><script> x=1 </script>').length, 1);
});
