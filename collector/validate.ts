// Runtime conformance checks for the data contract in types.ts (no deps). Returns a list of problems.
import type { History, Snapshot } from './types.ts';

const CONTRACTS = new Set(['spot', 'on_demand', 'interruptible', 'term']);
const CURVE_KINDS = new Set(['spot', 'market_implied', 'term_quote', 'index']);
const STATUSES = new Set(['ok', 'error', 'skipped']);
const KINDS = new Set(['marketplace', 'prediction']);
const CONF = new Set(['high', 'medium', 'low']);
const VENUES = new Set(['polymarket', 'kalshi', 'silicondata', 'sfcompute', 'marketplace']);

const isStr = (v: unknown) => typeof v === 'string' && v.length > 0;
const isNum = (v: unknown) => typeof v === 'number' && Number.isFinite(v);
const isIso = (v: unknown) => typeof v === 'string' && Number.isFinite(Date.parse(v));
const isProb = (v: unknown) => isNum(v) && (v as number) >= 0 && (v as number) <= 1;

export function validateSnapshot(s: any): string[] {
  const e: string[] = [];
  const err = (m: string) => e.length < 200 && e.push(m);
  if (!s || typeof s !== 'object') return ['snapshot is not an object'];
  if (s.schema_version !== 1) err('schema_version must be 1');
  if (!isIso(s.generated_at)) err('generated_at must be ISO');
  for (const k of ['sources', 'gpu_prices', 'summary', 'forward_curve', 'prediction_markets']) if (!Array.isArray(s[k])) err(`${k} must be an array`);
  if (e.length) return e;
  s.sources.forEach((x: any, i: number) => {
    if (!isStr(x.id) || !isStr(x.name)) err(`sources[${i}] id/name`);
    if (!KINDS.has(x.kind)) err(`sources[${i}].kind`);
    if (!STATUSES.has(x.status)) err(`sources[${i}].status`);
    if (!isIso(x.fetched_at) || !isNum(x.latency_ms) || !isNum(x.record_count)) err(`sources[${i}] fetched_at/latency_ms/record_count`);
    if (x.carried_forward_from !== undefined && (!isIso(x.carried_forward_from) || x.status !== 'error')) err(`sources[${i}].carried_forward_from must be ISO on an error source`);
  });
  s.gpu_prices.forEach((p: any, i: number) => {
    if (!isStr(p.provider) || !isStr(p.gpu_model)) err(`gpu_prices[${i}] provider/gpu_model`);
    if (!isNum(p.gpu_count) || p.gpu_count <= 0) err(`gpu_prices[${i}].gpu_count`);
    if (!isNum(p.price_per_gpu_hour) || p.price_per_gpu_hour <= 0) err(`gpu_prices[${i}].price_per_gpu_hour`);
    if (!CONTRACTS.has(p.contract)) err(`gpu_prices[${i}].contract`);
  });
  s.summary.forEach((x: any, i: number) => {
    if (!isStr(x.gpu_model) || !CONTRACTS.has(x.contract)) err(`summary[${i}] gpu_model/contract`);
    for (const k of ['min', 'p25', 'median', 'p75', 'max', 'n']) if (!isNum(x[k])) err(`summary[${i}].${k}`);
    if (!(x.min <= x.p25 && x.p25 <= x.median && x.median <= x.p75 && x.p75 <= x.max)) err(`summary[${i}] percentiles not ordered`);
    if (!Array.isArray(x.providers)) err(`summary[${i}].providers`);
  });
  s.forward_curve.forEach((c: any, i: number) => {
    if (!isStr(c.gpu_model) || !isStr(c.tenor) || !isStr(c.source)) err(`forward_curve[${i}] gpu_model/tenor/source`);
    if (!isNum(c.days_out) || c.days_out < 0) err(`forward_curve[${i}].days_out`);
    if (!isNum(c.price) || c.price <= 0) err(`forward_curve[${i}].price`);
    if (!CURVE_KINDS.has(c.kind)) err(`forward_curve[${i}].kind`);
    if (c.kind === 'spot' && c.days_out !== 0) err(`forward_curve[${i}] spot must have days_out 0`);
    if (c.expiry !== undefined && !isIso(c.expiry)) err(`forward_curve[${i}].expiry`);
    if (c.confidence !== undefined && !CONF.has(c.confidence)) err(`forward_curve[${i}].confidence`);
    if (c.venue !== undefined && !VENUES.has(c.venue)) err(`forward_curve[${i}].venue`);
    if (c.ladder !== undefined) {
      if (!Array.isArray(c.ladder)) err(`forward_curve[${i}].ladder`);
      else {
        for (let j = 1; j < c.ladder.length; j++) {
          if (c.ladder[j].strike < c.ladder[j - 1].strike || c.ladder[j].prob_above > c.ladder[j - 1].prob_above) err(`forward_curve[${i}].ladder not monotone at ${j}`);
        }
        if (c.ladder.some((r: any) => !isNum(r.strike) || !isProb(r.prob_above))) err(`forward_curve[${i}].ladder values`);
      }
    }
  });
  s.prediction_markets.forEach((m: any, i: number) => {
    if (m.venue !== 'polymarket' && m.venue !== 'kalshi') err(`prediction_markets[${i}].venue`);
    for (const k of ['market_id', 'title', 'outcome', 'url', 'category']) if (!isStr(m[k])) err(`prediction_markets[${i}].${k}`);
    if (!isProb(m.probability)) err(`prediction_markets[${i}].probability`);
    for (const k of ['bid', 'ask']) if (m[k] !== undefined && !isProb(m[k])) err(`prediction_markets[${i}].${k}`);
    if (m.close_time !== undefined && !isIso(m.close_time)) err(`prediction_markets[${i}].close_time`);
  });
  return e;
}

export function validateHistory(h: any): string[] {
  const e: string[] = [];
  const err = (m: string) => e.length < 200 && e.push(m);
  if (!h || typeof h !== 'object') return ['history is not an object'];
  if (h.schema_version !== 1) err('schema_version must be 1');
  if (!isIso(h.updated_at)) err('updated_at must be ISO');
  if (h.resolution !== undefined && h.resolution !== 'hourly' && h.resolution !== 'daily') err('resolution must be hourly|daily');
  for (const k of ['points', 'markets', 'curve']) if (!Array.isArray(h[k])) err(`${k} must be an array`);
  if (e.length) return e;
  h.points.forEach((p: any, i: number) => {
    if (!isIso(p.ts) || !isStr(p.gpu_model) || !CONTRACTS.has(p.contract)) err(`points[${i}] ts/gpu_model/contract`);
    for (const k of ['median', 'min', 'p75', 'n']) if (!isNum(p[k])) err(`points[${i}].${k}`);
  });
  h.markets.forEach((m: any, i: number) => {
    if (!isIso(m.ts) || !isStr(m.venue) || !isStr(m.market_id) || !isProb(m.probability)) err(`markets[${i}]`);
  });
  h.curve.forEach((c: any, i: number) => {
    if (!isIso(c.ts) || !isStr(c.gpu_model) || !isIso(c.expiry) || !isNum(c.price)) err(`curve[${i}]`);
  });
  return e;
}

