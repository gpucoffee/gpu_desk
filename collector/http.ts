// Minimal HTTP helpers on top of global fetch: timeout, retries with exponential
// backoff + jitter on 429/5xx/network errors, descriptive User-Agent, gzip.
//
// Proxy: Node's fetch ignores HTTPS_PROXY unless started with NODE_USE_ENV_PROXY=1
// (or --use-env-proxy). That is configured in package.json scripts, not here.

export const USER_AGENT = 'gpu-forward-desk/1.0 (hourly GPU rental price dashboard; Node.js)';

export interface HttpOptions {
  timeoutMs?: number;       // per attempt, default 20s
  retries?: number;         // extra attempts after the first, default 3
  baseDelayMs?: number;     // backoff base, default 500ms
  maxDelayMs?: number;      // backoff cap, default 8s
  signal?: AbortSignal;     // outer cancellation (e.g. per-adapter timeout)
  fetchImpl?: typeof fetch; // injectable for tests
}

export class HttpError extends Error {
  status: number;
  url: string;
  body: string;
  constructor(status: number, url: string, body: string) {
    super(`HTTP ${status} for ${redact(url)}${body ? `: ${body.slice(0, 200).replace(/\s+/g, ' ')}` : ''}`);
    this.name = 'HttpError';
    this.status = status;
    this.url = url;
    this.body = body;
  }
}

/** Strip query strings that may contain tokens from error messages. */
function redact(url: string): string {
  try {
    const u = new URL(url);
    return u.origin + u.pathname + (u.search ? '?…' : '');
  } catch {
    return url;
  }
}

export function isRetryableStatus(status: number): boolean {
  return status === 408 || status === 425 || status === 429 || (status >= 500 && status <= 599);
}

export function backoffDelay(attempt: number, base = 500, max = 8000, rand: () => number = Math.random): number {
  const exp = Math.min(max, base * 2 ** attempt);
  // "equal jitter": half fixed, half random
  return Math.round(exp / 2 + rand() * (exp / 2));
}

export function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason ?? new Error('aborted'));
    const t = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(t);
      reject(signal?.reason ?? new Error('aborted'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function retryAfterMs(res: Response): number | undefined {
  const h = res.headers.get('retry-after');
  if (!h) return undefined;
  const secs = Number(h);
  if (Number.isFinite(secs)) return Math.max(0, secs * 1000);
  const d = Date.parse(h);
  return Number.isFinite(d) ? Math.max(0, d - Date.now()) : undefined;
}

export async function fetchWithRetry(url: string, init: RequestInit = {}, opts: HttpOptions = {}): Promise<Response> {
  const timeoutMs = opts.timeoutMs ?? 20_000;
  const retries = opts.retries ?? 3;
  const base = opts.baseDelayMs ?? 500;
  const max = opts.maxDelayMs ?? 8_000;
  const doFetch = opts.fetchImpl ?? fetch;

  const headers = new Headers(init.headers);
  if (!headers.has('user-agent')) headers.set('user-agent', USER_AGENT);
  if (!headers.has('accept-encoding')) headers.set('accept-encoding', 'gzip, deflate');

  let lastErr: unknown;
  for (let attempt = 0; attempt <= retries; attempt++) {
    if (opts.signal?.aborted) throw opts.signal.reason ?? new Error('aborted');
    const signals = [AbortSignal.timeout(timeoutMs)];
    if (opts.signal) signals.push(opts.signal);
    if (init.signal) signals.push(init.signal);
    let res: Response;
    try {
      res = await doFetch(url, { ...init, headers, signal: AbortSignal.any(signals) });
    } catch (err) {
      // outer cancellation is final; timeouts / network errors are retried
      if (opts.signal?.aborted) throw opts.signal.reason ?? err;
      lastErr = err;
      if (attempt < retries) {
        await sleep(backoffDelay(attempt, base, max), opts.signal);
        continue;
      }
      const msg = err instanceof Error ? (err.cause instanceof Error ? `${err.message}: ${err.cause.message}` : err.message) : String(err);
      throw new Error(`network error for ${redact(url)}: ${msg}`);
    }
    if (res.ok) return res;
    const body = await res.text().catch(() => '');
    lastErr = new HttpError(res.status, url, body);
    if (isRetryableStatus(res.status) && attempt < retries) {
      const ra = retryAfterMs(res);
      await sleep(Math.min(ra ?? backoffDelay(attempt, base, max), 30_000), opts.signal);
      continue;
    }
    throw lastErr;
  }
  throw lastErr instanceof Error ? lastErr : new Error(String(lastErr));
}

export async function fetchText(url: string, init: RequestInit = {}, opts: HttpOptions = {}): Promise<string> {
  const res = await fetchWithRetry(url, init, opts);
  return res.text();
}

export async function fetchJson(url: string, init: RequestInit = {}, opts: HttpOptions = {}): Promise<any> {
  const headers = new Headers(init.headers);
  if (!headers.has('accept')) headers.set('accept', 'application/json');
  const res = await fetchWithRetry(url, { ...init, headers }, opts);
  const text = await res.text();
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(`invalid JSON from ${redact(url)}: ${text.slice(0, 120).replace(/\s+/g, ' ')}`);
  }
}
