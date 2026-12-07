// Sanity-check data/latest.json, data/history.json and data/history-daily.json against the contract (collector/types.ts).
import { readFile } from 'node:fs/promises';
import { validateHistory, validateSnapshot } from '../collector/validate.ts';

const dir = process.argv[2] ?? 'data';
let bad = 0;
const files = [
  ['latest.json', validateSnapshot, true],
  ['history.json', validateHistory, true],
  ['history-daily.json', validateHistory, false], // created by the first run of the split-history collector
] as const;
for (const [file, fn, required] of files) {
  const path = `${dir}/${file}`;
  let text: string;
  try {
    text = await readFile(path, 'utf8');
  } catch (err: any) {
    if (!required && err?.code === 'ENOENT') {
      console.log(`skip ${path} (not present)`);
      continue;
    }
    bad++;
    console.error(`FAIL ${path}: ${err?.message ?? err}`);
    continue;
  }
  try {
    const data = JSON.parse(text);
    const problems = fn(data);
    if (problems.length) {
      bad++;
      console.error(`FAIL ${path}: ${problems.length} problem(s)\n  ${problems.slice(0, 20).join('\n  ')}`);
    } else {
      const extra = file === 'latest.json'
        ? `sources=${data.sources.length} prices=${data.gpu_prices.length} summary=${data.summary.length} curve=${data.forward_curve.length} markets=${data.prediction_markets.length}`
        : `points=${data.points.length} markets=${data.markets.length} curve=${data.curve.length} runs=${new Set(data.points.map((p: any) => p.ts)).size} ${(text.length / 1024).toFixed(0)} KB`;
      console.log(`ok   ${path} (${extra})`);
    }
  } catch (err) {
    bad++;
    console.error(`FAIL ${path}: ${(err as Error).message}`);
  }
}
process.exitCode = bad ? 1 : 0;
