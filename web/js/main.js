// Boot, data loading, render orchestration and the refresh scheduler.
import { loadSnapshot, loadHistory, loadHistoryDaily, triggerRefresh, SAMPLE_MODE } from './api.js';
import { state, readUrl, subscribe, setState, resetState, effectiveContract } from './state.js';
import { timeHM, money } from './format.js';
import { sortModels, MODEL_ORDER } from './gpu-colors.js';
import { Header } from './components/header.js';
import { Banners, makeToaster } from './components/banner.js';
import { KpiRow } from './components/kpis.js';
import { FilterRow } from './components/filters.js';
import { ForwardPanel } from './components/forward.js';
import { HistoryPanel, LONG_RANGES } from './components/history.js';
import { PricesPanel } from './components/prices.js';
import { MarketsPanel } from './components/markets.js';
import { HealthPanel } from './components/health.js';

const HOUR = 3600000;
const COOLDOWN_S = 60;
const RETRY_MIN = [1, 5, 15];

const $ = (sel) => document.querySelector(sel);
const live = $('#live-status');
const alertRegion = $('#live-alert');
const announce = (msg) => {
  live.textContent = '';
  requestAnimationFrame(() => (live.textContent = msg));
};
const announceError = (msg) => {
  alertRegion.textContent = '';
  requestAnimationFrame(() => (alertRegion.textContent = msg));
};

readUrl();

const data = { snapshot: null, history: null, daily: null, dailyState: 'idle', dailyFor: null, lastSuccess: 0, hosted: false };
let cooldownTimer = null;
let autoTimer = null;
let retryIdx = 0;
let inflight = null;

const toast = makeToaster($('#toasts'));
const banners = new Banners($('#banners'));
const header = new Header($('#site-header'), {
  onRefresh: () => manualRefresh(),
  onBadge: () => {
    const hc = $('#health');
    hc.scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'start' });
    hc.querySelector('details')?.setAttribute('open', '');
    hc.focus({ preventScroll: true });
  },
});

const grid = $('#dashboard');
const kpis = new KpiRow(grid);
const filters = new FilterRow(grid, { toast, announce });
const forward = new ForwardPanel(grid, { onShowAll: () => setState({ gpus: allModels().slice(0, 6) }) });
const historyPanel = new HistoryPanel(grid);
const prices = new PricesPanel(grid, { onReset: () => resetState() });
const markets = new MarketsPanel(grid);
const health = new HealthPanel(grid);
const panels = [kpis, forward, historyPanel, prices, markets];

function allModels() {
  const s = data.snapshot;
  if (!s) return [...MODEL_ORDER];
  return sortModels([...new Set([...s.summary.map((x) => x.gpu_model), ...s.forward_curve.map((x) => x.gpu_model)])]);
}

// ------------------------------------------------------------------ render

function renderAll() {
  const snap = data.snapshot;
  if (!snap) return;
  $('#fatal').hidden = true;
  grid.hidden = false;
  const f = header.setUpdated(snap);
  updateBanners(f);
  filters.setModels(allModels());
  kpis.update({ snapshot: snap, history: data.history });
  renderFiltered();
  health.update({ snapshot: snap });
  const h100 = KpiRow.pick(snap, 'H100');
  document.title = h100 ? `GPU Forward Desk · H100 ${money(h100.median)}` : 'GPU Forward Desk';
  const ok = snap.sources.filter((s) => s.status === 'ok').length;
  $('#footer-meta').textContent = `Data: ${snap.sources.length} sources (${ok} OK) · generated ${snap.generatedDate ? snap.generatedDate.toISOString().slice(0, 16).replace('T', ' ') + ' UTC' : '—'}${SAMPLE_MODE ? ' · sample data' : ''}`;
}

function renderFiltered() {
  const snap = data.snapshot;
  if (!snap) return;
  const common = { snapshot: snap, history: data.history, gpus: state.gpus, contract: state.contract, range: state.range };
  forward.update(common);
  historyPanel.update({ ...common, daily: data.daily, dailyState: data.dailyState, contract: effectiveContract(), ref: snap.generatedDate });
  ensureDaily();
  prices.update(common);
  markets.update(common);
}

subscribe(() => {
  filters.sync();
  renderFiltered();
  const snap = data.snapshot;
  if (snap) {
    const offers = snap.gpu_prices.filter((g) => state.gpus.includes(g.gpu_model) && (state.contract === 'all' || g.contract === state.contract)).length;
    announce(`Showing ${state.gpus.length} GPU models, ${offers} offers.`);
  }
});

