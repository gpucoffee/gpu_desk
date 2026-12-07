// KPI tiles: on-demand median (fallback spot, interruptible) per headline model.
import { h, clear } from '../dom.js';
import { money, priceDelta, contractLabel, integer, dateTimeShort, plural, venueLabel } from '../format.js';
import { frontImplied } from '../curve-model.js';
import { colorVar, KPI_MODELS } from '../gpu-colors.js';
import { sparkline } from '../charts/sparkline.js';

const FALLBACK = ['on_demand', 'spot', 'interruptible'];

export class KpiRow {
  constructor(mount) {
    this.el = h('div.kpi-row', { role: 'list', 'aria-label': 'Headline prices' });
    mount.append(this.el);
    this.skeleton();
  }

  skeleton() {
    clear(this.el);
    for (const m of KPI_MODELS) {
      this.el.append(h('section.card.kpi', { role: 'listitem', 'aria-label': `${m} loading` },
        h('div.kpi-label', null, h('span.dot', { style: { '--c': colorVar(m) }, 'aria-hidden': 'true' }), h('span', { text: m })),
        h('div.skel.skel-value'), h('div.skel.skel-line'), h('div.skel.skel-spark')));
    }
  }

  setBusy(b) {
    this.el.setAttribute('aria-busy', String(b));
  }

  /** Headline value per model, for the document title. */
  static pick(snapshot, model) {
    for (const c of FALLBACK) {
      const s = snapshot.summary.find((x) => x.gpu_model === model && x.contract === c);
      if (s) return s;
    }
    return null;
  }

  update({ snapshot, history }) {
    clear(this.el);
    for (const m of KPI_MODELS) this.el.append(this.tile(m, snapshot, history));
  }

  tile(m, snap, hist) {
    const id = `kpi-${m.replace(/\W/g, '')}`;
    const s = KpiRow.pick(snap, m);
    const contract = s ? s.contract : 'on_demand';
    const label = h('div.kpi-label', { id: `${id}-l` },
      h('span.dot', { style: { '--c': colorVar(m) }, 'aria-hidden': 'true' }),
      h('span', { text: `${m} · ${contractLabel(contract).toLowerCase()} median` }));
    const tile = h('section.card.kpi', { role: 'listitem', 'aria-labelledby': `${id}-l ${id}-v` });
    tile.append(label);

    // front-month implied price (the forward signal): Polymarket's line, never Kalshi's thin ladder
    const front = frontImplied(snap.forward_curve, m);

    if (!s) {
      tile.append(h('div.kpi-value', { id: `${id}-v` }, h('span.v', { text: '—' })));
      tile.append(h('p.kpi-empty', { text: `No ${m} quotes this hour` }));
      if (front) tile.append(frontLine(front));
      return tile;
    }

    tile.append(h('div.kpi-value', { id: `${id}-v` }, h('span.v', { text: money(s.median) }), h('span.unit', { text: '/GPU-hr' })));

    // delta vs ~24h ago (±90 min) from history
    const series = hist ? hist.points.filter((p) => p.gpu_model === m && p.contract === contract) : [];
    let then = null;
    const ref = snap.generatedDate ? snap.generatedDate.getTime() : Date.now();
    if (series.length) {
      const target = ref - 24 * 3600000;
      let best = null;
      for (const p of series) if (Math.abs(p.t - target) <= 90 * 60000 && (!best || Math.abs(p.t - target) < Math.abs(best.t - target))) best = p;
      then = best ? best.median : null;
    }
    const d = hist ? priceDelta(s.median, then) : null;
    if (d) tile.append(h('p', { class: `kpi-delta${d.missing ? ' muted' : ''}`, text: `${d.glyph} ${d.text}` }));
    else tile.append(h('div.skel.skel-line'));

    // 7-day sparkline
    if (hist) {
      const wk = series.filter((p) => p.t >= ref - 7 * 86400000);
      if (wk.length >= 2) tile.append(h('div.kpi-spark', null, sparkline(wk.map((p) => ({ t: p.t, v: p.median })), { height: 32, endColor: colorVar(m), gap: 2.5 * 3600000 })));
    } else tile.append(h('div.skel.skel-spark'));

    tile.append(h('p.kpi-meta', { text: `${plural(s.n, 'offer')} · ${plural(s.providers.length, 'provider')} · ${money(s.min)}–${money(s.max)}` }));
    if (front) tile.append(frontLine(front));
    tile.title = `${m} ${contractLabel(contract)} median ${money(s.median)}, n=${s.n ?? '—'}, as of ${snap.generatedDate ? dateTimeShort(snap.generatedDate) : '—'}`;
    return tile;
  }
}

function frontLine(p) {
  return h('p.kpi-front', { title: `${p.tenor} market-implied average price · ${p.source}${p.confidence ? ` · ${p.confidence} confidence` : ''}` },
    h('span', { text: `${p.tenor} implied ` }),
    h('strong', { text: money(p.price) }),
    h('span', { text: ` · ${venueLabel(p.venue)}` }));
}
