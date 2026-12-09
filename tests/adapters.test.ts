import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fakeCtx, fixture, localFixture } from './helpers.ts';
import { buildVastQuery, parseVastOffers, vastAdapter, VAST_GPUS } from '../collector/adapters/vast.ts';
import { parseRunpod, runpodAdapter } from '../collector/adapters/runpod.ts';
import {
  buildPolymarket, ladderToCurvePoint, marketProbability, parseLadderEvent, polymarketAdapter, scoreContextEvent, strikeFromMarket,
} from '../collector/adapters/polymarket.ts';
import { buildKalshi, eventMonth, kalshiAdapter, kalshiProbability, selectGpuSeries } from '../collector/adapters/kalshi.ts';
import { buildSiliconCurve, parseForwardTable, parseIndexPage, silicondataAdapter } from '../collector/adapters/silicondata.ts';
import { parseSfWindows, sfcomputeAdapter } from '../collector/adapters/sfcompute.ts';
import { lambdaAdapter, parseLambda } from '../collector/adapters/lambda.ts';
import { parsePrimeIntellect, primeintellectAdapter } from '../collector/adapters/primeintellect.ts';
import { ADAPTERS } from '../collector/adapters/registry.ts';

const NOW = new Date('2026-12-07T21:00:00Z');

// ------------------------------------------------------------------ vast
test('vast: per-GPU price = dph_total / num_gpus, region from geolocation', () => {
  const fx = fixture('vast.json');
  const rows = parseVastOffers(fx, 'on_demand');
  assert.equal(rows.length, fx.offers.length);
  for (const [i, r] of rows.entries()) {
    const o = fx.offers[i];
    assert.equal(r.gpu_model, 'H100');
    assert.equal(r.gpu_count, o.num_gpus);
    assert.ok(Math.abs(r.price_per_gpu_hour - o.dph_total / o.num_gpus) < 1e-4);
    assert.equal(r.region, 'IN');
    assert.equal(r.contract, 'on_demand');
  }
  assert.equal(parseVastOffers({ offers: [{ gpu_name: 'H100 SXM', num_gpus: 0, dph_total: 1 }] }, 'on_demand').length, 0);
  assert.equal(parseVastOffers({}, 'interruptible').length, 0);
});

test('vast: query encodes type and gpu_name', () => {
  const q = JSON.parse(decodeURIComponent(buildVastQuery('H100 SXM', 'bid').split('?q=')[1]));
  assert.deepEqual(q.gpu_name, { eq: 'H100 SXM' });
  assert.equal(q.type, 'bid');
  assert.deepEqual(q.order, [['dph_total', 'asc']]);
});

test('vast adapter: queries every model sequentially, bid → interruptible, tolerates partial failures', async () => {
  const fx = fixture('vast.json');
  let n = 0;
  const ctx = fakeCtx([[/bundles/, (url) => {
    n++;
    if (n === 2) throw new Error('HTTP 429');
    return fx;
  }]]);
  const r = await vastAdapter.fetch(ctx);
  const expectedCalls = VAST_GPUS.reduce((s, g) => s + (g.bid ? 2 : 1), 0);
  assert.equal(ctx.calls.length, expectedCalls);
  assert.ok(r.prices!.some((p) => p.contract === 'interruptible'));
  assert.equal(r.notes!.length, 1);
});

// ------------------------------------------------------------------ runpod
test('runpod: secure + community list prices → on_demand, null spot ignored', () => {
  const rows = parseRunpod(fixture('runpod.json'));
  const h100 = rows.filter((r) => r.gpu_model === 'H100' && r.gpu_variant === 'H100 SXM');
  assert.deepEqual(h100.map((r) => r.price_per_gpu_hour).sort(), [2.69, 4.39]);
  assert.ok(rows.every((r) => r.contract === 'on_demand'));
  assert.ok(rows.some((r) => r.gpu_model === 'B200'));
  assert.ok(rows.some((r) => r.gpu_model === 'A100'));
  // H200 NVL: community $0.50 with no stock anywhere is a placeholder → dropped; its secure list price stays
  const h200 = rows.filter((r) => r.gpu_model === 'H200');
  assert.equal(h200.length, 3);
  assert.ok(!h200.some((r) => r.price_per_gpu_hour === 0.5));
  assert.ok(h200.some((r) => r.gpu_variant === 'H200 NVL' && r.price_per_gpu_hour === 3.79));
});

