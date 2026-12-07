// Hand-rolled SVG line chart: lines with gap breaks, optional band, kind-shaped
// markers, direct end labels with de-collision, crosshair + HTML tooltip,
// keyboard navigation (←/→/Home/End/Esc/Enter), touch scrubbing.
// Renders at the container's real pixel width (no viewBox scaling).

import { h, s, clear } from '../dom.js';
import { moneyTick, money } from '../format.js';
import { scaleLinear, niceYTicks, bisectNearest } from './scales.js';

let uid = 0;

/**
 * opts:
 *  title, desc            accessible name/summary strings
 *  height(width)          plot height in px
 *  series: [{key, name, color, points:[{x,y,onLine?,shape?,hollow?}], band?:[{x,lo,hi}],
 *            dashed?, overlay?, markers:'all'|'end'|'none', endLabel?}]
 *  xDomain: [x0,x1] (optional)
 *  xTicks(x0,x1,width) -> [{v,label}]
 *  gap: max x distance before a line breaks (Infinity)
 *  isolated: series key or null
 *  tooltip(x) -> {header, rows:[{color, value, name, meta, dashed, shape, hollow}]} | null
 *  liveText(x) -> string
 *  onActive(x|null), onSelect(x)
 *  compactBelow: width under which direct labels are dropped (sm)
 */
export class LineChart {
  constructor(container) {
    this.id = `lc${++uid}`;
    this.root = h('div.chart');
    this.tip = h('div.chart-tooltip', { role: 'tooltip', id: `${this.id}-tip`, hidden: true });
    this.live = h('div.visually-hidden', { 'aria-live': 'polite' });
    this.root.append(this.tip, this.live);
    container.append(this.root);
    this.activeIdx = -1;
    this.pinned = false;
    this.opts = null;
    this.width = 0;
    this.ro = new ResizeObserver(() => {
      cancelAnimationFrame(this.raf);
      this.raf = requestAnimationFrame(() => {
        const w = Math.floor(this.root.clientWidth);
        if (w && w !== this.width) this.render();
      });
    });
    this.ro.observe(this.root);
    this.onDocDown = (e) => {
      if (this.pinned && !this.root.contains(e.target)) {
        this.pinned = false;
        this.hide();
      }
    };
    document.addEventListener('pointerdown', this.onDocDown);
  }

  update(opts) {
    this.opts = opts;
    this.render();
  }

