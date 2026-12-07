// Silicon Data public marketing pages (no API; HTML scraping). OPT-IN ONLY.
// Docs: docs/research/marketplaces.md#silicon-data
//   index:   https://www.silicondata.com/products/silicon-index/<gpu>  (Next.js RSC payload: {"key":"h100-neo",...,"rawValue":"3.18","points":[...]})
//   forward: https://www.silicondata.com/products/forward-curve?gpu=<gpu> (sr-only <table>: term months | term rate | implied forward)
// This is licensed index data: the adapter is skipped unless SILICONDATA_SCRAPE=1. Check the site's terms first.
import type { Adapter, CurvePoint, FetchContext } from '../types.ts';
import { daysOut, normalizeGpuModel, num, round } from '../normalize.ts';
import { sleep } from '../http.ts';

const BASE = 'https://www.silicondata.com/products';
export const INDEX_GPUS = ['h100', 'h200', 'b200', 'a100'];
export const FORWARD_GPUS = ['h100', 'a100', 'b200'];

export interface SdIndex {
  key: string;
  gpu_model: string;
  segment: 'neo' | 'hs' | string;
  value: number;
  asOf?: string; // ISO date if parseable
  points: { date: string; price: number }[];
}

export interface SdForwardRow {
  term_months: number;
  term_rate: number;
  forward_rate: number;
}