/** Daily aggregates are only needed for the 30d/90d ranges: load once per snapshot, on demand. */
function ensureDaily() {
  if (!LONG_RANGES.has(state.range) || !data.snapshot) return;
  const gen = data.snapshot.generated_at;
  if (data.dailyFor === gen && data.dailyState !== 'error') return;
  if (data.dailyState === 'loading') return;
  data.dailyState = 'loading';
  data.dailyFor = gen;
  loadHistoryDaily()
    .then((d) => {
      data.daily = d;
      data.dailyState = 'loaded';
    })
    .catch(() => {
      data.dailyState = 'error';
    })
    .finally(() => {
      historyPanel.update({ snapshot: data.snapshot, history: data.history, daily: data.daily, dailyState: data.dailyState, gpus: state.gpus, contract: effectiveContract(), range: state.range, ref: data.snapshot.generatedDate });
    });
}

function updateBanners(f) {
  if (f.failed.length) {
    const carried = f.failed.filter((s) => s.carried_forward_from);
    const names = f.failed.map((s) => (s.carried_forward_from ? `${s.name}: showing data from ${timeHM(s.carried_forward_from)}` : s.name)).join(', ');
    banners.set('partial', {
      tone: 'warning',
      text: `${f.failed.length} of ${f.total} sources failed this run (${names}).${carried.length === f.failed.length ? '' : ' Some prices may be missing.'}`,
      action: { label: 'View sources', run: () => $('#fresh-badge').click() },
    });
  } else banners.set('partial', null);
  if (f.key === 'stale' || f.key === 'outdated') {
    banners.set('stale', {
      tone: f.key === 'outdated' ? 'critical' : 'warning',
      text: `Data is ${Math.max(1, Math.round(f.ageMin / 60))} h old. The hourly update may have failed.`,
      action: { label: 'Refresh', run: () => manualRefresh() },
    });
  } else banners.set('stale', null);
}

function showFatal(err) {
  grid.hidden = true;
  const box = $('#fatal');
  box.hidden = false;
  const detail = box.querySelector('.fatal-detail');
  detail.textContent = `Error: ${err?.malformed ? 'malformed JSON' : err?.message || 'unknown'}`;
}

function setBusy(b) {
  for (const p of panels) p.setBusy?.(b);
  grid.classList.toggle('is-refetching', b);
}

// ------------------------------------------------------------------ loading

async function fetchData({ manual }) {
  const prevGen = data.snapshot?.generated_at;
  const [snapR, histR] = await Promise.allSettled([loadSnapshot(), loadHistory()]);
  if (snapR.status === 'rejected') {
    const err = snapR.reason;
    if (!data.snapshot) {
      showFatal(err);
      header.setUpdated(null);
    } else {
      const when = timeHM(data.snapshot.generatedDate);
      banners.set('refresh', {
        tone: 'critical',
        text: err?.malformed ? `The latest data file is unreadable. Showing the last good data from ${when}.` : `Couldn't refresh. Showing data from ${when}.`,
        action: { label: 'Retry', run: () => manualRefresh() },
      });
    }
    if (manual) announceError(`Refresh failed.${data.snapshot ? ` Showing data from ${timeHM(data.snapshot.generatedDate)}.` : ''}`);
    throw err;
  }
  banners.set('refresh', null);
  const snap = snapR.value;
  const hist = histR.status === 'fulfilled' ? histR.value : data.history; // keep cached history on failure
  const unchanged = prevGen && snap.generated_at === prevGen;
  data.lastSuccess = Date.now();
  retryIdx = 0;
  if (unchanged) {
    data.history = hist;
    header.setUpdated(data.snapshot);
    if (manual) announce(`Already up to date (data from ${timeHM(snap.generatedDate)}).`);
    return;
  }
  data.snapshot = snap;
  data.history = hist;
  renderAll();
  const ok = snap.sources.filter((s) => s.status === 'ok').length;
  if (manual || prevGen) announce(`Data updated at ${timeHM(snap.generatedDate)}. ${ok} of ${snap.sources.length} sources OK.`);
}

const PROGRESS = 'Collecting fresh data… (~30 s)';

