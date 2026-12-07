// Decorative sparkline (aria-hidden). Trend glyph, not a measurement.
import { s } from '../dom.js';

/**
 * values: [{t, v}] sorted by t
 * opts: {width, height, domain?: [lo,hi], endColor, midline?: number, gap?: ms}
 * Width is measured by CSS (100%); we draw in a fixed coordinate space with
 * preserveAspectRatio="none" and non-scaling strokes so line weight stays 1.5px.
 */
export function sparkline(values, opts = {}) {
  const W = 200;
  const H = opts.height || 32;
  const svg = s('svg', { class: 'spark', viewBox: `0 0 ${W} ${H}`, preserveAspectRatio: 'none', height: H, 'aria-hidden': 'true', focusable: 'false' });
  const pts = values.filter((p) => Number.isFinite(p.v) && Number.isFinite(p.t));
  if (pts.length < 2) return svg;
  const t0 = pts[0].t;
  const t1 = pts[pts.length - 1].t;
  let [lo, hi] = opts.domain || [Math.min(...pts.map((p) => p.v)), Math.max(...pts.map((p) => p.v))];
  if (!opts.domain) {
    const pad = (hi - lo) * 0.1 || Math.abs(hi) * 0.05 || 1;
    lo -= pad;
    hi += pad;
  }
  const pad = 4;
  const x = (t) => pad + ((t - t0) / (t1 - t0 || 1)) * (W - 2 * pad);
  const y = (v) => pad + (1 - (v - lo) / (hi - lo || 1)) * (H - 2 * pad);
  if (opts.midline != null) {
    svg.append(s('line', { x1: 0, x2: W, y1: y(opts.midline), y2: y(opts.midline), class: 'spark-mid' }));
  }
  const gap = opts.gap ?? Infinity;
  let d = '';
  pts.forEach((p, i) => {
    const brk = i === 0 || p.t - pts[i - 1].t > gap;
    d += `${brk ? 'M' : 'L'}${x(p.t).toFixed(1)},${y(p.v).toFixed(1)}`;
  });
  svg.append(s('path', { d, class: 'spark-line' }));
  const last = pts[pts.length - 1];
  // End dot as a separate HTML-free trick: a zero-length round-capped line keeps
  // a circular shape under preserveAspectRatio="none".
  svg.append(s('line', { x1: x(last.t), x2: x(last.t), y1: y(last.v), y2: y(last.v), class: 'spark-end', style: { stroke: opts.endColor || 'var(--text-secondary)' } }));
  return svg;
}
