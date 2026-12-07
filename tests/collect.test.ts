import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { collect } from '../collector/collect.ts';
import type { Adapter } from '../collector/types.ts';
import { validateSnapshot } from '../collector/validate.ts';

const NOW = new Date('2026-12-07T21:17:00Z');
const okMarket: Adapter = {
  id: 'm', name: 'M', kind: 'marketplace',
  fetch: async () => ({ prices: [
    { provider: 'm', gpu_model: 'H100', gpu_count: 1, price_per_gpu_hour: 2, contract: 'on_demand' },
    { provider: 'm', gpu_model: 'H100', gpu_count: 1, price_per_gpu_hour: 3, contract: 'on_demand' },
  ] }),
};
const okPred: Adapter = {
  id: 'p', name: 'P', kind: 'prediction',
  fetch: async () => ({
    markets: [{ venue: 'polymarket', market_id: '1', title: 't', outcome: 'Yes', probability: 0.4, url: 'https://polymarket.com/event/x', category: 'gpu-prices' }],
    curve: [{ gpu_model: 'H100', tenor: 'Jan 2027', expiry: '2027-01-31', days_out: 54, price: 2.9, kind: 'market_implied', source: 'polymarket' }],
    notes: ['something minor'],
  }),
};
const failing: Adapter = { id: 'f', name: 'F', kind: 'marketplace', fetch: async () => { throw new Error('boom'); } };
const skipped: Adapter = { id: 's', name: 'S', kind: 'marketplace', skip: () => 'no key', fetch: async () => ({}) };
const hanging: Adapter = {
  id: 'h', name: 'H', kind: 'marketplace',
  fetch: (ctx) => new Promise((_, reject) => ctx.signal!.addEventListener('abort', () => reject(new Error('aborted')))),
};

test('collect: isolates failures, skips, timeouts; builds a valid snapshot (dry run)', async () => {
  const r = await collect({ adapters: [okMarket, okPred, failing, skipped, hanging], env: {}, now: NOW, dryRun: true, adapterTimeoutMs: 100 });
  const st = Object.fromEntries(r.snapshot.sources.map((s) => [s.id, s.status]));
  assert.deepEqual(st, { m: 'ok', p: 'ok', f: 'error', s: 'skipped', h: 'error' });
  assert.match(r.snapshot.sources.find((s) => s.id === 'h')!.error!, /timeout/);
  assert.equal(r.snapshot.sources.find((s) => s.id === 's')!.error, 'no key');
  assert.equal(r.snapshot.sources.find((s) => s.id === 'p')!.record_count, 2);
  assert.deepEqual(r.snapshot.sources.find((s) => s.id === 'p')!.notes, ['something minor']);
  assert.equal(r.ok, true);
  assert.equal(r.written, false);
  assert.deepEqual(r.snapshot.forward_curve.map((c) => c.kind), ['spot', 'market_implied']);
  assert.equal(r.snapshot.forward_curve[0].price, 2.5);
  assert.deepEqual(validateSnapshot(r.snapshot), []);
});

test('collect: --only filter and unknown ids', async () => {
  const r = await collect({ adapters: [okMarket, okPred], only: ['p'], env: {}, now: NOW, dryRun: true });
  assert.deepEqual(r.snapshot.sources.map((s) => s.id), ['p']);
  await assert.rejects(collect({ adapters: [okMarket], only: ['nope'], dryRun: true }), /unknown adapter/);
});

test('collect: writes only when at least one source is ok', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'gfd-collect-'));
  try {
    const bad = await collect({ adapters: [failing], env: {}, now: NOW, dataDir: dir });
    assert.equal(bad.ok, false);
    assert.deepEqual(await readdir(dir), []);
    const good = await collect({ adapters: [okMarket], env: {}, now: NOW, dataDir: dir });
    assert.equal(good.written, true);
    assert.deepEqual((await readdir(dir)).sort(), ['history-daily.json', 'history.json', 'latest.json']);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