test('runpod: zero prices and sub-25%-of-secure community prices are dropped', () => {
  const rows = parseRunpod({ data: { gpuTypes: [
    { id: 'NVIDIA H100 80GB HBM3', displayName: 'H100 SXM', securePrice: 4, communityPrice: 0, lowestPrice: { stockStatus: 'High', uninterruptablePrice: 4 } },
    { id: 'NVIDIA A100-SXM4-80GB', displayName: 'A100 SXM', securePrice: 2, communityPrice: 0.3, lowestPrice: { stockStatus: 'Low', uninterruptablePrice: 0.3 } },
  ] } });
  assert.deepEqual(rows.map((r) => `${r.gpu_model}:${r.price_per_gpu_hour}`), ['H100:4', 'A100:2']);
});

test('runpod adapter: POSTs GraphQL', async () => {
  let method: string | undefined;
  const ctx = fakeCtx([['runpod.io/graphql', (_u, init) => { method = init?.method; return fixture('runpod.json'); }]]);
  const r = await runpodAdapter.fetch(ctx);
  assert.equal(method, 'POST');
  assert.equal(r.prices!.length, 13);
});

// ------------------------------------------------------------------ polymarket
function ladderEvent(gpu: string, month: string, year: number, rungs: Array<[number, number, number]>, extra: any = {}) {
  return {
    id: `${gpu}-${month}-${year}`,
    slug: `${gpu}-average-rental-price-in-${month}-${year}`,
    title: `${gpu.toUpperCase()} average rental price in ${month} ${year}?`,
    closed: false,
    active: true,
    liquidity: 500000,
    volume: 1_000_000,
    tags: [{ slug: 'gpu-prices' }],
    markets: rungs.map(([strike, bid, ask], i) => ({
      id: `${gpu}-${month}-${i}`,
      question: `Will the average Ornn ${gpu.toUpperCase()} rental price in ${month} ${year} be above $${strike.toFixed(2)}?`,
      groupItemTitle: `Above $${strike.toFixed(2)}`,
      outcomes: '["Yes", "No"]',
      outcomePrices: JSON.stringify([String((bid + ask) / 2), String(1 - (bid + ask) / 2)]),
      bestBid: bid, bestAsk: ask, active: true, closed: false, volumeNum: 10000, liquidityNum: 5000,
      endDate: '2027-02-01T04:59:00Z',
    })),
    ...extra,
  };
}

test('polymarket: probability from tight mid, else outcomePrices', () => {
  assert.equal(marketProbability({ bestBid: 0.51, bestAsk: 0.52, outcomePrices: '["0.6","0.4"]' }), 0.515);
  assert.equal(marketProbability({ bestBid: 0.1, bestAsk: 0.9, outcomePrices: '["0.6","0.4"]' }), 0.6);
  assert.equal(strikeFromMarket({ groupItemTitle: 'Above $2.90' }), 2.9);
  assert.equal(strikeFromMarket({ groupItemTitle: '', question: 'be above $3.70?' }), 3.7);
});

test('polymarket: parses recorded H100 event fixture (all strikes < 50% → clamped, low confidence)', () => {
  const ev = fixture('polymarket_event_h100.json');
  const l = parseLadderEvent(ev)!;
  assert.equal(l.gpu_model, 'H100');
  assert.equal(l.expiry, '2027-01-31');
  assert.equal(l.tenor, 'Jan 2027');
  assert.equal(l.rungs.length, 5);
  assert.deepEqual(l.rungs.map((r) => r.strike), [3.3, 3.4, 3.5, 3.6, 3.7]);
  const p = ladderToCurvePoint(l, NOW)!;
  assert.equal(p.kind, 'market_implied');
  assert.equal(p.price, 3.3);
  assert.equal(p.confidence, 'low');
  assert.equal(p.days_out, 54); // 2026-12-07T21:00Z → 2027-01-31
  for (let i = 1; i < p.ladder!.length; i++) assert.ok(p.ladder![i].prob_above <= p.ladder![i - 1].prob_above);
});

