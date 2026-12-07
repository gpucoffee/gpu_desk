import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { FetchContext } from '../collector/types.ts';

export const ROOT = fileURLToPath(new URL('..', import.meta.url));

export function fixture(name: string): any {
  return JSON.parse(readFileSync(new URL(`../docs/research/fixtures/${name}`, import.meta.url), 'utf8'));
}

export function localFixture(name: string): string {
  return readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
}

/** Fake FetchContext: routes URLs to handlers by substring/regex; records calls. */
export function fakeCtx(
  routes: Array<[string | RegExp, (url: string, init?: RequestInit) => any]>,
  env: Record<string, string | undefined> = {},
  now = new Date('2026-12-07T21:00:00Z'),
): FetchContext & { calls: string[] } {
  const calls: string[] = [];
  const handle = async (url: string, init?: RequestInit) => {
    calls.push(url);
    for (const [pat, fn] of routes) {
      if (typeof pat === 'string' ? url.includes(pat) : pat.test(url)) return fn(url, init);
    }
    throw new Error(`no route for ${url}`);
  };
  return {
    calls,
    env: { VAST_DELAY_MS: '0', KALSHI_DELAY_MS: '0', SILICONDATA_DELAY_MS: '0', SFCOMPUTE_DELAY_MS: '0', POLYMARKET_DELAY_MS: '0', ...env },
    now,
    fetchJson: (url, init) => handle(url, init),
    fetchText: async (url, init) => String(await handle(url, init)),
  };
}
