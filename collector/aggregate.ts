// Pure aggregation: price rows → summary percentiles; curve points → forward curve.
import type { Contract, CurvePoint, CurveVenue, GpuPrice, PriceSummary } from './types.ts';
import { percentile, round } from './normalize.ts';

export const PRICE_MIN = 0.05; // $/GPU-hr; default bounds for models without a specific entry below
export const PRICE_MAX = 200;

/**
 * Per-model plausibility band in $/GPU-hr (inclusive). Rows outside are treated as placeholders / bad data and
 * dropped from gpu_prices, summaries and the forward curve. Generous on purpose: they catch $0.50 H200s and
 * $999 typos, not real market moves.
 */
export const PRICE_BOUNDS: Record<string, readonly [number, number]> = {
  H100: [0.5, 15],
  H200: [1, 20],
  B200: [1.5, 30],
  B300: [2, 40],
  A100: [0.2, 8],
};

export function priceBounds(model: string | undefined): readonly [number, number] {
  return (model && PRICE_BOUNDS[model]) || [PRICE_MIN, PRICE_MAX];
}

/** Finite and inside the model's plausibility band (default band when the model is unknown/omitted). */
export function isSanePrice(p: number, model?: string): boolean {
  const [lo, hi] = priceBounds(model);
  return Number.isFinite(p) && p >= lo && p <= hi;
}

const CONTRACT_ORDER: Contract[] = ['spot', 'interruptible', 'on_demand', 'term'];

/** Percentiles per gpu_model × contract (outliers dropped). Sorted by model, then contract. */
export function summarize(prices: GpuPrice[]): PriceSummary[] {
  const groups = new Map<string, GpuPrice[]>();
  for (const p of prices) {
    if (!isSanePrice(p.price_per_gpu_hour, p.gpu_model)) continue;
    const k = `${p.gpu_model}\u0000${p.contract}`;
    const g = groups.get(k);
    if (g) g.push(p);
    else groups.set(k, [p]);
  }
  const out: PriceSummary[] = [];
  for (const rows of groups.values()) {
    const v = rows.map((r) => r.price_per_gpu_hour).sort((a, b) => a - b);
    out.push({
      gpu_model: rows[0].gpu_model,
      contract: rows[0].contract,
      min: round(v[0]),
      p25: round(percentile(v, 0.25)),
      median: round(percentile(v, 0.5)),
      p75: round(percentile(v, 0.75)),
      max: round(v[v.length - 1]),
      n: v.length,
      providers: [...new Set(rows.map((r) => r.provider))].sort(),
    });
  }
  out.sort((a, b) => a.gpu_model.localeCompare(b.gpu_model) || CONTRACT_ORDER.indexOf(a.contract) - CONTRACT_ORDER.indexOf(b.contract));
  return out;
}

const KIND_ORDER: CurvePoint['kind'][] = ['spot', 'index', 'term_quote', 'market_implied'];

/**
 * Forward curve: per GPU model a 'spot' point (median on_demand price across marketplaces, days_out 0)
 * plus every source-contributed point (market_implied / index / term_quote), sorted by model, days_out, kind.
 */
export function buildForwardCurve(prices: GpuPrice[], sourceCurve: CurvePoint[]): CurvePoint[] {
  const out: CurvePoint[] = [];
  const byModel = new Map<string, GpuPrice[]>();
  for (const p of prices) {
    if (p.contract !== 'on_demand' || !isSanePrice(p.price_per_gpu_hour, p.gpu_model)) continue;
    const g = byModel.get(p.gpu_model);
    if (g) g.push(p);
    else byModel.set(p.gpu_model, [p]);
  }
  for (const [model, rows] of byModel) {
    const v = rows.map((r) => r.price_per_gpu_hour).sort((a, b) => a - b);
    const providers = [...new Set(rows.map((r) => r.provider))].sort();
    out.push({
      gpu_model: model,
      tenor: 'spot',
      days_out: 0,
      price: round(percentile(v, 0.5)),
      kind: 'spot',
      source: `${providers.join('+')} median on-demand (n=${v.length})`,
      venue: 'marketplace',
      confidence: v.length >= 10 && providers.length >= 2 ? 'high' : v.length >= 3 ? 'medium' : 'low',
    });
  }
  for (const c of sourceCurve) {
    if (!c || !isSanePrice(c.price, c.gpu_model) || !Number.isFinite(c.days_out)) continue;
    out.push(c.venue ? c : { ...c, venue: curveVenue(c) });
  }
  out.sort(
    (a, b) =>
      a.gpu_model.localeCompare(b.gpu_model) ||
      a.days_out - b.days_out ||
      KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind) ||
      a.source.localeCompare(b.source),
  );
  return out;
}

/** Keep only sane rows (used before writing gpu_prices). */
export function cleanPrices(prices: GpuPrice[]): GpuPrice[] {
  return prices.filter((p) => p && typeof p.gpu_model === 'string' && isSanePrice(p.price_per_gpu_hour, p.gpu_model) && p.gpu_count > 0);
}

/** Producer of a curve point: explicit `venue`, else derived from `source` ('kalshi (Ornn hourly)' → 'kalshi'). */
export function curveVenue(c: Pick<CurvePoint, 'venue' | 'source' | 'kind'>): CurveVenue {
  if (c.venue) return c.venue;
  if (c.kind === 'spot') return 'marketplace';
  const w = String(c.source ?? '').toLowerCase().split(/[\s(]/)[0];
  return (['polymarket', 'kalshi', 'silicondata', 'sfcompute'].includes(w) ? w : 'marketplace') as CurveVenue;
}
