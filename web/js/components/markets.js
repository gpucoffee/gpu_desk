// Prediction-market cards with venue filter, sort, sparklines, show more.
import { h, clear, safeUrl } from '../dom.js';
import { pct, cents, compactMoney, closesIn, ptsDelta } from '../format.js';
import { MODEL_ORDER } from '../gpu-colors.js';
import { sparkline } from '../charts/sparkline.js';
import { segmented } from './segmented.js';
import { RANGES } from '../state.js';

const VENUE_LABEL = { polymarket: 'Polymarket', kalshi: 'Kalshi' };
const CATEGORY_LABEL = {
  'gpu-prices': 'GPU price', gpu_price: 'GPU price', 'gpu-price': 'GPU price',
  'ai-compute': 'AI compute', ai_compute: 'AI compute',
  nvidia: 'Nvidia', capex: 'Capex', chips: 'Chips',
  'export-control': 'Export control', export_control: 'Export control',
  datacenter: 'Data centers', 'data-centers': 'Data centers',
  'ai-labs': 'AI labs', ai_lab: 'AI labs',
};
/** 'gpu-prices' → 'GPU price'; unknown slugs are humanized ('foo-bar' → 'Foo bar'). */
export function categoryLabel(slug) {
  if (!slug) return '';
  if (CATEGORY_LABEL[slug]) return CATEGORY_LABEL[slug];
  const t = String(slug).replace(/[-_]+/g, ' ').trim();
  return t ? t[0].toUpperCase() + t.slice(1) : '';
}
const venueName = (v) => VENUE_LABEL[v] || (v ? v[0].toUpperCase() + v.slice(1) : 'Unknown');

export class MarketsPanel {
  constructor(mount) {
    this.venue = 'all';
    this.sort = 'volume';
    this.expanded = false;
    this.count = h('span.card-count');
    this.notice = h('div.inline-note', { hidden: true });
    this.grid = h('div.market-grid');
    this.more = h('button.text-btn.show-more', { type: 'button', hidden: true });
    this.more.addEventListener('click', () => {
      this.expanded = true;
      this.paint();
      this.grid.children[this.shownBefore]?.querySelector('a, button')?.focus();
    });
    const venue = segmented({
      label: 'Venue', value: 'all', size: 'sm',
      options: [{ value: 'all', label: 'All' }, { value: 'polymarket', label: 'Polymarket' }, { value: 'kalshi', label: 'Kalshi' }],
      onChange: (v) => { this.venue = v; this.expanded = false; this.paint(); },
    });
    const sortSel = h('select', { 'aria-label': 'Sort markets' },
      h('option', { value: 'volume', text: 'Volume' }),
      h('option', { value: 'closing', text: 'Closing soon' }),
      h('option', { value: 'move', text: 'Biggest 7d move' }));
    sortSel.addEventListener('change', () => { this.sort = sortSel.value; this.paint(); });
    this.section = h('section.card#markets', { 'aria-labelledby': 'markets-title' },
      h('header.card-head', null,
        h('div.card-titles', null, h('h2#markets-title', null, 'Prediction markets ', this.count), h('p.card-sub', { text: 'Directional signal. Never mixed into $ prices.' })),
        h('div.head-controls', null, venue.el, h('label.sort-label', null, h('span', { text: 'Sort' }), sortSel))),
      this.notice, this.grid, this.more);
    mount.append(this.section);
    this.skeleton();
  }

  skeleton() {
    clear(this.grid);
    for (let i = 0; i < 3; i++) this.grid.append(h('div.market.skel-card', null, h('div.skel.skel-line'), h('div.skel.skel-value'), h('div.skel.skel-spark')));
  }

  setBusy(b) {
    this.section.setAttribute('aria-busy', String(b));
  }

  update({ snapshot, history, gpus, range }) {
    this.snapshot = snapshot;
    this.history = history;
    this.gpus = gpus;
    this.range = range;
    this.paint();
  }

