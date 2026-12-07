// Prices card: Distribution (summary) | All offers (gpu_prices), provider search.
import { h, clear, safeUrl, debounce } from '../dom.js';
import { money, contractLabel, integer, dateShortUTC } from '../format.js';
import { colorVar, modelRank } from '../gpu-colors.js';
import { strip } from '../charts/strip.js';
import { segmented } from './segmented.js';
import { dataTable, scrollRegion } from './table.js';

const CONTRACT_ORDER = ['on_demand', 'spot', 'interruptible', 'term'];
const cRank = (c) => {
  const i = CONTRACT_ORDER.indexOf(c);
  return i < 0 ? 9 : i;
};

export class PricesPanel {
  constructor(mount, { onReset }) {
    this.onReset = onReset;
    this.view = 'dist';
    this.query = '';
    this.limit = 50;
    this.sort = { dist: { key: 'gpu', dir: 'asc' }, offers: { key: 'price', dir: 'asc' } };
    const toggle = segmented({
      label: 'Prices view',
      value: 'dist',
      size: 'sm',
      options: [{ value: 'dist', label: 'Distribution' }, { value: 'offers', label: 'All offers' }],
      onChange: (v) => {
        this.view = v;
        this.limit = 50;
        this.paint();
      },
    });
    this.search = h('input', { type: 'search', id: 'provider-search', placeholder: 'Search provider', autocomplete: 'off', spellcheck: 'false' });
    this.search.addEventListener('input', debounce(() => {
      this.query = this.search.value.trim().toLowerCase();
      this.limit = 50;
      this.paint();
    }, 150));
    this.sub = h('p.card-sub');
    this.body = h('div.prices-body');
    this.section = h('section.card#prices', { 'aria-labelledby': 'prices-title' },
      h('header.card-head', null,
        h('div.card-titles', null, h('h2#prices-title', { text: 'Prices' }), this.sub),
        h('div.head-controls', null, toggle.el,
          h('label.search', null, h('span.visually-hidden', { text: 'Search provider' }), this.search))),
      this.body);
    mount.append(this.section);
  }

  setBusy(b) {
    this.section.setAttribute('aria-busy', String(b));
  }

  update({ snapshot, gpus, contract }) {
    this.snapshot = snapshot;
    this.gpus = gpus;
    this.contract = contract;
    this.paint();
  }

  paint() {
    if (!this.snapshot) return;
    clear(this.body);
    if (this.view === 'dist') this.paintDist();
    else this.paintOffers();
  }

  filterContract(c) {
    return this.contract === 'all' || c === this.contract;
  }

  empty(msg, action) {
    const e = h('div.empty', null, h('p', { text: msg }));
    if (action) {
      const b = h('button.text-btn', { type: 'button', text: action.label });
      b.addEventListener('click', action.run);
      e.append(b);
    }
    this.body.append(e);
  }

  paintDist() {
    const q = this.query;
    let rows = this.snapshot.summary.filter((s) => this.gpus.includes(s.gpu_model) && this.filterContract(s.contract));
    const base = rows.length;
    if (q) rows = rows.filter((s) => s.providers.some((p) => p.toLowerCase().includes(q)));
    this.sub.textContent = `Listed asks this hour · $/GPU-hr · ${rows.length} rows`;
    if (!base) return this.empty('No prices match these filters.', { label: 'Reset filters', run: this.onReset });
    if (!rows.length) return this.empty(`No providers match "${this.search.value.trim()}".`);
    const vals = rows.flatMap((r) => [r.min, r.max]).filter(Number.isFinite);
    const lo = Math.floor(Math.min(...vals));
    const hi = Math.ceil(Math.max(...vals));
    const narrow = this.body.clientWidth < 700;
    const cols = [
      { key: 'gpu', label: 'GPU', sortValue: (r) => [modelRank(r.gpu_model), r.gpu_model, cRank(r.contract)], render: (r) => modelCell(r.gpu_model) },
      { key: 'contract', label: 'Contract', sortValue: (r) => cRank(r.contract), render: (r) => contractLabel(r.contract) },
      ...['min', 'p25', 'median', 'p75', 'max'].map((k) => ({ key: k, label: k === 'median' ? 'Median' : k.toUpperCase().replace('MIN', 'Min').replace('MAX', 'Max'), align: 'right', className: `tabular${k === 'median' ? ' strong' : ''}`, render: (r) => money(r[k]), defaultDir: 'asc' })),
      { key: 'n', label: 'Offers', align: 'right', className: 'tabular', render: (r) => integer(r.n), defaultDir: 'desc' },
      { key: 'prov', label: 'Providers', align: 'right', className: 'tabular', sortValue: (r) => r.providers.length, render: (r) => String(r.providers.length), cellTitle: (r) => r.providers.join(', '), defaultDir: 'desc' },
    ];
    if (!narrow) {
      cols.push({
        key: 'spread', label: 'Spread', sortable: false, className: 'spread-col',
        headerNode: h('span.spread-head', null, h('span', { text: 'Spread' }), h('span.spread-scale.tabular', { text: `$${lo} … $${hi}` })),
        render: (r) => strip(r, [lo, hi], colorVar(r.gpu_model)),
      });
    }
    const t = dataTable(cols, rows, {
      caption: 'Price distribution by GPU and contract',
      sort: this.sort.dist,
      onSort: (s) => (this.sort.dist = s),
      stickyFirst: true,
    });
    this.body.append(scrollRegion(t, 'Prices table, scrolls horizontally'));
  }