async function manualRefresh() {
  if (inflight || header.state === 'loading' || header.state === 'cooldown') return;
  header.setButton('loading');
  setBusy(true);
  // In hosted mode there is nothing to collect: just re-read the files.
  if (!data.hosted) {
    header.setProgress(PROGRESS);
    announce(PROGRESS);
  }
  inflight = (async () => {
    try {
      let r;
      try {
        r = await triggerRefresh();
      } catch (e) {
        if (e?.timeout) {
          // The server may still finish: never fall back to hosted mode on a timeout.
          const when = data.snapshot ? timeHM(data.snapshot.generatedDate) : '—';
          banners.set('refresh', {
            tone: 'critical',
            text: `Refresh is taking longer than 90 s. The server may still finish; showing data from ${when}.`,
            action: { label: 'Retry', run: () => manualRefresh() },
          });
          announceError(`Refresh timed out. Showing data from ${when}.`);
          header.setButton('error');
          // pick up the result if the server finishes shortly after
          setTimeout(() => fetchData({ manual: false }).catch(() => {}), 30000);
          return;
        }
        throw e;
      }
      header.setProgress(null);
      if (r.mode === 'hosted') {
        data.hosted = true;
        header.setHosted(true);
      }
      if (r.denied) {
        banners.set('refresh', {
          tone: 'critical',
          text: r.denied === 401
            ? 'This server requires a refresh token. Set it with localStorage.setItem("gfd-refresh-token", "<token>") and try again.'
            : 'The server refused the refresh (not same-origin).',
        });
        announceError('Refresh was refused by the server.');
        header.setButton('error');
        return;
      }
      if (r.cooldown) {
        // Server is rate-limiting; show the countdown it asked for and still pull the files.
        announce(`Refresh is rate-limited. Available again in ${r.cooldown} seconds.`);
        await fetchData({ manual: false }).catch(() => {});
        startCooldown(r.cooldown);
        return;
      }
      await fetchData({ manual: true });
      startCooldown(COOLDOWN_S);
    } catch {
      if (data.snapshot) {
        banners.set('refresh', {
          tone: 'critical',
          text: `Couldn't refresh. Showing data from ${timeHM(data.snapshot.generatedDate)}.`,
          action: { label: 'Retry', run: () => manualRefresh() },
        });
      }
      header.setButton('error');
    } finally {
      header.setProgress(null);
      setBusy(false);
      inflight = null;
      scheduleAuto();
    }
  })();
  return inflight;
}

function startCooldown(secs) {
  clearInterval(cooldownTimer);
  const until = Date.now() + secs * 1000;
  const tick = () => {
    const left = (until - Date.now()) / 1000;
    if (left <= 0) {
      clearInterval(cooldownTimer);
      header.setButton('idle');
      return;
    }
    header.setButton('cooldown', left);
  };
  tick();
  cooldownTimer = setInterval(tick, 1000);
}

// ------------------------------------------------------------------ scheduler

function nextDue() {
  if (!data.lastSuccess) return Date.now();
  return data.lastSuccess + HOUR;
}

function scheduleAuto(delayOverride) {
  clearTimeout(autoTimer);
  if (document.hidden) return;
  const delay = delayOverride ?? Math.max(0, nextDue() - Date.now());
  autoTimer = setTimeout(autoRefresh, delay);
}

async function autoRefresh() {
  if (document.hidden || inflight) return;
  setBusy(true);
  try {
    await fetchData({ manual: false });
    if (header.state === 'error') header.setButton('idle');
    scheduleAuto();
  } catch {
    const mins = RETRY_MIN[retryIdx] ?? 60;
    retryIdx++;
    scheduleAuto(mins * 60000);
  } finally {
    setBusy(false);
  }
}

document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    clearTimeout(autoTimer);
    return;
  }
  if (Date.now() - data.lastSuccess > HOUR) autoRefresh();
  else scheduleAuto();
});

// minute ticker: relative times + freshness + next auto
setInterval(() => {
  if (data.snapshot) {
    const f = header.setUpdated(data.snapshot);
    updateBanners(f);
  }
  header.setNext(data.lastSuccess ? nextDue() - Date.now() : null);
}, 30000);

// keyboard shortcut: r = refresh
document.addEventListener('keydown', (e) => {
  if (e.key !== 'r' || e.metaKey || e.ctrlKey || e.altKey) return;
  const t = e.target;
  if (t instanceof HTMLElement && (t.isContentEditable || ['INPUT', 'SELECT', 'TEXTAREA'].includes(t.tagName))) return;
  manualRefresh();
});

$('#fatal-retry').addEventListener('click', () => boot());

// ------------------------------------------------------------------ boot

async function boot() {
  header.setButton('loading');
  try {
    await fetchData({ manual: false });
    header.setButton('idle');
    header.setNext(nextDue() - Date.now());
    scheduleAuto();
  } catch {
    header.setButton('error');
    const mins = RETRY_MIN[retryIdx] ?? 60;
    retryIdx++;
    scheduleAuto(mins * 60000);
  }
}

if (SAMPLE_MODE) $('#sample-note').hidden = false;
boot();
