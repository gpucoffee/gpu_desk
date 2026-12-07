// Kalshi public market data (no auth). Docs: docs/research/prediction_markets.md#kalshi
// Discovers GPU price series via `GET /series?tags=Compute`, fetches markets per series
// WITHOUT a status filter (GPU markets are often 'inactive'), drops settled/closed ones,
// and turns monthly "above $K" ladders (KX<GPU>MS) into low-confidence market_implied curve points.
// Rate: ≤ 4 req/s (sequential, 250 ms spacing) + exponential backoff from http.ts.
import type { Adapter, CurvePoint, FetchContext, PredictionMarket } from '../types.ts';
import { daysOut, monthEndIso, monthIndex, monthLabel, normalizeGpuModel, num, round } from '../normalize.ts';
import { impliedMedian, pickProbability } from '../ladder.ts';
import { HttpError, sleep } from '../http.ts';

export const KALSHI = 'https://api.elections.kalshi.com/trade-api/v2';
const SPACING_MS = 250;
const MAX_MARKETS = 8;
const DEAD = new Set(['finalized', 'settled', 'determined', 'closed']);

// KX + underlying + suffix: MS (monthly average), MAX (year-end / by-date), MON, W/WS, Q
// Only MS (monthly average ladders → curve) and MAX (year-end) are fetched: WS/Q/MON series had no live
// markets when researched and every extra series costs a rate-limited request.
const SERIES_RE = /^KX(H100|H200|B200|B300|B100|A100|RTX5090|RTXPRO6000|GB200|MI300X)(MS|MAX)$/;

export interface KalshiSeriesInfo {
  ticker: string;
  gpu_model: string;
  kind: 'monthly' | 'other';
  title: string;
}

/** Pure: filter the Compute-tag series list down to GPU price series. */
export function selectGpuSeries(body: any): KalshiSeriesInfo[] {
  const series: any[] = Array.isArray(body?.series) ? body.series : [];
  const out: KalshiSeriesInfo[] = [];
  for (const s of series) {
    const ticker = String(s?.ticker ?? '');
    if (/TEST/i.test(ticker)) continue;
    const m = ticker.match(SERIES_RE);
    const ornn = (Array.isArray(s?.settlement_sources) ? s.settlement_sources : []).some((x: any) => /ornn/i.test(String(x?.url ?? x?.name ?? '')));
    if (!m && !(ornn && /^KX[A-Z0-9]+MS$/.test(ticker))) continue;
    const underlying = m ? m[1] : ticker.replace(/^KX/, '').replace(/MS$/, '');
    const gpu_model = normalizeGpuModel(underlying.replace(/^RTXPRO/, 'RTX PRO ').replace(/^RTX(\d)/, 'RTX $1'));
    if (!gpu_model) continue;
    const suffix = m ? m[2] : 'MS';
    out.push({ ticker, gpu_model, kind: suffix === 'MS' ? 'monthly' : 'other', title: String(s?.title ?? ticker) });
  }
  return out;
}

/** Yes-probability: two-sided mid (spread ≤ 0.10), else last trade if the market has traded. */
export function kalshiProbability(m: any): number | undefined {
  const bid = num(m?.yes_bid_dollars);
  const ask = num(m?.yes_ask_dollars);
  const last = num(m?.last_price_dollars);
  const vol = num(m?.volume_fp) ?? 0;
  const mid = pickProbability({ bid, ask, maxSpread: 0.1 });
  if (mid !== undefined) return mid;
  if (vol > 0 && last !== undefined && last > 0 && last < 1) return last;
  return undefined;
}

export function isTwoSided(m: any): boolean {
  const bid = num(m?.yes_bid_dollars);
  const ask = num(m?.yes_ask_dollars);
  return bid !== undefined && ask !== undefined && bid > 0 && ask < 1 && ask - bid <= 0.1;
}

export function isLiveKalshi(m: any, now: Date): boolean {
  if (!m || DEAD.has(String(m.status))) return false;
  if (m.result) return false;
  const ct = Date.parse(String(m.close_time ?? ''));
  return !Number.isFinite(ct) || ct > now.getTime();
}

/** '...-26DEC' → { year: 2026, month0: 11 } */
export function eventMonth(eventTicker: string): { year: number; month0: number } | undefined {
  const m = String(eventTicker).match(/-(\d{2})([A-Z]{3})$/);
  if (!m) return undefined;
  const month0 = monthIndex(m[2]);
  return month0 === undefined ? undefined : { year: 2000 + Number(m[1]), month0 };
}

export function toKalshiMarket(m: any, series: KalshiSeriesInfo, prob: number): PredictionMarket {
  const pm: PredictionMarket = {
    venue: 'kalshi',
    market_id: String(m.ticker),
    title: String(m.title ?? m.ticker),
    outcome: 'Yes',
    probability: round(prob, 4),
    url: `https://kalshi.com/markets/${series.ticker.toLowerCase()}`,
    category: 'gpu-prices',
    gpu_model: series.gpu_model,
    tradable: m.status === 'active',
    event_title: series.title,
  };
  const bid = num(m.yes_bid_dollars);
  const ask = num(m.yes_ask_dollars);
  if (bid !== undefined) pm.bid = bid;
  if (ask !== undefined) pm.ask = ask;
  const vol = num(m.volume_fp);
  if (vol !== undefined) pm.volume_usd = round(vol * (num(m.notional_value_dollars) ?? 1), 2);
  if (m.close_time) pm.close_time = String(m.close_time);
  if (m.yes_sub_title) pm.label = String(m.yes_sub_title);
  const strike = num(m.floor_strike);
  if (strike !== undefined) pm.strike = strike;
  return pm;
}