  paintOffers() {
    const q = this.query;
    let rows = this.snapshot.gpu_prices.filter((g) => this.gpus.includes(g.gpu_model) && this.filterContract(g.contract));
    const base = rows.length;
    if (q) rows = rows.filter((g) => g.provider.toLowerCase().includes(q));
    this.sub.textContent = `Individual listed asks · ${rows.length} offers`;
    if (!base) return this.empty('No prices match these filters.', { label: 'Reset filters', run: this.onReset });
    if (!rows.length) return this.empty(`No providers match "${this.search.value.trim()}".`);
    // lowest per gpu/contract
    const lowest = new Map();
    for (const g of rows) {
      const k = `${g.gpu_model}|${g.contract}`;
      if (!lowest.has(k) || g.price < lowest.get(k).price) lowest.set(k, g);
    }
    const lowSet = new Set(lowest.values());
    const cols = [
      { key: 'provider', label: 'Provider', render: (g) => g.provider },
      { key: 'gpu', label: 'GPU', sortValue: (g) => [modelRank(g.gpu_model), g.gpu_variant], render: (g) => modelCell(g.gpu_model, g.gpu_variant) },
      { key: 'count', label: 'GPUs/node', align: 'right', className: 'tabular', sortValue: (g) => g.gpu_count, render: (g) => integer(g.gpu_count) },
      { key: 'price', label: '$/GPU-hr', align: 'right', className: 'tabular strong', sortValue: (g) => g.price, render: (g) => (lowSet.has(g) ? h('span.price-cell', null, h('span.badge-lowest', { text: 'Lowest' }), money(g.price)) : money(g.price)) },
      { key: 'contract', label: 'Contract', sortValue: (g) => cRank(g.contract), render: (g) => contractLabel(g.contract) },
      { key: 'term', label: 'Term', align: 'right', className: 'tabular', sortValue: (g) => g.term_days, render: (g) => (g.term_days ? `${g.term_days} d` : '—') },
      { key: 'start', label: 'Start', sortValue: (g) => (g.start ? g.start.getTime() : 0), render: (g) => (g.start && g.start.getTime() > Date.now() + 3600000 ? dateShortUTC(g.start) : 'Now') },
      { key: 'region', label: 'Region', render: (g) => g.region || '—' },
      { key: 'link', label: 'Link', sortable: false, render: (g) => linkCell(g) },
    ];
    const total = rows.length;
    const t = dataTable(cols, rows, {
      caption: 'All listed offers',
      sort: this.sort.offers,
      onSort: (s) => (this.sort.offers = s),
      stickyFirst: true,
      limit: this.limit,
    });
    this.body.append(scrollRegion(t, 'Offers table, scrolls horizontally'));
    if (total > this.limit) {
      const more = h('button.text-btn.show-more', { type: 'button', text: `Show ${Math.min(50, total - this.limit)} more (${total} total)` });
      more.addEventListener('click', () => {
        this.limit += 50;
        this.paint();
      });
      this.body.append(more);
    }
  }
}

function modelCell(m, variant) {
  return h('span.cell-model', { title: variant || null },
    h('span.dot', { style: { '--c': colorVar(m) }, 'aria-hidden': 'true' }),
    h('span', { text: m }),
    variant && variant !== m ? h('span.variant', { text: variant.replace(new RegExp(`^${m}\\s*`), '') }) : null);
}

function linkCell(g) {
  const url = safeUrl(g.url);
  if (!url) return '—';
  return h('a', { href: url, target: '_blank', rel: 'noopener noreferrer', 'aria-label': `View ${g.provider} offer (opens in new tab)`, text: 'View ↗' });
}
