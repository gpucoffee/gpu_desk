// Sortable, accessible data table. Sort buttons live in <th>; aria-sort on active th.
import { h, clear } from '../dom.js';

/**
 * columns: [{key, label, align:'left'|'right', sortValue?(row), render?(row)->Node|string, sortable?, className?, title?}]
 * opts: {caption, sort:{key, dir}, onSort?, rowKey?, stickyFirst?, emptyNode?}
 */
export function dataTable(columns, rows, opts = {}) {
  const sort = opts.sort ? { ...opts.sort } : null;
  const table = h('table', { class: `data-table${opts.stickyFirst ? ' sticky-first' : ''}` });
  if (opts.caption) table.append(h('caption', { class: opts.captionVisible ? '' : 'visually-hidden', text: opts.caption }));
  const thead = h('thead');
  const tbody = h('tbody');
  const trh = h('tr');
  const ths = columns.map((c) => {
    const th = h('th', { scope: 'col', class: `${c.align === 'right' ? 'num' : ''} ${c.className || ''}`.trim(), title: c.title });
    if (c.sortable === false) {
      th.append(c.headerNode || c.label);
    } else {
      const btn = h('button', { type: 'button', class: 'sort-btn' }, h('span', { text: c.label }), h('span.sort-ind', { 'aria-hidden': 'true' }));
      btn.addEventListener('click', () => {
        if (sort && sort.key === c.key) sort.dir = sort.dir === 'asc' ? 'desc' : 'asc';
        else {
          sort.key = c.key;
          sort.dir = c.defaultDir || 'asc';
        }
        opts.onSort?.({ ...sort });
        paint();
      });
      th.append(btn);
    }
    trh.append(th);
    return th;
  });
  thead.append(trh);
  table.append(thead, tbody);

  function paint() {
    columns.forEach((c, i) => {
      const th = ths[i];
      const ind = th.querySelector('.sort-ind');
      if (sort && sort.key === c.key) {
        th.setAttribute('aria-sort', sort.dir === 'asc' ? 'ascending' : 'descending');
        if (ind) ind.textContent = sort.dir === 'asc' ? '▲' : '▼';
      } else {
        th.removeAttribute('aria-sort');
        if (ind) ind.textContent = '';
      }
    });
    let sorted = rows;
    if (sort) {
      const col = columns.find((c) => c.key === sort.key);
      const val = col?.sortValue || ((r) => r[sort.key]);
      const dir = sort.dir === 'asc' ? 1 : -1;
      sorted = [...rows].sort((a, b) => {
        const va = val(a);
        const vb = val(b);
        const na = va == null || va === '' || (typeof va === 'number' && !Number.isFinite(va));
        const nb = vb == null || vb === '' || (typeof vb === 'number' && !Number.isFinite(vb));
        if (na && nb) return 0;
        if (na) return 1; // nulls last regardless of direction
        if (nb) return -1;
        if (typeof va === 'number' && typeof vb === 'number') return (va - vb) * dir;
        if (Array.isArray(va)) return compareArr(va, vb) * dir;
        return String(va).localeCompare(String(vb)) * dir;
      });
    }
    clear(tbody);
    const limit = opts.limit ?? Infinity;
    for (const r of sorted.slice(0, limit)) {
      const tr = h('tr');
      columns.forEach((c, i) => {
        const content = c.render ? c.render(r) : r[c.key];
        const cell = h(i === 0 && opts.rowHeader !== false ? 'th' : 'td', { class: `${c.align === 'right' ? 'num' : ''} ${c.className || ''}`.trim() });
        if (i === 0 && opts.rowHeader !== false) cell.setAttribute('scope', 'row');
        if (c.cellTitle) {
          const t = c.cellTitle(r);
          if (t) cell.title = t;
        }
        cell.append(content instanceof Node ? content : document.createTextNode(content == null ? '' : String(content)));
        tr.append(cell);
      });
      tbody.append(tr);
    }
    opts.onPaint?.(sorted.length);
  }
  paint();
  return table;
}

function compareArr(a, b) {
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const x = a[i];
    const y = b[i];
    if (x === y) continue;
    if (typeof x === 'number' && typeof y === 'number') return x - y;
    return String(x).localeCompare(String(y));
  }
  return 0;
}

/** Wrap a table in a horizontally scrollable, focusable region. */
export function scrollRegion(table, label) {
  return h('div.table-scroll', { role: 'region', tabindex: 0, 'aria-label': label }, table);
}
