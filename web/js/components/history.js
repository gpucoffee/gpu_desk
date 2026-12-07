// Price history card: median $/GPU-hr over time per model for one contract.
import { h, clear } from '../dom.js';
import { money, contractLabel, dateTimeShort, dateShortUTC, integer } from '../format.js';
import { colorVar, sortModels } from '../gpu-colors.js';
import { LineChart } from '../charts/line.js';
import { timeTicks } from '../charts/scales.js';
import { chartCard, legendItem } from './chart-card.js';
import { dataTable } from './table.js';
import { RANGES } from '../state.js';

const RANGE_LABEL = { '24h': 'Last 24 hours', '7d': 'Last 7 days', '30d': 'Last 30 days', '90d': 'Last 90 days' };
const HOUR = 3600000;
const DAY = 24 * HOUR;
/** Max spacing before a line breaks, by series resolution: hourly runs > 2.5 h apart, daily medians > 2.5 days apart. */
export const GAP = { hourly: 2.5 * HOUR, daily: 2.5 * DAY };
export const LONG_RANGES = new Set(['30d', '90d']);

/**
 * Merge daily aggregates (older part) with hourly points (recent part) and flag line breaks.
 * points: [{t, res, ...}] sorted by t per series. Returns a new array with `break: true` where the gap
 * to the previous point exceeds the threshold of the coarser of the two resolutions.
 */
export function markBreaks(points) {
  return points.map((p, i) => {
    if (i === 0) return { ...p, break: false };
    const prev = points[i - 1];
    const thr = prev.res === 'daily' || p.res === 'daily' ? GAP.daily : GAP.hourly;
    return { ...p, break: p.t - prev.t > thr };
  });
}

export function mergeResolutions(hourly, daily) {
  const h = (hourly || []).map((p) => ({ ...p, res: 'hourly' }));
  if (!daily || !daily.length) return h;
  const firstHourly = h.length ? h[0].t : Infinity;
  const d = daily.filter((p) => p.t < firstHourly).map((p) => ({ ...p, res: 'daily' }));
  return [...d, ...h];
}

export class HistoryPanel {
  constructor(mount) {
    this.card = chartCard({ id: 'history', title: 'Price history', onViewChange: () => this.paint() });
    mount.append(this.card.section);
    this.chart = new LineChart(this.card.plot);
    this.stats = h('div.history-stats-wrap');
    this.card.extra.append(this.stats);
    this.isolated = null;
    this.loading();
  }

  loading() {
    clear(this.card.legend);
    this.card.subtitle.textContent = 'Loading history…';
  }

  setBusy(b) {
    this.card.section.setAttribute('aria-busy', String(b));
  }

  update({ history, daily, dailyState, gpus, contract, range, ref }) {
    this.history = history;
    this.daily = daily;
    this.dailyState = dailyState; // 'idle' | 'loading' | 'loaded' | 'error'
    this.gpus = gpus;
    this.contract = contract;
    this.range = range;
    this.ref = ref;
    this.paint();
  }

