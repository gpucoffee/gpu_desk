// SF Compute forward order book. KEY-GATED (SFCOMPUTE_TOKEN, a `sk_live_…` bearer token).
// UNVERIFIED: implemented from the documented shapes in docs/research/marketplaces.md#sf-compute
// (https://docs.sfcompute.com/preview/orderbook.md); never exercised with a live token.
// Price is per NODE-hour; we assume 8 GPUs/node unless the SKU payload says otherwise.
import type { Adapter, CurvePoint, FetchContext, GpuPrice } from '../types.ts';
import { daysOut, num, round } from '../normalize.ts';
import { sleep } from '../http.ts';

const API = 'https://api.sfcompute.com/preview/v2/orderbook';
export const SF_ACCELERATORS: { accel: string; gpu_model: string }[] = [
  { accel: 'h100', gpu_model: 'H100' },
  { accel: 'h200', gpu_model: 'H200' },
  { accel: 'b200', gpu_model: 'B200' },
];
const GPUS_PER_NODE = 8;

function fmtDate(unix: number): string {
  return new Date(unix * 1000).toISOString().slice(0, 10);
}

/** Windows shorter than this are too short to be a meaningful forward/term price for the curve. */
export const MIN_CURVE_BLOCK_HOURS = 24;

/**
 * Pure: `/orderbook/windows` response → term GpuPrices + weekly term_quote curve points.
 * - Prices are ASKS only (what a buyer would pay). Bid-only windows are counted, not priced.
 * - Curve: per delivery week (by window start), the cheapest ask among blocks >= 24 h,
 *   so 1-hour blocks never mix with multi-day contracts.
 */
export function parseSfWindows(body: any, gpu_model: string, now: Date, gpusPerNode = GPUS_PER_NODE): { prices: GpuPrice[]; curve: CurvePoint[]; bidOnly: number } {
  const rows: any[] = Array.isArray(body?.data) ? body.data : [];
  const prices: GpuPrice[] = [];
  const byWeek = new Map<number, { price: number; start: number; hours: number }>();
  let bidOnly = 0;
  for (const w of rows) {
    const start = num(w?.start_at);
    const end = num(w?.end_at);
    const ask = num(w?.best_ask?.dollars_per_node_hour);
    if (start === undefined || end === undefined) continue;
    if (ask === undefined || ask <= 0) { bidOnly++; continue; }
    const perGpu = round(ask / gpusPerNode, 4);
    const seg = w?.best_ask?.allocation_schedule_delta?.find((x: any) => num(x?.node_count));
    const nodes = num(seg?.node_count) ?? 1;
    const hours = num(w?.duration_hours) ?? (end - start) / 3600;
    prices.push({
      provider: 'sfcompute',
      gpu_model,
      gpu_variant: `${gpu_model} node (8 GPU)`,
      gpu_count: Math.max(1, nodes * gpusPerNode),
      price_per_gpu_hour: perGpu,
      contract: 'term',
      term_days: round(hours / 24, 2),
      start: new Date(start * 1000).toISOString(),
      url: 'https://sfcompute.com/',
    });
    if (hours < MIN_CURVE_BLOCK_HOURS) continue;
    const week = Math.max(0, Math.floor((start * 1000 - now.getTime()) / (7 * 86400_000)));
    const prev = byWeek.get(week);
    if (!prev || perGpu < prev.price) byWeek.set(week, { price: perGpu, start, hours });
  }
  const curve: CurvePoint[] = [...byWeek.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([, v]) => {
      const date = fmtDate(v.start);
      const label = new Date(v.start * 1000).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
      return {
        gpu_model,
        tenor: `${label} (${Math.round(v.hours / 24)}d block)`,
        expiry: date,
        days_out: daysOut(date, now),
        price: v.price,
        kind: 'term_quote' as const,
        source: 'sfcompute order book (best ask, ≥1-day blocks)',
        venue: 'sfcompute' as const,
        confidence: 'medium' as const,
      };
    });
  return { prices, curve, bidOnly };
}

export const sfcomputeAdapter: Adapter = {
  id: 'sfcompute',
  name: 'SF Compute',
  kind: 'marketplace',
  skip: (env) => (env.SFCOMPUTE_TOKEN ? undefined : 'no SFCOMPUTE_TOKEN (optional)'),
  async fetch(ctx: FetchContext) {
    const headers = { authorization: `Bearer ${ctx.env.SFCOMPUTE_TOKEN}` };
    const nowS = Math.floor(ctx.now.getTime() / 60_000) * 60;
    // The API caps each range at 30 days; the purchase window is ~2 months, so query two ranges.
    const RANGE_S = 30 * 86400;
    const ranges = [[nowS, nowS + RANGE_S], [nowS + RANGE_S, nowS + 2 * RANGE_S]];
    const prices: GpuPrice[] = [];
    const curve: CurvePoint[] = [];
    const notes: string[] = [];
    for (const a of SF_ACCELERATORS) {
      try {
        const rows: any[] = [];
        for (const [from, to] of ranges) {
          const body = await ctx.fetchJson(`${API}/windows?requirements=${encodeURIComponent(`accelerator:${a.accel}`)}&range_start_at=${from}&range_end_at=${to}`, { headers });
          if (Array.isArray(body?.data)) rows.push(...body.data);
          await sleep(Number(ctx.env.SFCOMPUTE_DELAY_MS ?? 300), ctx.signal);
        }
        // a window overlapping both ranges can appear twice
        const seen = new Set<string>();
        const unique = rows.filter((w) => { const k = `${w?.instance_sku}|${w?.start_at}|${w?.end_at}`; if (seen.has(k)) return false; seen.add(k); return true; });
        const r = parseSfWindows({ data: unique }, a.gpu_model, ctx.now);
        prices.push(...r.prices);
        curve.push(...r.curve);
        if (r.bidOnly) notes.push(`${a.accel}: ${r.bidOnly} bid-only windows (no ask) not priced`);
      } catch (err) {
        if (ctx.signal?.aborted) throw err;
        notes.push(`${a.accel}: ${(err as Error).message}`);
      }
      await sleep(Number(ctx.env.SFCOMPUTE_DELAY_MS ?? 300), ctx.signal);
    }
    if (prices.length === 0 && notes.length) throw new Error(notes[0]);
    return { prices, curve, notes };
  },
};