test('polymarket: search fixture events are recognised as ladders', () => {
  const s = fixture('polymarket_search.json');
  const ls = s.events.map((e: any) => parseLadderEvent(e)).filter(Boolean);
  assert.equal(ls.length, 2);
  assert.deepEqual(ls.map((l: any) => l.expiry), ['2026-12-31', '2027-01-31']);
});

test('polymarket: full ladder → bracketed implied median, high confidence', () => {
  const ev = ladderEvent('h100', 'january', 2027, [[2.3, 0.9, 0.92], [2.5, 0.81, 0.83], [2.7, 0.69, 0.71], [2.8, 0.61, 0.63], [2.9, 0.51, 0.53], [3.0, 0.45, 0.47], [3.2, 0.28, 0.3], [3.5, 0.15, 0.17]]);
  const p = ladderToCurvePoint(parseLadderEvent(ev)!, NOW)!;
  assert.ok(Math.abs(p.price - 2.9333) < 1e-3);
  assert.equal(p.confidence, 'high');
  assert.equal(p.expiry, '2027-01-31');
});

test('polymarket: buildPolymarket → curve per GPU×month + front-month markets + context, capped & filtered', () => {
  const ladders = [
    ladderEvent('h100', 'december', 2026, [[2.8, 0.7, 0.72], [3.0, 0.4, 0.42]]),
    ladderEvent('h100', 'january', 2027, [[2.8, 0.6, 0.62], [3.0, 0.45, 0.47]]),
    ladderEvent('b200', 'december', 2026, [[8.0, 0.8, 0.82], [9.0, 0.3, 0.32]]),
    { id: 'legacy', slug: 'gpu-rental-prices-h100-end-of-december-2026', title: 'H100 end of December', markets: [], tags: [{ slug: 'gpu-prices' }] },
  ];
  const ctxEvents = [
    { id: 'c1', slug: 'gpu-compute-futures-traded-in-the-us-by', title: 'GPU compute futures trading in the US by…?', volume: 365000, tags: [{ slug: 'compute' }],
      markets: [
        { id: 'm1', question: 'by Dec 31?', bestBid: 0.003, bestAsk: 0.005, outcomePrices: '["0.004","0.996"]', volumeNum: 1000, active: true },
        { id: 'm2', question: 'by Mar 31?', bestBid: 0.54, bestAsk: 0.56, volumeNum: 200000, active: true },
        { id: 'm3', question: 'by Jun 30?', bestBid: 0.66, bestAsk: 0.68, volumeNum: 100000, active: true },
      ] },
    { id: 'c2', slug: 'nvda-updown-dec-8', title: 'NVDA up or down', volume: 9e6, markets: [{ id: 'x', bestBid: 0.5, bestAsk: 0.51, volumeNum: 1e6 }] },
    { id: 'c3', slug: 'jensen-huang-divorce-in-2026', title: 'Jensen Huang divorce', volume: 9e6, markets: [{ id: 'y', bestBid: 0.1, bestAsk: 0.11, volumeNum: 1e6 }] },
    { id: 'c4', slug: 'amazon-2027-capex-guidance-above', title: 'Amazon 2027 capex guidance', volume: 5000, markets: [{ id: 'z', bestBid: 0.5, bestAsk: 0.52, volumeNum: 4000 }] },
    { id: 'c1', slug: 'gpu-compute-futures-traded-in-the-us-by', title: 'dup', volume: 1, markets: [] },
  ];
  const { curve, markets } = buildPolymarket(ladders, ctxEvents, NOW);
  assert.equal(curve.length, 3);
  assert.deepEqual(curve.map((c) => `${c.gpu_model} ${c.tenor}`), ['B200 Dec 2026', 'H100 Dec 2026', 'H100 Jan 2027']);
  const gpuMarkets = markets.filter((m) => m.category === 'gpu-prices');
  assert.equal(gpuMarkets.length, 2); // front month per GPU
  assert.ok(gpuMarkets.every((m) => /december 2026/i.test(m.title)));
  assert.ok(markets.some((m) => m.market_id === 'm2' && m.category === 'ai-compute'));
  assert.ok(!markets.some((m) => m.market_id === 'm1'), 'near-certain market dropped');
  assert.ok(!markets.some((m) => m.market_id === 'x' || m.market_id === 'y'), 'noise excluded');
  assert.ok(markets.some((m) => m.market_id === 'z' && m.category === 'capex'));
  assert.ok(markets.length <= 40);
  assert.ok(markets.every((m) => m.url.startsWith('https://polymarket.com/event/')));
});