  paint() {
    const hist = this.history;
    const c = this.contract;
    const long = LONG_RANGES.has(this.range);
    const loadingDaily = long && this.dailyState === 'loading';
    this.card.subtitle.textContent = `Median ask · ${contractLabel(c)} · ${RANGE_LABEL[this.range]} · $/GPU-hr${loadingDaily ? ' · loading daily history…' : ''}`;
    if ((!hist || !hist.points.length) && !(long && this.daily?.points.length)) {
      clear(this.stats);
      clear(this.card.legend);
      this.card.setEmpty('No history yet for this selection. History builds up hourly.');
      return;
    }
    const merged = mergeResolutions(hist?.points, long ? this.daily?.points : null);
    const end = this.ref ? this.ref.getTime() : merged[merged.length - 1].t;
    const start = end - RANGES[this.range] * 3600000;
    const pts = merged.filter((p) => p.contract === c && this.gpus.includes(p.gpu_model) && p.t >= start - 60000 && p.t <= end + 60000);
    const models = sortModels([...new Set(pts.map((p) => p.gpu_model))]);
    if (!pts.length) {
      clear(this.card.legend);
      clear(this.stats);
      this.card.setEmpty('No history yet for this selection. History builds up hourly.');
      return;
    }
    const counts = models.map((m) => pts.filter((p) => p.gpu_model === m).length);
    if (Math.max(...counts) < 2) {
      clear(this.card.legend);
      clear(this.stats);
      const runs = new Set(pts.map((p) => p.t)).size;
      this.card.setEmpty(runs === 1
        ? `History builds up hourly: 1 run so far (${dateTimeShort(new Date(pts[0].t))}). The chart appears after the next run.`
        : 'Not enough history for this range. Try a shorter range or check back after the next hourly run.');
      return;
    }
    this.card.setEmpty(null);
    if (this.isolated && !models.includes(this.isolated)) this.isolated = null;
    const bandModel = this.isolated || (models.length === 1 ? models[0] : null);

    const series = models.map((m) => {
      const list = markBreaks(pts.filter((p) => p.gpu_model === m));
      return {
        key: m,
        name: m,
        color: colorVar(m),
        endLabel: true,
        markers: 'end',
        points: list.map((p) => ({ x: p.t, y: p.median, n: p.n, lo: p.min, hi: p.p75, res: p.res, break: p.break })),
        band: m === bandModel ? list.filter((p) => p.min != null).map((p) => ({ x: p.t, break: p.break, lo: Math.min(p.min, p.median), hi: p.p75 != null ? Math.max(p.p75, p.median) : p.median })) : null,
      };
    });
    this.series = series;
    const hasP75 = pts.some((p) => p.p75 != null);
    this.bandModel = bandModel;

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
    const hasDaily = pts.some((p) => p.res === 'daily');
    const gapNote = hasDaily ? 'Points older than 7 days are daily medians. Lines break at missing runs (> 2.5 h hourly, > 2.5 days daily).' : 'Lines break where the hourly collector missed a run (> 2.5 h).';
    this.card.caption.textContent = bandModel
      ? `Shaded: ${bandModel} lowest ask to ${hasP75 ? '75th percentile' : 'median'}. ${gapNote}`
      : `Click a legend item to isolate a GPU and show its price range. ${gapNote}`;

    const first = series[0];
    const desc = `Median ${contractLabel(c).toLowerCase()} price history for ${models.join(', ')}. ${first.name} moved from ${money(first.points[0].y)} to ${money(first.points[first.points.length - 1].y)}.`;

    this.chart.update({
      title: 'Price history',
      desc,
      height: (w) => (w < 520 ? 200 : w < 700 ? 240 : 260),
      series,
      xDomain: [Math.max(start, Math.min(...pts.map((p) => p.t))), end],
      xTicks: (a, b, w) => timeTicks(a, b, this.range, w),
      gap: Infinity, // breaks are per point (resolution-aware), see markBreaks()
      isolated: this.isolated,
      tooltip: (x) => this.tooltip(x),
      liveText: (x) => {
        const t = this.tooltip(x);
        return `${t.header}: ${t.rows.map((r) => `${r.name} ${r.value}`).join(', ')}`;
      },
    });
    this.paintStats(series);
    if (this.card.view === 'table') this.paintTable(series);
  }

