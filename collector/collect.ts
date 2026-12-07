// Collection pipeline (library): run adapters concurrently → aggregate → (optionally) persist.
// Used by the CLI (collector/run.ts) and the server's POST /api/refresh.
import type { Adapter, AdapterResult, CurvePoint, FetchContext, GpuPrice, PredictionMarket, Snapshot, SourceReport, History } from './types.ts';
import { ADAPTERS } from './adapters/registry.ts';
import { fetchJson, fetchText } from './http.ts';
import { buildForwardCurve, cleanPrices, curveVenue, summarize } from './aggregate.ts';
import { daysOut } from './normalize.ts';
import { dataPaths, persist, readJsonFile } from './store.ts';
import type { HistoryOptions, Logger } from './store.ts';

/** A failed source's rows from the previous snapshot are re-used for at most this long. */
export const CARRY_FORWARD_MAX_MS = 6 * 3_600_000;

export interface CollectOptions {
  adapters?: Adapter[];
  only?: string[];                 // adapter ids
  env?: Record<string, string | undefined>;
  now?: Date;
  dryRun?: boolean;
  dataDir?: string;                // default ./data
  adapterTimeoutMs?: number;       // default 60s
  makeContext?: (adapter: Adapter, signal: AbortSignal, env: Record<string, string | undefined>, now: Date) => FetchContext;
  history?: HistoryOptions;
  /**
   * Previous snapshot used for carry-forward of failed sources and for `only` merges.
   * Default: <dataDir>/latest.json when writing (not in dry runs). Pass null to disable.
   */
  previous?: Snapshot | null;
  log?: Logger;
}

export interface CollectResult {
  snapshot: Snapshot;
  history?: History;
  daily?: History;
  ok: boolean;                     // at least one source ok
  written: boolean;
  notes: Record<string, string[]>;
}

const SECRET_NAME = /(KEY|TOKEN|SECRET|PASSWORD|PASS|AUTH)/i;

/** Remove the value of any secret-looking env var from text that may be published or logged. */
export function scrubSecrets(text: string, env: Record<string, string | undefined>): string {
  let out = text;
  for (const [name, value] of Object.entries(env)) {
    if (!value || value.length < 6 || !SECRET_NAME.test(name)) continue;
    out = out.split(value).join('***');
    const enc = encodeURIComponent(value);
    if (enc !== value) out = out.split(enc).join('***');
  }
  return out;
}

function defaultContext(_a: Adapter, signal: AbortSignal, env: Record<string, string | undefined>, now: Date): FetchContext {
  return {
    fetchJson: (url, init) => fetchJson(url, init, { signal }),
    fetchText: (url, init) => fetchText(url, init, { signal }),
    env,
    now,
    signal,
  };
}

function withTimeout<T>(p: Promise<T>, ms: number, ctrl: AbortController, id: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      const err = new Error(`timeout after ${(ms / 1000).toFixed(ms < 10_000 ? 1 : 0)}s`);
      reject(err);
      ctrl.abort(err);
    }, ms);
  });
  return Promise.race([p, timeout]).finally(() => clearTimeout(timer)) as Promise<T>;
}

/** Which source (adapter id) produced a row of a snapshot. */
export function priceSourceId(p: GpuPrice): string {
  return String(p.provider ?? '').toLowerCase().split(/[./]/)[0]; // 'vast.ai' → 'vast', 'primeintellect/x' → 'primeintellect'
}
export function curveSourceId(c: CurvePoint): string {
  return curveVenue(c);
}

/** Rows of `prev` that belong to source `id` (spot curve points are excluded: they are recomputed). */
export function rowsOfSource(prev: Snapshot, id: string, now: Date): { prices: GpuPrice[]; markets: PredictionMarket[]; curve: CurvePoint[] } {
  const prices = (prev.gpu_prices ?? []).filter((p) => priceSourceId(p) === id);
  const markets = (prev.prediction_markets ?? []).filter((m) => m.venue === id);
  const curve: CurvePoint[] = [];
  for (const c of prev.forward_curve ?? []) {
    if (c.kind === 'spot' || curveSourceId(c) !== id) continue;
    if (c.expiry) {
      const t = Date.parse(c.expiry.length === 10 ? `${c.expiry}T00:00:00Z` : c.expiry);
      if (Number.isFinite(t) && t < now.getTime()) continue; // settled since
      curve.push({ ...c, venue: curveVenue(c), days_out: daysOut(c.expiry, now) });
    } else curve.push({ ...c, venue: curveVenue(c) });
  }
  return { prices, markets, curve };
}

function recordCount(r: AdapterResult): number {
  return (r.prices?.length ?? 0) + (r.markets?.length ?? 0) + (r.curve?.length ?? 0);
}

