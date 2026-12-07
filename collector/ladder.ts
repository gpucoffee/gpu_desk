// "Above $K" strike ladders → implied median price. Pure functions.

export interface LadderRung {
  strike: number;
  prob_above: number; // 0..1
  weight?: number;    // optional weight for isotonic fit (e.g. liquidity); default 1
}

export interface ImpliedMedian {
  price: number;
  /** true when P(above)=0.5 is bracketed by two strikes (interpolated, not clamped) */
  bracketed: boolean;
  /** 'below' if every rung has P<0.5 (median under the lowest strike), 'above' if every rung has P>0.5 */
  clamped?: 'below' | 'above';
  ladder: { strike: number; prob_above: number }[];
}

/**
 * Enforce P(above K) non-increasing in K using weighted isotonic regression
 * (pool-adjacent-violators). Input in any order; output sorted by strike asc.
 * Duplicate strikes are merged (weighted mean).
 */
export function monotoneLadder(rungs: LadderRung[]): { strike: number; prob_above: number }[] {
  const clean = rungs
    .filter((r) => Number.isFinite(r.strike) && Number.isFinite(r.prob_above))
    .map((r) => ({ strike: r.strike, p: Math.min(1, Math.max(0, r.prob_above)), w: r.weight && r.weight > 0 ? r.weight : 1 }))
    .sort((a, b) => a.strike - b.strike);
  // merge duplicate strikes
  const merged: { strike: number; p: number; w: number }[] = [];
  for (const r of clean) {
    const last = merged[merged.length - 1];
    if (last && last.strike === r.strike) {
      last.p = (last.p * last.w + r.p * r.w) / (last.w + r.w);
      last.w += r.w;
    } else merged.push({ ...r });
  }
  // PAVA for a non-increasing fit: blocks of (value, weight, count)
  const blocks: { v: number; w: number; n: number }[] = [];
  for (const r of merged) {
    blocks.push({ v: r.p, w: r.w, n: 1 });
    while (blocks.length > 1 && blocks[blocks.length - 2].v < blocks[blocks.length - 1].v) {
      const b = blocks.pop()!;
      const a = blocks.pop()!;
      blocks.push({ v: (a.v * a.w + b.v * b.w) / (a.w + b.w), w: a.w + b.w, n: a.n + b.n });
    }
  }
  const out: { strike: number; prob_above: number }[] = [];
  let i = 0;
  for (const b of blocks) {
    for (let k = 0; k < b.n; k++, i++) out.push({ strike: merged[i].strike, prob_above: Math.round(b.v * 10000) / 10000 });
  }
  return out;
}

/**
 * Strike where P(above) crosses 0.5, by linear interpolation on the monotone ladder.
 * Out-of-range ladders are clamped to the nearest strike and flagged.
 * Returns undefined for an empty ladder.
 */
export function impliedMedian(rungs: LadderRung[]): ImpliedMedian | undefined {
  const ladder = monotoneLadder(rungs);
  if (ladder.length === 0) return undefined;
  const first = ladder[0];
  const last = ladder[ladder.length - 1];
  if (first.prob_above < 0.5) return { price: first.strike, bracketed: false, clamped: 'below', ladder };
  if (last.prob_above > 0.5) return { price: last.strike, bracketed: false, clamped: 'above', ladder };

  // exact 0.5 plateau → midpoint of the plateau
  const at = ladder.filter((r) => r.prob_above === 0.5);
  if (at.length > 0) {
    const price = (at[0].strike + at[at.length - 1].strike) / 2;
    return { price, bracketed: ladder.length > 1, ladder };
  }
  for (let i = 0; i < ladder.length - 1; i++) {
    const a = ladder[i];
    const b = ladder[i + 1];
    if (a.prob_above > 0.5 && b.prob_above < 0.5) {
      const t = (a.prob_above - 0.5) / (a.prob_above - b.prob_above);
      return { price: a.strike + t * (b.strike - a.strike), bracketed: true, ladder };
    }
  }
  // unreachable for a monotone ladder, but be safe
  return { price: first.strike, bracketed: false, ladder };
}

/** Mid of a two-sided quote, falling back as documented in docs/research/prediction_markets.md. */
export function pickProbability(opts: {
  bid?: number; ask?: number; last?: number; fallback?: number; maxSpread?: number;
}): number | undefined {
  const { bid, ask, last, fallback } = opts;
  const maxSpread = opts.maxSpread ?? 0.1;
  if (bid !== undefined && ask !== undefined && bid > 0 && ask < 1 && ask >= bid && ask - bid <= maxSpread) {
    return (bid + ask) / 2;
  }
  if (fallback !== undefined && fallback >= 0 && fallback <= 1) return fallback;
  if (last !== undefined && last >= 0 && last <= 1) return last;
  return undefined;
}