/** Pure: markets of all selected series → curve points + curated markets. */
export function buildKalshi(seriesMarkets: { series: KalshiSeriesInfo; markets: any[] }[], now: Date): { curve: CurvePoint[]; markets: PredictionMarket[] } {
  const curve: CurvePoint[] = [];
  const candidates: { pm: PredictionMarket; dist: number; expiry: string; gpu: string }[] = [];
  for (const { series, markets } of seriesMarkets) {
    const byEvent = new Map<string, any[]>();
    for (const m of markets) {
      if (!isLiveKalshi(m, now)) continue;
      const list = byEvent.get(m.event_ticker) ?? [];
      list.push(m);
      byEvent.set(m.event_ticker, list);
    }
    for (const [eventTicker, list] of byEvent) {
      const priced = list
        .filter((m) => m.strike_type === 'greater' || m.strike_type === 'greater_or_equal' || m.strike_type === undefined)
        .map((m) => ({ m, strike: num(m.floor_strike), prob: kalshiProbability(m) }))
        .filter((x): x is { m: any; strike: number; prob: number } => x.strike !== undefined && x.prob !== undefined);
      if (priced.length === 0) continue;
      const em = eventMonth(eventTicker);
      const expiry = em ? monthEndIso(em.year, em.month0) : String(list[0].expected_expiration_time ?? list[0].close_time ?? '').slice(0, 10);
      // market candidates: strike nearest 50%
      const best = [...priced].sort((a, b) => Math.abs(a.prob - 0.5) - Math.abs(b.prob - 0.5))[0];
      candidates.push({ pm: toKalshiMarket(best.m, series, best.prob), dist: Math.abs(best.prob - 0.5), expiry, gpu: series.gpu_model });

      if (series.kind !== 'monthly' || !em || priced.length < 2) continue;
      const med = impliedMedian(priced.map((x) => ({ strike: x.strike, prob_above: x.prob })));
      if (!med) continue;
      const twoSided = priced.filter((x) => isTwoSided(x.m)).length;
      curve.push({
        gpu_model: series.gpu_model,
        tenor: monthLabel(em.year, em.month0),
        expiry,
        days_out: daysOut(expiry, now),
        price: round(med.price, 4),
        kind: 'market_implied',
        source: 'kalshi (Ornn hourly)',
        venue: 'kalshi',
        confidence: med.bracketed && !med.clamped && twoSided >= 2 ? 'medium' : 'low',
        ladder: med.ladder,
      });
    }
  }
  // front-month per GPU first, then the rest by closeness to 50%
  candidates.sort((a, b) => a.expiry.localeCompare(b.expiry) || a.dist - b.dist);
  const markets: PredictionMarket[] = [];
  const seenGpu = new Set<string>();
  for (const c of candidates) {
    if (seenGpu.has(c.gpu)) continue;
    seenGpu.add(c.gpu);
    markets.push(c.pm);
  }
  for (const c of candidates) {
    if (markets.length >= MAX_MARKETS) break;
    if (!markets.includes(c.pm)) markets.push(c.pm);
  }
  curve.sort((a, b) => a.gpu_model.localeCompare(b.gpu_model) || a.days_out - b.days_out);
  return { curve, markets: markets.slice(0, MAX_MARKETS) };
}

/** Kalshi 429s carry no Retry-After and the bucket refills in ~3 s: wait it out a few times. */
async function getWith429Patience(ctx: FetchContext, url: string, tries = 4): Promise<any> {
  for (let i = 0; ; i++) {
    try {
      return await ctx.fetchJson(url);
    } catch (err) {
      if (i >= tries - 1 || !(err instanceof HttpError && err.status === 429) || ctx.signal?.aborted) throw err;
      await sleep(3000 + i * 1500, ctx.signal);
    }
  }
}

export const kalshiAdapter: Adapter = {
  id: 'kalshi',
  name: 'Kalshi',
  kind: 'prediction',
  async fetch(ctx: FetchContext) {
    const notes: string[] = [];
    const seriesBody = await getWith429Patience(ctx, `${KALSHI}/series?tags=Compute`);
    const series = selectGpuSeries(seriesBody);
    if (series.length === 0) throw new Error('no GPU series found under tag Compute');
    const seriesMarkets: { series: KalshiSeriesInfo; markets: any[] }[] = [];
    for (const s of series) {
      const markets: any[] = [];
      let cursor: string | undefined;
      try {
        for (let page = 0; page < 3; page++) {
          await sleep(Number(ctx.env.KALSHI_DELAY_MS ?? SPACING_MS), ctx.signal);
          const body = await getWith429Patience(ctx, `${KALSHI}/markets?series_ticker=${encodeURIComponent(s.ticker)}&limit=1000${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`);
          const list = Array.isArray(body?.markets) ? body.markets : [];
          markets.push(...list);
          cursor = body?.cursor || undefined;
          if (!cursor || list.length < 1000) break;
        }
      } catch (err) {
        if (ctx.signal?.aborted) throw err;
        notes.push(`${s.ticker}: ${(err as Error).message}`);
      }
      if (markets.length) seriesMarkets.push({ series: s, markets });
    }
    const out = buildKalshi(seriesMarkets, ctx.now);
    const live = seriesMarkets.reduce((n, x) => n + x.markets.filter((m) => isLiveKalshi(m, ctx.now)).length, 0);
    if (live > 0 && out.markets.length === 0) notes.push(`${live} live markets but none priced (inactive / empty books)`);
    return { ...out, notes };
  },
};
