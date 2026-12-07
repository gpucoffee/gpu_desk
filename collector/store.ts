// data/latest.json + data/history.json (hourly, 7 d) + data/history-daily.json (daily medians, 90 d).
// Atomic writes (tmp file + rename). A corrupt history file is quarantined, never silently discarded.
import { mkdir, readFile, rename, writeFile, unlink } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { History, HistoryCurvePoint, HistoryMarketPoint, HistoryPricePoint, Snapshot } from './types.ts';
import { percentile, round } from './normalize.ts';

/** Hourly history window (data/history.json): 7 days + 3 h slack so "7 days ago" lookups (±90 min) always find a run. */
export const HOURLY_RETENTION_DAYS = 7.125;
/** Daily aggregate window (data/history-daily.json). */
export const DAILY_RETENTION_DAYS = 90;
/** @deprecated kept for callers of the old single-file layout; equals DAILY_RETENTION_DAYS. */
export const RETENTION_DAYS = DAILY_RETENTION_DAYS;

export interface HistoryOptions {
  /** Retention of the hourly file in days (default 7). */
  retentionDays?: number;
  /** Runs older than this are thinned to one run per UTC day. 0 (default) disables thinning. */
  fullResolutionDays?: number;
  /** Retention of the daily file in days (default 90). */
  dailyRetentionDays?: number;
}

export type Logger = (level: 'info' | 'warn' | 'error', msg: string, extra?: Record<string, unknown>) => void;

const defaultLogger: Logger = (level, msg, extra = {}) => {
  const line = JSON.stringify({ ts: new Date().toISOString(), level, msg, ...extra });
  if (level === 'info') console.log(line);
  else console.error(line);
};

export async function readJsonFile<T>(path: string): Promise<T | undefined> {
  try {
    return JSON.parse(await readFile(path, 'utf8')) as T;
  } catch (err: any) {
    if (err?.code === 'ENOENT') return undefined;
    throw new Error(`cannot read ${path}: ${err?.message ?? err}`);
  }
}

