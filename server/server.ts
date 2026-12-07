// Optional live server (zero deps): static web/ + data/, JSON API, hourly in-process collection.
//   GET  /                → web/ (index.html)
//   GET  /data/*          → data/ (no-cache)
//   GET  /api/snapshot    → data/latest.json
//   GET  /api/history     → data/history.json        (hourly, last 7 days)
//   GET  /api/history-daily → data/history-daily.json (daily medians, last 90 days)
//   GET  /api/health      → status JSON
//   POST /api/refresh     → run the collector now (single-flight, 60 s cooldown → 429 + Retry-After)
//                           same-origin only (Origin / Sec-Fetch-Site), plus a token when REFRESH_TOKEN is set
// Env: PORT (default 8787), HOST (default 127.0.0.1 — set HOST=0.0.0.0 to expose on the LAN),
//      SCHEDULE=0 disables the hourly scheduler, REFRESH_TOKEN requires `Authorization: Bearer <token>` or
//      `X-Refresh-Token: <token>` on POST /api/refresh, DATA_DIR overrides ./data,
//      REFRESH_COOLDOWN_S (default 60) spaces manual refreshes, COLLECT_ONLY=id,id limits server-triggered collections to those sources (merged into the snapshot).
import { createServer } from 'node:http';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import { scrubSecrets } from '../collector/collect.ts';
import { createHash, timingSafeEqual } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { readFile, stat } from 'node:fs/promises';
import { extname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Snapshot } from '../collector/types.ts';

export const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.webmanifest': 'application/manifest+json',
};

export interface RefreshResult {
  snapshot: Snapshot;
  ok: boolean;
}

export interface ServerOptions {
  webDir?: string;
  dataDir?: string;
  /** Runs one collection (and persists it). Defaults to collector/collect.ts. */
  collect?: () => Promise<RefreshResult>;
  cooldownMs?: number;           // default 60 s
  scheduleIntervalMs?: number;   // default 1 h; 0 disables
  /** When set, POST /api/refresh must carry this token (Bearer or X-Refresh-Token). */
  refreshToken?: string;
  log?: (level: string, msg: string, extra?: Record<string, unknown>) => void;
}

export function jsonLog(level: string, msg: string, extra: Record<string, unknown> = {}): void {
  const line = JSON.stringify({ ts: new Date().toISOString(), level, msg, ...extra });
  if (level === 'error' || level === 'warn') console.error(line);
  else console.log(line);
}

/** Inline <script> hashes so the CSP can stay strict ('self' + hashes) while allowing a theme bootstrap script. */
export function inlineScriptHashes(html: string): string[] {
  const out: string[] = [];
  for (const m of html.matchAll(/<script(?![^>]*\bsrc\s*=)[^>]*>([\s\S]*?)<\/script>/gi)) {
    if (!m[1].trim()) continue;
    out.push(`'sha256-${createHash('sha256').update(m[1], 'utf8').digest('base64')}'`);
  }
  return out;
}