function decodeEntities(s: string): string {
  return s
    .replace(/<!--.*?-->/g, '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#x27;|&#39;/g, "'")
    .replace(/&nbsp;/g, ' ');
}

const stripTags = (s: string) => decodeEntities(s.replace(/<!--.*?-->/g, '').replace(/<[^>]+>/g, '')).trim();

/** Pure: parse the term/forward table from the forward-curve page. */
export function parseForwardTable(html: string): { gpu_model?: string; rows: SdForwardRow[] } {
  const table = html.match(/<table[\s\S]*?<\/table>/i)?.[0];
  if (!table) return { rows: [] };
  const caption = stripTags(table.match(/<caption[^>]*>([\s\S]*?)<\/caption>/i)?.[1] ?? '');
  const gpu_model = normalizeGpuModel(caption.split(/\s+/)[0]) ?? normalizeGpuModel(caption);
  const rows: SdForwardRow[] = [];
  for (const tr of table.match(/<tr[\s\S]*?<\/tr>/gi) ?? []) {
    const cells = [...tr.matchAll(/<t[hd][^>]*>([\s\S]*?)<\/t[hd]>/gi)].map((m) => stripTags(m[1]));
    if (cells.length < 3) continue;
    const [m, t, f] = cells.map((c) => num(c));
    if (m === undefined || t === undefined || f === undefined) continue; // header row
    rows.push({ term_months: m, term_rate: t, forward_rate: f });
  }
  return { gpu_model, rows };
}

/** Decode Next.js `self.__next_f.push([1,"..."])` chunks into one string. */
export function decodeRsc(html: string): string {
  const parts: string[] = [];
  for (const m of html.matchAll(/self\.__next_f\.push\(\[1,"((?:[^"\\]|\\.)*)"\]\)/g)) {
    try {
      parts.push(JSON.parse(`"${m[1]}"`));
    } catch {
      /* ignore malformed chunk */
    }
  }
  return parts.length ? parts.join('') : html.replace(/\\"/g, '"');
}

/** Extract a balanced JSON object starting at `start` (which must be '{'). */
function balancedObject(s: string, start: number): string | undefined {
  let depth = 0;
  let inStr = false;
  for (let i = start; i < s.length; i++) {
    const c = s[i];
    if (inStr) {
      if (c === '\\') i++;
      else if (c === '"') inStr = false;
    } else if (c === '"') inStr = true;
    else if (c === '{') depth++;
    else if (c === '}') {
      depth--;
      if (depth === 0) return s.slice(start, i + 1);
    }
  }
  return undefined;
}

function parseAsOf(s: unknown): string | undefined {
  const t = String(s ?? '').replace(/^as of\s*/i, '');
  const d = Date.parse(`${t} UTC`);
  return Number.isFinite(d) ? new Date(d).toISOString().slice(0, 10) : undefined;
}

/** Pure: parse spot index objects from the index page. */
export function parseIndexPage(html: string): SdIndex[] {
  const text = decodeRsc(html);
  const out: SdIndex[] = [];
  const seen = new Set<string>();
  for (const m of text.matchAll(/\{"key":"([a-z0-9]+)-([a-z]+)"/g)) {
    const raw = balancedObject(text, m.index!);
    if (!raw) continue;
    let o: any;
    try {
      o = JSON.parse(raw);
    } catch {
      continue;
    }
    const value = num(o.rawValue);
    const gpu_model = normalizeGpuModel(m[1]);
    if (value === undefined || !gpu_model || seen.has(o.key)) continue;
    seen.add(o.key);
    const points = (Array.isArray(o.points) ? o.points : [])
      .map((p: any) => ({ date: String(p?.date ?? ''), price: num(p?.price) }))
      .filter((p: any) => p.date && p.price !== undefined);
    out.push({ key: o.key, gpu_model, segment: m[2], value, asOf: parseAsOf(o.asOf), points });
  }
  return out;
}

function addMonthsIso(isoDate: string, months: number): string {
  const d = new Date(`${isoDate}T00:00:00Z`);
  d.setUTCMonth(d.getUTCMonth() + months);
  return d.toISOString().slice(0, 10);
}

/** Pure: index + forward tables → CurvePoints (kind 'index'). Neo-cloud segment only. */
export function buildSiliconCurve(indices: SdIndex[], forwards: { gpu_model?: string; rows: SdForwardRow[] }[], now: Date): CurvePoint[] {
  const today = now.toISOString().slice(0, 10);
  const curve: CurvePoint[] = [];
  const spotDone = new Set<string>();
  for (const ix of indices) {
    if (ix.segment !== 'neo' || spotDone.has(ix.gpu_model)) continue;
    spotDone.add(ix.gpu_model);
    curve.push({
      gpu_model: ix.gpu_model,
      tenor: 'index',
      days_out: 0,
      price: round(ix.value, 4),
      kind: 'index',
      source: 'silicondata (neo-cloud index)',
      venue: 'silicondata',
      confidence: 'medium',
    });
  }
  for (const f of forwards) {
    if (!f.gpu_model) continue;
    for (const r of f.rows) {
      if (r.term_months <= 0) {
        if (!spotDone.has(f.gpu_model)) {
          spotDone.add(f.gpu_model);
          curve.push({ gpu_model: f.gpu_model, tenor: 'index', days_out: 0, price: r.forward_rate, kind: 'index', source: 'silicondata (neo-cloud index)', venue: 'silicondata', confidence: 'medium' });
        }
        continue;
      }
      const expiry = addMonthsIso(today, r.term_months);
      curve.push({
        gpu_model: f.gpu_model,
        tenor: `${r.term_months}M`,
        expiry,
        days_out: daysOut(expiry, now),
        price: round(r.forward_rate, 4),
        kind: 'index',
        source: 'silicondata (implied forward)',
        venue: 'silicondata',
        confidence: 'medium',
      });
    }
  }
  return curve;
}

export const silicondataAdapter: Adapter = {
  id: 'silicondata',
  name: 'Silicon Data (scrape)',
  kind: 'marketplace',
  skip: (env) => (env.SILICONDATA_SCRAPE === '1' || env.SILICONDATA_SCRAPE === 'true' ? undefined : 'opt-in: set SILICONDATA_SCRAPE=1 (check silicondata.com terms)'),
  async fetch(ctx: FetchContext) {
    const notes: string[] = [];
    const indices: SdIndex[] = [];
    const forwards: { gpu_model?: string; rows: SdForwardRow[] }[] = [];
    const headers = { accept: 'text/html' };
    for (const g of INDEX_GPUS) {
      try {
        indices.push(...parseIndexPage(await ctx.fetchText(`${BASE}/silicon-index/${g}`, { headers })));
      } catch (err) {
        if (ctx.signal?.aborted) throw err;
        notes.push(`index ${g}: ${(err as Error).message}`);
      }
      await sleep(Number(ctx.env.SILICONDATA_DELAY_MS ?? 400), ctx.signal);
    }
    for (const g of FORWARD_GPUS) {
      try {
        const parsed = parseForwardTable(await ctx.fetchText(`${BASE}/forward-curve?gpu=${g}`, { headers }));
        if (parsed.rows.length) forwards.push(parsed);
        else notes.push(`forward ${g}: table not found`);
      } catch (err) {
        if (ctx.signal?.aborted) throw err;
        notes.push(`forward ${g}: ${(err as Error).message}`);
      }
      await sleep(Number(ctx.env.SILICONDATA_DELAY_MS ?? 400), ctx.signal);
    }
    const curve = buildSiliconCurve(indices, forwards, ctx.now);
    if (curve.length === 0) throw new Error(`nothing parsed (page layout changed?)${notes.length ? `: ${notes[0]}` : ''}`);
    return { curve, notes };
  },
};
