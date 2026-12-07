// CLI: node collector/run.ts [--dry-run] [--only=vast,polymarket] [--data-dir=data] [--json]
// Exit code 0 if at least one source returned ok, 1 if none did, 2 on usage errors.
// --only=X collects just those sources and (unless --dry-run) merges them into the existing data/latest.json.
import { collect } from './collect.ts';
import { ADAPTERS } from './adapters/registry.ts';
import type { Snapshot } from './types.ts';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

function parseArgs(argv: string[]) {
  const args = { dryRun: false, only: [] as string[], dataDir: 'data', json: false };
  for (const a of argv) {
    if (a === '--dry-run') args.dryRun = true;
    else if (a === '--json') args.json = true;
    else if (a.startsWith('--only=')) args.only = a.slice(7).split(',').filter(Boolean);
    else if (a.startsWith('--data-dir=')) args.dataDir = a.slice(11);
    else if (a === '-h' || a === '--help') {
      console.log('usage: node collector/run.ts [--dry-run] [--only=id,id] [--data-dir=data] [--json]');
      process.exit(0);
    } else {
      console.error(`unknown argument: ${a}`);
      process.exit(2);
    }
  }
  const valid = ADAPTERS.map((a) => a.id);
  const unknown = args.only.map((x) => x.trim().toLowerCase()).filter((x) => !valid.includes(x));
  if (unknown.length) {
    console.error(`error: unknown source id${unknown.length > 1 ? 's' : ''} ${unknown.map((u) => `'${u}'`).join(', ')}; valid ids: ${valid.join(', ')}`);
    process.exit(2);
  }
  return args;
}

export function formatSummary(s: Snapshot): string {
  const lines: string[] = [];
  lines.push(`GPU Forward Desk collection @ ${s.generated_at}`);
  for (const src of s.sources) {
    const status = src.status.toUpperCase().padEnd(7);
    lines.push(`  ${status} ${src.id.padEnd(15)} ${String(src.record_count).padStart(5)} rec ${String(src.latency_ms).padStart(6)} ms${src.error ? `  ${src.error}` : ''}${src.carried_forward_from ? `  [carried forward from ${src.carried_forward_from}]` : ''}`);
  }
  lines.push(`  prices=${s.gpu_prices.length} summary=${s.summary.length} curve=${s.forward_curve.length} markets=${s.prediction_markets.length}`);
  for (const model of ['H100', 'H200', 'B200', 'B300', 'A100']) {
    const pts = s.forward_curve.filter((c) => c.gpu_model === model);
    if (!pts.length) continue;
    const show = pts.slice(0, 12).map((c) => `${c.tenor}${c.kind === 'spot' || c.kind === 'market_implied' ? '' : `(${c.kind})`}${c.venue === 'kalshi' ? '[k]' : ''}=${c.price.toFixed(2)}`);
    lines.push(`  ${model.padEnd(5)} ${show.join('  ')}${pts.length > 12 ? ' …' : ''}`);
  }
  if (s.forward_curve.some((c) => c.venue === 'kalshi')) lines.push('  [k] = Kalshi (low liquidity; not on the dashboard curve line)');
  return lines.join('\n');
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const started = Date.now();
  const res = await collect({ dryRun: args.dryRun, only: args.only, dataDir: args.dataDir });
  if (args.json) console.log(JSON.stringify(res.snapshot, null, 1));
  else {
    console.log(formatSummary(res.snapshot));
    for (const [id, n] of Object.entries(res.notes)) for (const note of n.slice(0, 5)) console.log(`  note[${id}] ${note}`);
    console.log(`  ${res.written ? `wrote ${args.dataDir}/latest.json + history.json + history-daily.json${args.only.length ? ` (merged: ${args.only.join(',')})` : ''}` : args.dryRun ? 'dry run: nothing written' : 'nothing written (no source ok)'} in ${((Date.now() - started) / 1000).toFixed(1)}s`);
  }
  process.exitCode = res.ok ? 0 : 1;
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  main().catch((err) => {
    console.error(`collector failed: ${err?.message ?? err}`);
    if (process.env.DEBUG) console.error(err?.stack);
    process.exitCode = 1;
  });
}
