// Header: last-updated, freshness badge, next auto-refresh, refresh button, theme toggle.
import { h, clear } from '../dom.js';
import { timeHM, relAgo, utcString, countdown } from '../format.js';

const BADGE = {
  fresh: { label: 'Fresh', icon: '●', tone: 'good' },
  partial: { label: 'Partial', icon: '◐', tone: 'warning' },
  stale: { label: 'Stale', icon: '◷', tone: 'warning' },
  outdated: { label: 'Outdated', icon: '⚠', tone: 'critical' },
  none: { label: 'No data', icon: '–', tone: 'neutral' },
};

export const STALE_MIN = 135;

export function freshness(snapshot, now = Date.now()) {
  if (!snapshot || !snapshot.generatedDate) return { key: 'none', failed: [], total: 0, ageMin: null };
  const age = (now - snapshot.generatedDate.getTime()) / 60000;
  const failed = snapshot.sources.filter((s) => s.status === 'error');
  const total = snapshot.sources.length;
  let key = 'fresh';
  // Hourly cron at :17 is often started 15–60 min late by GitHub, so 'stale' only after 2 h 15 min.
  if (age >= STALE_MIN * 2) key = 'outdated';
  else if (age >= STALE_MIN) key = 'stale';
  else if (failed.length) key = 'partial';
  return { key, failed, total, ageMin: age };
}

export class Header {
  constructor(el, { onRefresh, onBadge }) {
    this.el = el;
    this.updated = el.querySelector('#updated');
    this.badge = el.querySelector('#fresh-badge');
    this.next = el.querySelector('#next-auto');
    this.btn = el.querySelector('#refresh-btn');
    this.btnLabel = el.querySelector('#refresh-label');
    this.hosted = el.querySelector('#hosted-note');
    this.themeBtn = el.querySelector('#theme-btn');
    this.state = 'idle';
    this.btn.addEventListener('click', () => {
      if (this.btn.getAttribute('aria-disabled') === 'true') return;
      onRefresh();
    });
    this.badge.addEventListener('click', onBadge);
    this.initTheme();
  }

  initTheme() {
    const root = document.documentElement;
    const sync = () => {
      const light = root.dataset.theme === 'light';
      this.themeBtn.setAttribute('aria-pressed', String(light));
      this.themeBtn.setAttribute('aria-label', light ? 'Switch to dark theme' : 'Switch to light theme');
      this.themeBtn.title = light ? 'Switch to dark theme' : 'Switch to light theme';
    };
    this.themeBtn.addEventListener('click', () => {
      const next = root.dataset.theme === 'light' ? 'dark' : 'light';
      root.dataset.theme = next;
      try { localStorage.setItem('gfd-theme', next); } catch { /* private mode */ }
      sync();
    });
    document.addEventListener('gfd-theme-change', sync);
    sync();
  }

  setUpdated(snapshot) {
    clear(this.updated);
    const d = snapshot?.generatedDate;
    if (!d) {
      this.updated.textContent = 'Not updated yet';
    } else {
      this.updated.append('Updated ', h('time.tabular', { datetime: d.toISOString(), title: utcString(d), text: timeHM(d) }), h('span.ago', { text: ` (${relAgo(d)})` }));
    }
    const f = freshness(snapshot);
    const b = BADGE[f.key];
    this.badge.className = `badge-fresh tone-${b.tone}`;
    clear(this.badge);
    this.badge.append(h('span.badge-icon', { 'aria-hidden': 'true', text: b.icon }), h('span', { text: b.label }));
    let detail = '';
    if (f.failed.length) detail = ` ${f.failed.length} of ${f.total} sources failed.`;
    else if (f.key === 'stale' || f.key === 'outdated') detail = ` Data is ${Math.round(f.ageMin / 60)} h old.`;
    this.badge.setAttribute('aria-label', `Data freshness: ${b.label}.${detail} Show source health.`);
    return f;
  }

  setNext(ms) {
    if (ms == null) this.next.textContent = '';
    else this.next.textContent = `Auto-refresh in ${Math.max(1, Math.round(ms / 60000))} min`;
  }

  setHosted(on) {
    this.hosted.hidden = !on;
  }

  /** Progress note next to the freshness badge (null hides it). */
  setProgress(text) {
    this.progress ??= this.el.querySelector('#refresh-progress');
    if (!this.progress) return;
    this.progress.hidden = !text;
    this.progress.textContent = text || '';
  }

  /** state: idle | loading | cooldown | error */
  setButton(state, secs) {
    this.state = state;
    const b = this.btn;
    b.classList.toggle('is-loading', state === 'loading');
    b.classList.toggle('is-cooldown', state === 'cooldown');
    b.removeAttribute('aria-busy');
    if (state === 'loading') {
      b.setAttribute('aria-disabled', 'true');
      b.setAttribute('aria-busy', 'true');
      this.btnLabel.textContent = 'Refreshing…';
      b.title = 'Refreshing…';
      b.setAttribute('aria-label', 'Refreshing data');
    } else if (state === 'cooldown') {
      b.setAttribute('aria-disabled', 'true');
      this.btnLabel.textContent = `Refresh in ${countdown(secs)}`;
      b.title = `Refreshed just now. Available again in ${Math.ceil(secs)} seconds.`;
      b.setAttribute('aria-label', `Refresh available again in ${Math.ceil(secs)} seconds`);
    } else {
      b.setAttribute('aria-disabled', 'false');
      this.btnLabel.textContent = state === 'error' ? 'Retry' : 'Refresh';
      b.title = 'Refresh (R)';
      b.setAttribute('aria-label', state === 'error' ? 'Retry refresh' : 'Refresh data');
    }
  }
}
