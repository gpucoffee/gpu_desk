// Forward curve card. The line per GPU is Polymarket market-implied prices only (monthly "average rental
// price above $K" ladders settled on the Ornn index). Kalshi's ladders are thin and often paused, so they are
// shown as separate, unconnected hollow markers behind an opt-in toggle. Spot/index/term points are markers.
// "Curve N ago" overlays compare like with like (same venue). Ladder panel explains each implied price.
import { h, s, clear } from '../dom.js';
import { money, kindLabel, dateLongUTC, parseDate, pct, isNum, venueLabel } from '../format.js';
import { colorVar, sortModels, modelRank } from '../gpu-colors.js';
import { LineChart, marker } from '../charts/line.js';
import { forwardTicks } from '../charts/scales.js';
import { chartCard, legendItem } from './chart-card.js';
import { segmented } from './segmented.js';
import { dataTable, scrollRegion } from './table.js';
import { inChart, onLine, splitCurve, MIN_LINE_DAYS, LINE_VENUE } from '../curve-model.js';

const SHAPE = { spot: 'diamond', index: 'square', market_implied: 'circle', term_quote: 'triangle' };
const COMPARE = { off: 0, '24h': 24, '7d': 168 };
const VENUE_ORDER = { marketplace: 0, polymarket: 1, kalshi: 2, silicondata: 3, sfcompute: 4 };

export class ForwardPanel {
  constructor(mount, { onShowAll }) {
    this.card = chartCard({ id: 'forward', title: 'Forward curve', onViewChange: () => this.paint() });
    this.onShowAll = onShowAll;
    mount.append(this.card.section);
    this.chart = new LineChart(this.card.plot);
    this.isolated = null;
    this.compare = '24h';
    this.showKalshi = false;
    this.pinnedX = null;
    this.hoverX = null;
    this.compareCtl = segmented({
      label: 'Compare with earlier curve',
      value: this.compare,
      size: 'sm',
      options: [
        { value: 'off', label: 'Off', title: 'Hide earlier curve' },
        { value: '24h', label: '24h ago', title: 'Dashed: curve 24 hours ago' },
        { value: '7d', label: '7d ago', title: 'Dashed: curve 7 days ago' },
      ],
      onChange: (v) => {
        this.compare = v;
        this.paint();
      },
    });
    this.kalshiBox = h('input', { type: 'checkbox', id: 'show-kalshi' });
    this.kalshiBox.addEventListener('change', () => {
      this.showKalshi = this.kalshiBox.checked;
      this.paint();
    });
    this.kalshiToggle = h('label.check-toggle', { for: 'show-kalshi', title: 'Kalshi GPU ladders have thin books and are often paused; shown as hollow, unconnected markers' },
      this.kalshiBox, h('span', { text: 'Show Kalshi (low liquidity)' }));
    this.toolbar = h('div.card-toolbar', null,
      this.kalshiToggle,
      h('span.toolbar-sep', { 'aria-hidden': 'true' }),
      h('span.toolbar-group', null, h('span.toolbar-label', { text: 'Compare' }), this.compareCtl.el));
    this.card.section.querySelector('.chart-figure').prepend(this.toolbar);
    this.kindKey = h('div.kind-key', { 'aria-hidden': 'true' });
    this.card.caption.before(this.kindKey);
    this.ladder = h('div.ladder-panel', { 'aria-label': 'Probability ladder behind the selected point', role: 'region' });
    this.card.extra.append(this.ladder);
    this.card.subtitle.textContent = '$/GPU-hr by settlement month';
  }

  update({ snapshot, history, gpus, contract }) {
    this.snapshot = snapshot;
    this.history = history;
    this.gpus = gpus;
    this.contract = contract;
    this.paint();
  }

  setBusy(b) {
    this.card.section.setAttribute('aria-busy', String(b));
  }

