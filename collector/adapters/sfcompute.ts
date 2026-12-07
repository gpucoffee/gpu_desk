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

/** Pure: `/orderbook/windows` response → term GpuPrices (ask side, else mid/bid) + term_quote curve points. */
export function parseSfWindows(body: any, gpu_model: string, now: Date, gpusPerNode = GPUS_PER_NODE): { prices: GpuPrice[]; curve: CurvePoint[] } {
  const rows: any[] = Array.isArray(body?.data) ? body.data : [];
  const prices: GpuPrice[] = [];
  const byStart = new Map<string, { price: number; w: any }>();
  for (const w of rows) {
    const start = num(w?.start_at);
    const end = num(w?.end_at);
    const ask = num(w?.best_ask?.dollars_per_node_hour);
    const bid = num(w?.best_bid?.dollars_per_node_hour);
    const nodePrice = ask ?? bid;
    if (start === undefined || end === undefined || nodePrice === undefined || nodePrice <= 0) continue;
    const perGpu = round(nodePrice / gpusPerNode, 4);
    const seg = (w?.best_ask ?? w?.best_bid)?.allocation_schedule_delta?.find((s: any) => num(s?.node_count));
    const nodes = num(seg?.node_count) ?? 1;
    const hours = num(w?.duration_hours) ?? (end - start) / 3600;
    prices.push({
      provider: 'sfcompute',
      gpu_model,
      gpu_variant: String(w.instance_sku ?? gpu_model),
      gpu_count: Math.max(1, nodes * gpusPerNode),
      price_per_gpu_hour: perGpu,
      contract: 'term',
      term_days: round(hours / 24, 2),
      start: new Date(start * 1000).toISOString(),
      url: 'https://sfcompute.com/',
    });
    const key = fmtDate(start);
    const prev = byStart.get(key);
    if (!prev || perGpu < prev.price) byStart.set(key, { price: perGpu, w });
  }
  const curve: CurvePoint[] = [...byStart.entries()].map(([date, { price }]) => ({
    gpu_model,
    tenor: date,
    expiry: date,
    days_out: daysOut(date, now),
    price,
    kind: 'term_quote' as const,
    source: 'sfcompute order book (best ask)',
    venue: 'sfcompute' as const,
    confidence: 'medium' as const,
  }));
  curve.sort((a, b) => a.days_out - b.days_out);
  return { prices, curve: curve.slice(0, 30) };
}

export const sfcomputeAdapter: Adapter = {
  id: 'sfcompute',
  name: 'SF Compute',
  kind: 'marketplace',
  skip: (env) => (env.SFCOMPUTE_TOKEN ? undefined : 'no SFCOMPUTE_TOKEN (optional)'),
  async fetch(ctx: FetchContext) {
    const headers = { authorization: `Bearer ${ctx.env.SFCOMPUTE_TOKEN}` };
    const nowS = Math.floor(ctx.now.getTime() / 60_000) * 60;
    const endS = nowS + 365 * 86400;
    const prices: GpuPrice[] = [];
    const curve: CurvePoint[] = [];
    const notes: string[] = [];
    for (const a of SF_ACCELERATORS) {
      try {
        const body = await ctx.fetchJson(`${API}/windows?requirements=${encodeURIComponent(`accelerator:${a.accel}`)}&range_start_at=${nowS}&range_end_at=${endS}`, { headers });
        const r = parseSfWindows(body, a.gpu_model, ctx.now);
        prices.push(...r.prices);
        curve.push(...r.curve);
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
