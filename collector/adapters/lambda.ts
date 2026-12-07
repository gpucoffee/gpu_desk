// Lambda Cloud on-demand instance types. KEY-GATED (LAMBDA_API_KEY).
// UNVERIFIED: shape from Lambda's public API docs (see docs/research/fixtures/lambda.json
// `expected_shape_unverified`); not exercised with a live key.
import type { Adapter, FetchContext, GpuPrice } from '../types.ts';
import { normalizeGpu, num, round } from '../normalize.ts';

export const LAMBDA_URL = 'https://cloud.lambda.ai/api/v1/instance-types';

/** Pure: instance-types response → on_demand GpuPrices (one row per instance type). */
export function parseLambda(body: any): GpuPrice[] {
  const data = body?.data && typeof body.data === 'object' ? body.data : {};
  const out: GpuPrice[] = [];
  for (const entry of Object.values<any>(data)) {
    const it = entry?.instance_type;
    const cents = num(it?.price_cents_per_hour);
    const gpus = num(it?.specs?.gpus);
    const gpu = normalizeGpu(it?.gpu_description) ?? normalizeGpu(it?.description) ?? normalizeGpu(it?.name);
    if (!gpu || cents === undefined || cents <= 0 || !gpus) continue;
    const regions: any[] = Array.isArray(entry?.regions_with_capacity_available) ? entry.regions_with_capacity_available : [];
    const row: GpuPrice = {
      provider: 'lambda',
      gpu_model: gpu.model,
      gpu_variant: String(it.gpu_description ?? it.name),
      gpu_count: gpus,
      price_per_gpu_hour: round(cents / 100 / gpus, 4),
      contract: 'on_demand',
      url: 'https://lambda.ai/pricing',
    };
    if (regions.length) row.region = String(regions[0]?.name ?? '');
    out.push(row);
  }
  return out;
}

export const lambdaAdapter: Adapter = {
  id: 'lambda',
  name: 'Lambda',
  kind: 'marketplace',
  skip: (env) => (env.LAMBDA_API_KEY ? undefined : 'no LAMBDA_API_KEY (optional)'),
  async fetch(ctx: FetchContext) {
    const auth = Buffer.from(`${ctx.env.LAMBDA_API_KEY}:`).toString('base64');
    const body = await ctx.fetchJson(LAMBDA_URL, { headers: { authorization: `Basic ${auth}` } });
    return { prices: parseLambda(body) };
  },
};