  paint() {
    const snap = this.snapshot;
    if (!snap) return;
    const origin = snap.generatedDate || new Date();
    const pts = snap.forward_curve.filter((p) => this.gpus.includes(p.gpu_model));
    const hasKalshi = pts.some((p) => p.venue === 'kalshi' && p.kind === 'market_implied');
    this.kalshiToggle.hidden = !hasKalshi;
    this.toolbar.querySelector('.toolbar-sep').hidden = !hasKalshi;
    const opt = { showKalshi: this.showKalshi && hasKalshi };
    const chartPts = pts.filter((p) => inChart(p, opt));
    this.chartPts = chartPts;
    const models = sortModels([...new Set(chartPts.map((p) => p.gpu_model))]);
    this.models = models;
    if (!chartPts.length) {
      this.card.setEmpty('No forward quotes for the selected GPUs.', snap.forward_curve.length ? { label: 'Show all GPUs', run: this.onShowAll } : null);
      return;
    }
    this.card.setEmpty(null);
    if (this.isolated && !models.includes(this.isolated)) this.isolated = null;

    // ---- series
    const series = [];
    const overlayHrs = COMPARE[this.compare];
    const prior = overlayHrs ? this.priorCurve(overlayHrs, origin) : new Map();
    this.prior = prior;
    let maxDays = 0;
    for (const m of models) {
      const parts = splitCurve(pts.filter((p) => p.gpu_model === m), opt);
      const all = [...parts.markers, ...parts.line, ...parts.kalshi];
      maxDays = Math.max(maxDays, ...all.map((p) => p.days_out));
      const main = [...parts.markers, ...parts.line].sort((a, b) => a.days_out - b.days_out || kindOrder(a.kind) - kindOrder(b.kind));
      series.push({
        key: m,
        name: m,
        color: colorVar(m),
        endLabel: parts.line.length > 0,
        markers: 'all',
        points: main.map((p) => ({ x: p.days_out, y: p.price, onLine: onLine(p), shape: SHAPE[p.kind], src: p })),
      });
      if (parts.kalshi.length) {
        series.push({
          key: `${m}-kalshi`,
          isoKey: m,
          name: `${m} Kalshi`,
          color: colorVar(m),
          markers: 'all',
          points: parts.kalshi.map((p) => ({ x: p.days_out, y: p.price, onLine: false, shape: 'circle', hollow: true, src: p })),
        });
      }
      const pr = prior.get(`${LINE_VENUE}|${m}`);
      if (pr && pr.length >= 2) {
        series.push({ key: `${m}-prior`, isoKey: m, name: `${m} earlier`, color: colorVar(m), dashed: true, overlay: true, markers: 'none', points: pr.map((q) => ({ x: q.x, y: q.price })) });
      }
    }

    // ---- legend
    clear(this.card.legend);
    for (const m of models) {
      this.card.legend.append(legendItem({
        name: m,
        color: colorVar(m),
        pressed: this.isolated === m,
        onClick: () => {
          this.isolated = this.isolated === m ? null : m;
          this.paint();
        },
      }));
    }
    this.paintKindKey(chartPts, series.some((sr) => sr.overlay));

    // ---- caption
    const notes = [`Line: Polymarket monthly “average rental price above $K” ladders, settled on the Ornn compute price index. Months settling within ${MIN_LINE_DAYS} days are listed in the table only.`];
    notes.push(opt.showKalshi ? 'Hollow circles: Kalshi ladders (thin books, often paused), not connected.' : hasKalshi ? 'Kalshi ladders are hidden (low liquidity); see the toggle or the table.' : '');
    if (this.contract !== 'all') notes.push('Contract filter does not apply to the curve.');
    this.card.caption.textContent = notes.filter(Boolean).join(' ');

    const first = models[0];
    const fl = series.find((sr) => sr.key === first).points.filter((p) => p.onLine);
    const desc = fl.length >= 2
      ? `Forward curve for ${models.join(', ')}. ${first} Polymarket-implied from ${money(fl[0].y)} (${fl[0].src.tenor}) to ${money(fl[fl.length - 1].y)} in ${fl[fl.length - 1].src.tenor}.`
      : `Forward curve for ${models.join(', ')}.`;

    // default pinned = front Polymarket month
    const stops = [...new Set(chartPts.map((p) => p.days_out))].sort((a, b) => a - b);
    if (this.pinnedX == null || !stops.includes(this.pinnedX)) {
      const front = chartPts.filter((p) => onLine(p) && p.ladder.length).sort((a, b) => a.days_out - b.days_out)[0]
        || chartPts.filter((p) => p.ladder.length).sort((a, b) => a.days_out - b.days_out)[0];
      this.pinnedX = front ? front.days_out : stops[0];
    }

    this.chart.update({
      title: 'Forward curve',
      desc,
      height: (w) => (w < 520 ? 200 : w < 700 ? 240 : 260),
      series,
      xDomain: [0, Math.max(30, maxDays)],
      xPad: 10,
      xTicks: (a, b, w) => forwardTicks(origin, b, w),
      isolated: this.isolated,
      tooltip: (x) => this.tooltip(x),
      liveText: (x) => this.liveText(x),
      onActive: (x) => {
        this.hoverX = x;
        this.paintLadder();
      },
      onSelect: (x) => {
        if (!this.pointsAt(x).some((q) => q.ladder.length)) return;
        this.pinnedX = x;
        this.paintLadder();
      },
    });
    this.paintLadder();
    if (this.card.view === 'table') this.paintTable(pts);
  }