export function buildCsp(scriptHashes: string[] = []): string {
  return [
    "default-src 'self'",
    `script-src 'self'${scriptHashes.length ? ' ' + scriptHashes.join(' ') : ''}`,
    "style-src 'self' 'unsafe-inline'", // inline style attributes on SVG
    "img-src 'self' data:",
    "connect-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join('; ');
}

function securityHeaders(res: ServerResponse, csp = buildCsp()): void {
  res.setHeader('Content-Security-Policy', csp);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
}

function sendJson(res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): void {
  const buf = Buffer.from(JSON.stringify(body));
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': buf.length, 'Cache-Control': 'no-cache', ...headers });
  res.end(buf);
}

/** Resolve a URL path under root; undefined if it escapes root (path traversal) or is malformed. */
export function safeJoin(root: string, urlPath: string): string | undefined {
  let decoded: string;
  try {
    decoded = decodeURIComponent(urlPath);
  } catch {
    return undefined;
  }
  if (decoded.includes('\0')) return undefined;
  const rootAbs = resolve(root);
  const full = resolve(rootAbs, '.' + (decoded.startsWith('/') ? decoded : '/' + decoded));
  if (full !== rootAbs && !full.startsWith(rootAbs + sep)) return undefined;
  return full;
}

async function serveFile(req: IncomingMessage, res: ServerResponse, file: string, opts: { noCache: boolean }): Promise<boolean> {
  let st;
  try {
    st = await stat(file);
    if (st.isDirectory()) {
      file = join(file, 'index.html');
      st = await stat(file);
    }
  } catch {
    return false;
  }
  if (!st.isFile()) return false;
  // HTML (incl. "/" → index.html) and JS/CSS revalidate on every load so a deploy never mixes module versions.
  const ext = extname(file).toLowerCase();
  const noCache = opts.noCache || ext === '.html' || ext === '.js' || ext === '.mjs' || ext === '.css';
  const etag = `W/"${st.size.toString(16)}-${Math.floor(st.mtimeMs).toString(16)}"`;
  const lastModified = new Date(Math.floor(st.mtimeMs / 1000) * 1000).toUTCString();
  const type = MIME[extname(file).toLowerCase()] ?? 'application/octet-stream';
  const headers: Record<string, string> = {
    'Content-Type': type,
    ETag: etag,
    'Last-Modified': lastModified,
    'Cache-Control': noCache ? 'no-cache' : 'public, max-age=300',
  };
  const inm = req.headers['if-none-match'];
  const ims = req.headers['if-modified-since'];
  const notModified = inm ? inm.split(',').map((s) => s.trim()).includes(etag) : ims ? Date.parse(ims) >= Date.parse(lastModified) : false;
  if (notModified) {
    res.writeHead(304, headers);
    res.end();
    return true;
  }
  let body = await readFile(file);
  if (type.startsWith('text/html')) res.setHeader('Content-Security-Policy', buildCsp(inlineScriptHashes(body.toString('utf8'))));
  // gzip text responses (history.json is ~1–2 MB raw, ~10x smaller gzipped)
  const compressible = /^(text\/|application\/json|image\/svg)/.test(type);
  if (compressible) headers.Vary = 'Accept-Encoding';
  if (compressible && body.length > 1024 && /\bgzip\b/.test(String(req.headers['accept-encoding'] ?? ''))) {
    body = gzipSync(body, { level: 6 });
    headers['Content-Encoding'] = 'gzip';
  }
  headers['Content-Length'] = String(body.length);
  res.writeHead(200, headers);
  res.end(req.method === 'HEAD' ? undefined : body);
  return true;
}

/**
 * CSRF / abuse guard for POST /api/refresh.
 *  - Browsers: `Sec-Fetch-Site` must be 'same-origin' (or 'none'), and `Origin`, when present, must match Host.
 *  - Non-browser clients (curl, CI) send neither header and are allowed — unless a token is configured.
 *  - With a token configured every request needs `Authorization: Bearer <token>` or `X-Refresh-Token: <token>`.
 * Returns undefined when allowed, else [status, message].
 */
export function checkRefreshAuth(req: IncomingMessage, token?: string): [number, string] | undefined {
  const sfs = header(req, 'sec-fetch-site');
  if (sfs && sfs !== 'same-origin' && sfs !== 'none') return [403, 'cross-site refresh requests are not allowed'];
  const origin = header(req, 'origin');
  if (origin) {
    let host: string | undefined;
    try {
      host = new URL(origin).host;
    } catch {
      return [403, 'bad origin'];
    }
    if (!host || host !== header(req, 'host')) return [403, 'cross-origin refresh requests are not allowed'];
  }
  if (token) {
    const auth = header(req, 'authorization');
    const given = auth?.toLowerCase().startsWith('bearer ') ? auth.slice(7).trim() : header(req, 'x-refresh-token');
    if (!given || !safeEqual(given, token)) return [401, 'refresh token required'];
  }
  return undefined;
}

function header(req: IncomingMessage, name: string): string | undefined {
  const v = req.headers[name];
  return Array.isArray(v) ? v[0] : v;
}

function safeEqual(a: string, b: string): boolean {
  const ha = createHash('sha256').update(a).digest();
  const hb = createHash('sha256').update(b).digest();
  return timingSafeEqual(ha, hb);
}

export interface AppServer {
  server: Server;
  refresh: () => Promise<{ status: 'ok' | 'busy' | 'cooldown'; retryAfterS?: number; result?: RefreshResult; error?: string }>;
  stop: () => Promise<void>;
}

export function createApp(opts: ServerOptions = {}): AppServer {
  const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
  const webDir = resolve(opts.webDir ?? join(root, 'web'));
  const dataDir = resolve(opts.dataDir ?? join(root, 'data'));
  const cooldownMs = opts.cooldownMs ?? 60_000;
  const refreshToken = opts.refreshToken || undefined;
  const log = opts.log ?? jsonLog;
  const started = Date.now();
  const collectFn =
    opts.collect ??
    (async () => {
      const { collect } = await import('../collector/collect.ts');
      const only = (process.env.COLLECT_ONLY ?? '').split(',').map((x) => x.trim()).filter(Boolean);
      const r = await collect({ dataDir, only: only.length ? only : undefined });
      return { snapshot: r.snapshot, ok: r.ok };
    });

  let inflight: Promise<RefreshResult> | undefined;
  let lastRunStarted = 0;
  let lastRun: { at: string; ok: boolean; duration_ms: number; error?: string } | undefined;

  async function runCollection(trigger: string): Promise<RefreshResult> {
    if (inflight) return inflight;
    lastRunStarted = Date.now();
    log('info', 'collection started', { trigger });
    inflight = (async () => {
      const t0 = Date.now();
      try {
        const r = await collectFn();
        lastRun = { at: new Date().toISOString(), ok: r.ok, duration_ms: Date.now() - t0 };
        log(r.ok ? 'info' : 'warn', 'collection finished', { trigger, ok: r.ok, duration_ms: lastRun.duration_ms, sources: r.snapshot.sources.map((s) => `${s.id}:${s.status}`) });
        return r;
      } catch (err) {
        lastRun = { at: new Date().toISOString(), ok: false, duration_ms: Date.now() - t0, error: String((err as Error)?.message ?? err) };
        log('error', 'collection failed', { trigger, error: scrubSecrets(String(lastRun.error), process.env) });
        throw err;
      } finally {
        inflight = undefined;
      }
    })();
    return inflight;
  }

  async function refresh(): ReturnType<AppServer['refresh']> {
    if (inflight) {
      // estimate the remaining time from the previous run's duration (default 30 s)
      const expected = lastRun?.duration_ms ?? 30_000;
      return { status: 'busy', retryAfterS: Math.max(5, Math.ceil((expected - (Date.now() - lastRunStarted)) / 1000)) };
    }
    const since = Date.now() - lastRunStarted;
    if (lastRunStarted && since < cooldownMs) return { status: 'cooldown', retryAfterS: Math.ceil((cooldownMs - since) / 1000) };
    try {
      return { status: 'ok', result: await runCollection('api') };
    } catch (err) {
      return { status: 'ok', error: String((err as Error)?.message ?? err) };
    }
  }

  async function readData(name: string): Promise<Buffer | undefined> {
    try {
      return await readFile(join(dataDir, name));
    } catch {
      return undefined;
    }
  }

  const server = createServer(async (req, res) => {
    const t0 = Date.now();
    const url = new URL(req.url ?? '/', 'http://localhost');
    const path = url.pathname;
    securityHeaders(res);
    res.on('finish', () => {
      if (path !== '/api/health') log('info', 'request', { method: req.method, path, status: res.statusCode, ms: Date.now() - t0 });
    });
    try {
      if (path.startsWith('/api/')) {
        if (path === '/api/refresh') {
          if (req.method !== 'POST') return sendJson(res, 405, { error: 'method not allowed' }, { Allow: 'POST' });
          req.resume();
          const denied = checkRefreshAuth(req, refreshToken);
          if (denied) {
            log('warn', 'refresh rejected', { status: denied[0], reason: denied[1] });
            return sendJson(res, denied[0], { error: denied[1] }, denied[0] === 401 ? { 'WWW-Authenticate': 'Bearer' } : {});
          }
          const r = await refresh();
          if (r.status !== 'ok') {
            return sendJson(res, 429, { error: r.status === 'busy' ? 'refresh already running' : 'cooldown', retry_after_s: r.retryAfterS }, { 'Retry-After': String(r.retryAfterS ?? 60) });
          }
          if (r.error || !r.result) return sendJson(res, 502, { error: r.error ?? 'collection failed' });
          return sendJson(res, r.result.ok ? 200 : 502, r.result.snapshot);
        }
        if (req.method !== 'GET' && req.method !== 'HEAD') return sendJson(res, 405, { error: 'method not allowed' }, { Allow: 'GET, HEAD' });
        if (path === '/api/health') {
          const latest = await readData('latest.json');
          let generated_at: string | undefined;
          let sources: unknown;
          if (latest) {
            try {
              const s = JSON.parse(latest.toString('utf8')) as Snapshot;
              generated_at = s.generated_at;
              sources = s.sources.map((x) => ({ id: x.id, status: x.status, record_count: x.record_count }));
            } catch {
              /* corrupt file */
            }
          }
          const age = generated_at ? Math.round((Date.now() - Date.parse(generated_at)) / 1000) : undefined;
          return sendJson(res, 200, {
            status: generated_at ? (age! > 3 * 3600 ? 'stale' : 'ok') : 'no-data',
            uptime_s: Math.round((Date.now() - started) / 1000),
            data_generated_at: generated_at ?? null,
            data_age_s: age ?? null,
            refreshing: Boolean(inflight),
            last_run: lastRun ?? null,
            sources: sources ?? [],
          });
        }
        const file = path === '/api/snapshot' ? 'latest.json' : path === '/api/history' ? 'history.json' : path === '/api/history-daily' ? 'history-daily.json' : undefined;
        if (!file) return sendJson(res, 404, { error: 'not found' });
        const ok = await serveFile(req, res, join(dataDir, file), { noCache: true });
        if (!ok) return sendJson(res, 503, { error: `${file} not available yet; run npm run collect` });
        return;
      }
      if (req.method !== 'GET' && req.method !== 'HEAD') return sendJson(res, 405, { error: 'method not allowed' }, { Allow: 'GET, HEAD' });
      const isData = path === '/data' || path.startsWith('/data/');
      const root = isData ? dataDir : webDir;
      const rel = isData ? path.slice('/data'.length) || '/' : path;
      const file = safeJoin(root, rel);
      if (!file) return sendJson(res, 400, { error: 'bad path' });
      // hide dotfiles and temp files
      if (/(^|[\\/])\.[^\\/]/.test(rel) || file.endsWith('.tmp')) return sendJson(res, 404, { error: 'not found' });
      const ok = await serveFile(req, res, file, { noCache: isData });
      if (!ok) sendJson(res, 404, { error: 'not found' });
    } catch (err) {
      log('error', 'request failed', { path, error: scrubSecrets(String((err as Error)?.message ?? err), process.env) });
      if (!res.headersSent) sendJson(res, 500, { error: 'internal error' });
      else res.end();
    }
  });

  // Hourly scheduler aligned to :17 past the hour (same minute as the GitHub cron).
  const interval = opts.scheduleIntervalMs ?? 3_600_000;
  let alignTimer: ReturnType<typeof setTimeout> | undefined;
  let tick: ReturnType<typeof setInterval> | undefined;
  if (interval > 0) {
    const scheduled = () => {
      runCollection('schedule').catch(() => {});
    };
    let delay: number;
    if (interval === 3_600_000) {
      const now = new Date();
      const next = new Date(now);
      next.setUTCMinutes(17, 0, 0);
      if (next.getTime() <= now.getTime()) next.setUTCHours(next.getUTCHours() + 1);
      delay = next.getTime() - now.getTime();
    } else delay = interval;
    alignTimer = setTimeout(() => {
      scheduled();
      tick = setInterval(scheduled, interval);
      tick.unref();
    }, delay);
    alignTimer.unref();
  }

  async function stop(): Promise<void> {
    if (alignTimer) clearTimeout(alignTimer);
    if (tick) clearInterval(tick);
    if (server.listening) {
      const closed = new Promise<void>((r) => server.close(() => r()));
      server.closeIdleConnections?.();
      await closed;
    }
    if (inflight) await inflight.catch(() => {});
  }

  return { server, refresh, stop };
}

// ---------------------------------------------------------------- main
const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const port = Number(process.env.PORT ?? 8787);
  const host = process.env.HOST || '127.0.0.1';
  const app = createApp({
    scheduleIntervalMs: process.env.SCHEDULE === '0' ? 0 : 3_600_000,
    refreshToken: process.env.REFRESH_TOKEN || undefined,
    dataDir: process.env.DATA_DIR || undefined,
    cooldownMs: process.env.REFRESH_COOLDOWN_S ? Math.max(0, Number(process.env.REFRESH_COOLDOWN_S)) * 1000 : undefined,
  });
  app.server.listen(port, host, () =>
    jsonLog('info', 'listening', {
      url: `http://${host === '0.0.0.0' || host === '127.0.0.1' ? 'localhost' : host}:${port}`,
      host,
      refresh_token: Boolean(process.env.REFRESH_TOKEN),
    }));
  let stopping = false;
  const shutdown = (sig: string) => {
    if (stopping) return;
    stopping = true;
    jsonLog('info', 'shutting down', { signal: sig });
    const force = setTimeout(() => process.exit(1), 10_000);
    force.unref();
    app.stop().then(() => process.exit(0), () => process.exit(1));
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}