test('polymarket: context scoring', () => {
  assert.equal(scoreContextEvent({ slug: 'nvda-updown-15m', title: 'NVDA Up or Down' }), undefined);
  assert.equal(scoreContextEvent({ slug: 'h100-average-rental-price-in-may-2027', title: 'x', tags: [{ slug: 'gpu-prices' }] }), undefined);
  assert.equal(scoreContextEvent({ slug: 'nvidia-resumes-china-ai-chip-shipments-by', title: 'NVIDIA resumes China AI-chip shipments' })?.category, 'chips');
  assert.equal(scoreContextEvent({ slug: 'will-advanced-micro-devices-amd-q4-data-center-revenue-be-above', title: 'AMD DC revenue' })?.category, 'chips');
  assert.equal(scoreContextEvent({ slug: 'random-sports-event', title: 'Who wins?' }), undefined);
});

test('polymarket adapter: discovers via tag + search with a fake ctx', async () => {
  const ladder = ladderEvent('h200', 'january', 2027, [[5.5, 0.7, 0.72], [6.0, 0.4, 0.42]]);
  const ctx = fakeCtx([
    ['tag_slug=gpu-prices', () => ({ events: [ladder] })],
    ['tag_slug=', () => ({ events: [] })],
    ['public-search', () => fixture('polymarket_search.json')],
  ]);
  const r = await polymarketAdapter.fetch(ctx);
  assert.equal(r.curve!.length, 1);
  assert.equal(r.curve![0].gpu_model, 'H200');
  assert.ok(r.markets!.length >= 1);
  assert.ok(ctx.calls.some((u) => u.includes('/events/keyset?tag_slug=gpu-prices')));
});

// ------------------------------------------------------------------ kalshi
test('kalshi: selects GPU price series from Compute tag', () => {
  const s = selectGpuSeries(fixture('kalshi_series.json'));
  const tickers = s.map((x) => x.ticker).sort();
  assert.deepEqual(tickers, ['KXA100MS', 'KXB200MS', 'KXH100MAX', 'KXH100MS', 'KXH200MAX', 'KXH200MS', 'KXRTX5090MS']);
  assert.equal(s.find((x) => x.ticker === 'KXRTX5090MS')!.gpu_model, 'RTX 5090');
  assert.equal(s.find((x) => x.ticker === 'KXH100MS')!.kind, 'monthly');
  assert.equal(selectGpuSeries({ series: [{ ticker: 'KXTESTB200' }, { ticker: 'KXDDR5MS' }] }).length, 0);
});

test('kalshi: probability uses *_dollars; inactive placeholder quotes fall back to traded last price', () => {
  const ms = fixture('kalshi_markets.json').markets;
  const byT = Object.fromEntries(ms.map((m: any) => [m.ticker, m]));
  assert.equal(kalshiProbability(byT['KXH100MS-27AUG-4.000']), 0.2);
  assert.equal(kalshiProbability(byT['KXH100MS-27AUG-2.500']), 0.59);
  assert.equal(kalshiProbability(byT['KXH100MS-27AUG-3.000']), undefined); // never traded
  assert.ok(Math.abs(kalshiProbability({ yes_bid_dollars: '0.4000', yes_ask_dollars: '0.4400', volume_fp: '0' })! - 0.42) < 1e-9);
  assert.deepEqual(eventMonth('KXH100MS-26DEC'), { year: 2026, month0: 11 });
});

