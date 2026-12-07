// Polymarket (Gamma API, public). Docs: docs/research/prediction_markets.md
// Outputs:
//  (a) forward-curve points from monthly "<GPU> average rental price in <Month> <Year>" strike ladders
//      (tag `gpu-prices`, settled on the Ornn OCPI index) → kind 'market_implied'
//  (b) a curated prediction_markets list: front-month GPU price strike nearest 50% per GPU
//      + auto-discovered context markets (Nvidia, compute futures, capex, chips, data centers).
// Everything is auto-discovered by tag / keyword search; no market ids are hardcoded.
import type { Adapter, CurvePoint, FetchContext, PredictionMarket } from '../types.ts';
import { daysOut, monthEndIso, monthIndex, monthLabel, normalizeGpuModel, num, round } from '../normalize.ts';
import { impliedMedian, pickProbability } from '../ladder.ts';
import { sleep } from '../http.ts';

const GAMMA = 'https://gamma-api.polymarket.com';
export const LADDER_TAG = 'gpu-prices';
export const CONTEXT_TAGS = ['compute', 'nvidia'];
export const CONTEXT_QUERIES = ['capex guidance', 'nvidia', 'data center', 'chip export', 'gpu compute'];
export const MAX_MARKETS = 32; // + up to 8 from Kalshi ≈ 40 total
const MAX_PER_CATEGORY = 10;
const MIN_MARKET_VOLUME = 50; // USD; drops never-traded strikes

// ---------------------------------------------------------------- parsing helpers

function parseJsonArray(v: unknown): any[] {
  if (Array.isArray(v)) return v;
  if (typeof v === 'string') {
    try {
      const a = JSON.parse(v);
      return Array.isArray(a) ? a : [];
    } catch {
      return [];
    }
  }
  return [];
}

/** Yes-probability of a Gamma market: mid of bestBid/bestAsk (spread ≤ 0.10), else outcomePrices[0], else lastTradePrice. */
export function marketProbability(m: any): number | undefined {
  const prices = parseJsonArray(m?.outcomePrices).map((x) => num(x));
  return pickProbability({ bid: num(m?.bestBid), ask: num(m?.bestAsk), fallback: prices[0], last: num(m?.lastTradePrice) });
}

export function isLiveMarket(m: any): boolean {
  return m && m.active !== false && m.closed !== true && m.archived !== true;
}

export function strikeFromMarket(m: any): number | undefined {
  const s = `${m?.groupItemTitle ?? ''}`;
  const a = s.match(/above\s*\$\s*([\d.]+)/i) ?? String(m?.question ?? '').match(/above\s*\$\s*([\d.]+)/i);
  return a ? num(a[1]) : undefined;
}

export interface ParsedLadder {
  event_id: string;
  event_slug: string;
  title: string;
  gpu_model: string;
  year: number;
  month0: number;
  expiry: string; // month end, ISO date
  tenor: string;  // 'Jan 2027'
  liquidity?: number;
  volume?: number;
  rungs: { strike: number; prob: number; bid?: number; ask?: number; spread?: number; market: any }[];
}

/** Recognise a monthly average-rental-price ladder event; undefined otherwise. */
export function parseLadderEvent(ev: any): ParsedLadder | undefined {
  if (!ev || ev.closed === true) return undefined;
  const slug = String(ev.slug ?? '');
  const title = String(ev.title ?? '');
  let m = slug.match(/^([a-z0-9-]+?)-average-rental-price-in-([a-z]+)-(\d{4})$/);
  let gpuRaw: string | undefined;
  let monName: string | undefined;
  let yearStr: string | undefined;
  if (m) {
    [, gpuRaw, monName, yearStr] = m;
  } else {
    const t = title.match(/^(.+?)\s+average rental price in\s+([A-Za-z]+)\s+(\d{4})/i);
    if (!t) return undefined;
    [, gpuRaw, monName, yearStr] = t;
  }
  const gpu_model = normalizeGpuModel(gpuRaw.replace(/-/g, ' '));
  const month0 = monthIndex(monName);
  const year = Number(yearStr);
  if (!gpu_model || month0 === undefined || !Number.isFinite(year)) return undefined;
  const rungs: ParsedLadder['rungs'] = [];
  for (const mk of Array.isArray(ev.markets) ? ev.markets : []) {
    if (!isLiveMarket(mk)) continue;
    const strike = strikeFromMarket(mk);
    const prob = marketProbability(mk);
    if (strike === undefined || prob === undefined) continue;
    const bid = num(mk.bestBid);
    const ask = num(mk.bestAsk);
    rungs.push({ strike, prob, bid, ask, spread: bid !== undefined && ask !== undefined ? ask - bid : num(mk.spread), market: mk });
  }
  if (rungs.length === 0) return undefined;
  rungs.sort((a, b) => a.strike - b.strike);
  return {
    event_id: String(ev.id),
    event_slug: slug,
    title,
    gpu_model,
    year,
    month0,
    expiry: monthEndIso(year, month0),
    tenor: monthLabel(year, month0),
    liquidity: num(ev.liquidity),
    volume: num(ev.volume),
    rungs,
  };
}

