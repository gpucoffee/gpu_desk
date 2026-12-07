// Classic (non-module) script loaded in <head> so the theme is stamped before
// first paint. Kept external because the CSP forbids inline scripts.
(function () {
  var root = document.documentElement;
  var stored = null;
  try { stored = localStorage.getItem('gfd-theme'); } catch (e) { /* storage blocked */ }
  var mq = window.matchMedia ? window.matchMedia('(prefers-color-scheme: light)') : null;
  if (stored === 'light' || stored === 'dark') root.setAttribute('data-theme', stored);
  else root.setAttribute('data-theme', mq && mq.matches ? 'light' : 'dark');
  if (mq && mq.addEventListener) {
    mq.addEventListener('change', function (e) {
      var s = null;
      try { s = localStorage.getItem('gfd-theme'); } catch (err) { /* ignore */ }
      if (s) return; // user picked a theme explicitly
      root.setAttribute('data-theme', e.matches ? 'light' : 'dark');
      document.dispatchEvent(new CustomEvent('gfd-theme-change'));
    });
  }
})();
