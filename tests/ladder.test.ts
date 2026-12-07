import { test } from 'node:test';
import assert from 'node:assert/strict';
import { impliedMedian, monotoneLadder, pickProbability } from '../collector/ladder.ts';

// Example ladder from docs/research/prediction_markets.md (H100 Jan-2027 mids)
const DOC_LADDER = [
  [2.3, 0.91], [2.5, 0.82], [2.7, 0.7], [2.8, 0.62], [2.9, 0.52], [3.0, 0.46], [3.2, 0.29], [3.5, 0.16], [3.7, 0.09],
].map(([strike, prob_above]) => ({ strike, prob_above }));

test('implied median interpolates where P(above)=0.5', () => {
  const r = impliedMedian(DOC_LADDER)!;
  assert.equal(r.bracketed, true);
  assert.equal(r.clamped, undefined);
  // between 2.9 (0.52) and 3.0 (0.46): 2.9 + 0.02/0.06*0.1
  assert.ok(Math.abs(r.price - 2.9333) < 1e-3, String(r.price));
});

test('input order does not matter', () => {
  const r = impliedMedian([...DOC_LADDER].reverse())!;
  assert.ok(Math.abs(r.price - 2.9333) < 1e-3);
});

test('non-monotone ladder is repaired by isotonic regression', () => {
  const ladder = monotoneLadder([
    { strike: 1, prob_above: 0.9 },
    { strike: 2, prob_above: 0.4 },
    { strike: 3, prob_above: 0.6 }, // violation
    { strike: 4, prob_above: 0.1 },
  ]);
  for (let i = 1; i < ladder.length; i++) assert.ok(ladder[i].prob_above <= ladder[i - 1].prob_above);
  assert.deepEqual(ladder.map((r) => r.prob_above), [0.9, 0.5, 0.5, 0.1]);
  const r = impliedMedian(ladder)!;
  assert.equal(r.price, 2.5); // midpoint of the 0.5 plateau
});

test('all strikes above 50% → clamp to highest strike, flagged', () => {
  const r = impliedMedian([{ strike: 2, prob_above: 0.95 }, { strike: 3, prob_above: 0.7 }])!;
  assert.equal(r.price, 3);
  assert.equal(r.bracketed, false);
  assert.equal(r.clamped, 'above');
});

test('all strikes below 50% → clamp to lowest strike, flagged', () => {
  const r = impliedMedian([{ strike: 3.3, prob_above: 0.2 }, { strike: 3.7, prob_above: 0.1 }])!;
  assert.equal(r.price, 3.3);
  assert.equal(r.clamped, 'below');
});

test('empty / invalid ladders', () => {
  assert.equal(impliedMedian([]), undefined);
  assert.equal(impliedMedian([{ strike: NaN, prob_above: 0.5 }]), undefined);
});

test('duplicate strikes are merged', () => {
  const l = monotoneLadder([{ strike: 2, prob_above: 0.6 }, { strike: 2, prob_above: 0.4 }, { strike: 3, prob_above: 0.2 }]);
  assert.deepEqual(l, [{ strike: 2, prob_above: 0.5 }, { strike: 3, prob_above: 0.2 }]);
});

test('pickProbability prefers tight mid, then fallback, then last', () => {
  assert.equal(pickProbability({ bid: 0.51, ask: 0.52 }), 0.515);
  assert.equal(pickProbability({ bid: 0.1, ask: 0.5, fallback: 0.3 }), 0.3); // wide spread
  assert.equal(pickProbability({ bid: 0, ask: 1, last: 0.59 }), 0.59);
  assert.equal(pickProbability({}), undefined);
});