test('kalshi: ladder from recorded markets → low-confidence market_implied point', () => {
  const series = selectGpuSeries(fixture('kalshi_series.json')).find((s) => s.ticker === 'KXH100MS')!;
  const { curve, markets } = buildKalshi([{ series, markets: fixture('kalshi_markets.json').markets }], NOW);
  assert.equal(curve.length, 1);
  const p = curve[0];
  assert.equal(p.gpu_model, 'H100');
  assert.equal(p.tenor, 'Aug 2027');
  assert.equal(p.expiry, '2027-08-31');
  assert.equal(p.kind, 'market_implied');
  assert.equal(p.confidence, 'low');
  // 2.50 @ 0.59, 4.00 @ 0.20 → 2.5 + 0.09/0.39*1.5
  assert.ok(Math.abs(p.price - 2.8462) < 1e-3, String(p.price));
  assert.equal(markets.length, 1);
  assert.equal(markets[0].venue, 'kalshi');
  assert.equal(markets[0].tradable, false);
});

test('kalshi: settled/closed markets are dropped; empty input tolerated', () => {
  const series = { ticker: 'KXH100MS', gpu_model: 'H100', kind: 'monthly' as const, title: 'H100' };
  const m = { ticker: 'KXH100MS-26NOV-3.000', event_ticker: 'KXH100MS-26NOV', status: 'finalized', result: 'yes', floor_strike: 3, strike_type: 'greater', last_price_dollars: '0.99', volume_fp: '100' };
  assert.deepEqual(buildKalshi([{ series, markets: [m] }], NOW), { curve: [], markets: [] });
  assert.deepEqual(buildKalshi([], NOW), { curve: [], markets: [] });
});

test('kalshi adapter: fetches series then markets without status filter', async () => {
  const ctx = fakeCtx([
    ['/series?tags=Compute', () => fixture('kalshi_series.json')],
    ['/markets?series_ticker=KXH100MS', () => ({ markets: fixture('kalshi_markets.json').markets, cursor: '' })],
    ['/markets?series_ticker=', () => ({ markets: [], cursor: '' })],
  ]);
  const r = await kalshiAdapter.fetch(ctx);
  assert.ok(ctx.calls.filter((u) => u.includes('/markets?')).every((u) => !u.includes('status=')));
  assert.equal(r.curve!.length, 1);
});

// ------------------------------------------------------------------ silicondata
test('silicondata: parses RSC index payload (ignores stale FAQ prose) and forward table', () => {
  const ix = parseIndexPage(localFixture('silicondata_index_h100.html'));
  assert.deepEqual(ix.map((x) => [x.key, x.gpu_model, x.segment, x.value]), [['h100-neo', 'H100', 'neo', 3.18], ['h100-hs', 'H100', 'hs', 7.02]]);
  assert.equal(ix[0].asOf, '2026-12-07');
  const fc = parseForwardTable(localFixture('silicondata_forward_h100.html'));
  assert.equal(fc.gpu_model, 'H100');
  assert.equal(fc.rows.length, 7);
  assert.deepEqual(fc.rows[1], { term_months: 1, term_rate: 3.08, forward_rate: 3.16 });
  const curve = buildSiliconCurve(ix, [fc], NOW);
  assert.equal(curve.filter((c) => c.days_out === 0).length, 1); // neo index only, hyperscaler excluded
  assert.equal(curve.length, 7);
  assert.ok(curve.every((c) => c.kind === 'index'));
  assert.equal(curve.find((c) => c.tenor === '6M')!.price, 2.99);
});

test('silicondata: opt-in only', async () => {
  assert.match(silicondataAdapter.skip!({})!, /opt-in: set SILICONDATA_SCRAPE=1/);
  assert.equal(silicondataAdapter.skip!({ SILICONDATA_SCRAPE: '1' }), undefined);
  const ctx = fakeCtx([
    ['silicon-index/h100', () => localFixture('silicondata_index_h100.html')],
    ['silicon-index/', () => '<html></html>'],
    ['forward-curve?gpu=h100', () => localFixture('silicondata_forward_h100.html')],
    ['forward-curve', () => '<html></html>'],
  ], { SILICONDATA_SCRAPE: '1' });
  const r = await silicondataAdapter.fetch(ctx);
  assert.equal(r.curve!.length, 7);
});

