#!/usr/bin/env node
// UI smoke test for web/ (plain node + Playwright, no test runner). Local only (not run in CI).
// Usage: node e2e/ui-smoke.mjs [--server] [--out <screenshot dir>] [--prefix name-] [--base http://host:port/web/]
//   default   serves the repo root with `python3 -m http.server` and loads web/?sample=1 (web/sample/*.json,
//             regenerated from real data by `npm run sample`); Refresh must fall back to "Hosted mode".
//   --server  starts the real `node server/server.ts` on a copy of data/ (DATA_DIR in a temp dir, SCHEDULE=0,
//             COLLECT_ONLY=runpod so a refresh takes ~1 s; override with E2E_COLLECT_ONLY=all) and asserts that
//             Refresh POSTs /api/refresh, shows the progress state, and ends with "Data updated".
// Exits non-zero on: console errors / page errors, missing key sections,
// horizontal overflow at 375px, broken keyboard interactions, degraded-data crashes.

import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, copyFileSync, rmSync, existsSync } from 'node:fs';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import net from 'node:net';

const require = createRequire(import.meta.url);
let playwright;
try {
  playwright = require('playwright');
} catch {
  playwright = require(require.resolve('playwright', { paths: ['/opt/node-tools/node_modules', ...(process.env.NODE_PATH || '').split(':')] }));
}
const { chromium } = playwright;

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const opt = (name, d) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : d;
};
const SERVER_MODE = args.includes('--server');
const OUT = opt('--out', path.join(ROOT, 'e2e', 'screenshots'));
const PREFIX = opt('--prefix', SERVER_MODE ? 'server-' : 'sample-');
mkdirSync(OUT, { recursive: true });
const shot = (name) => path.join(OUT, `${PREFIX}${name}.png`);
const QUERY = SERVER_MODE ? '' : '?sample=1';
const DATA_GLOB = SERVER_MODE ? '**/data/' : '**/sample/';

const failures = [];
const fail = (msg) => {
  failures.push(msg);
  console.error(`  FAIL ${msg}`);
};
const pass = (msg) => console.log(`  ok   ${msg}`);

async function freePort() {
  return new Promise((res) => {
    const srv = net.createServer();
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => res(port));
    });
  });
}

async function startAppServer() {
  const src = path.join(ROOT, 'data');
  if (!existsSync(path.join(src, 'latest.json'))) throw new Error('data/latest.json missing: run `npm run collect` first');
  const dataDir = mkdtempSync(path.join(os.tmpdir(), 'gfd-e2e-'));
  for (const f of readdirSync(src)) if (f.endsWith('.json')) copyFileSync(path.join(src, f), path.join(dataDir, f));
  const port = await freePort();
  const only = process.env.E2E_COLLECT_ONLY ?? 'runpod';
  const env = { ...process.env, PORT: String(port), HOST: '127.0.0.1', SCHEDULE: '0', DATA_DIR: dataDir, NODE_USE_ENV_PROXY: '1', COLLECT_ONLY: only === 'all' ? '' : only, REFRESH_COOLDOWN_S: '0' };
  delete env.REFRESH_TOKEN;
  const proc = spawn(process.execPath, ['--disable-warning=UNDICI-EHPA', path.join(ROOT, 'server', 'server.ts')], { cwd: ROOT, env, stdio: ['ignore', 'ignore', 'inherit'] });
  const base = `http://127.0.0.1:${port}/`;
  for (let i = 0; i < 100; i++) {
    try {
      const r = await fetch(`${base}api/health`);
      if (r.ok) return { proc, base, cleanup: () => rmSync(dataDir, { recursive: true, force: true }) };
    } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 100));
  }
  proc.kill();
  throw new Error('node server/server.ts did not start');
}

async function startServer() {
  const port = await freePort();
  const proc = spawn('python3', ['-m', 'http.server', String(port), '--bind', '127.0.0.1'], { cwd: ROOT, stdio: 'ignore' });
  const base = `http://127.0.0.1:${port}/web/`;
  for (let i = 0; i < 50; i++) {
    try {
      const r = await fetch(base);
      if (r.ok) return { proc, base };
    } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 100));
  }
  proc.kill();
  throw new Error('http.server did not start');
}

function watchConsole(page, label) {
  const errors = [];
  page.on('console', (m) => {
    if (m.type() === 'error') {
      const t = m.text();
      // Expected network noise in degraded scenarios is filtered by the caller via allow list.
      errors.push(`${label}: console.error: ${t}`);
    }
  });
  page.on('pageerror', (e) => errors.push(`${label}: pageerror: ${e.message}`));
  return errors;
}