/** Ladder → market-implied CurvePoint (median where P(above)=0.5). */
export function ladderToCurvePoint(l: ParsedLadder, now: Date): CurvePoint | undefined {
  const med = impliedMedian(l.rungs.map((r) => ({ strike: r.strike, prob_above: r.prob })));
  if (!med) return undefined;
  let confidence: CurvePoint['confidence'];
  if (!med.bracketed || med.clamped) confidence = 'low';
  else {
    // the two rungs around the crossing
    const lo = [...l.rungs].reverse().find((r) => r.strike <= med.price);
    const hi = l.rungs.find((r) => r.strike >= med.price);
    const tight = [lo, hi].every((r) => r && r.spread !== undefined && r.spread <= 0.04);
    confidence = tight && l.rungs.length >= 4 && (l.liquidity ?? 0) >= 10_000 ? 'high' : 'medium';
  }
  return {
    gpu_model: l.gpu_model,
    tenor: l.tenor,
    expiry: l.expiry,
    days_out: daysOut(l.expiry, now),
    price: round(med.price, 4),
    kind: 'market_implied',
    source: 'polymarket (Ornn OCPI)',
    venue: 'polymarket',
    confidence,
    ladder: med.ladder,
  };
}

// ---------------------------------------------------------------- context relevance

const EXCLUDE = [
  /updown|up-or-down|up or down/,
  /divorce|affair|arrest|criminally|charged|married|girlfriend|post again|post-again/,
  /join(s)? (anthropic|openai|spacex|a new company)|found a new company|resign|removal|removed|out as|named nvidia ceo|national security committee/,
  /\bfine[sd]?\b|lawsuit|doj /,
];

