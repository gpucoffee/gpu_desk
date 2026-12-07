// Prime Intellect GPU availability (aggregator). KEY-GATED (PRIME_INTELLECT_API_KEY, "Availability → Read").
// UNVERIFIED: shape copied from https://docs.primeintellect.ai/api-reference/check-gpu-availability.md
// (see docs/research/fixtures/primeintellect.json); not exercised with a live key.
// Whether prices.onDemand is per GPU or per instance is unverified; we assume per instance → divide by gpuCount.
import type { Adapter, FetchContext, GpuPrice } from '../types.ts';
import { normalizeGpu, num, round } from '../normalize.ts';

export const PI_URL = 'https://api.primeintellect.ai/api/v1/availability/gpus';

/** Pure: availability response → GpuPrices. */
export function parsePrimeIntellect(body: any): GpuPrice[] {
  const items: any[] = Array.isArray(body?.items) ? body.items : Array.isArray(body) ? body : [];
  const out: GpuPrice[] = [];
  for (const it of items) {
    const gpu = normalizeGpu(`${it?.gpuType ?? ''} ${it?.socket ?? ''}`) ?? normalizeGpu(it?.cloudId);
    const count = num(it?.gpuCount) ?? 1;
    const price = num(it?.prices?.onDemand);
    if (!gpu || price === undefined || price <= 0 || count <= 0) continue;
    const contract: GpuPrice['contract'] = it.isSpot ? 'interruptible' : it.prepaidTime ? 'term' : 'on_demand';
    const row: GpuPrice = {
      provider: `primeintellect${it.provider ? `/${it.provider}` : ''}`,
      gpu_model: gpu.model,
      gpu_variant: [it.gpuType, it.socket].filter(Boolean).join(' '),
      gpu_count: count,
      price_per_gpu_hour: round(price / count, 4),
      contract,
      url: 'https://app.primeintellect.ai/',
    };
    if (it.country || it.region) row.region = String(it.country ?? it.region);
    const prepaid = num(it.prepaidTime);
    if (contract === 'term' && prepaid) row.term_days = round(prepaid / 24, 2); // assumes hours (unverified)
    out.push(row);
  }
  return out;
}

export const primeintellectAdapter: Adapter = {
  id: 'primeintellect',
  name: 'Prime Intellect',
  kind: 'marketplace',
  skip: (env) => (env.PRIME_INTELLECT_API_KEY ? undefined : 'no PRIME_INTELLECT_API_KEY (optional)'),
  async fetch(ctx: FetchContext) {
    const body = await ctx.fetchJson(`${PI_URL}?page_size=500`, { headers: { authorization: `Bearer ${ctx.env.PRIME_INTELLECT_API_KEY}` } });
    return { prices: parsePrimeIntellect(body) };
  },
};
