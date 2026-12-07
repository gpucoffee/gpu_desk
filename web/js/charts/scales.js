// Scale + tick helpers shared by all charts.

export function scaleLinear([d0, d1], [r0, r1]) {
  const span = d1 - d0 || 1;
  const f = (v) => r0 + ((v - d0) / span) * (r1 - r0);
  f.invert = (px) => d0 + ((px - r0) / (r1 - r0 || 1)) * span;
  return f;
}

const STEPS = [0.05, 0.1, 0.25, 0.5, 1, 2, 5, 10, 20, 50];

/** Y domain [min-10%, max+10%] snapped to nice ticks; 4–6 ticks. */
export function niceYTicks(min, max, target = 5) {
  if (!Number.isFinite(min) || !Number.isFinite(max)) return { ticks: [0, 1], lo: 0, hi: 1, step: 1 };
  if (min === max) {
    const pad = Math.abs(min) * 0.1 || 1;
    min -= pad;
    max += pad;
  }
  const pad = (max - min) * 0.1;
  let lo = min - pad;
  let hi = max + pad;
  if (min >= 0 && lo < 0) lo = 0;
  let step = STEPS[STEPS.length - 1];
  for (const s of STEPS) {
    const n = Math.ceil(hi / s) - Math.floor(lo / s);
    if (n <= target + 1) {
      step = s;
      break;
    }
  }
  lo = Math.floor(lo / step) * step;
  hi = Math.ceil(hi / step) * step;
  const ticks = [];
  for (let v = lo; v <= hi + step / 2; v += step) ticks.push(Math.round(v * 1000) / 1000);
  return { ticks, lo, hi, step };
}

/** Nearest index in a sorted numeric array. */
export function bisectNearest(arr, v) {
  if (!arr.length) return -1;
  let lo = 0;
  let hi = arr.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (arr[mid] < v) lo = mid;
    else hi = mid;
  }
  return Math.abs(arr[lo] - v) <= Math.abs(arr[hi] - v) ? lo : hi;
}

/** Time ticks for history chart (local time). */
export function timeTicks(t0, t1, rangeKey, width) {
  const HOUR = 3600000;
  const DAY = 24 * HOUR;
  const ticks = [];
  const maxTicks = width < 420 ? 4 : 7;
  if (rangeKey === '24h') {
    let stepH = 4;
    if ((t1 - t0) / (stepH * HOUR) > maxTicks) stepH = 6;
    const d = new Date(t0);
    d.setMinutes(0, 0, 0);
    while (d.getTime() < t0 || d.getHours() % stepH) d.setHours(d.getHours() + 1);
    for (; d.getTime() <= t1; d.setHours(d.getHours() + stepH)) {
      ticks.push({ v: d.getTime(), label: d.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: false }) });
    }
  } else {
    let stepD = rangeKey === '7d' ? 1 : rangeKey === '30d' ? 7 : 14;
    while ((t1 - t0) / (stepD * DAY) > maxTicks) stepD *= 2;
    const d = new Date(t0);
    d.setHours(0, 0, 0, 0);
    if (d.getTime() < t0) d.setDate(d.getDate() + 1);
    for (; d.getTime() <= t1; d.setDate(d.getDate() + stepD)) {
      ticks.push({ v: d.getTime(), label: d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' }) });
    }
  }
  return ticks;
}

/** Calendar ticks (UTC month starts, matching the UTC expiry dates / days_out) for a forward curve whose x is days from `origin`. */
export function forwardTicks(origin, maxDays, width) {
  const DAY = 86400000;
  const ticks = [{ v: 0, label: 'Now' }];
  const everyMonths = width < 420 ? 12 : width < 640 ? 6 : 3;
  const d = new Date(Date.UTC(origin.getUTCFullYear(), origin.getUTCMonth() + 1, 1));
  while (d.getUTCMonth() % everyMonths) d.setUTCMonth(d.getUTCMonth() + 1);
  for (; ; d.setUTCMonth(d.getUTCMonth() + everyMonths)) {
    const days = (d.getTime() - origin.getTime()) / DAY;
    if (days > maxDays) break;
    if (days < maxDays * 0.06) continue; // keep clear of "Now"
    ticks.push({ v: days, label: d.toLocaleDateString('en-US', { month: 'short', year: '2-digit', timeZone: 'UTC' }).replace(' ', " '") });
  }
  return ticks;
}