  render() {
    const o = this.opts;
    if (!o) return;
    const W = Math.floor(this.root.clientWidth) || 600;
    this.width = W;
    const compact = W < (o.compactBelow ?? 520);
    const visible = o.series.filter((sr) => sr.points.length);
    const labelled = !compact && visible.filter((sr) => sr.endLabel && !sr.overlay).length <= 4;
    const M = { top: 10, right: labelled ? 96 : 16, bottom: 28, left: 52 };
    const PH = o.height(W);
    const H = PH + M.top + M.bottom;
    const pw = Math.max(40, W - M.left - M.right);

    // ---- domains
    const allX = [];
    const allY = [];
    for (const sr of visible) {
      for (const p of sr.points) {
        allX.push(p.x);
        allY.push(p.y);
      }
      for (const b of sr.band || []) allY.push(b.lo, b.hi);
    }
    const [x0, x1] = o.xDomain || [Math.min(...allX), Math.max(...allX)];
    const yt = niceYTicks(Math.min(...allY), Math.max(...allY), compact ? 4 : 5);
    const xPad = o.xPad ?? 0;
    const xs = scaleLinear([x0, x1], [M.left + xPad, M.left + pw - xPad]);
    const ys = scaleLinear([yt.lo, yt.hi], [M.top + PH, M.top]);
    this.xs = xs;
    this.M = M;
    this.PH = PH;

    // crosshair stops: union of x across non-overlay series
    const stopSet = new Set();
    for (const sr of visible) if (!sr.overlay) for (const p of sr.points) stopSet.add(p.x);
    this.stops = [...stopSet].sort((a, b) => a - b);

    const svg = s('svg', {
      class: 'chart-svg',
      width: W,
      height: H,
      role: 'img',
      tabindex: 0,
      'aria-labelledby': `${this.id}-t ${this.id}-d`,
      focusable: 'true',
    });
    svg.append(s('title', { id: `${this.id}-t`, text: o.title }), s('desc', { id: `${this.id}-d`, text: o.desc || '' }));

    // ---- grid + y ticks
    const allInt = yt.ticks.every((t) => Number.isInteger(t));
    const grid = s('g', { class: 'grid', 'aria-hidden': 'true' });
    for (const t of yt.ticks) {
      const y = Math.round(ys(t)) + 0.5;
      if (t !== yt.lo) grid.append(s('line', { x1: M.left, x2: M.left + pw, y1: y, y2: y, class: 'gridline' }));
      grid.append(s('text', { x: M.left - 8, y, dy: '0.32em', class: 'tick tick-y', 'text-anchor': 'end', text: moneyTick(t, allInt) }));
    }
    const by = Math.round(ys(yt.lo)) + 0.5;
    grid.append(s('line', { x1: M.left, x2: M.left + pw, y1: by, y2: by, class: 'axisline' }));
    // x ticks
    const xticks = o.xTicks ? o.xTicks(x0, x1, pw) : [];
    let lastRight = -Infinity;
    for (const t of xticks) {
      const x = xs(t.v);
      if (x < M.left - 1 || x > M.left + pw + 1) continue;
      const approxW = t.label.length * 6.5;
      let anchor = 'middle';
      if (x - approxW / 2 < M.left - 20) anchor = 'start';
      if (x + approxW / 2 > W - 2) anchor = 'end';
      const left = anchor === 'start' ? x : anchor === 'end' ? x - approxW : x - approxW / 2;
      if (left < lastRight + 8) continue;
      lastRight = left + approxW;
      grid.append(s('line', { x1: x, x2: x, y1: by, y2: by + 4, class: 'axisline' }));
      grid.append(s('text', { x, y: by + 18, class: 'tick tick-x', 'text-anchor': anchor, text: t.label }));
    }
    svg.append(grid);

    // ---- bands
    const plot = s('g', { class: 'plot' });
    for (const sr of visible) {
      if (!sr.band || sr.band.length < 2) continue;
      for (const seg of splitSegments(sr.band, o.gap ?? Infinity)) {
        if (seg.length < 2) continue;
        const top = seg.map((b) => `${xs(b.x).toFixed(1)},${ys(b.hi).toFixed(1)}`);
        const bot = seg.map((b) => `${xs(b.x).toFixed(1)},${ys(b.lo).toFixed(1)}`).reverse();
        plot.append(s('path', { d: `M${top.join('L')}L${bot.join('L')}Z`, class: 'band', style: { fill: sr.color } }));
      }
    }
    // ---- lines
    const isolated = o.isolated;
    for (const sr of visible) {
      const g = s('g', { class: `series${sr.overlay ? ' overlay' : ''}`, 'data-key': sr.key });
      if (isolated && sr.key !== isolated && sr.isoKey !== isolated) g.style.opacity = '0.15';
      const linePts = sr.points.filter((p) => p.onLine !== false);
      for (const seg of splitSegments(linePts, o.gap ?? Infinity)) {
        if (seg.length < 2) continue;
        const d = seg.map((p, i) => `${i ? 'L' : 'M'}${xs(p.x).toFixed(1)},${ys(p.y).toFixed(1)}`).join('');
        g.append(s('path', { d, class: sr.dashed ? 'line line-dashed' : 'line', style: { stroke: sr.color } }));
      }
      // markers
      const mk = sr.markers || 'all';
      let mpts = [];
      if (mk === 'all') mpts = sr.points;
      else if (mk === 'end') {
        mpts = sr.points.filter((p) => p.onLine === false);
        if (linePts.length) mpts.push(linePts[linePts.length - 1]);
        // lone points (segments of length 1) still need a marker
        for (const seg of splitSegments(linePts, o.gap ?? Infinity)) if (seg.length === 1) mpts.push(seg[0]);
      }
      for (const p of mpts) g.append(marker(xs(p.x), ys(p.y), p.shape || 'circle', sr.color, p.hollow, 4));
      plot.append(g);
    }
    svg.append(plot);

    // ---- direct end labels
    if (labelled) {
      const items = [];
      for (const sr of visible) {
        if (!sr.endLabel || sr.overlay) continue;
        const lp = sr.points.filter((p) => p.onLine !== false);
        const last = lp[lp.length - 1];
        if (!last) continue;
        items.push({ y: ys(last.y), x: xs(last.x), text: `${sr.name} ${money(last.y)}`, key: sr.key });
      }
      items.sort((a, b) => a.y - b.y);
      const placed = decollide(items.map((i) => i.y), 14, M.top + 4, M.top + PH);
      const lab = s('g', { class: 'end-labels', 'aria-hidden': 'true' });
      const lx = M.left + pw + 8;
      items.forEach((it, i) => {
        const y = placed[i];
        if (Math.abs(y - it.y) > 1 || lx - it.x > 12) {
          lab.append(s('path', { d: `M${(it.x + 6).toFixed(1)},${it.y.toFixed(1)}L${(lx - 2).toFixed(1)},${y.toFixed(1)}`, class: 'leader' }));
        }
        lab.append(s('text', { x: lx, y, dy: '0.32em', class: 'end-label', text: it.text }));
      });
      svg.append(lab);
    }

    // ---- crosshair layer
    this.cross = s('line', { class: 'crosshair', y1: M.top, y2: M.top + PH, x1: -10, x2: -10, visibility: 'hidden' });
    this.hiG = s('g', { class: 'hi-markers', 'aria-hidden': 'true' });
    this.focusRect = s('rect', { class: 'plot-focus', x: M.left - 4, y: M.top - 4, width: pw + 8, height: PH + 8, rx: 4 });
    svg.append(this.cross, this.hiG, this.focusRect);
    this.visible = visible;
    this.ys = ys;

    clear(this.root);
    this.root.append(svg, this.tip, this.live);
    this.svg = svg;
    this.bind(svg);
    if (this.activeIdx >= this.stops.length) this.activeIdx = this.stops.length - 1;
    if (this.pinned && this.activeIdx >= 0) this.show(this.activeIdx, false);
  }

