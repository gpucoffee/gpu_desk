// Page-level banners (max 2) and toasts.
import { h, clear } from '../dom.js';

export class Banners {
  constructor(el) {
    this.el = el;
    this.items = new Map();
    this.dismissed = new Set();
  }

  /** set(key, {tone:'warning'|'critical', text, action?:{label, run}}) ; null removes */
  set(key, b) {
    if (!b) this.items.delete(key);
    else {
      const sig = `${key}:${b.text}`;
      if (this.dismissed.has(sig)) return;
      this.items.set(key, { ...b, sig });
    }
    this.paint();
  }

  paint() {
    clear(this.el);
    for (const [key, b] of [...this.items].slice(0, 2)) {
      const icon = b.tone === 'critical' ? '✕' : '⚠';
      const close = h('button.icon-btn.banner-close', { type: 'button', 'aria-label': 'Dismiss', text: '×' });
      close.addEventListener('click', () => {
        this.dismissed.add(b.sig);
        this.items.delete(key);
        this.paint();
      });
      const row = h('div', { class: `banner tone-${b.tone}` },
        h('span.banner-icon', { 'aria-hidden': 'true', text: icon }),
        h('p.banner-text', { text: b.text }));
      if (b.action) {
        const a = h('button.text-btn', { type: 'button', text: b.action.label });
        a.addEventListener('click', b.action.run);
        row.append(a);
      }
      row.append(close);
      this.el.append(row);
    }
  }
}

export function makeToaster(el) {
  return (text) => {
    const t = h('div.toast', { text });
    let timer;
    const arm = () => {
      clearTimeout(timer);
      timer = setTimeout(() => t.remove(), 4000);
    };
    t.addEventListener('mouseenter', () => clearTimeout(timer));
    t.addEventListener('mouseleave', arm);
    el.append(t);
    arm();
  };
}
