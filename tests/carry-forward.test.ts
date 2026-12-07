import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { collect } from '../collector/collect.ts';
import { readJsonFile } from '../collector/store.ts';
import type { Adapter, Snapshot } from '../collector/types.ts';
import { validateSnapshot } from '../collector/validate.ts';
import { buildForwardCurve, cleanPrices, isSanePrice, priceBounds, summarize } from '../collector/aggregate.ts';

const HOUR = 3_600_000;
const T0 = new Date('2026-12-07T12:17:00Z');
const quiet = () => {};

let vastPrice = 2;
let pmFails = false;
const vast: Adapter = {
  id: 'vast', name: 'Vast.ai', kind: 'marketplace',
  fetch: async () => ({ prices: [{ provider: 'vast.ai', gpu_model: 'H100', gpu_count: 1, price_per_gpu_hour: vastPrice, contract: 'on_demand' }] }),
};
const runpod: Adapter = {
  id: 'runpod', name: 'RunPod', kind: 'marketplace',
  fetch: async () => ({ prices: [{ provider: 'runpod', gpu_model: 'H100', gpu_count: 1, price_per_gpu_hour: 4, contract: 'on_demand' }] }),
};
const polymarket: Adapter = {
  id: 'polymarket', name: 'Polymarket', kind: 'prediction',
  fetch: async () => {
    if (pmFails) throw new Error('HTTP 503');
    return {
      markets: [{ venue: 'polymarket', market_id: 'pm1', title: 'H100 above $3?', outcome: 'Yes', probability: 0.4, url: 'https://polymarket.com/event/x', category: 'gpu-prices' }],
      curve: [
        { gpu_model: 'H100', tenor: 'Dec 2026', expiry: '2026-12-31', days_out: 24, price: 2.9, kind: 'market_implied', source: 'polymarket (Ornn OCPI)', venue: 'polymarket' },
        { gpu_model: 'H100', tenor: 'Jan 2027', expiry: '2027-01-31', days_out: 55, price: 2.95, kind: 'market_implied', source: 'polymarket (Ornn OCPI)', venue: 'polymarket' },
      ],
    };
  },
};
const adapters = [vast, runpod, polymarket];

