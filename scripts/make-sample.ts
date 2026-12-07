// Regenerate web/sample/*.json (the UI's ?sample=1 fixture and the e2e smoke test's data) from the REAL
// collector output, so the sample can never drift from the data contract again.
//
//   node scripts/make-sample.ts [--data-dir=data] [--out=web/sample] [--min-runs=48]
//
// latest.json is copied verbatim. history.json / history-daily.json are copied when the real hourly history
// has at least --min-runs runs; otherwise a deterministic random walk *backwards from the real snapshot* is
// generated and pushed through the real store code (appendRun + rollupDaily), so its shape is exactly what the
// collector writes. Real runs that exist are kept as-is.
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { appendRun, rollupDaily, DAILY_RETENTION_DAYS } from '../collector/store.ts';
import type { History, Snapshot } from '../collector/types.ts';
import { validateHistory, validateSnapshot } from '../collector/validate.ts';
import { round } from '../collector/normalize.ts';

const arg = (name: string, d: string) => process.argv.slice(2).find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3) ?? d;
const dataDir = arg('data-dir', 'data');
const out = arg('out', join('web', 'sample'));
const minRuns = Number(arg('min-runs', '48'));
const HOUR = 3_600_000;

async function readJson<T>(p: string): Promise<T | undefined> {
  try {
    return JSON.parse(await readFile(p, 'utf8')) as T;
  } catch (err: any) {
    if (err?.code === 'ENOENT') return undefined;
    throw new Error(`${p}: ${err?.message ?? err}`);
  }
}

// deterministic PRNG + gaussian
let seed = 20261207;
const rnd = () => ((seed = (seed * 1664525 + 1013904223) % 4294967296) / 4294967296);
const gauss = () => {
  let u = 0;
  let v = 0;
  while (!u) u = rnd();
  while (!v) v = rnd();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
};

/** Walk state per series key, stepped backwards in time. */
class Walk {
  private f = new Map<string, number>();
  private vol: number;
  private cap: number;
  constructor(vol: number, cap: number) {
    this.vol = vol;
    this.cap = cap;
  }
  step() {
    for (const [k, v] of this.f) this.f.set(k, Math.max(-this.cap, Math.min(this.cap, v + gauss() * this.vol)));
  }
  get(k: string) {
    if (!this.f.has(k)) this.f.set(k, 0);
    return this.f.get(k)!;
  }
}

function synthAt(latest: Snapshot, ts: string, price: Walk, prob: Walk): Snapshot {
  return {
    ...latest,
    generated_at: ts,
    gpu_prices: [],
    summary: latest.summary.map((s) => {
      const f = 1 + price.get(`${s.gpu_model}|${s.contract}`);
      return { ...s, min: round(s.min * f), p25: round(s.p25 * f), median: round(s.median * f), p75: round(s.p75 * f), max: round(s.max * f) };
    }),
    forward_curve: latest.forward_curve.map((c) => ({ ...c, price: round(c.price * (1 + price.get(`${c.gpu_model}|${c.expiry}|${c.venue ?? c.source}`))) })),
    prediction_markets: latest.prediction_markets.map((m) => ({ ...m, probability: round(Math.min(0.99, Math.max(0.01, m.probability + prob.get(m.market_id))), 3) })),
  };
}

const latest = await readJson<Snapshot>(join(dataDir, 'latest.json'));
if (!latest) {
  console.error(`error: ${join(dataDir, 'latest.json')} not found; run \`npm run collect\` first`);
  process.exit(2);
}
const problems = validateSnapshot(latest);
if (problems.length) {
  console.error(`error: ${dataDir}/latest.json is invalid:\n  ${problems.slice(0, 10).join('\n  ')}`);
  process.exit(1);
}
const realHourly = await readJson<History>(join(dataDir, 'history.json'));
const realDaily = await readJson<History>(join(dataDir, 'history-daily.json'));
const realRuns = new Set(realHourly?.points.map((p) => p.ts) ?? []);

let hourly: History;
let daily: History;
if (realHourly && realRuns.size >= minRuns) {
  hourly = realHourly;
  daily = realDaily ?? rollupDaily(undefined, realHourly);
  console.log(`using real history: ${realRuns.size} hourly runs`);
} else {
  // Walk backwards from the real snapshot: hourly for 7 days, every 6 h before that (daily medians anyway).
  const end = Date.parse(latest.generated_at);
  const price = new Walk(0.004, 0.3);
  const prob = new Walk(0.012, 0.35);
  const stamps: number[] = [];
  for (let t = end - HOUR, i = 1; t > end - DAILY_RETENTION_DAYS * 24 * HOUR; i++) {
    stamps.push(t);
    t -= i < 7 * 24 ? HOUR : 6 * HOUR;
  }
  // a couple of missed runs so the line-break rendering is exercised
  const missed = new Set([end - 30 * HOUR, end - 31 * HOUR, end - 32 * HOUR]);
  const snaps: Snapshot[] = [];
  for (const t of stamps) {
    price.step();
    prob.step();
    if (!missed.has(t)) snaps.push(synthAt(latest, new Date(t).toISOString(), price, prob));
  }
  snaps.reverse();
  let wide: History | undefined;
  let dailyAcc: History | undefined;
  let h: History | undefined;
  for (const s of snaps) {
    if (realRuns.has(s.generated_at)) continue;
    wide = appendRun(wide, s, { retentionDays: DAILY_RETENTION_DAYS });
  }
  // fold in the real runs (they win over synthetic ones in the same hour) and the real latest run last
  const realSnapsTs = [...realRuns].sort();
  for (const ts of realSnapsTs) {
    if (ts === latest.generated_at) continue;
    const rows = { points: realHourly!.points.filter((p) => p.ts === ts), markets: realHourly!.markets.filter((m) => m.ts === ts), curve: realHourly!.curve.filter((c) => c.ts === ts) };
    wide = { ...wide!, points: [...wide!.points, ...rows.points], markets: [...wide!.markets, ...rows.markets], curve: [...wide!.curve, ...rows.curve] };
  }
  wide = appendRun(wide, latest, { retentionDays: DAILY_RETENTION_DAYS });
  dailyAcc = rollupDaily(realDaily, wide);
  h = appendRun(wide, latest); // trims to the hourly window
  hourly = h;
  daily = dailyAcc;
  console.log(`real history has ${realRuns.size} run(s) (< ${minRuns}): synthesized ${snaps.length} runs backwards from the real snapshot`);
}

for (const [name, hh] of [['history.json', hourly], ['history-daily.json', daily]] as const) {
  const p = validateHistory(hh);
  if (p.length) {
    console.error(`error: generated ${name} is invalid:\n  ${p.slice(0, 10).join('\n  ')}`);
    process.exit(1);
  }
}
await mkdir(out, { recursive: true });
await writeFile(join(out, 'latest.json'), JSON.stringify(latest) + '\n');
await writeFile(join(out, 'history.json'), JSON.stringify(hourly) + '\n');
await writeFile(join(out, 'history-daily.json'), JSON.stringify(daily) + '\n');
const kb = (o: unknown) => `${(JSON.stringify(o).length / 1024).toFixed(0)} KB`;
console.log(`wrote ${out}/latest.json (${kb(latest)}, generated ${latest.generated_at}), history.json (${kb(hourly)}, ${new Set(hourly.points.map((p) => p.ts)).size} runs), history-daily.json (${kb(daily)}, ${new Set(daily.points.map((p) => p.ts)).size} days)`);
