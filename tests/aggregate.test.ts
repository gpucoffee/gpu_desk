import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildForwardCurve, cleanPrices, summarize } from '../collector/aggregate.ts';
import type { CurvePoint, GpuPrice } from '../collector/types.ts';

const P = (provider: string, gpu_model: string, price: number, contract: GpuPrice['contract'] = 'on_demand'): GpuPrice => ({
  provider, gpu_model, gpu_count: 1, price_per_gpu_hour: price, contract,
});

test('summarize: percentiles per model × contract, outliers dropped', () => {
  const s = summarize([
    P('vast.ai', 'H100', 1), P('vast.ai', 'H100', 2), P('runpod', 'H100', 3), P('runpod', 'H100', 4),
    P('vast.ai', 'H100', 0.01), // < 0.05 → outlier
    P('vast.ai', 'H100', 999),  // > 200 → outlier
    P('vast.ai', 'H100', 0.5, 'interruptible'),
    P('vast.ai', 'A100', 1.2),
  ]);
  assert.deepEqual(s.map((x) => `${x.gpu_model}/${x.contract}`), ['A100/on_demand', 'H100/interruptible', 'H100/on_demand']);
  const h = s[2];
  assert.equal(h.n, 4);
  assert.equal(h.min, 1);
  assert.equal(h.max, 4);
  assert.equal(h.median, 2.5);
  assert.equal(h.p25, 1.75);
  assert.equal(h.p75, 3.25);
  assert.deepEqual(h.providers, ['runpod', 'vast.ai']);
  assert.deepEqual(summarize([]), []);
});

test('forward curve: spot = median on_demand, then source points sorted by days_out', () => {
  const src: CurvePoint[] = [
    { gpu_model: 'H100', tenor: 'Feb 2027', expiry: '2027-02-28', days_out: 83, price: 2.9, kind: 'market_implied', source: 'polymarket' },
    { gpu_model: 'H100', tenor: 'Jan 2027', expiry: '2027-01-31', days_out: 55, price: 2.95, kind: 'market_implied', source: 'polymarket' },
    { gpu_model: 'H100', tenor: 'index', days_out: 0, price: 3.18, kind: 'index', source: 'silicondata' },
    { gpu_model: 'H100', tenor: 'bad', days_out: 10, price: 0, kind: 'index', source: 'x' }, // dropped
  ];
  const c = buildForwardCurve([P('vast.ai', 'H100', 2), P('runpod', 'H100', 3), P('runpod', 'H100', 4), P('vast.ai', 'H100', 1, 'interruptible')], src);
  assert.deepEqual(c.map((x) => `${x.kind}:${x.tenor}`), ['spot:spot', 'index:index', 'market_implied:Jan 2027', 'market_implied:Feb 2027']);
  assert.equal(c[0].price, 3);
  assert.equal(c[0].days_out, 0);
  assert.match(c[0].source, /runpod\+vast\.ai median/);
  assert.equal(c[0].confidence, 'medium');
});

test('forward curve: models without on_demand prices get no spot point', () => {
  const c = buildForwardCurve([], [{ gpu_model: 'B300', tenor: 'Dec 2026', expiry: '2026-12-31', days_out: 24, price: 10.6, kind: 'market_implied', source: 'polymarket' }]);
  assert.equal(c.length, 1);
  assert.equal(c[0].gpu_model, 'B300');
});

test('cleanPrices drops insane rows', () => {
  assert.equal(cleanPrices([P('a', 'H100', 2), P('a', 'H100', NaN), P('a', 'H100', 1000), { ...P('a', 'H100', 2), gpu_count: 0 }]).length, 1);
});