async function withDir(fn: (dir: string) => Promise<void>) {
  const dir = await mkdtemp(join(tmpdir(), 'gfd-cf-'));
  try {
    await fn(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test('carry-forward: a failed source keeps its previous rows for up to 6 h, marked with carried_forward_from', async () => {
  await withDir(async (dir) => {
    pmFails = false;
    await collect({ adapters, env: {}, now: T0, dataDir: dir, log: quiet });
    pmFails = true;
    const later = new Date(T0.getTime() + 2 * HOUR);
    const r = await collect({ adapters, env: {}, now: later, dataDir: dir, log: quiet });
    const pm = r.snapshot.sources.find((s) => s.id === 'polymarket')!;
    assert.equal(pm.status, 'error');
    assert.equal(pm.error, 'HTTP 503');
    assert.ok(Math.abs(Date.parse(pm.carried_forward_from!) - T0.getTime()) < 1000);
    assert.ok(pm.notes!.some((n) => /carried forward/.test(n)));
    assert.equal(r.snapshot.prediction_markets.length, 1);
    const implied = r.snapshot.forward_curve.filter((c) => c.venue === 'polymarket');
    assert.equal(implied.length, 2);
    // days_out recomputed against the new run time (24 → 23)
    assert.equal(implied[0].days_out, 23);
    assert.deepEqual(validateSnapshot(r.snapshot), []);

    // still failing 5 h after the last success: carried from the *original* fetch time, not re-stamped
    const r2 = await collect({ adapters, env: {}, now: new Date(T0.getTime() + 5 * HOUR), dataDir: dir, log: quiet });
    assert.equal(r2.snapshot.sources.find((s) => s.id === 'polymarket')!.carried_forward_from, pm.carried_forward_from);
    // 7 h after the last success: no longer carried
    const r3 = await collect({ adapters, env: {}, now: new Date(T0.getTime() + 7 * HOUR), dataDir: dir, log: quiet });
    const pm3 = r3.snapshot.sources.find((s) => s.id === 'polymarket')!;
    assert.equal(pm3.carried_forward_from, undefined);
    assert.equal(r3.snapshot.prediction_markets.length, 0);
    assert.equal(r3.snapshot.forward_curve.filter((c) => c.kind === 'market_implied').length, 0);
  });
});

test('carry-forward: points whose expiry has passed are not carried; dry runs never read the previous snapshot', async () => {
  pmFails = false;
  const prev: Snapshot = (await collect({ adapters: [polymarket], env: {}, now: T0, dryRun: true, previous: null })).snapshot;
  pmFails = true;
  const afterDec = new Date('2027-01-01T00:17:00Z');
  const prevOk = { ...prev, sources: prev.sources.map((s) => ({ ...s, fetched_at: new Date(afterDec.getTime() - HOUR).toISOString() })) };
  const r = await collect({ adapters: [vast, polymarket], env: {}, now: afterDec, dryRun: true, previous: prevOk });
  assert.deepEqual(r.snapshot.forward_curve.filter((c) => c.venue === 'polymarket').map((c) => c.tenor), ['Jan 2027']);
  const dry = await collect({ adapters: [vast, polymarket], env: {}, now: afterDec, dryRun: true });
  assert.equal(dry.snapshot.forward_curve.filter((c) => c.venue === 'polymarket').length, 0);
  pmFails = false;
});

test('--only merges into the existing snapshot instead of overwriting it', async () => {
  await withDir(async (dir) => {
    pmFails = false;
    vastPrice = 2;
    await collect({ adapters, env: {}, now: T0, dataDir: dir, log: quiet });
    vastPrice = 3;
    const r = await collect({ adapters, only: ['vast'], env: {}, now: new Date(T0.getTime() + HOUR), dataDir: dir, log: quiet });
    assert.deepEqual(r.snapshot.sources.map((s) => s.id), ['vast', 'runpod', 'polymarket']);
    // runpod + polymarket kept with their original fetch time; vast refreshed
    assert.equal(r.snapshot.sources.find((s) => s.id === 'runpod')!.fetched_at, (await readJsonFile<Snapshot>(join(dir, 'latest.json')))!.sources.find((s) => s.id === 'runpod')!.fetched_at);
    assert.deepEqual(r.snapshot.gpu_prices.map((p) => `${p.provider}:${p.price_per_gpu_hour}`).sort(), ['runpod:4', 'vast.ai:3']);
    assert.equal(r.snapshot.summary.find((s) => s.gpu_model === 'H100')!.median, 3.5);
    assert.equal(r.snapshot.prediction_markets.length, 1);
    assert.equal(r.snapshot.forward_curve.filter((c) => c.venue === 'polymarket').length, 2);
    const onDisk = await readJsonFile<Snapshot>(join(dir, 'latest.json'));
    assert.equal(onDisk!.sources.length, 3);
    assert.deepEqual(validateSnapshot(onDisk), []);
  });
});

test('plausibility bounds: per-model floors/ceilings in cleanPrices, summarize and the curve', () => {
  assert.deepEqual(priceBounds('H100'), [0.5, 15]);
  assert.deepEqual(priceBounds('H200'), [1, 20]);
  assert.deepEqual(priceBounds('B200'), [1.5, 30]);
  assert.deepEqual(priceBounds('B300'), [2, 40]);
  assert.deepEqual(priceBounds('A100'), [0.2, 8]);
  assert.deepEqual(priceBounds('RTX 4090'), [0.05, 200]);
  assert.equal(isSanePrice(0.5, 'H200'), false); // the RunPod H200 NVL placeholder
  assert.equal(isSanePrice(0.5, 'H100'), true);
  assert.equal(isSanePrice(16, 'H100'), false);
  assert.equal(isSanePrice(0.1, 'RTX 4090'), true);
  const P = (m: string, p: number) => ({ provider: 'x', gpu_model: m, gpu_count: 1, price_per_gpu_hour: p, contract: 'on_demand' as const });
  const rows = [P('H200', 0.5), P('H200', 3.5), P('H200', 25), P('A100', 0.15), P('A100', 1.2), P('B300', 1.9), P('B300', 7)];
  assert.deepEqual(cleanPrices(rows).map((r) => `${r.gpu_model}:${r.price_per_gpu_hour}`), ['H200:3.5', 'A100:1.2', 'B300:7']);
  const s = summarize(rows);
  assert.equal(s.find((x) => x.gpu_model === 'H200')!.min, 3.5);
  const c = buildForwardCurve(rows, [
    { gpu_model: 'B200', tenor: 'Jan 2027', expiry: '2027-01-31', days_out: 55, price: 1.2, kind: 'market_implied', source: 'kalshi (Ornn hourly)' },
    { gpu_model: 'B200', tenor: 'Feb 2027', expiry: '2027-02-28', days_out: 83, price: 6, kind: 'market_implied', source: 'kalshi (Ornn hourly)' },
  ]);
  const b200 = c.filter((x) => x.gpu_model === 'B200');
  assert.deepEqual(b200.map((x) => x.tenor), ['Feb 2027']);
  assert.equal(b200[0].venue, 'kalshi'); // venue derived from source when an adapter did not set it
  assert.equal(c.find((x) => x.kind === 'spot')!.venue, 'marketplace');
});
