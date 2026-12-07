// Pure forward-curve selection rules shared by the forward card and the KPI tiles (unit-tested under Node).
//  - The curve *line* per GPU is Polymarket market-implied points only (one venue → no zig-zag).
//  - Kalshi market-implied points are a separate, unconnected, opt-in series (thin books, often paused).
//  - Market-implied points settling in < MIN_LINE_DAYS days are kept out of the chart (they sit on top of
//    the spot point and mostly reflect already-observed index prints) but stay in the table.
//  - Spot / index / term points are unconnected markers.

export const MIN_LINE_DAYS = 3;
export const LINE_VENUE = 'polymarket';

const CONF_RANK = { high: 0, medium: 1, low: 2 };

/** Should this point appear in the chart at all? */
export function inChart(p, { showKalshi = false } = {}) {
  if (p.kind === 'market_implied' && p.days_out < MIN_LINE_DAYS) return false;
  if (p.venue === 'kalshi' && !showKalshi) return false;
  return true;
}

/** Is this point part of the connected curve line? */
export function onLine(p) {
  return p.kind === 'market_implied' && p.venue === LINE_VENUE && p.days_out >= MIN_LINE_DAYS;
}

/**
 * Split one GPU's curve points into chart roles.
 * Returns {line, kalshi, markers, tableOnly}: line = Polymarket implied (sorted by days_out),
 * kalshi = Kalshi implied (only when showKalshi), markers = spot/index/term, tableOnly = points kept out of the chart.
 */
export function splitCurve(points, { showKalshi = false } = {}) {
  const out = { line: [], kalshi: [], markers: [], tableOnly: [] };
  for (const p of points) {
    if (!inChart(p, { showKalshi })) out.tableOnly.push(p);
    else if (onLine(p)) out.line.push(p);
    else if (p.kind === 'market_implied') {
      if (p.venue === 'kalshi') out.kalshi.push(p);
      else out.markers.push(p); // another venue's implied point: unconnected
    } else out.markers.push(p);
  }
  for (const k of Object.keys(out)) out[k].sort((a, b) => a.days_out - b.days_out);
  return out;
}

/**
 * Front-month implied price for a KPI tile: the nearest Polymarket point that is on the line;
 * otherwise the nearest market-implied point from any venue, best confidence first. null if none.
 */
export function frontImplied(curve, model) {
  const mi = curve.filter((p) => p.gpu_model === model && p.kind === 'market_implied');
  const line = mi.filter(onLine).sort((a, b) => a.days_out - b.days_out);
  if (line.length) return line[0];
  const rest = mi
    .filter((p) => p.days_out >= MIN_LINE_DAYS)
    .sort((a, b) => (CONF_RANK[a.confidence] ?? 3) - (CONF_RANK[b.confidence] ?? 3) || a.days_out - b.days_out);
  return rest[0] || null;
}