  bind(svg) {
    const o = this.opts;
    const idxAt = (clientX) => {
      const r = svg.getBoundingClientRect();
      return bisectNearest(this.stops.map((v) => this.xs(v)), clientX - r.left);
    };
    svg.addEventListener('pointermove', (e) => {
      if (e.pointerType === 'touch' && !this.pinned) return;
      clearTimeout(this.hideT);
      this.show(idxAt(e.clientX), false);
    });
    svg.addEventListener('pointerleave', (e) => {
      if (e.pointerType === 'touch' || this.pinned) return;
      this.hideT = setTimeout(() => this.hide(), 100);
    });
    svg.addEventListener('pointerdown', (e) => {
      const i = idxAt(e.clientX);
      if (e.pointerType === 'touch') {
        if (this.pinned && i === this.activeIdx) {
          this.pinned = false;
          this.hide();
          return;
        }
        this.pinned = true;
        this.show(i, false);
      }
      if (o.onSelect && i >= 0) o.onSelect(this.stops[i]);
    });
    svg.addEventListener('focus', () => {
      if (this.activeIdx < 0) this.activeIdx = this.stops.length - 1;
      this.show(this.activeIdx, true);
    });
    svg.addEventListener('blur', () => {
      if (!this.pinned) this.hide();
    });
    svg.addEventListener('keydown', (e) => {
      const n = this.stops.length;
      if (!n) return;
      let i = this.activeIdx < 0 ? n - 1 : this.activeIdx;
      if (e.key === 'ArrowRight') i = Math.min(n - 1, i + 1);
      else if (e.key === 'ArrowLeft') i = Math.max(0, i - 1);
      else if (e.key === 'Home') i = 0;
      else if (e.key === 'End') i = n - 1;
      else if (e.key === 'Escape') {
        this.pinned = false;
        this.hide(true);
        return;
      } else if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        if (o.onSelect) o.onSelect(this.stops[i]);
        return;
      } else return;
      e.preventDefault();
      this.show(i, true);
    });
  }

  show(i, announce) {
    const o = this.opts;
    if (i < 0 || i >= this.stops.length) return;
    this.activeIdx = i;
    const xv = this.stops[i];
    const x = this.xs(xv);
    this.cross.setAttribute('x1', x);
    this.cross.setAttribute('x2', x);
    this.cross.setAttribute('visibility', 'visible');
    // grow hovered markers
    clear(this.hiG);
    for (const sr of this.visible) {
      if (sr.overlay) continue;
      for (const p of sr.points) if (p.x === xv) this.hiG.append(marker(x, this.ys(p.y), p.shape || 'circle', sr.color, p.hollow, 5));
    }
    const content = o.tooltip ? o.tooltip(xv) : null;
    if (content) {
      clear(this.tip);
      this.tip.append(h('div.tt-head', { text: content.header }));
      for (const r of content.rows) {
        this.tip.append(
          h('div.tt-row',
            null,
            keyGlyph(r),
            h('span.tt-val', { text: r.value }),
            h('span.tt-name', { text: r.name }),
            r.meta ? h('span.tt-meta', { text: r.meta }) : null),
        );
      }
      if (content.note) this.tip.append(h('div.tt-note', { text: content.note }));
      this.tip.hidden = false;
      // position: prefer right of crosshair, flip to stay inside
      const tw = this.tip.offsetWidth;
      const W = this.width;
      let left = x + 12;
      if (left + tw > W - 4) left = x - 12 - tw;
      left = Math.max(4, left);
      this.tip.style.left = `${left}px`;
      this.tip.style.top = `${this.M.top}px`;
    }
    if (announce && o.liveText) this.live.textContent = o.liveText(xv);
    if (o.onActive) o.onActive(xv);
  }

  hide(clearLive) {
    this.tip.hidden = true;
    if (this.cross) this.cross.setAttribute('visibility', 'hidden');
    if (this.hiG) clear(this.hiG);
    if (clearLive) this.live.textContent = '';
    if (this.opts?.onActive) this.opts.onActive(null);
  }

  destroy() {
    this.ro.disconnect();
    document.removeEventListener('pointerdown', this.onDocDown);
    this.root.remove();
  }
}

