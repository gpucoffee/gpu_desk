import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { aggregateDays, appendRun, persist, readHistoryFile, rollupDaily } from '../collector/store.ts';
import type { History, Snapshot } from '../collector/types.ts';
import { validateHistory } from '../collector/validate.ts';

function snap(ts: string, median: number, implied = 2.9): Snapshot {
  return {
    schema_version: 1,
    generated_at: ts,
    sources: [{ id: 'vast', name: 'Vast.ai', kind: 'marketplace', status: 'ok', fetched_at: ts, latency_ms: 1, record_count: 1 }],
    gpu_prices: [],
    summary: [{ gpu_model: 'H100', contract: 'on_demand', min: median - 1, p25: median, median, p75: median + 1, max: median + 2, n: 10, providers: ['vast.ai'] }],
    forward_curve: [
      { gpu_model: 'H100', tenor: 'Jan 2027', expiry: '2027-01-31', days_out: 50, price: implied, kind: 'market_implied', source: 'polymarket (Ornn OCPI)', venue: 'polymarket' },
      { gpu_model: 'H100', tenor: 'Jan 2027', expiry: '2027-01-31', days_out: 50, price: implied + 1, kind: 'market_implied', source: 'kalshi (Ornn hourly)', venue: 'kalshi' },
    ],
    prediction_markets: [{ venue: 'polymarket', market_id: '1', title: 't', outcome: 'Yes', probability: 0.5, url: 'https://polymarket.com/event/x', category: 'gpu-prices' }],
  };
}
const iso = (t: number) => new Date(t).toISOString();
const HOUR = 3_600_000;
const quiet = () => {};

test('aggregateDays: one row per UTC day and series, value = median of the day', () => {
  let h: History | undefined;
  const t0 = Date.parse('2026-12-01T00:17:00Z');
  const medians = [1, 5, 2, 9, 3]; // median 3
  medians.forEach((m, i) => (h = appendRun(h, snap(iso(t0 + i * HOUR), m, 2 + i))));
  const d = aggregateDays(h!);
  assert.equal(d.points.length, 1);
  assert.equal(d.points[0].ts, '2026-12-01T00:00:00.000Z');
  assert.equal(d.points[0].median, 3);
  assert.equal(d.points[0].min, 2);
  assert.equal(d.points[0].n, 10);
  // curve rows carry their venue (like-with-like overlays); Kalshi's thin ladders are not stored
  assert.deepEqual(d.curve.map((c) => `${c.source}:${c.price}:${c.kind ?? 'market_implied'}`), ['polymarket:4:market_implied']);
  assert.equal(d.markets.length, 1);
});

test('rollupDaily: keeps days that left the hourly window; recomputes fully covered days; 90-day retention', () => {
  let hourly: History | undefined;
  let daily: History | undefined;
  const t0 = Date.parse('2026-08-01T00:17:00Z');
  for (let i = 0; i < 24 * 120; i += 3) {
    const s = snap(iso(t0 + i * HOUR), 2 + (i % 24) / 24);
    const wide = appendRun(hourly, s, { retentionDays: 90 });
    daily = rollupDaily(daily, wide);
    hourly = appendRun(hourly, s);
  }
  const days = [...new Set(daily!.points.map((p) => p.ts))];
  assert.equal(daily!.resolution, 'daily');
  assert.ok(days.length >= 90 && days.length <= 91, `days ${days.length}`);
  assert.ok(days.every((d) => d.endsWith('T00:00:00.000Z')));
  // every full day had 8 runs at medians 2, 2.125, … 2.875 → daily median 2.4375
  const mid = daily!.points.find((p) => p.ts === days[40])!;
  assert.equal(mid.median, 2.4375);
  // hourly file is small: at most 7 days of runs
  assert.ok(new Set(hourly!.points.map((p) => p.ts)).size <= 7 * 8 + 2);
  assert.deepEqual(validateHistory(daily), []);
  assert.deepEqual(validateHistory(hourly), []);
});

test('persist: writes history.json (7 d hourly) + history-daily.json, migrating a legacy 90-day history.json', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'gfd-split-'));
  try {
    // legacy layout: 30 days in history.json (thinned to one run/day after 7 days)
    let legacy: History | undefined;
    const end = Date.parse('2026-12-07T21:17:00Z');
    for (let i = 30 * 24; i > 0; i -= 2) legacy = appendRun(legacy, snap(iso(end - i * HOUR), 3), { retentionDays: 90, fullResolutionDays: 7 });
    await writeFile(join(dir, 'history.json'), JSON.stringify(legacy));
    const r = await persist(dir, snap(iso(end), 3), {}, quiet);
    const hourlyRuns = new Set(r.history.points.map((p) => p.ts));
    assert.ok([...hourlyRuns].every((t) => end - Date.parse(t) <= 7.125 * 86_400_000));
    const dailyDays = new Set(r.daily.points.map((p) => p.ts));
    assert.ok(dailyDays.size >= 30, `daily days ${dailyDays.size}`);
    const files = (await readdir(dir)).sort();
    assert.deepEqual(files, ['history-daily.json', 'history.json', 'latest.json']);
    const hourlySize = (await readFile(join(dir, 'history.json'))).length;
    const legacySize = JSON.stringify(legacy).length;
    assert.ok(hourlySize < legacySize, `${hourlySize} < ${legacySize}`);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('corrupt history.json is moved to history.corrupt-<ts>.json with a warning, then history starts fresh', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'gfd-corrupt-'));
  try {
    await writeFile(join(dir, 'history.json'), '{corrupt');
    await writeFile(join(dir, 'history-daily.json'), JSON.stringify({ hello: 1 })); // wrong shape
    const warnings: string[] = [];
    const r = await persist(dir, snap('2026-12-07T21:17:00.000Z', 3), {}, (level, msg, extra) => {
      if (level === 'warn') warnings.push(`${msg} ${extra?.file}`);
    });
    assert.equal(warnings.length, 2);
    assert.match(warnings[0], /corrupt.*history\.json/);
    const files = (await readdir(dir)).sort();
    const backups = files.filter((f) => /^history(-daily)?\.corrupt-2026-12-07T21-17-00-000Z\.json$/.test(f));
    assert.equal(backups.length, 2, files.join(','));
    assert.equal(await readFile(join(dir, backups.find((b) => b.startsWith('history.corrupt'))!), 'utf8'), '{corrupt');
    assert.equal(new Set(r.history.points.map((p) => p.ts)).size, 1);
    // a valid file is returned as-is, a missing one is undefined
    assert.equal((await readHistoryFile(join(dir, 'history.json'), quiet))!.schema_version, 1);
    assert.equal(await readHistoryFile(join(dir, 'nope.json'), quiet), undefined);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('rollupDaily: the current day is re-aggregated on every run, even on the first day of history', () => {
  let hourly: History | undefined;
  let daily: History | undefined;
  const t0 = Date.parse('2026-12-07T01:17:00Z');
  for (const [i, m] of [[0, 1], [1, 3], [2, 5]] as const) {
    const s = snap(iso(t0 + i * HOUR), m);
    daily = rollupDaily(daily, appendRun(hourly, s, { retentionDays: 90 }));
    hourly = appendRun(hourly, s);
  }
  assert.equal(daily!.points.length, 1);
  assert.equal(daily!.points[0].median, 3); // median of 1, 3, 5 — not just the first run
});