export async function collect(opts: CollectOptions = {}): Promise<CollectResult> {
  const env = opts.env ?? process.env;
  const now = opts.now ?? new Date();
  const timeoutMs = opts.adapterTimeoutMs ?? 60_000;
  const makeCtx = opts.makeContext ?? defaultContext;
  let adapters = opts.adapters ?? ADAPTERS;
  if (opts.only && opts.only.length) {
    const want = new Set(opts.only.map((s) => s.trim().toLowerCase()).filter(Boolean));
    const unknown = [...want].filter((id) => !adapters.some((a) => a.id === id));
    if (unknown.length) throw new Error(`unknown adapter id(s): ${unknown.join(', ')} (known: ${adapters.map((a) => a.id).join(', ')})`);
    adapters = adapters.filter((a) => want.has(a.id));
  }

  const notes: Record<string, string[]> = {};
  const runStart = Date.now();
  // Timestamps follow the run's clock (`now`), so tests with a fixed `now` and carry-forward ages stay consistent.
  const stamp = () => new Date(now.getTime() + (Date.now() - runStart)).toISOString();
  const settled = await Promise.allSettled(
    adapters.map(async (a): Promise<{ report: SourceReport; result?: AdapterResult }> => {
      const started = Date.now();
      const base = { id: a.id, name: a.name, kind: a.kind, fetched_at: stamp() };
      const skipReason = a.skip?.(env);
      if (skipReason) {
        return { report: { ...base, status: 'skipped', latency_ms: 0, record_count: 0, error: skipReason } };
      }
      const ctrl = new AbortController();
      try {
        const result = await withTimeout(a.fetch(makeCtx(a, ctrl.signal, env, now)), timeoutMs, ctrl, a.id);
        const report: SourceReport = { ...base, status: 'ok', latency_ms: Date.now() - started, record_count: recordCount(result) };
        if (result.notes?.length) {
          report.notes = result.notes.slice(0, 10);
          notes[a.id] = result.notes;
        }
        return { report, result };
      } catch (err) {
        const reason = ctrl.signal.aborted ? ctrl.signal.reason : undefined;
        ctrl.abort();
        const e = reason instanceof Error ? reason : err;
        const msg = scrubSecrets(e instanceof Error ? e.message : String(e), env).slice(0, 300);
        return { report: { ...base, status: 'error', latency_ms: Date.now() - started, record_count: 0, error: msg } };
      }
    }),
  );

  const sources: SourceReport[] = [];
  const prices: GpuPrice[] = [];
  const markets: PredictionMarket[] = [];
  const curve: CurvePoint[] = [];
  settled.forEach((s, i) => {
    if (s.status === 'rejected') {
      const a = adapters[i];
      sources.push({ id: a.id, name: a.name, kind: a.kind, status: 'error', fetched_at: stamp(), latency_ms: 0, record_count: 0, error: scrubSecrets(String(s.reason), env).slice(0, 300) });
      return;
    }
    sources.push(s.value.report);
    const r = s.value.result;
    if (!r) return;
    if (r.prices) prices.push(...r.prices);
    if (r.markets) markets.push(...r.markets);
    if (r.curve) curve.push(...r.curve);
  });

  // ---- previous snapshot: merge sources not collected this run (--only) and carry forward failed ones
  const writing = !opts.dryRun;
  const ranIds = new Set(sources.map((s) => s.id));
  let previous: Snapshot | undefined;
  if (opts.previous !== undefined) previous = opts.previous ?? undefined;
  else if (writing) previous = await readJsonFile<Snapshot>(dataPaths(opts.dataDir ?? 'data').latest).catch(() => undefined);
  if (previous && !Array.isArray(previous.sources)) previous = undefined;
  if (previous) {
    const ran = ranIds;
    // (a) --only: keep every other source exactly as it was in the previous snapshot
    if (opts.only && opts.only.length) {
      for (const ps of previous.sources) {
        if (ran.has(ps.id)) continue;
        const rows = rowsOfSource(previous, ps.id, now);
        sources.push(ps);
        prices.push(...rows.prices);
        markets.push(...rows.markets);
        curve.push(...rows.curve);
      }
      const order = new Map((opts.adapters ?? ADAPTERS).map((a, i) => [a.id, i]));
      sources.sort((a, b) => (order.get(a.id) ?? 99) - (order.get(b.id) ?? 99));
    }
    // (b) failed sources: re-use the last good rows for up to CARRY_FORWARD_MAX_MS
    for (const rep of sources) {
      if (rep.status !== 'error' || !ran.has(rep.id)) continue;
      const ps = previous.sources.find((x) => x.id === rep.id);
      if (!ps) continue;
      const from = ps.status === 'ok' ? ps.fetched_at : ps.status === 'error' ? ps.carried_forward_from : undefined;
      const fromT = from ? Date.parse(from) : NaN;
      if (!Number.isFinite(fromT) || now.getTime() - fromT > CARRY_FORWARD_MAX_MS) continue;
      const rows = rowsOfSource(previous, rep.id, now);
      const n = rows.prices.length + rows.markets.length + rows.curve.length;
      if (!n) continue;
      prices.push(...rows.prices);
      markets.push(...rows.markets);
      curve.push(...rows.curve);
      rep.carried_forward_from = from;
      rep.notes = [...(rep.notes ?? []), `showing ${n} records carried forward from ${from}`].slice(0, 10);
    }
  }

  const gpu_prices = cleanPrices(prices);
  const snapshot: Snapshot = {
    schema_version: 1,
    generated_at: now.toISOString(),
    sources,
    gpu_prices,
    summary: summarize(gpu_prices),
    forward_curve: buildForwardCurve(gpu_prices, curve),
    prediction_markets: markets.filter((m) => Number.isFinite(m.probability) && m.probability >= 0 && m.probability <= 1),
  };
  const ok = sources.some((s) => s.status === 'ok' && ranIds.has(s.id)); // a source collected *this* run
  let history: History | undefined;
  let written = false;
  let daily: History | undefined;
  if (ok && writing) {
    const r = await persist(opts.dataDir ?? 'data', snapshot, opts.history, opts.log);
    history = r.history;
    daily = r.daily;
    written = true;
  }
  return { snapshot, history, daily, ok, written, notes };
}