async function checkSections(page, label) {
  const checks = {
    'header h1': 'header h1',
    'freshness badge': '#fresh-badge',
    'KPI values': '.kpi .kpi-value .v',
    'filter chips': '.chip',
    'forward chart svg': '#forward svg.chart-svg',
    'forward ladder': '#forward .ladder-grid table.ladder',
    'history chart or empty state': SERVER_MODE ? '#history svg.chart-svg, #history .empty:not([hidden])' : '#history svg.chart-svg',
    'prices table': '#prices table.data-table tbody tr',
    'market cards': '#markets article.market',
    'source health': '#health table tbody tr',
    footer: 'footer.site-footer',
  };
  for (const [name, sel] of Object.entries(checks)) {
    const n = await page.locator(sel).count();
    if (!n) fail(`${label}: missing ${name} (${sel})`);
  }
  const kpi = await page.locator('.kpi .kpi-value .v').first().textContent();
  if (!/^\$\d/.test(kpi || '')) fail(`${label}: first KPI value looks wrong: ${kpi}`);
  const lines = await page.locator('#forward path.line:not(.line-dashed)').count();
  if (lines < 4) fail(`${label}: expected >=4 forward curve lines, got ${lines}`);
  if (!SERVER_MODE) {
    const dashed = await page.locator('#forward path.line-dashed').count();
    if (!dashed) fail(`${label}: expected dashed "curve 24h ago" overlay`);
  }
  // F2/F3: Kalshi hidden by default (no hollow markers in the plot), KPI names its real source
  const hollow = await page.locator('#forward .plot .marker.hollow').count();
  if (hollow) fail(`${label}: Kalshi markers visible although the toggle is off (${hollow})`);
  const fronts = await page.locator('.kpi .kpi-front').allTextContents();
  if (fronts.some((t) => /kalshi/i.test(t))) fail(`${label}: KPI front month uses Kalshi: ${fronts.join(' | ')}`);
  if (fronts.length && !fronts.some((t) => /Polymarket/.test(t))) fail(`${label}: KPI front month does not name Polymarket: ${fronts.join(' | ')}`);
  const raw = await page.locator('#markets .market-cat').allTextContents();
  if (raw.some((t) => /-|_/.test(t))) fail(`${label}: raw category slug shown: ${raw.join(', ')}`);
  const kpiMeta = await page.locator('.kpi .kpi-meta').allTextContents();
  if (kpiMeta.some((t) => /\b1 providers\b/.test(t))) fail(`${label}: "1 providers"`);
}

async function checkOverflow(page, label) {
  const o = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth }));
  if (o.sw > o.cw + 1) {
    const culprits = await page.evaluate(() => {
      const cw = document.documentElement.clientWidth;
      return [...document.querySelectorAll('body *')]
        .filter((el) => el.getBoundingClientRect().right > cw + 1 && !el.closest('.table-scroll, .chips'))
        .slice(0, 5)
        .map((el) => `${el.tagName.toLowerCase()}${el.id ? `#${el.id}` : ''}.${[...el.classList].join('.')}`);
    });
    fail(`${label}: horizontal overflow ${o.sw} > ${o.cw} (${culprits.join(', ')})`);
  } else pass(`${label}: no horizontal overflow (${o.sw}px)`);
}

async function setRange(page, v) {
  const wide = page.locator(`.only-wide [role="radio"][data-value="${v}"]`);
  if (await wide.isVisible()) await wide.click();
  else await page.locator(`.only-narrow select:has(option[value="${v}"])`).selectOption(v);
}

async function tabOrder(page, n = 30) {
  // fresh navigation so sequential focus starts at the top of the document
  await page.reload({ waitUntil: 'networkidle' });
  await page.waitForSelector('#forward svg.chart-svg');
  const out = [];
  for (let i = 0; i < n; i++) {
    await page.keyboard.press('Tab');
    out.push(await page.evaluate(() => {
      const el = document.activeElement;
      if (!el || el === document.body) return 'body';
      const name = el.getAttribute('aria-label') || el.textContent?.trim().slice(0, 24) || '';
      return `${el.tagName.toLowerCase()}${el.id ? `#${el.id}` : ''}[${name}]`;
    }));
  }
  return out;
}