export async function writeJsonAtomic(path: string, data: unknown, pretty = false): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.${Date.now()}.tmp`;
  try {
    await writeFile(tmp, JSON.stringify(data, null, pretty ? 1 : 0) + '\n', 'utf8');
    await rename(tmp, path);
  } catch (err) {
    await unlink(tmp).catch(() => {});
    throw err;
  }
}

export function emptyHistory(now = new Date(), resolution: 'hourly' | 'daily' = 'hourly'): History {
  return { schema_version: 1, updated_at: now.toISOString(), resolution, points: [], markets: [], curve: [] };
}

function isHistoryShape(h: any): h is History {
  return !!h && typeof h === 'object' && h.schema_version === 1 && Array.isArray(h.points) && Array.isArray(h.markets) && Array.isArray(h.curve);
}

/**
 * Read a history file. Missing → undefined. Unparseable or wrong shape → the file is moved to
 * `<dir>/<name>.corrupt-<ts>.json`, a warning is logged and undefined is returned (history starts fresh).
 */
export async function readHistoryFile(path: string, log: Logger = defaultLogger, now = new Date()): Promise<History | undefined> {
  let text: string;
  try {
    text = await readFile(path, 'utf8');
  } catch (err: any) {
    if (err?.code === 'ENOENT') return undefined;
    throw err;
  }
  let parsed: unknown;
  let problem: string | undefined;
  try {
    parsed = JSON.parse(text);
    if (!isHistoryShape(parsed)) problem = 'unexpected shape (schema_version/points/markets/curve)';
  } catch (err: any) {
    problem = `invalid JSON: ${err?.message ?? err}`;
  }
  if (!problem) return parsed as History;
  const stamp = now.toISOString().replace(/[:.]/g, '-');
  const base = path.replace(/\.json$/, '');
  const backup = `${base}.corrupt-${stamp}.json`;
  await rename(path, backup);
  log('warn', 'history file is corrupt; moved aside and starting fresh', { file: path, backup, problem });
  return undefined;
}

/** Rows to append for one run. */
export function historyRowsFromSnapshot(s: Snapshot): Pick<History, 'points' | 'markets' | 'curve'> {
  const ts = s.generated_at;
  const points: HistoryPricePoint[] = s.summary.map((x) => ({
    ts, gpu_model: x.gpu_model, contract: x.contract, median: x.median, min: x.min, p75: x.p75, n: x.n,
  }));
  const markets: HistoryMarketPoint[] = s.prediction_markets.map((m) => ({
    ts, venue: m.venue, market_id: m.market_id, probability: m.probability,
  }));
  const curve: HistoryCurvePoint[] = [];
  for (const c of s.forward_curve) {
    if (c.kind === 'spot' || !c.expiry) continue;
    const venue = c.venue ?? c.source.split(' ')[0];
    // Kalshi's thin ladders are not part of the curve line, so their history is not kept (≈60% of curve rows).
    if (venue === 'kalshi') continue;
    const row: HistoryCurvePoint = { ts, gpu_model: c.gpu_model, expiry: c.expiry, price: c.price, source: venue };
    if (c.kind !== 'market_implied') row.kind = c.kind; // absent = market_implied (keeps the file small)
    curve.push(row);
  }
  return { points, markets, curve };
}

const hourKey = (ts: string) => ts.slice(0, 13); // 'YYYY-MM-DDTHH'
const dayKey = (ts: string) => ts.slice(0, 10);
const byTs = <T extends { ts: string }>(a: T, b: T) => (a.ts < b.ts ? -1 : a.ts > b.ts ? 1 : 0);

/**
 * Append a run to the hourly history:
 *  - any existing rows from the same UTC hour are replaced (dedupe)
 *  - rows older than `retentionDays` (default 7) are dropped
 *  - optional: rows older than `fullResolutionDays` are thinned to the last run of each UTC day
 * Pure: returns a new History.
 */
export function appendRun(prev: History | undefined, s: Snapshot, opts: HistoryOptions = {}): History {
  const retention = opts.retentionDays ?? HOURLY_RETENTION_DAYS;
  const fullRes = opts.fullResolutionDays ?? 0;
  const h = isHistoryShape(prev) ? prev : emptyHistory();
  const now = Date.parse(s.generated_at);
  const cutoff = new Date(now - retention * 86_400_000).toISOString();
  const thinBefore = fullRes > 0 ? new Date(now - fullRes * 86_400_000).toISOString() : '';
  const hk = hourKey(s.generated_at);

  const lastOfDay = new Map<string, string>();
  if (thinBefore) {
    for (const arr of [h.points, h.markets, h.curve]) {
      for (const r of arr) {
        const d = dayKey(r.ts);
        const cur = lastOfDay.get(d);
        if (!cur || r.ts > cur) lastOfDay.set(d, r.ts);
      }
    }
  }
  const keep = (ts: string) => {
    if (typeof ts !== 'string' || ts < cutoff) return false;
    if (hourKey(ts) === hk) return false;
    if (thinBefore && ts < thinBefore && lastOfDay.get(dayKey(ts)) !== ts) return false;
    return true;
  };
  const rows = historyRowsFromSnapshot(s);
  return {
    schema_version: 1,
    updated_at: s.generated_at,
    resolution: 'hourly',
    points: [...h.points.filter((r) => keep(r.ts)), ...rows.points].sort(byTs),
    markets: [...h.markets.filter((r) => keep(r.ts)), ...rows.markets].sort(byTs),
    curve: [...h.curve.filter((r) => keep(r.ts)), ...rows.curve].sort(byTs),
  };
}

const med = (v: number[]) => percentile([...v].sort((a, b) => a - b), 0.5);

function groupBy<T>(rows: T[], key: (r: T) => string): Map<string, T[]> {
  const m = new Map<string, T[]>();
  for (const r of rows) {
    const k = key(r);
    const g = m.get(k);
    if (g) g.push(r);
    else m.set(k, [r]);
  }
  return m;
}

/** One row per (UTC day, series): the median of that day's hourly values. ts = the day's 00:00 UTC. Pure. */
export function aggregateDays(h: Pick<History, 'points' | 'markets' | 'curve'>): Pick<History, 'points' | 'markets' | 'curve'> {
  const dayTs = (ts: string) => `${dayKey(ts)}T00:00:00.000Z`;
  const points: HistoryPricePoint[] = [];
  for (const g of groupBy(h.points, (r) => `${dayKey(r.ts)}|${r.gpu_model}|${r.contract}`).values()) {
    points.push({
      ts: dayTs(g[0].ts), gpu_model: g[0].gpu_model, contract: g[0].contract,
      median: round(med(g.map((r) => r.median))), min: round(med(g.map((r) => r.min))), p75: round(med(g.map((r) => r.p75))), n: Math.round(med(g.map((r) => r.n))),
    });
  }
  const markets: HistoryMarketPoint[] = [];
  for (const g of groupBy(h.markets, (r) => `${dayKey(r.ts)}|${r.venue}|${r.market_id}`).values()) {
    markets.push({ ts: dayTs(g[0].ts), venue: g[0].venue, market_id: g[0].market_id, probability: round(med(g.map((r) => r.probability))) });
  }
  const curve: HistoryCurvePoint[] = [];
  for (const g of groupBy(h.curve, (r) => `${dayKey(r.ts)}|${r.gpu_model}|${r.expiry}|${r.kind ?? ''}|${r.source ?? ''}`).values()) {
    const row: HistoryCurvePoint = { ts: dayTs(g[0].ts), gpu_model: g[0].gpu_model, expiry: g[0].expiry, price: round(med(g.map((r) => r.price))) };
    if (g[0].kind) row.kind = g[0].kind;
    if (g[0].source) row.source = g[0].source;
    curve.push(row);
  }
  return { points: points.sort(byTs), markets: markets.sort(byTs), curve: curve.sort(byTs) };
}

/**
 * Roll the available hourly rows up into the daily history.
 * A day is (re)computed from `hourly` unless it may be only partially covered: days on or before the hourly
 * file's trim boundary (`updated_at − hourlyRetentionDays`) keep their earlier daily row when one exists.
 * Days older than `retentionDays` (default 90) are dropped. Pure.
 */
export function rollupDaily(prevDaily: History | undefined, hourly: History, retentionDays = DAILY_RETENTION_DAYS, hourlyRetentionDays = HOURLY_RETENTION_DAYS): History {
  const prev = isHistoryShape(prevDaily) ? prevDaily : emptyHistory(new Date(hourly.updated_at), 'daily');
  const hourlyDays = new Set<string>();
  for (const arr of [hourly.points, hourly.markets, hourly.curve]) for (const r of arr) hourlyDays.add(dayKey(r.ts));
  const trimDay = dayKey(new Date(Date.parse(hourly.updated_at) - hourlyRetentionDays * 86_400_000).toISOString());
  const prevDays = new Set<string>();
  for (const arr of [prev.points, prev.markets, prev.curve]) for (const r of arr) prevDays.add(dayKey(r.ts));
  const recompute = new Set([...hourlyDays].filter((d) => !prevDays.has(d) || d > trimDay));
  const fresh = aggregateDays({
    points: hourly.points.filter((r) => recompute.has(dayKey(r.ts))),
    markets: hourly.markets.filter((r) => recompute.has(dayKey(r.ts))),
    curve: hourly.curve.filter((r) => recompute.has(dayKey(r.ts))),
  });
  const cutoffDay = dayKey(new Date(Date.parse(hourly.updated_at) - retentionDays * 86_400_000).toISOString());
  const keepPrev = (ts: string) => typeof ts === 'string' && !recompute.has(dayKey(ts)) && dayKey(ts) >= cutoffDay;
  const keepNew = (ts: string) => dayKey(ts) >= cutoffDay;
  return {
    schema_version: 1,
    updated_at: hourly.updated_at,
    resolution: 'daily',
    points: [...prev.points.filter((r) => keepPrev(r.ts)), ...fresh.points.filter((r) => keepNew(r.ts))].sort(byTs),
    markets: [...prev.markets.filter((r) => keepPrev(r.ts)), ...fresh.markets.filter((r) => keepNew(r.ts))].sort(byTs),
    curve: [...prev.curve.filter((r) => keepPrev(r.ts)), ...fresh.curve.filter((r) => keepNew(r.ts))].sort(byTs),
  };
}

export function dataPaths(dataDir: string) {
  return { latest: join(dataDir, 'latest.json'), history: join(dataDir, 'history.json'), daily: join(dataDir, 'history-daily.json') };
}

export interface PersistResult {
  history: History;
  daily: History;
}

/** Write latest.json, append to history.json (hourly, 7 d) and roll up history-daily.json (90 d). */
export async function persist(dataDir: string, s: Snapshot, opts: HistoryOptions = {}, log: Logger = defaultLogger): Promise<PersistResult> {
  const p = dataPaths(dataDir);
  const now = new Date(s.generated_at);
  const prev = await readHistoryFile(p.history, log, now);
  const prevDaily = await readHistoryFile(p.daily, log, now);
  const dailyDays = opts.dailyRetentionDays ?? DAILY_RETENTION_DAYS;
  // Roll up from the un-trimmed series so rows about to leave the hourly window (and rows of a legacy
  // 90-day history.json) land in the daily file first.
  const wide = appendRun(prev, s, { retentionDays: dailyDays });
  const daily = rollupDaily(prevDaily, wide, dailyDays);
  const history = appendRun(prev, s, opts);
  await writeJsonAtomic(p.latest, s, false);
  await writeJsonAtomic(p.history, history, false);
  await writeJsonAtomic(p.daily, daily, false);
  return { history, daily };
}
