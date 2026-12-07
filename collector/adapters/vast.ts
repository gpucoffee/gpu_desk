// Vast.ai marketplace (public, no key). Docs: docs/research/marketplaces.md#vastai
// One query per (GPU, type); sequential with a small delay (x-ratelimit-limit: 30).
import type { Adapter, FetchContext, GpuPrice } from '../types.ts';
import { countryFromGeo, normalizeGpu, num } from '../normalize.ts';
import { sleep } from '../http.ts';

const BASE = 'https://console.vast.ai/api/v0/bundles/';

/** Vast's own gpu_name strings. `bid: true` also queries interruptible offers. */
export const VAST_GPUS: { name: string; bid: boolean }[] = [
  { name: 'H100 SXM', bid: true },
  { name: 'H100 NVL', bid: true },
  { name: 'H100 PCIE', bid: false },
  { name: 'H200', bid: true },
  { name: 'H200 NVL', bid: false },
  { name: 'B200', bid: true },
  { name: 'A100 SXM4', bid: true },
  { name: 'A100 PCIE', bid: false },
  { name: 'L40S', bid: true },
  { name: 'RTX PRO 6000 WS', bid: false },
  { name: 'RTX 5090', bid: true },
  { name: 'RTX 4090', bid: true },
  { name: 'RTX A6000', bid: false },
];

export function buildVastQuery(gpuName: string, type: 'on-demand' | 'bid', limit = 200): string {
  const q = {
    rentable: { eq: true },
    gpu_name: { eq: gpuName },
    type,
    order: [['dph_total', 'asc']],
    limit,
  };
  return `${BASE}?q=${encodeURIComponent(JSON.stringify(q))}`;
}

/** Pure: Vast bundles response → GpuPrice rows. */
export function parseVastOffers(body: any, contract: 'on_demand' | 'interruptible'): GpuPrice[] {
  const offers: any[] = Array.isArray(body?.offers) ? body.offers : [];
  const out: GpuPrice[] = [];
  for (const o of offers) {
    const n = num(o?.num_gpus);
    const dph = num(o?.dph_total);
    const gpu = normalizeGpu(o?.gpu_name);
    if (!gpu || !n || n <= 0 || dph === undefined || dph <= 0) continue;
    const row: GpuPrice = {
      provider: 'vast.ai',
      gpu_model: gpu.model,
      gpu_variant: String(o.gpu_name),
      gpu_count: n,
      price_per_gpu_hour: Math.round((dph / n) * 10000) / 10000,
      contract,
    };
    const region = countryFromGeo(o.geolocation);
    if (region) row.region = region;
    row.url = 'https://cloud.vast.ai/create/';
    out.push(row);
  }
  return out;
}

export const vastAdapter: Adapter = {
  id: 'vast',
  name: 'Vast.ai',
  kind: 'marketplace',
  async fetch(ctx: FetchContext) {
    const prices: GpuPrice[] = [];
    const notes: string[] = [];
    const delay = Number(ctx.env.VAST_DELAY_MS ?? 350);
    let first = true;
    for (const g of VAST_GPUS) {
      const types: Array<['on-demand' | 'bid', 'on_demand' | 'interruptible']> = [['on-demand', 'on_demand']];
      if (g.bid) types.push(['bid', 'interruptible']);
      for (const [type, contract] of types) {
        if (!first && delay > 0) await sleep(delay, ctx.signal);
        first = false;
        try {
          const body = await ctx.fetchJson(buildVastQuery(g.name, type));
          prices.push(...parseVastOffers(body, contract));
        } catch (err) {
          if (ctx.signal?.aborted) throw err;
          notes.push(`${g.name}/${type}: ${(err as Error).message}`);
        }
      }
    }
    if (prices.length === 0 && notes.length) throw new Error(`all queries failed: ${notes[0]}`);
    return { prices, notes };
  },
};
