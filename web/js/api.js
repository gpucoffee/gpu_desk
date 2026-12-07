// Data loading + refresh trigger. Everything returned here is sanitized so
// render code can trust shapes (arrays are arrays, numbers are finite or null).

import { isNum, parseDate } from './format.js';
import { normModel } from './gpu-colors.js';

// Guarded so the pure sanitize/curve helpers can be unit-tested under Node.
const params = new URLSearchParams(typeof location !== 'undefined' ? location.search : '');
export const SAMPLE_MODE = params.get('sample') === '1';
const DATA_BASE = SAMPLE_MODE ? './sample/' : './data/';
const TIMEOUT_MS = 20000;
/** A real collection takes 17–30 s (Kalshi alone ~17 s); stay well above it. */
export const REFRESH_TIMEOUT_MS = 90000;

export class HttpError extends Error {
  constructor(status, msg) {
    super(msg || `HTTP ${status}`);
    this.status = status;
  }
}

export class TimeoutError extends Error {
  constructor(ms) {
    super(`timed out after ${Math.round(ms / 1000)} s`);
    this.timeout = true;
  }
}

async function fetchWithTimeout(url, init = {}, ms = TIMEOUT_MS) {
  const ctl = new AbortController();
  let timedOut = false;
  const t = setTimeout(() => {
    timedOut = true;
    ctl.abort();
  }, ms);
  try {
    return await fetch(url, { ...init, signal: ctl.signal });
  } catch (e) {
    if (timedOut) throw new TimeoutError(ms);
    throw e;
  } finally {
    clearTimeout(t);
  }
}

async function getJson(name) {
  const res = await fetchWithTimeout(`${DATA_BASE}${name}?t=${Date.now()}`, { cache: 'no-store' });
  if (!res.ok) throw new HttpError(res.status);
  const text = await res.text();
  try {
    return JSON.parse(text);
  } catch {
    const e = new Error('Malformed JSON');
    e.malformed = true;
    throw e;
  }
}

/** Snapshot is required; history is optional (404 -> null). */
export async function loadSnapshot() {
  return sanitizeSnapshot(await getJson('latest.json'));
}

/** Hourly history (last 7 days). */
export async function loadHistory() {
  try {
    return sanitizeHistory(await getJson('history.json'), 'hourly');
  } catch (e) {
    if (e instanceof HttpError && e.status === 404) return null;
    throw e;
  }
}

/** Daily aggregates (last 90 days); loaded lazily for the 30d/90d ranges. 404 -> null. */
export async function loadHistoryDaily() {
  try {
    return sanitizeHistory(await getJson('history-daily.json'), 'daily');
  } catch (e) {
    if (e instanceof HttpError && e.status === 404) return null;
    throw e;
  }
}

function refreshToken() {
  try {
    return localStorage.getItem('gfd-refresh-token') || '';
  } catch {
    return '';
  }
}

/**
 * POST ./api/refresh (waits up to REFRESH_TIMEOUT_MS for the collection). Returns one of:
 *  {mode:'server', ok:true}            server ran the refresh
 *  {mode:'hosted'}                      no backend: 404/405/501 or a network error (never a timeout)
 *  {mode:'server', cooldown: seconds}   429 with Retry-After
 *  {mode:'server', denied: status}      401/403 (token required / not same-origin)
 *  throws TimeoutError on timeout, HttpError on other server errors
 */
export async function triggerRefresh({ timeoutMs = REFRESH_TIMEOUT_MS } = {}) {
  let res;
  const headers = { Accept: 'application/json' };
  const tok = refreshToken();
  if (tok) headers['X-Refresh-Token'] = tok;
  try {
    res = await fetchWithTimeout('./api/refresh', { method: 'POST', cache: 'no-store', headers }, timeoutMs);
  } catch (e) {
    if (e instanceof TimeoutError) throw e;
    return { mode: 'hosted' };
  }
  if ([404, 405, 501].includes(res.status)) return { mode: 'hosted' };
  if (res.status === 401 || res.status === 403) return { mode: 'server', denied: res.status };
  if (res.status === 429) {
    const ra = res.headers.get('Retry-After');
    let secs = Number(ra);
    if (!Number.isFinite(secs)) {
      const d = ra ? Date.parse(ra) : NaN;
      secs = Number.isFinite(d) ? Math.max(1, (d - Date.now()) / 1000) : 60;
    }
    return { mode: 'server', cooldown: Math.max(1, Math.ceil(secs)) };
  }
  if (!res.ok) throw new HttpError(res.status);
  return { mode: 'server', ok: true };
}

// ---------------------------------------------------------------- sanitize

const arr = (v) => (Array.isArray(v) ? v.filter((x) => x && typeof x === 'object') : []);
const num = (v) => (isNum(v) ? v : typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v)) ? Number(v) : null);
const strOr = (v, d = '') => (typeof v === 'string' ? v : v == null ? d : String(v));
const prob = (v) => {
  const n = num(v);
  return n == null ? null : Math.min(1, Math.max(0, n));
};

