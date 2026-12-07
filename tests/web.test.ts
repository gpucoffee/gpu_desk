// Unit tests for the browser modules' pure logic (sanitizer, curve selection, history gaps, refresh fallback).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { sanitizeSnapshot, sanitizeHistory, triggerRefresh, curveVenue } from '../web/js/api.js';
import { splitCurve, frontImplied, inChart, MIN_LINE_DAYS } from '../web/js/curve-model.js';
import { markBreaks, mergeResolutions, GAP } from '../web/js/components/history.js';
import { categoryLabel } from '../web/js/components/markets.js';
import { dateLongUTC, plural } from '../web/js/format.js';

const H = 3_600_000;
const D = 24 * H;

const RAW = {
  schema_version: 1,
  generated_at: '2026-12-07T21:17:00Z',
  sources: [
    { id: 'kalshi', name: 'Kalshi', kind: 'prediction', status: 'error', fetched_at: '2026-12-07T21:17:00Z', latency_ms: 5, record_count: 0, error: 'HTTP 503', carried_forward_from: '2026-12-07T20:17:00Z', notes: ['showing 3 records carried forward', 'ladder clamped'] },
  ],
  gpu_prices: [],
  summary: [],
  forward_curve: [
    { gpu_model: 'H100', tenor: 'spot', days_out: 0, price: 3.3, kind: 'spot', source: 'runpod+vast.ai median on-demand (n=10)' },
    { gpu_model: 'H100', tenor: 'Dec 2026', expiry: '2026-12-09', days_out: 2, price: 2.8, kind: 'market_implied', source: 'polymarket (Ornn OCPI)', venue: 'polymarket', confidence: 'high' },
    { gpu_model: 'H100', tenor: 'Jan 2027', expiry: '2027-01-31', days_out: 54, price: 2.9036, kind: 'market_implied', source: 'kalshi (Ornn hourly)', confidence: 'low' },
    { gpu_model: 'H100', tenor: 'Jan 2027', expiry: '2027-01-31', days_out: 54, price: 2.9646, kind: 'market_implied', source: 'polymarket (Ornn OCPI)', venue: 'polymarket', confidence: 'high' },
    { gpu_model: 'H100', tenor: 'Feb 2027', expiry: '2027-02-28', days_out: 82, price: 3.0, kind: 'market_implied', source: 'polymarket (Ornn OCPI)', venue: 'polymarket', confidence: 'medium' },
  ],
  prediction_markets: [
    { venue: 'kalshi', market_id: 'K1', title: 'B200 above $6.50?', outcome: 'Yes', probability: 0.62, url: 'https://kalshi.com/x', category: 'gpu-prices', gpu_model: 'B200', tradable: false, label: 'Above $6.50', strike: 6.5, event_title: 'B200 Monthly', bid: 0.47, ask: 1 },
    { venue: 'polymarket', market_id: 'P1', title: 'x', outcome: 'Yes', probability: 0.5, url: 'https://polymarket.com/x', category: 'ai-compute', one_day_change: 0.07 },
  ],
};

test('sanitizeSnapshot passes through the backend extras (F7) and derives venue (F2)', () => {
  const s = sanitizeSnapshot(RAW);
  const k = s.prediction_markets[0];
  assert.equal(k.tradable, false);
  assert.equal(k.gpu_model, 'B200');
  assert.equal(k.label, 'Above $6.50');
  assert.equal(k.strike, 6.5);
  assert.equal(k.event_title, 'B200 Monthly');
  assert.equal(s.prediction_markets[1].tradable, true); // absent = tradable
  assert.equal(s.prediction_markets[1].one_day_change, 0.07);
  assert.deepEqual(s.sources[0].notes, ['showing 3 records carried forward', 'ladder clamped']);
  assert.equal(s.sources[0].carried_forward_from.toISOString(), '2026-12-07T20:17:00.000Z');
  assert.deepEqual(s.forward_curve.map((c) => c.venue), ['marketplace', 'polymarket', 'kalshi', 'polymarket', 'polymarket']);
  assert.equal(curveVenue({ source: 'sfcompute order book (best ask)', kind: 'term_quote' }), 'sfcompute');
});

test('curve: line = Polymarket only; Kalshi hidden unless toggled; < 3 days out kept out of the chart (F2/F13)', () => {
  const s = sanitizeSnapshot(RAW);
  const off = splitCurve(s.forward_curve);
  assert.deepEqual(off.line.map((p) => `${p.tenor}:${p.price}`), ['Jan 2027:2.9646', 'Feb 2027:3']);
  assert.deepEqual(off.kalshi, []);
  assert.deepEqual(off.markers.map((p) => p.kind), ['spot']);
  assert.deepEqual(off.tableOnly.map((p) => `${p.venue}:${p.tenor}`).sort(), ['kalshi:Jan 2027', 'polymarket:Dec 2026']);
  const on = splitCurve(s.forward_curve, { showKalshi: true });
  assert.deepEqual(on.kalshi.map((p) => p.price), [2.9036]);
  assert.ok(on.line.every((p) => p.venue === 'polymarket'));
  assert.equal(inChart({ kind: 'market_implied', venue: 'polymarket', days_out: MIN_LINE_DAYS - 1 }), false);
});

