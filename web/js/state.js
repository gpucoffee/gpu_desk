// Global filter state, mirrored into the URL query so views are shareable.

import { DEFAULT_MODELS, normModel } from './gpu-colors.js';

export const CONTRACTS = ['all', 'spot', 'on_demand', 'interruptible', 'term'];
export const RANGES = { '24h': 24, '7d': 168, '30d': 720, '90d': 2160 };
export const MAX_SERIES = 6;

const listeners = new Set();

export const state = {
  gpus: [...DEFAULT_MODELS],
  contract: 'all',
  range: '7d',
};

export function readUrl() {
  const p = new URLSearchParams(location.search);
  const g = p.get('gpu');
  if (g) {
    const list = [...new Set(g.split(',').map((x) => normModel(x.trim())).filter(Boolean))].slice(0, MAX_SERIES);
    if (list.length) state.gpus = list;
  }
  const c = p.get('contract');
  if (CONTRACTS.includes(c)) state.contract = c;
  const r = p.get('range');
  if (r in RANGES) state.range = r;
}

function writeUrl() {
  const p = new URLSearchParams(location.search);
  const isDefault = isDefaultState();
  if (isDefault) {
    p.delete('gpu');
    p.delete('contract');
    p.delete('range');
  } else {
    p.set('gpu', state.gpus.join(','));
    if (state.contract !== 'all') p.set('contract', state.contract);
    else p.delete('contract');
    if (state.range !== '7d') p.set('range', state.range);
    else p.delete('range');
  }
  const q = p.toString();
  history.replaceState(null, '', `${location.pathname}${q ? `?${q}` : ''}${location.hash}`);
}

export function isDefaultState() {
  return state.contract === 'all' && state.range === '7d' &&
    state.gpus.length === DEFAULT_MODELS.length && DEFAULT_MODELS.every((m) => state.gpus.includes(m));
}

export function setState(patch) {
  Object.assign(state, patch);
  writeUrl();
  for (const fn of listeners) fn(state);
}

export function resetState() {
  setState({ gpus: [...DEFAULT_MODELS], contract: 'all', range: '7d' });
}

export function subscribe(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/** History chart contract: the filter choice, or on-demand when "All". */
export function effectiveContract() {
  return state.contract === 'all' ? 'on_demand' : state.contract;
}
