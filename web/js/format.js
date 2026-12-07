// Number, date and text formatting. All functions are total: bad input -> '—'.

const usd2 = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', minimumFractionDigits: 2, maximumFractionDigits: 2 });
const usd0 = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', minimumFractionDigits: 0, maximumFractionDigits: 0 });
const compactUsd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', notation: 'compact', maximumFractionDigits: 1 });
const int = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 });

export const DASH = '—';
export const isNum = (v) => typeof v === 'number' && Number.isFinite(v);

export function money(v) {
  return isNum(v) ? usd2.format(v) : DASH;
}
export function moneyTick(v, allInt) {
  return isNum(v) ? (allInt ? usd0 : usd2).format(v) : '';
}
export function compactMoney(v) {
  return isNum(v) ? compactUsd.format(v) : DASH;
}
export function integer(v) {
  return isNum(v) ? int.format(v) : DASH;
}

export function pct(p) {
  if (!isNum(p)) return DASH;
  const v = p * 100;
  if (v > 0 && v < 1) return '<1%';
  if (v > 99 && v < 100) return '>99%';
  return `${Math.round(v)}%`;
}
export function cents(p) {
  return isNum(p) ? `${Math.round(p * 100)}¢` : DASH;
}

/** Signed delta '▲ $0.06 (+2.5%)'. Returns {glyph, text, flat, missing}. */
export function priceDelta(now, then) {
  if (!isNum(now) || !isNum(then) || then === 0) return { missing: true, glyph: '–', text: 'no 24h data' };
  const d = now - then;
  const rel = d / then;
  if (Math.abs(rel) < 0.005) return { flat: true, glyph: '–', text: 'flat vs 24h ago' };
  const glyph = d > 0 ? '▲' : '▼';
  const sign = d > 0 ? '+' : '−';
  return { glyph, text: `${sign}${usd2.format(Math.abs(d))} (${sign}${(Math.abs(rel) * 100).toFixed(1)}%) vs 24h ago` };
}

export function ptsDelta(now, then, label) {
  if (!isNum(now) || !isNum(then)) return null;
  const d = Math.round((now - then) * 100);
  if (d === 0) return `– flat vs ${label}`;
  return `${d > 0 ? '▲' : '▼'} ${Math.abs(d)} pts vs ${label}`;
}

export function parseDate(v) {
  if (typeof v !== 'string' && typeof v !== 'number') return null;
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? null : d;
}

export function timeHM(d) {
  return d ? d.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: false }) : DASH;
}
export function dateShort(d) {
  return d ? d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' }) : DASH;
}
export function dateLong(d) {
  return d ? d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) : DASH;
}
// Expiry / settlement / term-start dates are calendar dates in UTC ('2026-12-31' = UTC midnight):
// format them in UTC so the Americas don't see "Dec 30".
export function dateLongUTC(d) {
  return d ? d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' }) : DASH;
}
export function dateShortUTC(d) {
  return d ? d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' }) : DASH;
}
export function monthYear(d) {
  return d ? d.toLocaleDateString('en-US', { month: 'short', year: '2-digit' }).replace(' ', " '") : DASH;
}
export function dateTimeShort(d) {
  return d ? `${dateShort(d)}, ${timeHM(d)}` : DASH;
}
export function utcString(d) {
  if (!d) return '';
  return `${d.toISOString().slice(0, 16).replace('T', ' ')} UTC`;
}

export function relAgo(d, now = Date.now()) {
  if (!d) return '';
  const s = Math.max(0, Math.round((now - d.getTime()) / 1000));
  if (s < 60) return 'just now';
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 48) return `${h} h ago`;
  return `${Math.round(h / 24)} d ago`;
}

export function closesIn(d, now = Date.now()) {
  if (!d) return null;
  const ms = d.getTime() - now;
  if (ms <= 0) return 'Closed';
  const days = ms / 86400000;
  if (days > 30) return `Closes ${dateLongUTC(d)}`;
  if (days >= 1) return `Closes in ${Math.floor(days)} d`;
  return `Closes in ${Math.max(1, Math.round(ms / 3600000))} h`;
}

export function countdown(sec) {
  const s = Math.max(0, Math.ceil(sec));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

const CONTRACT_LABEL = { spot: 'Spot', on_demand: 'On-demand', interruptible: 'Interruptible', term: 'Term' };
export function contractLabel(c) {
  return CONTRACT_LABEL[c] || (typeof c === 'string' && c ? c : DASH);
}

const KIND_LABEL = { spot: 'Marketplace median (on-demand)', market_implied: 'Market-implied', term_quote: 'Term quote', index: 'Index' };
export function kindLabel(k) {
  return KIND_LABEL[k] || (typeof k === 'string' ? k : DASH);
}

const VENUE_LABEL = { polymarket: 'Polymarket', kalshi: 'Kalshi', silicondata: 'Silicon Data', sfcompute: 'SF Compute', marketplace: 'Marketplaces' };
export function venueLabel(v) {
  return VENUE_LABEL[v] || (typeof v === 'string' && v ? v[0].toUpperCase() + v.slice(1) : 'Unknown');
}

/** '1 provider', '3 providers' */
export function plural(n, one, many = `${one}s`) {
  return `${isNum(n) ? int.format(n) : DASH} ${n === 1 ? one : many}`;
}

export function truncate(str, n) {
  const t = String(str ?? '');
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
}

export function str(v, fallback = '') {
  return typeof v === 'string' ? v : v == null ? fallback : String(v);
}