test('KPI front month uses Polymarket, not the tied low-confidence Kalshi point (F3)', () => {
  const s = sanitizeSnapshot(RAW);
  const f = frontImplied(s.forward_curve, 'H100');
  assert.equal(f.venue, 'polymarket');
  assert.equal(f.price, 2.9646);
  // only Kalshi available → best confidence first, still labelled with its venue
  const k = frontImplied(s.forward_curve.filter((c) => c.venue !== 'polymarket'), 'H100');
  assert.equal(k.venue, 'kalshi');
  assert.equal(frontImplied([], 'H100'), null);
});

test('history: line gaps depend on resolution (F5); daily rows fill only before the hourly window', () => {
  const hourly = [5, 6, 7, 11].map((i) => ({ t: 100 * D + i * H, median: 1 }));
  const daily = [90, 91, 92, 95, 99, 100].map((d) => ({ t: d * D, median: 1 }));
  const merged = mergeResolutions(hourly, daily);
  assert.deepEqual(merged.map((p) => p.res), ['daily', 'daily', 'daily', 'daily', 'daily', 'daily', 'hourly', 'hourly', 'hourly', 'hourly']);
  const b = markBreaks(merged);
  // daily 92 → 95 (3 d) and 95 → 99 (4 d) break; 99 → 100 → first hourly (5 h, daily threshold) join; hourly 7 h → 11 h (4 h) breaks
  assert.deepEqual(b.map((p) => p.break), [false, false, false, true, true, false, false, false, false, true]);
  assert.equal(GAP.hourly, 2.5 * H);
  assert.equal(GAP.daily, 2.5 * D);
  assert.equal(mergeResolutions(hourly, null).length, 4);
});

test('sanitizeHistory keeps curve kind/venue for like-with-like overlays', () => {
  const h = sanitizeHistory({ updated_at: '2026-12-07T21:17:00Z', points: [], markets: [], curve: [
    { ts: '2026-12-06T21:17:00Z', gpu_model: 'H100', expiry: '2027-01-31', price: 2.9, kind: 'market_implied', source: 'kalshi' },
    { ts: '2026-12-06T21:17:00Z', gpu_model: 'H100', expiry: '2027-01-31', price: 2.95, kind: 'market_implied', source: 'polymarket' },
  ] }, 'daily');
  assert.equal(h.resolution, 'daily');
  assert.deepEqual(h.curve.map((c) => c.venue), ['kalshi', 'polymarket']);
});

test('refresh: hosted only on 404/405/501/network error; timeout throws; 401/403 denied (F1/F11)', async () => {
  const orig = globalThis.fetch;
  try {
    for (const status of [404, 405, 501]) {
      globalThis.fetch = (async () => new Response('', { status })) as typeof fetch;
      assert.deepEqual(await triggerRefresh(), { mode: 'hosted' });
    }
    globalThis.fetch = (async () => { throw new TypeError('Failed to fetch'); }) as typeof fetch;
    assert.deepEqual(await triggerRefresh(), { mode: 'hosted' });
    globalThis.fetch = (async () => new Response('{}', { status: 401 })) as typeof fetch;
    assert.deepEqual(await triggerRefresh(), { mode: 'server', denied: 401 });
    globalThis.fetch = (async () => new Response('{}', { status: 200 })) as typeof fetch;
    assert.deepEqual(await triggerRefresh(), { mode: 'server', ok: true });
    globalThis.fetch = ((_u: string, init: RequestInit) => new Promise((_, reject) => {
      init.signal!.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
    })) as typeof fetch;
    await assert.rejects(triggerRefresh({ timeoutMs: 30 }), (e: any) => e.timeout === true);
  } finally {
    globalThis.fetch = orig;
  }
});

test('copy: category labels, pluralization, UTC settlement dates (F6/F7/F14)', () => {
  assert.equal(categoryLabel('gpu-prices'), 'GPU price');
  assert.equal(categoryLabel('ai-compute'), 'AI compute');
  assert.equal(categoryLabel('some-new_slug'), 'Some new slug');
  assert.equal(plural(1, 'provider'), '1 provider');
  assert.equal(plural(3, 'provider'), '3 providers');
  assert.equal(dateLongUTC(new Date('2026-12-31')), 'Dec 31, 2026');
});

test('real data (if present): sanitized snapshot keeps venue + tradable; sample matches the real shape (F8)', () => {
  for (const f of ['data/latest.json', 'web/sample/latest.json']) {
    const url = new URL(`../${f}`, import.meta.url);
    if (!existsSync(url)) continue;
    const s = sanitizeSnapshot(JSON.parse(readFileSync(url, 'utf8')));
    const mi = s.forward_curve.filter((c) => c.kind === 'market_implied');
    assert.ok(mi.every((c) => c.venue === 'polymarket' || c.venue === 'kalshi' || c.venue === 'silicondata' || c.venue === 'sfcompute'), f);
    for (const m of s.prediction_markets) assert.equal(typeof m.tradable, 'boolean', f);
    assert.ok(!s.sources.some((x) => x.id === 'tensordock'), `${f}: tensordock is not a real source`);
  }
});