  paint() {
    const snap = this.snapshot;
    if (!snap) return;
    const now = Date.now();
    const predSources = snap.sources.filter((s) => s.kind === 'prediction');
    const failed = predSources.filter((s) => s.status === 'error');
    const okNames = predSources.filter((s) => s.status === 'ok').map((s) => s.name);

    // GPU tag scoping: hide markets that name an unselected GPU model
    const otherModels = MODEL_ORDER.filter((m) => !this.gpus.includes(m));
    let list = snap.prediction_markets.filter((m) => (m.gpu_model
      ? !otherModels.includes(m.gpu_model)
      : !otherModels.some((om) => new RegExp(`\\b${om}\\b`, 'i').test(m.title))));
    if (this.venue !== 'all') list = list.filter((m) => m.venue === this.venue);

    const histBy = new Map();
    for (const p of this.history?.markets || []) {
      if (!histBy.has(p.market_id)) histBy.set(p.market_id, []);
      histBy.get(p.market_id).push(p);
    }
    const ref = snap.generatedDate ? snap.generatedDate.getTime() : now;
    const weekAgo = (id) => {
      const arr = histBy.get(id);
      if (!arr) return null;
      const target = ref - 7 * 86400000;
      let best = null;
      for (const p of arr) if (Math.abs(p.t - target) <= 12 * 3600000 && (!best || Math.abs(p.t - target) < Math.abs(best.t - target))) best = p;
      // fall back to earliest point if history is shorter than 7d
      return best || null;
    };
    const items = list.map((m) => {
      const closed = m.close && m.close.getTime() <= now;
      const wk = weekAgo(m.market_id);
      return { m, closed, wk, move: wk && m.probability != null ? Math.abs(m.probability - wk.probability) : -1 };
    });
    items.sort((a, b) => {
      if (a.closed !== b.closed) return a.closed ? 1 : -1;
      if (this.sort === 'closing') return (a.m.close?.getTime() ?? Infinity) - (b.m.close?.getTime() ?? Infinity);
      if (this.sort === 'move') return b.move - a.move;
      return (b.m.volume_usd ?? -1) - (a.m.volume_usd ?? -1);
    });

    const open = items.filter((i) => !i.closed).length;
    this.count.textContent = `· ${open} open`;

    // source notices
    if (failed.length && predSources.length && failed.length === predSources.length) {
      this.notice.hidden = false;
      this.notice.textContent = 'Prediction markets are unavailable.';
    } else if (failed.length) {
      this.notice.hidden = false;
      this.notice.textContent = `Couldn't load ${failed.map((f) => f.name).join(', ')} markets. ${okNames.join(', ')} shown.`;
    } else this.notice.hidden = true;

    clear(this.grid);
    if (!items.length) {
      this.grid.append(h('div.empty', null, h('p', { text: snap.prediction_markets.length ? 'No markets match these filters.' : 'No GPU-related markets are open right now.' })));
      this.more.hidden = true;
      return;
    }
    const narrow = this.section.clientWidth < 600;
    const cap = this.expanded ? Infinity : narrow ? 4 : 6;
    this.shownBefore = Math.min(cap, items.length);
    const minRangeH = Math.max(RANGES[this.range] || 168, 168);
    for (const it of items.slice(0, cap)) this.grid.append(this.card(it, histBy.get(it.m.market_id) || [], ref, minRangeH, now));
    const rest = items.length - cap;
    this.more.hidden = rest <= 0;
    if (rest > 0) this.more.textContent = `Show ${rest} more`;
  }

  card({ m, closed, wk }, hist, ref, rangeH, now) {
    const venue = venueName(m.venue);
    const titleId = `mk-${m.market_id.replace(/[^\w-]/g, '_')}`;
    const close = closesIn(m.close, now);
    const head = h('div.market-head', null,
      h('span.badge', { text: venue }),
      m.category ? h('span.market-cat', { text: categoryLabel(m.category) }) : null,
      m.tradable ? null : h('span.badge.badge-paused', { text: 'Paused', title: `Trading is paused on ${venue}; the probability is the last traded price` }),
      close ? h('span', { class: `market-close${closed ? ' closed' : ''}`, text: close }) : null);
    const title = h('h3.market-title', { id: titleId, title: m.title, text: m.title });
    const p = m.probability;
    const probRow = h('div.market-prob', null,
      h('span.outcome', { text: m.outcome }),
      h('span.prob', { text: pct(p) }));
    const meter = h('div', {
      class: `meter${closed ? ' closed' : ''}`,
      role: 'meter',
      'aria-valuemin': 0,
      'aria-valuemax': 100,
      'aria-valuenow': p == null ? 0 : Math.round(p * 100),
      'aria-label': `${m.outcome} probability ${pct(p)}`,
    }, h('span.meter-fill', { style: { width: `${p == null ? 0 : Math.max(0.5, p * 100)}%` } }));
    const delta = wk ? ptsDelta(p, wk.probability, '7d ago') : null;
    const series = hist.filter((x) => x.t >= ref - rangeH * 3600000).map((x) => ({ t: x.t, v: x.probability }));
    const spark = series.length >= 2
      ? h('div.market-spark', null, sparkline(series, { height: 28, domain: [0, 1], midline: 0.5, endColor: 'var(--meter-fill)', gap: 6 * 3600000 }))
      : h('p.muted.small', { text: this.history ? 'Not enough history' : '' });
    const vol = m.volume_usd != null ? `${compactMoney(m.volume_usd)} volume` : 'volume —';
    const quote = h('p.market-quote.tabular', { text: m.tradable ? `Bid ${cents(m.bid)} · Ask ${cents(m.ask)} · ${vol}` : `Last trade ${pct(p)} · trading paused · ${vol}` });
    const url = safeUrl(m.url);
    const link = url
      ? h('a.market-link', { href: url, target: '_blank', rel: 'noopener noreferrer', 'aria-label': `Open '${m.title}' on ${venue} (opens in new tab)`, text: `Open on ${venue} ↗` })
      : null;
    return h('article.market', { 'aria-labelledby': titleId, class: `market${closed ? ' is-closed' : ''}` },
      head, title, probRow, meter,
      h('p.market-delta', { text: delta || (this.history ? '– no 7d data' : '') }),
      spark, quote, link);
  }
}