  /**
   * Curve from history ~N hours before the latest snapshot, keyed `${venue}|${model}` so overlays and
   * "24h ago" values compare like with like.
   */
  priorCurve(hours, origin) {
    const out = new Map();
    const hist = this.history?.curve;
    if (!hist || !hist.length) return out;
    const target = origin.getTime() - hours * 3600000;
    const tol = 90 * 60000;
    let best = null;
    for (const c of hist) {
      const d = Math.abs(c.t - target);
      if (d <= tol && (best == null || d < Math.abs(best - target))) best = c.t;
    }
    if (best == null) return out;
    for (const c of hist) {
      if (c.t !== best || !this.gpus.includes(c.gpu_model) || c.kind !== 'market_implied') continue;
      const exp = parseDate(c.expiry);
      if (!exp) continue;
      const cur = this.snapshot.forward_curve.find((p) => p.gpu_model === c.gpu_model && p.expiry === c.expiry && p.kind === 'market_implied' && p.venue === c.venue);
      const x = cur ? cur.days_out : Math.round((exp - origin) / 86400000);
      if (x < MIN_LINE_DAYS) continue;
      const key = `${c.venue}|${c.gpu_model}`;
      if (!out.has(key)) out.set(key, []);
      out.get(key).push({ x, price: c.price, expiry: c.expiry });
    }
    for (const l of out.values()) l.sort((a, b) => a.x - b.x);
    this.priorTs = best;
    return out;
  }

  /** Chart points at x (respects the Kalshi toggle and the near-settlement exclusion). */
  pointsAt(x) {
    return (this.chartPts || [])
      .filter((p) => p.days_out === x && this.models.includes(p.gpu_model))
      .sort((a, b) => modelRank(a.gpu_model) - modelRank(b.gpu_model) || (VENUE_ORDER[a.venue] ?? 9) - (VENUE_ORDER[b.venue] ?? 9));
  }

  tenorHeader(x) {
    const at = this.pointsAt(x);
    const mi = at.find((p) => p.kind === 'market_implied');
    if (mi) {
      const exp = parseDate(mi.expiry);
      return exp ? `${mi.tenor} · settles ${dateLongUTC(exp)}` : mi.tenor;
    }
    if (x === 0) return 'Now';
    return at[0]?.tenor || '';
  }

  tooltip(x) {
    const rows = this.pointsAt(x).map((p) => {
      const pr = (this.prior.get(`${p.venue}|${p.gpu_model}`) || []).find((q) => q.x === x);
      const meta = [
        p.kind === 'spot' ? kindLabel(p.kind) : `${venueLabel(p.venue)} · ${kindLabel(p.kind).toLowerCase()}`,
        p.kind === 'term_quote' ? p.tenor : null,
        p.venue === 'kalshi' ? 'low liquidity' : p.confidence === 'low' ? 'low confidence' : null,
        pr ? `${this.compare} ago ${money(pr.price)}` : null,
      ].filter(Boolean).join(' · ');
      return { color: colorVar(p.gpu_model), value: money(p.price), name: p.gpu_model, meta, shape: SHAPE[p.kind], hollow: p.venue === 'kalshi' };
    });
    const hasLadder = this.pointsAt(x).some((p) => p.ladder.length);
    return { header: this.tenorHeader(x), rows, note: hasLadder ? 'Click or press Enter to pin its ladder below' : null };
  }

