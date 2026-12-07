import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { request } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createApp } from '../server/server.ts';
import type { AppServer } from '../server/server.ts';
import type { Snapshot } from '../collector/types.ts';

const SNAP: Snapshot = {
  schema_version: 1, generated_at: new Date().toISOString(),
  sources: [], gpu_prices: [], summary: [], forward_curve: [], prediction_markets: [],
};

let dir: string;
let open: AppServer;   // no token
let locked: AppServer; // REFRESH_TOKEN-style token
let openBase: string;
let lockedBase: string;
let calls = 0;

function http(base: string, method: string, path: string, headers: Record<string, string> = {}): Promise<{ status: number; headers: Record<string, any>; body: string }> {
  return new Promise((resolve, reject) => {
    const req = request(`${base}${path}`, { method, headers }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (c) => (body += c));
      res.on('end', () => resolve({ status: res.statusCode!, headers: res.headers, body }));
    });
    req.on('error', reject);
    req.end();
  });
}

async function start(token?: string): Promise<[AppServer, string]> {
  const app = createApp({
    webDir: join(dir, 'web'),
    dataDir: join(dir, 'data'),
    cooldownMs: 0,
    scheduleIntervalMs: 0,
    refreshToken: token,
    log: () => {},
    collect: async () => {
      calls++;
      return { snapshot: SNAP, ok: true };
    },
  });
  await new Promise<void>((r) => app.server.listen(0, '127.0.0.1', () => r()));
  return [app, `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`];
}

before(async () => {
  dir = await mkdtemp(join(tmpdir(), 'gfd-auth-'));
  await mkdir(join(dir, 'web'), { recursive: true });
  await mkdir(join(dir, 'data'), { recursive: true });
  await writeFile(join(dir, 'web', 'index.html'), '<!doctype html><title>x</title>');
  await writeFile(join(dir, 'data', 'latest.json'), JSON.stringify(SNAP));
  await writeFile(join(dir, 'data', 'history-daily.json'), JSON.stringify({ schema_version: 1, updated_at: SNAP.generated_at, resolution: 'daily', points: [], markets: [], curve: [] }));
  [open, openBase] = await start();
  [locked, lockedBase] = await start('s3cret');
});

after(async () => {
  await open.stop();
  await locked.stop();
  await rm(dir, { recursive: true, force: true });
});

test('refresh: cross-site and cross-origin browser requests are rejected (403)', async () => {
  const before = calls;
  const host = new URL(openBase).host;
  assert.equal((await http(openBase, 'POST', '/api/refresh', { 'Sec-Fetch-Site': 'cross-site' })).status, 403);
  assert.equal((await http(openBase, 'POST', '/api/refresh', { 'Sec-Fetch-Site': 'same-site' })).status, 403);
  assert.equal((await http(openBase, 'POST', '/api/refresh', { Origin: 'https://evil.example' })).status, 403);
  assert.equal((await http(openBase, 'POST', '/api/refresh', { Origin: 'null' })).status, 403);
  assert.equal(calls, before, 'collector must not run');
  // same-origin browser request and plain curl-style request are allowed
  assert.equal((await http(openBase, 'POST', '/api/refresh', { Origin: `http://${host}`, 'Sec-Fetch-Site': 'same-origin' })).status, 200);
  assert.equal((await http(openBase, 'POST', '/api/refresh')).status, 200);
  assert.equal(calls, before + 2);
});

test('refresh: with a token configured, Bearer or X-Refresh-Token is required (401 otherwise)', async () => {
  const before = calls;
  const host = new URL(lockedBase).host;
  const r = await http(lockedBase, 'POST', '/api/refresh', { Origin: `http://${host}`, 'Sec-Fetch-Site': 'same-origin' });
  assert.equal(r.status, 401);
  assert.equal(r.headers['www-authenticate'], 'Bearer');
  assert.equal((await http(lockedBase, 'POST', '/api/refresh', { Authorization: 'Bearer wrong' })).status, 401);
  assert.equal((await http(lockedBase, 'POST', '/api/refresh', { 'X-Refresh-Token': 's3cre' })).status, 401);
  assert.equal(calls, before);
  assert.equal((await http(lockedBase, 'POST', '/api/refresh', { Authorization: 'Bearer s3cret' })).status, 200);
  assert.equal((await http(lockedBase, 'POST', '/api/refresh', { 'X-Refresh-Token': 's3cret' })).status, 200);
  // a valid token does not bypass the same-origin rule
  assert.equal((await http(lockedBase, 'POST', '/api/refresh', { 'X-Refresh-Token': 's3cret', 'Sec-Fetch-Site': 'cross-site' })).status, 403);
  assert.equal(calls, before + 2);
});

test('HTML is no-cache on both / and /index.html (F12)', async () => {
  for (const p of ['/', '/index.html']) {
    const r = await http(openBase, 'GET', p);
    assert.equal(r.status, 200, p);
    assert.equal(r.headers['cache-control'], 'no-cache', p);
  }
});

test('GET /api/history-daily serves the daily file', async () => {
  const r = await http(openBase, 'GET', '/api/history-daily');
  assert.equal(r.status, 200);
  assert.equal(JSON.parse(r.body).resolution, 'daily');
});

test('JSON is gzipped when the client accepts it', async () => {
  const big = JSON.stringify({ ...SNAP, pad: 'x'.repeat(5000) });
  await writeFile(join(dir, 'data', 'big.json'), big);
  const r = await http(openBase, 'GET', '/data/big.json', { 'Accept-Encoding': 'gzip, br' });
  assert.equal(r.status, 200);
  assert.equal(r.headers['content-encoding'], 'gzip');
  assert.ok(Number(r.headers['content-length']) < big.length / 4);
  const plain = await http(openBase, 'GET', '/data/big.json');
  assert.equal(plain.headers['content-encoding'], undefined);
  assert.equal(plain.body.trim(), big);
});
