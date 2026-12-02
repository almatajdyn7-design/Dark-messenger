'use strict';
// Light / dark / auto mode. Runs before the page is drawn so there is no flash of the wrong colours.
(function () {
  const KEY = 'dm_mode';
  function saved() { try { const v = localStorage.getItem(KEY); return v === 'light' || v === 'dark' ? v : 'auto'; } catch (e) { return 'auto'; } }
  function effective(m) { return m === 'auto' ? (window.matchMedia && matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark') : m; }
  function apply() {
    const m = saved(), e = effective(m);
    document.documentElement.dataset.mode = e;
    let meta = document.querySelector('meta[name=theme-color]');
    if (meta) meta.setAttribute('content', e === 'light' ? '#f3f7f4' : '#050806');
  }
  window.DMMode = {
    get: saved,
    set(m) { try { if (m === 'auto') localStorage.removeItem(KEY); else localStorage.setItem(KEY, m); } catch (e) {} apply(); },
    apply
  };
  apply();
  try { matchMedia('(prefers-color-scheme: light)').addEventListener('change', () => { if (saved() === 'auto') apply(); }); } catch (e) {}
})();