  liveText(x) {
    const parts = this.pointsAt(x).map((p) => `${p.gpu_model} ${money(p.price)} ${p.kind === 'spot' ? 'marketplace median' : `${venueLabel(p.venue)} ${kindLabel(p.kind).toLowerCase()}`}`);
    return `${this.tenorHeader(x)}: ${parts.join(', ')}`;
  }

  paintKindKey(pts, hasPrior) {
    clear(this.kindKey);
    const kinds = new Set(pts.map((p) => p.kind));
    const item = (shape, label, hollow) => {
      const svg = s('svg', { width: 14, height: 14 });
      svg.append(marker(7, 7, shape, 'var(--text-secondary)', hollow, 3.5));
      return h('span.kind-item', null, svg, h('span', { text: label }));
    };
    if (pts.some(onLine)) this.kindKey.append(h('span.kind-item', null, h('span.key-line', { style: { '--c': 'var(--text-secondary)' } }), h('span', { text: 'Polymarket-implied' })));
    if (kinds.has('spot')) this.kindKey.append(item('diamond', 'Marketplace median (on-demand)'));
    if (kinds.has('index')) this.kindKey.append(item('square', 'Index'));
    if (kinds.has('term_quote')) this.kindKey.append(item('triangle', 'Term quote'));
    if (pts.some((p) => p.venue === 'kalshi')) this.kindKey.append(item('circle', 'Kalshi (low liquidity)', true));
    if (hasPrior) this.kindKey.append(h('span.kind-item', null, h('span.key-line.dashed', { style: { '--c': 'var(--text-secondary)' } }), h('span', { text: `Polymarket curve ${this.compare} ago` })));
  }

  paintLadder() {
    const panel = this.ladder;
    clear(panel);
    if (!this.snapshot || !this.models?.length) return;
    let x = this.hoverX ?? this.pinnedX;
    let at = this.pointsAt(x).filter((p) => p.ladder.length);
    if (!at.length && this.hoverX != null) {
      x = this.pinnedX;
      at = this.pointsAt(x).filter((p) => p.ladder.length);
    }
    const head = h('div.ladder-head', null,
      h('h3', { text: at.length ? `Why these prices · ${this.tenorHeader(x)}` : 'Why these prices' }),
      h('p.ladder-sub', { text: 'Each implied price is the strike where the market’s P(average price above strike) crosses 50%. Hover or select a month on the curve.' }));
    panel.append(head);
    if (!at.length) {
      panel.append(h('p.muted', { text: 'Spot, index and term points come from quotes, not a probability ladder. Select a month on the curve to see its ladder.' }));
      return;
    }
    const grid = h('div.ladder-grid');
    for (const p of at) grid.append(ladderTable(p));
    panel.append(grid);
  }

