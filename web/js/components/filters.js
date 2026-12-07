// Filter row: GPU chips, contract + range (segmented on lg/md, select on sm), reset.
import { h, clear } from '../dom.js';
import { colorVar, sortModels } from '../gpu-colors.js';
import { state, setState, resetState, isDefaultState, MAX_SERIES } from '../state.js';
import { segmented, selectControl } from './segmented.js';

const CONTRACT_OPTS = [
  { value: 'all', label: 'All' },
  { value: 'spot', label: 'Spot' },
  { value: 'on_demand', label: 'On-demand' },
  { value: 'interruptible', label: 'Interruptible' },
  { value: 'term', label: 'Term' },
];
const RANGE_OPTS = ['24h', '7d', '30d', '90d'].map((v) => ({ value: v, label: v }));

export class FilterRow {
  constructor(mount, { toast, announce }) {
    this.toast = toast;
    this.announce = announce;
    this.chips = h('div.chips', { role: 'group', 'aria-label': 'GPU models' });
    this.hint = h('span.filter-hint', { 'aria-live': 'polite' });
    const seg = (label, options, key) => {
      const a = segmented({ label, options, value: state[key], onChange: (v) => setState({ [key]: v }) });
      const b = selectControl({ label, options, value: state[key], onChange: (v) => setState({ [key]: v }) });
      return { a, b };
    };
    this.contract = seg('Contract', CONTRACT_OPTS, 'contract');
    this.range = seg('Range', RANGE_OPTS, 'range');
    this.reset = h('button.text-btn', { type: 'button', text: 'Reset filters' });
    this.reset.addEventListener('click', () => resetState());
    const group = (label, ctl) => h('div.filter-group', null, h('span.filter-label', { 'aria-hidden': 'true', text: label }), h('div.only-wide', null, ctl.a.el), h('div.only-narrow', null, ctl.b.el));
    this.el = h('section.filter-row', { 'aria-label': 'Filters' },
      h('div.filter-group.chips-group', null, h('span.filter-label', { 'aria-hidden': 'true', text: 'GPU' }), this.chips),
      group('Contract', this.contract),
      group('Range', this.range),
      this.reset, this.hint);
    mount.append(this.el);
    this.models = [];
  }

  setModels(models) {
    this.models = sortModels([...new Set([...models, ...state.gpus])]);
    this.sync();
  }

  sync() {
    clear(this.chips);
    for (const m of this.models) {
      const on = state.gpus.includes(m);
      const b = h('button.chip', { type: 'button', 'aria-pressed': String(on) },
        h('span.dot', { style: { '--c': colorVar(m) }, 'aria-hidden': 'true' }),
        h('span', { text: m }),
        h('span.check', { 'aria-hidden': 'true', text: on ? '✓' : '' }));
      b.addEventListener('click', () => this.toggle(m, b));
      this.chips.append(b);
    }
    this.contract.a.set(state.contract);
    this.contract.b.set(state.contract);
    this.range.a.set(state.range);
    this.range.b.set(state.range);
    this.reset.hidden = isDefaultState();
  }

  toggle(m) {
    let gpus = [...state.gpus];
    if (gpus.includes(m)) {
      if (gpus.length === 1) {
        this.hint.textContent = 'Select at least one GPU.';
        setTimeout(() => (this.hint.textContent = ''), 3000);
        return;
      }
      gpus = gpus.filter((g) => g !== m);
    } else {
      gpus.push(m);
      if (gpus.length > MAX_SERIES) {
        gpus.shift();
        this.toast('Showing up to 6 GPU models.');
      }
    }
    this.hint.textContent = '';
    const idx = this.models.indexOf(m);
    setState({ gpus });
    // keep focus on the same chip after re-render
    this.chips.children[idx]?.focus();
  }
}
