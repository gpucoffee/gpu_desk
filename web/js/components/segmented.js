// Segmented control = radio group with roving tabindex. Arrows move + select.
import { h } from '../dom.js';

/**
 * options: [{value, label}], value: current, onChange(value), label: aria-label
 * Returns {el, set(value)}.
 */
export function segmented({ options, value, onChange, label, size }) {
  const el = h('div.segmented', { role: 'radiogroup', 'aria-label': label, class: `segmented${size ? ` seg-${size}` : ''}` });
  const btns = options.map((o) =>
    h('button', { type: 'button', role: 'radio', 'data-value': o.value, text: o.label, title: o.title }),
  );
  let cur = value;
  const sync = () => {
    for (const b of btns) {
      const on = b.dataset.value === cur;
      b.setAttribute('aria-checked', String(on));
      b.tabIndex = on ? 0 : -1;
    }
  };
  const select = (v, focus) => {
    if (v === cur) return;
    cur = v;
    sync();
    if (focus) btns.find((b) => b.dataset.value === v)?.focus();
    onChange(v);
  };
  btns.forEach((b, i) => {
    b.addEventListener('click', () => select(b.dataset.value));
    b.addEventListener('keydown', (e) => {
      let j = null;
      if (e.key === 'ArrowRight' || e.key === 'ArrowDown') j = (i + 1) % btns.length;
      else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') j = (i - 1 + btns.length) % btns.length;
      else if (e.key === 'Home') j = 0;
      else if (e.key === 'End') j = btns.length - 1;
      if (j != null) {
        e.preventDefault();
        select(btns[j].dataset.value, true);
      }
    });
  });
  el.append(...btns);
  sync();
  return {
    el,
    set(v) {
      cur = v;
      sync();
    },
  };
}

/** Native select used on small screens. */
export function selectControl({ options, value, onChange, label, id }) {
  const sel = h('select', { id, 'aria-label': label });
  for (const o of options) sel.append(h('option', { value: o.value, text: o.label, selected: o.value === value }));
  sel.addEventListener('change', () => onChange(sel.value));
  return { el: sel, set(v) { sel.value = v; } };
}
