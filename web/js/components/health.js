// Source health card. Errors first, then by name. Error text via textContent only.
import { h, clear } from '../dom.js';
import { integer, relAgo, utcString, truncate, timeHM } from '../format.js';

const ICON = { ok: '✓', error: '✕', skipped: '–' };
const LABEL = { ok: 'OK', error: 'Error', skipped: 'Skipped' };

export class HealthPanel {
  constructor(mount) {
    this.summary = h('span.health-summary');
    this.body = h('div.health-body');
    this.details = h('details.health-details', { open: true },
      h('summary.health-toggle', null, h('span', { text: 'Show sources' })),
      this.body);
    this.section = h('section.card#health', { 'aria-labelledby': 'health-title', tabindex: -1 },
      h('header.card-head', null, h('div.card-titles', null, h('h2#health-title', { text: 'Source health' }), this.summary)),
      this.details);
    mount.append(this.section);
  }

  update({ snapshot }) {
    const src = [...snapshot.sources].sort((a, b) => (a.status === 'error') === (b.status === 'error') ? a.name.localeCompare(b.name) : a.status === 'error' ? -1 : 1);
    const ok = src.filter((s) => s.status === 'ok').length;
    const err = src.filter((s) => s.status === 'error').length;
    clear(this.summary);
    const worst = err ? 'critical' : src.some((s) => s.status === 'skipped') ? 'neutral' : 'good';
    this.summary.append(h('span', { class: `status-dot s-${worst}`, 'aria-hidden': 'true' }),
      h('span', { text: src.length ? (ok === src.length ? `All ${src.length} sources OK` : `${ok} of ${src.length} OK`) : 'No sources reported' }));
    // collapsed on small screens unless an error exists
    this.details.open = err > 0 || !matchMedia('(max-width: 767px)').matches;
    clear(this.body);
    if (!src.length) {
      this.body.append(h('div.empty', null, h('p', { text: 'The collector did not report any sources.' })));
      return;
    }
    const table = h('table.data-table.health-table', null,
      h('caption.visually-hidden', { text: 'Status of each data source in the latest run' }),
      h('thead', null, h('tr', null,
        h('th', { scope: 'col', text: 'Status' }),
        h('th', { scope: 'col', text: 'Source' }),
        h('th', { scope: 'col', class: 'num', text: 'Latency' }),
        h('th', { scope: 'col', class: 'num', text: 'Records' }),
        h('th', { scope: 'col', class: 'num col-fetched', text: 'Fetched' }))));
    const tb = h('tbody');
    for (const s of src) {
      const latency = s.latency_ms == null || s.status === 'skipped' ? '—' : `${integer(s.latency_ms)} ms`;
      const slow = s.latency_ms != null && s.latency_ms > 5000 && s.status !== 'skipped';
      const zero = s.status === 'ok' && s.record_count === 0;
      tb.append(h('tr', { class: `src-${s.status}` },
        h('td', null, h('span', { class: `status s-${s.status}` }, h('span', { 'aria-hidden': 'true', text: ICON[s.status] }), ` ${LABEL[s.status]}`)),
        h('th', { scope: 'row' }, h('span.src-name', { text: s.name }), h('span.kind-chip', { text: s.kind === 'prediction' ? 'Prediction' : 'Marketplace' })),
        h('td.num.tabular', null, latency, slow ? h('span.warn-glyph', { title: 'Slow response', 'aria-label': 'Slow response', text: ' ◷' }) : null),
        h('td.num.tabular', null, s.status === 'skipped' ? '—' : integer(s.record_count), zero ? h('span.warn-glyph', { title: 'Returned no records', 'aria-label': 'Returned no records', text: ' ⚠' }) : null),
        h('td.num.col-fetched', null, s.fetched_at ? h('time', { datetime: s.fetched_at.toISOString(), title: utcString(s.fetched_at), text: relAgo(s.fetched_at) }) : '—')));
      if (s.error && s.status !== 'ok') {
        const short = truncate(s.error, 120);
        const cell = h('td', { colspan: 5, class: `err-cell${s.status === 'skipped' ? ' muted' : ''}` });
        if (s.carried_forward_from) {
          cell.append(h('span.carried', { title: utcString(s.carried_forward_from), text: `Showing data from ${timeHM(s.carried_forward_from)}. ` }));
        }
        if (s.error.length > 120) {
          const d = h('details.err-details', null, h('summary', null, h('span.err-short', { text: short }), h('span.err-more', { text: ' Show details' })), h('p.err-full', { text: s.error }));
          d.addEventListener('toggle', () => (d.querySelector('.err-more').textContent = d.open ? ' Hide details' : ' Show details'));
          cell.append(d);
        } else cell.append(h('span', { text: short }));
        tb.append(h('tr', { class: `err-row src-${s.status}` }, cell));
      }
      const notes = (s.notes || []).filter((n) => !/carried forward/.test(n));
      if (notes.length && s.status !== 'skipped') {
        tb.append(h('tr', { class: 'note-row' }, h('td', { colspan: 5, class: 'note-cell' },
          h('span.note-label', { text: notes.length === 1 ? 'Note: ' : `${notes.length} notes: ` }),
          h('span', { text: truncate(notes.join(' · '), 240), title: notes.join('\n') }))));
      }
    }
    table.append(tb);
    this.body.append(h('div.table-scroll', { role: 'region', tabindex: 0, 'aria-label': 'Source health table' }, table));
  }
}