  /** Compact per-GPU summary under the chart: latest, change over the range, low–high. */
  paintStats(series) {
    clear(this.stats);
    const rows = series.map((sr) => {
      const ys = sr.points.map((p) => p.y);
      const first = sr.points[0];
      const last = sr.points[sr.points.length - 1];
      const ch = first && last && first.y ? (last.y - first.y) / first.y : null;
      return { sr, last, ch, lo: Math.min(...ys), hi: Math.max(...ys) };
    });
    const table = h('table.history-stats', null,
      h('caption.visually-hidden', { text: `Summary for ${RANGE_LABEL[this.range].toLowerCase()}` }),
      h('thead', null, h('tr', null,
        h('th', { scope: 'col', text: 'GPU' }),
        h('th', { scope: 'col', class: 'num', text: 'Latest' }),
        h('th', { scope: 'col', class: 'num', text: `Change (${this.range})` }),
        h('th', { scope: 'col', class: 'num', text: 'Low – high' }))));
    const tb = h('tbody');
    for (const r of rows) {
      const chText = r.ch == null ? '—' : Math.abs(r.ch) < 0.0005 ? 'flat' : `${r.ch > 0 ? '▲ +' : '▼ −'}${(Math.abs(r.ch) * 100).toFixed(1)}%`;
      tb.append(h('tr', null,
        h('th', { scope: 'row' }, h('span.cell-model', null, h('span.dot', { style: { '--c': r.sr.color }, 'aria-hidden': 'true' }), r.sr.name)),
        h('td.num.tabular', { text: money(r.last?.y) }),
        h('td.num.tabular', { text: chText }),
        h('td.num.tabular', { text: `${money(r.lo)} – ${money(r.hi)}` })));
    }
    table.append(tb);
    this.stats.append(table);
  }

  tooltip(x) {
    const rows = [];
    for (const sr of this.series) {
      const p = sr.points.find((q) => q.x === x);
      if (!p) continue;
      const meta = [`n=${integer(p.n)}`];
      if (sr.key === this.bandModel && p.lo != null) meta.push(`low ${money(p.lo)}`);
      if (sr.key === this.bandModel && p.hi != null) meta.push(`p75 ${money(p.hi)}`);
      rows.push({ color: sr.color, value: money(p.y), name: sr.name, meta: meta.join(' · '), y: p.y });
    }
    rows.sort((a, b) => b.y - a.y);
    const daily = this.series.some((sr) => sr.points.find((q) => q.x === x)?.res === 'daily');
    return { header: daily ? `${dateShortUTC(new Date(x))} · daily median` : dateTimeShort(new Date(x)), rows };
  }

  paintTable(series) {
    const slot = this.card.tableSlot;
    clear(slot);
    // one row per timestamp (newest first), one column per model; cap at 200 rows
    const ts = [...new Set(series.flatMap((sr) => sr.points.map((p) => p.x)))].sort((a, b) => b - a);
    const resAt = new Map(series.flatMap((sr) => sr.points.map((p) => [p.x, p.res])));
    const cols = [{ key: 't', label: 'Time', sortValue: (r) => r.t, render: (r) => (resAt.get(r.t) === 'daily' ? `${dateShortUTC(new Date(r.t))} (daily)` : dateTimeShort(new Date(r.t))), defaultDir: 'desc' }];
    for (const sr of series) {
      cols.push({ key: sr.key, label: sr.name, align: 'right', className: 'tabular', sortValue: (r) => r[sr.key]?.y ?? null, render: (r) => (r[sr.key] ? money(r[sr.key].y) : '—'), cellTitle: (r) => (r[sr.key] ? `n=${r[sr.key].n ?? '—'}` : '') });
    }
    const idx = new Map(series.map((sr) => [sr.key, new Map(sr.points.map((p) => [p.x, p]))]));
    const rows = ts.map((t) => {
      const r = { t };
      for (const sr of series) r[sr.key] = idx.get(sr.key).get(t);
      return r;
    });
    const t = dataTable(cols, rows, { caption: `Median ${contractLabel(this.contract).toLowerCase()} ask per run (daily median before the last 7 days), $/GPU-hr (newest first${rows.length > 200 ? ', latest 200 rows' : ''})`, captionVisible: true, sort: { key: 't', dir: 'desc' }, limit: 200, stickyFirst: true });
    slot.append(h('div.table-scroll.tall', { role: 'region', tabindex: 0, 'aria-label': 'Price history table, scrolls' }, t));
  }
}

