import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { appendRun, persist, readJsonFile, writeJsonAtomic } from '../collector/store.ts';
import type { History, Snapshot } from '../collector/types.ts';
import { validateHistory, validateSnapshot } from '../collector/validate.ts';

function snap(ts: string, median = 2): Snapshot {
  return {
    schema_version: 1,
    generated_at: ts,
    sources: [{ id: 'vast', name: 'Vast.ai', kind: 'marketplace', status: 'ok', fetched_at: ts, latency_ms: 1, record_count: 1 }],
    gpu_prices: [{ provider: 'vast.ai', gpu_model: 'H100', gpu_count: 1, price_per_gpu_hour: median, contract: 'on_demand' }],
    summary: [{ gpu_model: 'H100', contract: 'on_demand', min: median, p25: median, median, p75: median, max: median, n: 1, providers: ['vast.ai'] }],
    forward_curve: [
      { gpu_model: 'H100', tenor: 'spot', days_out: 0, price: median, kind: 'spot', source: 'vast.ai median' },
      { gpu_model: 'H100', tenor: 'Jan 2027', expiry: '2027-01-31', days_out: 50, price: 2.9, kind: 'market_implied', source: 'polymarket (Ornn OCPI)' },
    ],
    prediction_markets: [{ venue: 'polymarket', market_id: '1', title: 't', outcome: 'Yes', probability: 0.5, url: 'https://polymarket.com/event/x', category: 'gpu-prices' }],
  };
}

const runs = (h: History) => [...new Set(h.points.map((p) => p.ts))];

test('appendRun: adds rows for points, markets and non-spot curve', () => {
  const h = appendRun(undefined, snap('2026-12-07T10:17:00.000Z'));
  assert.equal(h.points.length, 1);
  assert.equal(h.markets.length, 1);
  assert.equal(h.curve.length, 1);
  assert.equal(h.curve[0].expiry, '2027-01-31');
  assert.equal(h.curve[0].source, 'polymarket');
  assert.deepEqual(validateHistory(h), []);
});

test('appendRun: same-hour runs are replaced (dedupe)', () => {
  let h = appendRun(undefined, snap('2026-12-07T10:17:00.000Z', 2));
  h = appendRun(h, snap('2026-12-07T10:45:00.000Z', 3));
  assert.deepEqual(runs(h), ['2026-12-07T10:45:00.000Z']);
  assert.equal(h.points[0].median, 3);
  h = appendRun(h, snap('2026-12-07T11:17:00.000Z', 4));
  assert.equal(runs(h).length, 2);
});

test('appendRun: hourly file keeps only the last 7 days by default', () => {
  let h: History | undefined;
  const start = Date.parse('2026-11-01T00:17:00Z');
  for (let i = 0; i < 24 * 20; i++) h = appendRun(h, snap(new Date(start + i * 3_600_000).toISOString()));
  const last = Date.parse(h!.updated_at);
  const ts = runs(h!);
  assert.ok(ts.every((t) => last - Date.parse(t) <= 7.125 * 86_400_000));
  assert.equal(ts.length, 7 * 24 + 3 + 1);
  assert.equal(h!.resolution, 'hourly');
});

test('appendRun (options): retention 90 d; older than 7 days thinned to one run per day', () => {
  let h: History | undefined;
  const start = Date.parse('2026-08-01T00:17:00Z');
  const opts = { retentionDays: 90, fullResolutionDays: 7 };
  for (let i = 0; i < 24 * 130; i += 6) h = appendRun(h, snap(new Date(start + i * 3_600_000).toISOString()), opts);
  const last = Date.parse(h!.updated_at);
  const ts = runs(h!);
  assert.ok(ts.every((t) => last - Date.parse(t) <= 90 * 86_400_000), 'retention');
  const old = ts.filter((t) => last - Date.parse(t) > 7 * 86_400_000);
  const days = new Set(old.map((t) => t.slice(0, 10)));
  assert.equal(old.length, days.size, 'one run per old day');
  const recent = ts.filter((t) => last - Date.parse(t) <= 7 * 86_400_000);
  assert.ok(recent.length >= 7 * 4 - 1, `recent kept at full resolution (${recent.length})`);
  // thinning disabled
  let h2: History | undefined;
  for (let i = 0; i < 24 * 20; i += 6) h2 = appendRun(h2, snap(new Date(start + i * 3_600_000).toISOString()), { retentionDays: 90, fullResolutionDays: 0 });
  assert.equal(runs(h2!).length, 80);
});

test('persist: atomic write of latest.json + history.json in a temp dir', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'gfd-store-'));
  try {
    await persist(dir, snap('2026-12-07T10:17:00.000Z'));
    await persist(dir, snap('2026-12-07T11:17:00.000Z'));
    const latest = await readJsonFile<Snapshot>(join(dir, 'latest.json'));
    const hist = await readJsonFile<History>(join(dir, 'history.json'));
    assert.equal(latest!.generated_at, '2026-12-07T11:17:00.000Z');
    assert.deepEqual(validateSnapshot(latest), []);
    assert.equal(runs(hist!).length, 2);
    assert.deepEqual((await readdir(dir)).sort(), ['history-daily.json', 'history.json', 'latest.json']); // no tmp leftovers
    assert.equal(await readJsonFile(join(dir, 'missing.json')), undefined);
    await writeJsonAtomic(join(dir, 'nested', 'x.json'), { a: 1 });
    assert.equal((await readFile(join(dir, 'nested', 'x.json'), 'utf8')).trim(), '{"a":1}');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