  /** One row per GPU × venue; Kalshi rows are always listed here, whatever the chart toggle says. */
  paintTable(pts) {
    const slot = this.card.tableSlot;
    clear(slot);
    const cols = [];
    const seen = new Map();
    for (const p of [...pts].sort((a, b) => a.days_out - b.days_out || kindOrder(a.kind) - kindOrder(b.kind))) {
      const key = `${p.kind}|${p.tenor}`;
      if (!seen.has(key)) seen.set(key, { key, label: p.kind === 'spot' ? 'Spot' : p.kind === 'index' ? 'Index' : p.tenor });
    }
    const models = sortModels([...new Set(pts.map((p) => p.gpu_model))]);
    cols.push({ key: 'model', label: 'GPU', render: (r) => h('span.cell-model', null, h('span.dot', { style: { '--c': colorVar(r.model) }, 'aria-hidden': 'true' }), r.model), sortValue: (r) => [models.indexOf(r.model), VENUE_ORDER[r.venue] ?? 9] });
    cols.push({ key: 'venue', label: 'Venue', render: (r) => venueLabel(r.venue), sortValue: (r) => [VENUE_ORDER[r.venue] ?? 9, models.indexOf(r.model)] });
    for (const c of seen.values()) {
      cols.push({
        key: c.key,
        label: c.label,
        align: 'right',
        className: 'tabular',
        sortValue: (r) => r.cells[c.key]?.price ?? null,
        render: (r) => {
          const p = r.cells[c.key];
          if (!p) return '—';
          const flag = p.confidence === 'low' ? '*' : '';
          const near = p.kind === 'market_implied' && p.days_out < MIN_LINE_DAYS ? '†' : '';
          return `${money(p.price)}${flag}${near}`;
        },
        cellTitle: (r) => {
          const p = r.cells[c.key];
          return p ? `${venueLabel(p.venue)} · ${kindLabel(p.kind)} · ${p.source}${p.confidence ? ` · ${p.confidence} confidence` : ''}` : '';
        },
      });
    }
    const groups = new Map();
    for (const p of pts) {
      const k = `${p.gpu_model}|${p.venue}`;
      if (!groups.has(k)) groups.set(k, { model: p.gpu_model, venue: p.venue, cells: {} });
      groups.get(k).cells[`${p.kind}|${p.tenor}`] = p;
    }
    const rows = [...groups.values()];
    const t = dataTable(cols, rows, {
      caption: `Forward curve, $/GPU-hr, by GPU and venue. * low confidence. † settles within ${MIN_LINE_DAYS} days (not charted). Hover a cell for its source.`,
      captionVisible: true,
      sort: { key: 'model', dir: 'asc' },
      stickyFirst: true,
    });
    slot.append(scrollRegion(t, 'Forward curve table, scrolls horizontally'));
  }
}

function kindOrder(k) {
  return { spot: 0, index: 1, term_quote: 2, market_implied: 3 }[k] ?? 9;
}

function ladderTable(p) {
  const lad = p.ladder;
  // crossing: last strike with P >= 0.5 and the next one
  let cross = -1;
  for (let i = 0; i < lad.length; i++) if (lad[i].prob_above >= 0.5) cross = i;
  const venue = venueLabel(p.venue);
  const table = h('table.ladder');
  table.append(h('caption.visually-hidden', { text: `${p.gpu_model} ${p.tenor} ${venue} ladder, implied ${money(p.price)}` }));
  table.append(h('thead', null, h('tr', null,
    h('th', { scope: 'col', text: 'Above' }),
    h('th', { scope: 'col', class: 'num', text: 'P(above)' }))));
  const tb = h('tbody');
  lad.forEach((l, i) => {
    const near = i === cross || i === cross + 1;
    const bar = h('span.lad-bar', { 'aria-hidden': 'true' }, h('span.lad-fill', { style: { width: `${Math.round(l.prob_above * 100)}%` } }));
    tb.append(h('tr', { class: near ? 'near' : '' },
      h('th', { scope: 'row', class: 'tabular', text: money(l.strike) }),
      h('td.num', null, bar, h('span.lad-pct.tabular', { text: pct(l.prob_above) }))));
  });
  table.append(tb);
  const title = h('div.ladder-title', { 'aria-hidden': 'true' },
    h('span', { class: `dot${p.venue === 'kalshi' ? ' dot-hollow' : ''}`, style: { '--c': colorVar(p.gpu_model) } }),
    h('span.ladder-model', { text: p.venue === LINE_VENUE ? p.gpu_model : `${p.gpu_model} · ${venue}` }),
    h('span.ladder-implied', { text: money(p.price) }),
    p.confidence ? h('span', { class: `conf conf-${p.confidence}`, text: p.confidence, title: `${p.confidence} confidence` }) : null);
  const wrap = h('div.ladder-card', null, title, table);
  if (isNum(p.price)) wrap.append(h('p.ladder-src', { text: p.source }));
  return wrap;
}
