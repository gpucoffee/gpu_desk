// "Type check" substitute (no tsc, zero deps): import every module so Node's type stripper
// parses it (catches syntax errors and non-erasable TS such as enums / parameter properties).
import { readdir } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { join, relative } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const dirs = ['collector', 'server', 'scripts'];
// Entry points (collector/run.ts, server/server.ts) only act when run directly, so importing them is safe.

async function walk(dir: string, out: string[]): Promise<string[]> {
  for (const e of await readdir(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) await walk(p, out);
    else if (e.name.endsWith('.ts')) out.push(p);
  }
  return out;
}

async function walkExt(dir: string, out: string[], ext: string): Promise<string[]> {
  for (const e of await readdir(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) await walkExt(p, out, ext);
    else if (e.name.endsWith(ext)) out.push(p);
  }
  return out;
}

let failed = 0;
const files: string[] = [];
for (const d of dirs) await walk(join(root, d), files);
for (const f of files) {
  const rel = relative(root, f).split('\\').join('/');
  // scripts that act on import are syntax-checked only
  if (rel === 'scripts/check.ts' || rel === 'scripts/validate-data.ts' || rel === 'scripts/make-sample.ts') {
    execFileSync(process.execPath, ['--check', f], { stdio: 'pipe' });
    console.log(`ok   ${rel} (syntax)`);
    continue;
  }
  try {
    await import(pathToFileURL(f).href);
    console.log(`ok   ${rel}`);
  } catch (err) {
    failed++;
    console.error(`FAIL ${rel}: ${(err as Error).message}`);
  }
}
// Browser modules (web/js): syntax-check only (`node --check`); they touch DOM globals at runtime.
const webFiles: string[] = [];
await walkExt(join(root, 'web', 'js'), webFiles, '.js');
for (const f of webFiles) {
  const rel = relative(root, f).split('\\').join('/');
  try {
    execFileSync(process.execPath, ['--check', f], { stdio: 'pipe' });
    console.log(`ok   ${rel}`);
  } catch (err) {
    failed++;
    console.error(`FAIL ${rel}: ${String((err as any).stderr ?? err).trim().split('\n').slice(0, 4).join(' ')}`);
  }
}
const total = files.length + webFiles.length;
console.log(failed ? `\n${failed} module(s) failed` : `\nall ${total} modules ok`);
process.exitCode = failed ? 1 : 0;