export function sanitizeSnapshot(raw) {
  const o = raw && typeof raw === 'object' ? raw : {};
  return {
    generated_at: strOr(o.generated_at, null),
    generatedDate: parseDate(o.generated_at),
    sources: arr(o.sources).map((s) => ({
      id: strOr(s.id),
      name: strOr(s.name, strOr(s.id, 'Unknown')),
      kind: s.kind === 'prediction' ? 'prediction' : 'marketplace',
      status: ['ok', 'error', 'skipped'].includes(s.status) ? s.status : 'error',
      fetched_at: parseDate(s.fetched_at),
      latency_ms: num(s.latency_ms),
      record_count: num(s.record_count),
      error: s.error == null ? '' : strOr(s.error),
      notes: Array.isArray(s.notes) ? s.notes.filter((n) => typeof n === 'string').slice(0, 10) : [],
      carried_forward_from: parseDate(s.carried_forward_from),
    })),
    gpu_prices: arr(o.gpu_prices)
      .map((g) => ({
        provider: strOr(g.provider, 'unknown'),
        gpu_model: normModel(g.gpu_model),
        gpu_variant: strOr(g.gpu_variant),
        gpu_count: num(g.gpu_count),
        price: num(g.price_per_gpu_hour),
        contract: strOr(g.contract),
        term_days: num(g.term_days),
        start: parseDate(g.start),
        region: strOr(g.region),
        url: strOr(g.url),
      }))
      .filter((g) => g.price != null),
    summary: arr(o.summary)
      .map((s) => ({
        gpu_model: normModel(s.gpu_model),
        contract: strOr(s.contract),
        min: num(s.min), p25: num(s.p25), median: num(s.median), p75: num(s.p75), max: num(s.max),
        n: num(s.n),
        providers: Array.isArray(s.providers) ? s.providers.map((p) => strOr(p)) : [],
      }))
      .filter((s) => s.median != null),
    forward_curve: arr(o.forward_curve)
      .map((c) => ({
        gpu_model: normModel(c.gpu_model),
        tenor: strOr(c.tenor, ''),
        expiry: strOr(c.expiry, ''),
        days_out: num(c.days_out),
        price: num(c.price),
        kind: ['spot', 'market_implied', 'term_quote', 'index'].includes(c.kind) ? c.kind : 'market_implied',
        source: strOr(c.source),
        venue: curveVenue(c),
        confidence: ['high', 'medium', 'low'].includes(c.confidence) ? c.confidence : null,
        ladder: arr(c.ladder)
          .map((l) => ({ strike: num(l.strike), prob_above: prob(l.prob_above) }))
          .filter((l) => l.strike != null && l.prob_above != null)
          .sort((a, b) => a.strike - b.strike),
      }))
      .filter((c) => c.price != null && c.days_out != null && c.days_out >= 0),
    prediction_markets: arr(o.prediction_markets)
      .map((m) => ({
        venue: strOr(m.venue, 'unknown').toLowerCase(),
        market_id: strOr(m.market_id),
        title: strOr(m.title, 'Untitled market'),
        outcome: strOr(m.outcome, 'Yes'),
        probability: prob(m.probability),
        bid: prob(m.bid),
        ask: prob(m.ask),
        volume_usd: num(m.volume_usd),
        liquidity_usd: num(m.liquidity_usd),
        close: parseDate(m.close_time),
        url: strOr(m.url),
        category: strOr(m.category),
        event_title: strOr(m.event_title),
        label: strOr(m.label),
        gpu_model: typeof m.gpu_model === 'string' && m.gpu_model ? normModel(m.gpu_model) : null,
        strike: num(m.strike),
        tradable: m.tradable !== false, // absent = tradable
        one_day_change: num(m.one_day_change),
      }))
      .filter((m) => m.market_id),
  };
}

const VENUES = ['polymarket', 'kalshi', 'silicondata', 'sfcompute', 'marketplace'];

/** Producer of a curve point: explicit `venue`, else derived from `source` ('kalshi (Ornn hourly)' -> 'kalshi'). */
export function curveVenue(c) {
  if (c && VENUES.includes(c.venue)) return c.venue;
  if (c && c.kind === 'spot') return 'marketplace';
  const w = strOr(c?.source).toLowerCase().split(/[\s(]/)[0];
  return VENUES.includes(w) ? w : 'marketplace';
}

export function sanitizeHistory(raw, fallbackResolution = 'hourly') {
  const o = raw && typeof raw === 'object' ? raw : {};
  const t = (v) => {
    const d = parseDate(v);
    return d ? d.getTime() : null;
  };
  return {
    updated_at: parseDate(o.updated_at),
    resolution: o.resolution === 'daily' || o.resolution === 'hourly' ? o.resolution : fallbackResolution,
    points: arr(o.points)
      .map((p) => ({ t: t(p.ts), gpu_model: normModel(p.gpu_model), contract: strOr(p.contract), median: num(p.median), min: num(p.min), p75: num(p.p75), n: num(p.n) }))
      .filter((p) => p.t != null && p.median != null)
      .sort((a, b) => a.t - b.t),
    markets: arr(o.markets)
      .map((m) => ({ t: t(m.ts), market_id: strOr(m.market_id), venue: strOr(m.venue), probability: prob(m.probability) }))
      .filter((m) => m.t != null && m.probability != null)
      .sort((a, b) => a.t - b.t),
    curve: arr(o.curve)
      .map((c) => ({
        t: t(c.ts),
        gpu_model: normModel(c.gpu_model),
        expiry: strOr(c.expiry),
        price: num(c.price),
        kind: strOr(c.kind, 'market_implied') || 'market_implied',
        venue: curveVenue({ source: c.source, kind: c.kind }),
      }))
      .filter((c) => c.t != null && c.price != null)
      .sort((a, b) => a.t - b.t),
  };
}
