// RunPod public GraphQL `gpuTypes` list prices (no key needed).
// Docs: docs/research/marketplaces.md#runpod
// Term fields (threeMonthPrice …) echo securePrice when unauthenticated → ignored.
import type { Adapter, FetchContext, GpuPrice } from '../types.ts';
import { normalizeGpu, num } from '../normalize.ts';

export const RUNPOD_URL = 'https://api.runpod.io/graphql';
export const RUNPOD_QUERY =
  'query { gpuTypes { id displayName memoryInGb securePrice communityPrice secureSpotPrice communitySpotPrice ' +
  'lowestPrice(input:{gpuCount:1}){minimumBidPrice uninterruptablePrice stockStatus} } }';

/** Pure: GraphQL response → GpuPrice rows. */
export function parseRunpod(body: any): GpuPrice[] {
  const types: any[] = Array.isArray(body?.data?.gpuTypes) ? body.data.gpuTypes : [];
  const out: GpuPrice[] = [];
  for (const t of types) {
    const gpu = normalizeGpu(t?.displayName) ?? normalizeGpu(t?.id);
    if (!gpu) continue;
    const variant = String(t.displayName ?? t.id);
    const secure = num(t.securePrice);
    // No stock anywhere for this SKU (lowestPrice has neither a price nor a stock status): community/spot list
    // prices are placeholders (e.g. H200 NVL community $0.50 vs secure $3.79), so only the secure list price is kept.
    const lp = t.lowestPrice;
    const noStock = !lp || (lp.stockStatus == null && num(lp.uninterruptablePrice) === undefined && num(lp.minimumBidPrice) === undefined);
    const add = (price: unknown, contract: GpuPrice['contract'], region: string) => {
      const p = num(price);
      if (p === undefined || p <= 0) return;
      const isSecureOnDemand = region === 'secure-cloud' && contract === 'on_demand';
      if (!isSecureOnDemand && noStock) return;
      // Placeholder guard: a community/spot list price below a quarter of the secure on-demand price is not a real offer.
      if (!isSecureOnDemand && secure !== undefined && p < secure * 0.25) return;
      out.push({
        provider: 'runpod',
        gpu_model: gpu.model,
        gpu_variant: variant,
        gpu_count: 1,
        price_per_gpu_hour: p,
        contract,
        region,
        url: 'https://www.runpod.io/pricing',
      });
    };
    add(t.securePrice, 'on_demand', 'secure-cloud');
    add(t.communityPrice, 'on_demand', 'community-cloud');
    add(t.secureSpotPrice, 'interruptible', 'secure-cloud');
    add(t.communitySpotPrice, 'interruptible', 'community-cloud');
  }
  return out;
}

export const runpodAdapter: Adapter = {
  id: 'runpod',
  name: 'RunPod',
  kind: 'marketplace',
  async fetch(ctx: FetchContext) {
    const headers: Record<string, string> = { 'content-type': 'application/json' };
    // Optional: authenticated queries may expose real savings-plan prices (unverified).
    // Key goes in a header, never in the URL (URLs end up in logs and error messages).
    if (ctx.env.RUNPOD_API_KEY) headers.authorization = `Bearer ${ctx.env.RUNPOD_API_KEY}`;
    const body = await ctx.fetchJson(RUNPOD_URL, { method: 'POST', headers, body: JSON.stringify({ query: RUNPOD_QUERY }) });
    if (Array.isArray(body?.errors) && body.errors.length && !body?.data?.gpuTypes) {
      throw new Error(`graphql: ${body.errors[0]?.message ?? 'error'}`);
    }
    return { prices: parseRunpod(body) };
  },
};