// ------------------------------------------------------------------ key-gated (documented shapes, unverified)
test('sfcompute: windows (docs example) → per-GPU term price + term_quote point', () => {
  const { prices, curve } = parseSfWindows(fixture('sfcompute.json').docs_example_windows, 'H100', new Date('2026-04-01T00:00:00Z'));
  assert.equal(prices.length, 1);
  assert.equal(prices[0].price_per_gpu_hour, 2.1775); // 17.42 / 8
  assert.equal(prices[0].contract, 'term');
  assert.equal(prices[0].term_days, 7);
  assert.equal(prices[0].gpu_count, 16);
  assert.equal(curve[0].kind, 'term_quote');
  assert.equal(sfcomputeAdapter.skip!({}), 'no SFCOMPUTE_TOKEN (optional)');
});

test('lambda: instance types → per-GPU on_demand price', () => {
  const body = structuredClone(fixture('lambda.json').expected_shape_unverified);
  assert.equal(parseLambda(body).length, 0); // price null in the docs example
  body.data.gpu_8x_h100_sxm5.instance_type.price_cents_per_hour = 2392;
  const rows = parseLambda(body);
  assert.equal(rows[0].gpu_model, 'H100');
  assert.equal(rows[0].price_per_gpu_hour, 2.99);
  assert.equal(rows[0].region, 'us-east-1');
  assert.ok(lambdaAdapter.skip!({}));
});

test('primeintellect: availability items → prices', () => {
  const rows = parsePrimeIntellect(fixture('primeintellect.json').docs_example_gpus);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].gpu_model, 'H100');
  assert.equal(rows[0].price_per_gpu_hour, 2.69);
  assert.equal(rows[0].provider, 'primeintellect/runpod');
  assert.ok(primeintellectAdapter.skip!({}));
  assert.equal(primeintellectAdapter.skip!({ PRIME_INTELLECT_API_KEY: 'k' }), undefined);
});

test('registry: unique ids, required shape', () => {
  const ids = ADAPTERS.map((a) => a.id);
  assert.equal(new Set(ids).size, ids.length);
  for (const a of ADAPTERS) {
    assert.ok(a.name && typeof a.fetch === 'function');
    assert.ok(a.kind === 'marketplace' || a.kind === 'prediction');
  }
});

test('sfcompute: asks only, short blocks kept off the curve, weekly buckets', () => {
  const now = new Date('2026-12-09T00:00:00Z');
  const t = (d: number, h = 0) => Math.floor(now.getTime() / 1000) + d * 86400 + h * 3600;
  const win = (start: number, hours: number, ask?: number, bid?: number) => ({
    instance_sku: 'sku', start_at: start, end_at: start + hours * 3600, duration_hours: hours,
    best_ask: ask === undefined ? null : { dollars_per_node_hour: ask, allocation_schedule_delta: [{ node_count: 1 }] },
    best_bid: bid === undefined ? null : { dollars_per_node_hour: bid },
  });
  const body = { data: [
    win(t(1), 1, 8),          // 1-hour block at $1/GPU-hr: priced, but NOT on the curve
    win(t(1), 72, 20),        // 3-day block, week 0: $2.50
    win(t(2), 48, 22),        // week 0, pricier: ignored for curve
    win(t(3), 24, undefined, 9), // bid-only: not priced at all
    win(t(9), 168, 18),       // week 1: $2.25
  ] };
  const { prices, curve, bidOnly } = parseSfWindows(body, 'H100', now);
  assert.equal(bidOnly, 1);
  assert.equal(prices.length, 4);
  assert.ok(prices.every((p) => p.price_per_gpu_hour >= 1));
  assert.deepEqual(curve.map((c) => c.price), [2.5, 2.25]);
  assert.match(curve[0].tenor, /3d block/);
});
