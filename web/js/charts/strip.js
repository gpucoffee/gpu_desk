// Spread strip for the prices table: min..max hairline, p25..p75 bar, median tick.
import { s } from '../dom.js';
import { money } from '../format.js';

export function strip(row, domain, color, width = 160) {
  const H = 20;
  const pad = 6;
  const [lo, hi] = domain;
  const x = (v) => pad + ((v - lo) / (hi - lo || 1)) * (width - 2 * pad);
  const svg = s('svg', { class: 'strip', width, height: H, role: 'img', 'aria-label': `Min ${money(row.min)}, P25 ${money(row.p25)}, median ${money(row.median)}, P75 ${money(row.p75)}, max ${money(row.max)}` });
  const cy = H / 2;
  const ok = (v) => Number.isFinite(v);
  if (ok(row.min) && ok(row.max)) {
    svg.append(s('line', { x1: x(row.min), x2: x(row.max), y1: cy, y2: cy, class: 'strip-range' }));
    svg.append(s('line', { x1: x(row.min), x2: x(row.min), y1: cy - 4, y2: cy + 4, class: 'strip-range' }));
    svg.append(s('line', { x1: x(row.max), x2: x(row.max), y1: cy - 4, y2: cy + 4, class: 'strip-range' }));
  }
  if (ok(row.p25) && ok(row.p75)) {
    svg.append(s('rect', { x: x(row.p25), y: cy - 4, width: Math.max(2, x(row.p75) - x(row.p25)), height: 8, rx: 3, class: 'strip-iqr', style: { fill: color } }));
  }
  if (ok(row.median)) {
    svg.append(s('rect', { x: x(row.median) - 1, y: cy - 7, width: 2, height: 14, class: 'strip-median' }));
  }
  return svg;
}
