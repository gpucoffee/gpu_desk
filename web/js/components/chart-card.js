// Shared chart card: title, subtitle, Chart|Table toggle, legend, plot slot,
// caption, table slot, empty-state slot.
import { h, clear } from '../dom.js';
import { segmented } from './segmented.js';

export function chartCard({ id, title, onViewChange }) {
  const titleId = `${id}-title`;
  const subtitle = h('p.card-sub');
  let view = 'chart';
  const toggle = segmented({
    label: `${title} view`,
    value: 'chart',
    size: 'sm',
    options: [{ value: 'chart', label: 'Chart' }, { value: 'table', label: 'Table' }],
    onChange: (v) => {
      view = v;
      sync();
      onViewChange?.(v);
    },
  });
  const legend = h('div.legend', { role: 'group', 'aria-label': `${title} legend` });
  const plot = h('div.plot-slot');
  const extra = h('div.extra-slot');
  const caption = h('figcaption.card-caption');
  const figure = h('figure.chart-figure', null, legend, plot, caption);
  const tableSlot = h('div.table-slot', { hidden: true });
  const empty = h('div.empty', { hidden: true });
  const section = h('section.card', { id, 'aria-labelledby': titleId },
    h('header.card-head', null,
      h('div.card-titles', null, h('h2', { id: titleId, text: title }), subtitle),
      toggle.el),
    figure, tableSlot, extra, empty);

  function sync() {
    const isEmpty = !empty.hidden;
    figure.hidden = isEmpty || view !== 'chart';
    tableSlot.hidden = isEmpty || view !== 'table';
  }

  return {
    section, subtitle, legend, plot, caption, tableSlot, extra,
    get view() { return view; },
    setEmpty(msg, action) {
      if (!msg) {
        empty.hidden = true;
        clear(empty);
        extra.hidden = false;
        sync();
        return;
      }
      clear(empty);
      empty.append(h('p', { text: msg }));
      if (action) {
        const b = h('button.text-btn', { type: 'button', text: action.label });
        b.addEventListener('click', action.run);
        empty.append(b);
      }
      empty.hidden = false;
      extra.hidden = true;
      sync();
    },
  };
}

/** Legend item: button[aria-pressed], click isolates. */
export function legendItem({ name, color, pressed, onClick, shape = 'line' }) {
  const b = h('button.legend-item', { type: 'button', 'aria-pressed': String(!!pressed), title: 'Click to isolate' },
    h('span', { class: shape === 'line' ? 'key-line' : 'key-dot', style: { '--c': color }, 'aria-hidden': 'true' }),
    h('span', { text: name }));
  b.addEventListener('click', onClick);
  return b;
}