function splitSegments(pts, gap) {
  const segs = [];
  let cur = [];
  for (const p of pts) {
    if (cur.length && (p.x - cur[cur.length - 1].x > gap || p.break)) {
      segs.push(cur);
      cur = [];
    }
    cur.push(p);
  }
  if (cur.length) segs.push(cur);
  return segs;
}

/** Spread label ys apart by >= minGap within [lo, hi]. Input must be sorted. */
function decollide(ys, minGap, lo, hi) {
  const out = ys.map((y) => Math.min(hi, Math.max(lo, y)));
  for (let i = 1; i < out.length; i++) if (out[i] - out[i - 1] < minGap) out[i] = out[i - 1] + minGap;
  const over = out.length ? out[out.length - 1] - hi : 0;
  if (over > 0) {
    out[out.length - 1] -= over;
    for (let i = out.length - 2; i >= 0; i--) if (out[i + 1] - out[i] < minGap) out[i] = out[i + 1] - minGap;
  }
  return out;
}

export function marker(cx, cy, shape, color, hollow, r = 4) {
  const cls = `marker${hollow ? ' hollow' : ''}`;
  const style = hollow ? { stroke: color } : { fill: color };
  if (shape === 'diamond') {
    const d = r * 1.35;
    return s('path', { d: `M${cx},${cy - d}L${cx + d},${cy}L${cx},${cy + d}L${cx - d},${cy}Z`, class: cls, style });
  }
  if (shape === 'square') {
    const d = r * 0.95;
    return s('rect', { x: cx - d, y: cy - d, width: d * 2, height: d * 2, rx: 1, class: cls, style });
  }
  if (shape === 'triangle') {
    const d = r * 1.3;
    return s('path', { d: `M${cx},${cy - d}L${cx + d},${cy + d * 0.8}L${cx - d},${cy + d * 0.8}Z`, class: cls, style });
  }
  return s('circle', { cx, cy, r, class: cls, style });
}

function keyGlyph(r) {
  if (r.shape && r.shape !== 'line') {
    const svg = s('svg', { width: 12, height: 12, class: 'tt-key', 'aria-hidden': 'true' });
    svg.append(marker(6, 6, r.shape, r.color, r.hollow, 3.5));
    return svg;
  }
  return h('span', { class: `tt-key tt-line${r.dashed ? ' dashed' : ''}`, style: { '--c': r.color }, 'aria-hidden': 'true' });
}