async function run() {
  let server = null;
  let base = opt('--base');
  if (!base) {
    server = SERVER_MODE ? await startAppServer() : await startServer();
    base = server.base;
  }
  console.log(`mode: ${SERVER_MODE ? 'server (node server/server.ts)' : 'sample (static)'} · ${base}`);
  const browser = await chromium.launch();
  try {
    for (const vp of [{ w: 1440, h: 900 }, { w: 375, h: 812 }]) {
      for (const theme of ['dark', 'light']) {
        const label = `${vp.w}-${theme}`;
        console.log(`\n# ${label}`);
        const ctx = await browser.newContext({ viewport: { width: vp.w, height: vp.h }, colorScheme: theme, reducedMotion: 'reduce' });
        await ctx.addInitScript((t) => localStorage.setItem('gfd-theme', t), theme);
        const page = await ctx.newPage();
        const errors = watchConsole(page, label);
        await page.goto(`${base}${QUERY}`, { waitUntil: 'networkidle' });
        await page.waitForSelector('#forward svg.chart-svg', { timeout: 10000 });
        const dt = await page.evaluate(() => document.documentElement.dataset.theme);
        if (dt !== theme) fail(`${label}: theme is ${dt}`);
        await checkSections(page, label);
        await page.screenshot({ path: shot(`${label}-full`), fullPage: true });
        await page.screenshot({ path: shot(`${label}-top`) });
        if (vp.w === 375) await checkOverflow(page, label);

        if (theme === 'dark') {
          // keyboard: tab order starts with skip link, then header controls
          const order = await tabOrder(page, vp.w === 375 ? 12 : 30);
          console.log(`  tab order: ${order.join(' > ')}`);
          if (!/skip-link|Skip to dashboard/i.test(order[0])) fail(`${label}: first tab stop is not the skip link (${order[0]})`);
          const iBadge = order.findIndex((x) => x.includes('#fresh-badge'));
          const iRefresh = order.findIndex((x) => x.includes('#refresh-btn'));
          const iTheme = order.findIndex((x) => x.includes('#theme-btn'));
          if (!(iBadge > 0 && iRefresh > iBadge && iTheme > iRefresh)) fail(`${label}: header tab order wrong (${iBadge},${iRefresh},${iTheme})`);
          else pass(`${label}: header tab order`);

          // chart keyboard nav: focus the forward plot, arrow right -> tooltip visible
          await page.locator('#forward svg.chart-svg').focus();
          await page.keyboard.press('Home');
          await page.keyboard.press('ArrowRight');
          await page.keyboard.press('ArrowRight');
          const tipVisible = await page.locator('#forward .chart-tooltip').isVisible();
          if (!tipVisible) fail(`${label}: forward tooltip not shown on keyboard nav`);
          else pass(`${label}: chart keyboard tooltip`);
          await page.keyboard.press('Enter');
          const ladderHead = await page.locator('#forward .ladder-head h3').textContent();
          if (!/Why these prices ·/.test(ladderHead || '')) fail(`${label}: ladder panel not pinned (${ladderHead})`);
          await page.locator('#forward').screenshot({ path: shot(`${label}-forward-tooltip`) });
          await page.keyboard.press('Escape');

          // Kalshi toggle: off by default, on → hollow unconnected markers, table always has a Venue column
          const toggle = page.locator('#show-kalshi');
          if (await toggle.count()) {
            if (await toggle.isChecked()) fail(`${label}: Kalshi toggle should be off by default`);
            await toggle.check();
            const hollowOn = await page.locator('#forward .plot .marker.hollow').count();
            if (!hollowOn) fail(`${label}: Kalshi toggle on but no hollow markers`);
            else pass(`${label}: Kalshi toggle shows ${hollowOn} hollow markers`);
            await page.locator('#forward').screenshot({ path: shot(`${label}-forward-kalshi`) });
            await toggle.uncheck();
          }
          await page.locator('#forward [role="radio"]', { hasText: 'Table' }).click();
          const venueCol = await page.locator('#forward .table-slot thead th', { hasText: 'Venue' }).count();
          const venues = await page.locator('#forward .table-slot tbody td:nth-child(2)').allTextContents();
          if (!venueCol || !venues.includes('Polymarket')) fail(`${label}: forward table lacks a venue column (${venues.slice(0, 4).join(',')})`);
          else pass(`${label}: forward table venues ${[...new Set(venues)].join(', ')}`);
          await page.locator('#forward [role="radio"]', { hasText: 'Chart' }).click();

          // markets: paused Kalshi markets show a badge and no bid/ask
          await page.locator('#markets [role="radio"]', { hasText: 'Kalshi' }).click();
          const kCards = await page.locator('#markets article.market').count();
          if (kCards) {
            const paused = await page.locator('#markets .badge-paused').count();
            const quotes = await page.locator('#markets article.market:has(.badge-paused) .market-quote').allTextContents();
            if (!paused) fail(`${label}: no 'Paused' badge on Kalshi markets`);
            else if (quotes.some((q) => /Bid|Ask/.test(q))) fail(`${label}: paused market still shows bid/ask`);
            else pass(`${label}: ${paused} paused Kalshi markets without bid/ask`);
          }
          await page.locator('#markets [role="radio"]', { hasText: 'All' }).click();

          // 30d range loads history-daily.json lazily
          const dailyReq = page.waitForRequest((r) => r.url().includes('history-daily.json'), { timeout: 5000 }).then(() => true, () => false);
          await setRange(page, '30d');
          if (!(await dailyReq)) fail(`${label}: 30d range did not request history-daily.json`);
          else pass(`${label}: daily history loaded lazily for 30d`);
          await page.waitForTimeout(300);
          if (!SERVER_MODE && !(await page.locator('#history svg.chart-svg').count())) fail(`${label}: 30d history chart missing`);
          await page.locator('#history').screenshot({ path: shot(`${label}-history-30d`) });
          await setRange(page, '7d');

          // table sort via keyboard
          const sortBtn = page.locator('#prices thead th button', { hasText: 'Median' });
          await sortBtn.focus();
          await page.keyboard.press('Enter');
          const aria = await page.locator('#prices thead th[aria-sort]').getAttribute('aria-sort');
          if (aria !== 'ascending') fail(`${label}: sort did not set aria-sort ascending (${aria})`);
          await page.keyboard.press('Enter');
          const aria2 = await page.locator('#prices thead th[aria-sort]').getAttribute('aria-sort');
          if (aria2 !== 'descending') fail(`${label}: second sort did not reverse (${aria2})`);
          else pass(`${label}: keyboard table sort`);

          // table view toggle for charts
          await page.locator('#forward [role="radio"]', { hasText: 'Table' }).click();
          if (!(await page.locator('#forward .table-slot table').isVisible())) fail(`${label}: forward table view missing`);
          await page.locator('#forward [role="radio"]', { hasText: 'Chart' }).click();
          await page.locator('#history [role="radio"]', { hasText: 'Table' }).click();
          const histEmpty = SERVER_MODE && (await page.locator('#history .empty:not([hidden])').count());
          if (!histEmpty && !(await page.locator('#history .table-slot table').isVisible())) fail(`${label}: history table view missing`);
          else pass(`${label}: chart table views`);
          await page.locator('#history [role="radio"]', { hasText: 'Chart' }).click();

          if (SERVER_MODE) {
            // refresh: real server -> POST /api/refresh, progress state, fresh data, no hosted fallback
            const reqP = page.waitForRequest((r) => r.url().endsWith('/api/refresh') && r.method() === 'POST', { timeout: 5000 });
            const resP = page.waitForResponse((r) => r.url().endsWith('/api/refresh'), { timeout: 95000 });
            await page.locator('#refresh-btn').click();
            await reqP.then(() => pass(`${label}: Refresh sent POST /api/refresh`), () => fail(`${label}: Refresh did not POST /api/refresh`));
            const prog = await page.locator('#refresh-progress').textContent();
            if (!/Collecting fresh data/.test(prog || '')) fail(`${label}: progress state not shown (${prog})`);
            const res = await resP.catch(() => null);
            if (!res || res.status() !== 200) fail(`${label}: /api/refresh status ${res?.status()}`);
            await page.waitForFunction(() => /Data updated|up to date/i.test(document.querySelector('#live-status').textContent), null, { timeout: 10000 }).catch(() => {});
            const live = await page.locator('#live-status').textContent();
            if (!/Data updated/i.test(live || '')) fail(`${label}: no "Data updated" announcement after refresh (${live})`);
            if (!(await page.locator('#hosted-note').isHidden())) fail(`${label}: switched to hosted mode in server mode`);
            if (!(await page.locator('#refresh-progress').isHidden())) fail(`${label}: progress state still visible`);
            const btn = await page.locator('#refresh-btn').getAttribute('aria-disabled');
            if (btn !== 'true') fail(`${label}: refresh button not in cooldown`);
            else pass(`${label}: server refresh succeeded (${live})`);
          } else {
            // refresh: static server -> hosted mode note + cooldown
            await page.locator('#refresh-btn').click();
            await page.waitForFunction(() => !document.querySelector('#hosted-note').hidden, null, { timeout: 8000 }).catch(() => fail(`${label}: hosted-mode note not shown`));
            await page.waitForFunction(() => /up to date|updated/i.test(document.querySelector('#live-status').textContent), null, { timeout: 5000 }).catch(() => {});
            const live = await page.locator('#live-status').textContent();
            if (!/up to date|updated/i.test(live || '')) fail(`${label}: live region silent after refresh (${live})`);
            const btn = await page.locator('#refresh-btn').getAttribute('aria-disabled');
            if (btn !== 'true') fail(`${label}: refresh button not in cooldown`);
            else pass(`${label}: refresh hosted fallback + cooldown`);
          }
        }
        // Filter out the expected 501 from python's http.server rejecting POST /api/refresh.
        const real = errors.filter((e) => !/501|Unsupported method/i.test(e));
        if (real.length) real.forEach(fail);
        else pass(`${label}: zero console errors`);
        await ctx.close();
      }
    }

    // ---- degraded data scenarios: must not throw, must render empty/error states
    console.log('\n# degraded data');
    const scenarios = [
      { name: 'empty-snapshot', latest: { status: 200, body: '{}' }, history: { status: 404, body: 'nope' }, expect: '#forward .empty:not([hidden])' },
      { name: 'garbage-fields', latest: { status: 200, body: JSON.stringify({ schema_version: 1, generated_at: 'not a date', sources: [{ id: 1, status: 'weird', error: '<img src=x onerror=alert(1)>' }], gpu_prices: [null, { price_per_gpu_hour: 'x' }], summary: 'nope', forward_curve: [{ gpu_model: 'H100', days_out: 0, price: 2, kind: 'spot' }], prediction_markets: [{ market_id: 'a', title: '<b>x</b>', url: 'javascript:alert(1)', probability: 7 }] }) }, history: { status: 200, body: '{"points":"bad"}' }, expect: '#health table' },
      { name: 'malformed-json', latest: { status: 200, body: '{"generated_at": ' }, history: { status: 404, body: '' }, expect: '#fatal:not([hidden])' },
      { name: 'server-503', latest: { status: 503, body: '' }, history: { status: 503, body: '' }, expect: '#fatal:not([hidden])' },
    ];
    for (const sc of scenarios) {
      const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
      const page = await ctx.newPage();
      const errors = watchConsole(page, sc.name);
      await page.route(`${DATA_GLOB}latest.json*`, (r) => r.fulfill({ status: sc.latest.status, body: sc.latest.body, contentType: 'application/json' }));
      await page.route(`${DATA_GLOB}history.json*`, (r) => r.fulfill({ status: sc.history.status, body: sc.history.body, contentType: 'application/json' }));
      await page.goto(`${base}${QUERY}`, { waitUntil: 'networkidle' });
      await page.waitForTimeout(300);
      if (!(await page.locator(sc.expect).count())) fail(`${sc.name}: expected ${sc.expect}`);
      const injected = await page.evaluate(() => document.querySelectorAll('#dashboard img, #dashboard b').length);
      if (injected) fail(`${sc.name}: data was injected as HTML`);
      const jsLinks = await page.evaluate(() => [...document.querySelectorAll('a[href]')].filter((a) => !a.href.startsWith('http')).length);
      if (jsLinks) fail(`${sc.name}: unsafe link href rendered`);
      // Resource-load errors (the deliberately failing HTTP responses) are expected here.
      const real = errors.filter((e) => !/Failed to load resource|501|Unsupported method/i.test(e));
      if (real.length) real.forEach(fail);
      else pass(`${sc.name}: rendered without errors`);
      await page.screenshot({ path: shot(`degraded-${sc.name}`), fullPage: true });
      await ctx.close();
    }
  } finally {
    await browser.close();
    server?.proc.kill();
    server?.cleanup?.();
  }
  console.log(`\nScreenshots: ${OUT}`);
  if (failures.length) {
    console.error(`\n${failures.length} failure(s)`);
    process.exit(1);
  }
  console.log('\nAll UI smoke checks passed');
}

run().catch((e) => {
  console.error(e);
  process.exit(1);
});