const RULES: Array<{ re: RegExp; weight: number; category: string }> = [
  { re: /compute futures|gpu compute|gpu rental|rental price|ornn|\bh100\b|\bh200\b|\bb200\b|\bb300\b/, weight: 10, category: 'ai-compute' },
  { re: /capex/, weight: 8, category: 'capex' },
  { re: /\bamd\b|advanced micro devices|broadcom|tsmc|avgo/, weight: 5, category: 'chips' },
  { re: /data ?center revenue|nvidia'?s? market cap|nvda close|nvda (above|below)|nvidia.*revenue|nvidia.*guidance|nvidia below/, weight: 8, category: 'nvidia' },
  { re: /china ai.?chip|blackwell|export.?control|chip export|ai chip|\bchips?\b|rubin|semiconductor/, weight: 7, category: 'chips' },
  { re: /token price|token usage/, weight: 5, category: 'ai-compute' },
  { re: /data ?center|datacenter|moratorium/, weight: 5, category: 'datacenter' },
  { re: /nvidia|nvda/, weight: 3, category: 'nvidia' },
];

/** Relevance of a context event (0 = drop) and its category. */
export function scoreContextEvent(ev: any): { score: number; category: string } | undefined {
  const text = `${String(ev?.slug ?? '').replace(/-/g, ' ')} ${String(ev?.title ?? '')}`.toLowerCase();
  if (EXCLUDE.some((re) => re.test(text))) return undefined;
  const tags: string[] = (Array.isArray(ev?.tags) ? ev.tags : []).map((t: any) => String(t?.slug ?? '').toLowerCase());
  if (tags.includes(LADDER_TAG) || tags.includes('ornn') || /average rental price|gpu rental prices/.test(text)) return undefined; // covered by ladders
  for (const r of RULES) {
    if (r.re.test(text)) {
      const vol = num(ev?.volume) ?? 0;
      return { score: r.weight * 10 + Math.log10(1 + vol), category: r.category };
    }
  }
  return undefined;
}

export function toPredictionMarket(ev: any, mk: any, category: string, extra: Partial<PredictionMarket> = {}): PredictionMarket | undefined {
  const probability = marketProbability(mk);
  if (probability === undefined) return undefined;
  const outcomes = parseJsonArray(mk.outcomes);
  const pm: PredictionMarket = {
    venue: 'polymarket',
    market_id: String(mk.id),
    title: String(mk.question ?? ev?.title ?? ''),
    outcome: String(outcomes[0] ?? 'Yes'),
    probability: round(probability, 4),
    url: `https://polymarket.com/event/${ev?.slug ?? mk.slug ?? ''}`,
    category,
  };
  const bid = num(mk.bestBid);
  const ask = num(mk.bestAsk);
  if (bid !== undefined) pm.bid = bid;
  if (ask !== undefined) pm.ask = ask;
  const vol = num(mk.volumeNum) ?? num(mk.volume);
  if (vol !== undefined) pm.volume_usd = round(vol, 2);
  const liq = num(mk.liquidityNum) ?? num(mk.liquidity);
  if (liq !== undefined) pm.liquidity_usd = round(liq, 2);
  const end = mk.endDate ?? ev?.endDate;
  if (end) pm.close_time = String(end);
  if (ev?.title) pm.event_title = String(ev.title);
  if (mk.groupItemTitle) pm.label = String(mk.groupItemTitle);
  const chg = num(mk.oneDayPriceChange);
  if (chg !== undefined) pm.one_day_change = chg;
  return { ...pm, ...extra };
}

/** Pick ≤ `max` informative markets of an event: nearest 50% and highest volume. */
export function pickEventMarkets(ev: any, max = 2): any[] {
  const live = (Array.isArray(ev?.markets) ? ev.markets : [])
    .filter(isLiveMarket)
    .map((m: any) => ({ m, p: marketProbability(m), v: num(m.volumeNum) ?? num(m.volume) ?? 0 }))
    .filter((x: any) => x.p !== undefined && x.p >= 0.01 && x.p <= 0.99 && x.v >= MIN_MARKET_VOLUME);
  if (live.length <= max) return live.map((x: any) => x.m);
  const byMid = [...live].sort((a: any, b: any) => Math.abs(a.p - 0.5) - Math.abs(b.p - 0.5));
  const byVol = [...live].sort((a: any, b: any) => b.v - a.v);
  const picked: any[] = [];
  for (const x of [byMid[0], byVol[0], ...byMid.slice(1)]) {
    if (picked.length >= max) break;
    if (!picked.includes(x.m)) picked.push(x.m);
  }
  return picked;
}

/** Pure: build curve points + curated markets from fetched events. */
export function buildPolymarket(ladderEvents: any[], contextEvents: any[], now: Date): { curve: CurvePoint[]; markets: PredictionMarket[] } {
  // (a) ladders
  const ladders = new Map<string, ParsedLadder>();
  for (const ev of ladderEvents) {
    const l = parseLadderEvent(ev);
    if (!l) continue;
    const key = `${l.gpu_model}|${l.expiry}`;
    const prev = ladders.get(key);
    if (!prev || (l.volume ?? 0) > (prev.volume ?? 0)) ladders.set(key, l);
  }
  const curve: CurvePoint[] = [];
  for (const l of ladders.values()) {
    const p = ladderToCurvePoint(l, now);
    if (p) curve.push(p);
  }
  curve.sort((a, b) => a.gpu_model.localeCompare(b.gpu_model) || a.days_out - b.days_out);

  // (b1) GPU price markets: front month per GPU, strike nearest 50%
  const markets: PredictionMarket[] = [];
  const front = new Map<string, ParsedLadder>();
  for (const l of ladders.values()) {
    if (Date.parse(`${l.expiry}T23:59:59Z`) < now.getTime()) continue;
    const prev = front.get(l.gpu_model);
    if (!prev || l.expiry < prev.expiry) front.set(l.gpu_model, l);
  }
  for (const l of [...front.values()].sort((a, b) => a.gpu_model.localeCompare(b.gpu_model))) {
    const r = [...l.rungs].sort((a, b) => Math.abs(a.prob - 0.5) - Math.abs(b.prob - 0.5))[0];
    const ev = ladderEvents.find((e) => String(e.id) === l.event_id);
    const pm = r && toPredictionMarket(ev, r.market, 'gpu-prices', { gpu_model: l.gpu_model, strike: r.strike });
    if (pm) markets.push(pm);
  }

  // (b2) context markets
  const seen = new Set<string>(ladderEvents.map((e) => String(e?.id)));
  const scored: { ev: any; score: number; category: string }[] = [];
  for (const ev of contextEvents) {
    const id = String(ev?.id);
    if (!ev || seen.has(id) || ev.closed === true || ev.active === false) continue;
    seen.add(id);
    const s = scoreContextEvent(ev);
    if (s) scored.push({ ev, ...s });
  }
  scored.sort((a, b) => b.score - a.score);
  const perCat = new Map<string, number>();
  for (const { ev, category } of scored) {
    if (markets.length >= MAX_MARKETS) break;
    const used = perCat.get(category) ?? 0;
    if (used >= MAX_PER_CATEGORY) continue;
    for (const mk of pickEventMarkets(ev, 2)) {
      if (markets.length >= MAX_MARKETS || (perCat.get(category) ?? 0) >= MAX_PER_CATEGORY) break;
      const pm = toPredictionMarket(ev, mk, category);
      if (!pm) continue;
      markets.push(pm);
      perCat.set(category, (perCat.get(category) ?? 0) + 1);
    }
  }
  return { curve, markets };
}

// ---------------------------------------------------------------- fetching

async function fetchTagEvents(ctx: FetchContext, tag: string, maxPages = 10): Promise<any[]> {
  const out: any[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < maxPages; page++) {
    const url = `${GAMMA}/events/keyset?tag_slug=${encodeURIComponent(tag)}&closed=false&limit=100${cursor ? `&after_cursor=${encodeURIComponent(cursor)}` : ''}`;
    const body = await ctx.fetchJson(url);
    const events = Array.isArray(body) ? body : Array.isArray(body?.events) ? body.events : [];
    out.push(...events);
    cursor = body?.next_cursor;
    if (!cursor || events.length === 0) break;
  }
  return out;
}

async function fetchTagEventsFallback(ctx: FetchContext, tag: string): Promise<any[]> {
  try {
    return await fetchTagEvents(ctx, tag);
  } catch (err) {
    if (ctx.signal?.aborted) throw err;
    const body = await ctx.fetchJson(`${GAMMA}/events?tag_slug=${encodeURIComponent(tag)}&active=true&closed=false&limit=100`);
    return Array.isArray(body) ? body : [];
  }
}

async function search(ctx: FetchContext, q: string): Promise<any[]> {
  const body = await ctx.fetchJson(`${GAMMA}/public-search?q=${encodeURIComponent(q)}&limit_per_type=25&events_status=active`);
  return Array.isArray(body?.events) ? body.events.filter((e: any) => e && e.closed !== true) : [];
}

export const polymarketAdapter: Adapter = {
  id: 'polymarket',
  name: 'Polymarket',
  kind: 'prediction',
  async fetch(ctx: FetchContext) {
    const notes: string[] = [];
    let ladderEvents: any[] = [];
    try {
      ladderEvents = await fetchTagEventsFallback(ctx, LADDER_TAG);
    } catch (err) {
      if (ctx.signal?.aborted) throw err;
      notes.push(`tag ${LADDER_TAG}: ${(err as Error).message}`);
    }
    if (!ladderEvents.some((e) => parseLadderEvent(e))) {
      // keyword fallback if the tag disappears or was renamed
      for (const q of ['average rental price', 'h100 rental price']) {
        try {
          ladderEvents.push(...(await search(ctx, q)));
        } catch (err) {
          if (ctx.signal?.aborted) throw err;
          notes.push(`search "${q}": ${(err as Error).message}`);
        }
      }
    }
    const contextEvents: any[] = [];
    for (const tag of CONTEXT_TAGS) {
      try {
        contextEvents.push(...(await fetchTagEventsFallback(ctx, tag)));
      } catch (err) {
        if (ctx.signal?.aborted) throw err;
        notes.push(`tag ${tag}: ${(err as Error).message}`);
      }
    }
    for (const q of CONTEXT_QUERIES) {
      try {
        await sleep(Number(ctx.env.POLYMARKET_DELAY_MS ?? 100), ctx.signal);
        contextEvents.push(...(await search(ctx, q)));
      } catch (err) {
        if (ctx.signal?.aborted) throw err;
        notes.push(`search "${q}": ${(err as Error).message}`);
      }
    }
    const { curve, markets } = buildPolymarket(ladderEvents, contextEvents, ctx.now);
    if (curve.length === 0 && markets.length === 0) throw new Error(`no markets parsed${notes.length ? `: ${notes[0]}` : ''}`);
    return { curve, markets, notes };
  },
};
