// Minimal service worker: lets the app install and open its shell; API calls always go to the network.
const SHELL = ['/', '/mode.js', '/style.css', '/v4.css', '/v4.js', '/v5.css', '/v5.js', '/app-config.js', '/core.js', '/chat.js', '/gift-art.js', '/gifts.js', '/calls.js', '/screens.js', '/panel.js', '/boot.js', '/icon.svg'];
self.addEventListener('install', e => { e.waitUntil(caches.open('dm-shell-v5').then(c => c.addAll(SHELL)).then(() => self.skipWaiting())); });
self.addEventListener('activate', e => { e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== 'dm-shell-v5').map(k => caches.delete(k)))).then(() => self.clients.claim())); });
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== location.origin || u.pathname.startsWith('/api') || u.pathname === '/ws') return;
  e.respondWith(fetch(e.request).then(r => { const c = r.clone(); caches.open('dm-shell-v5').then(x => x.put(e.request, c)); return r; }).catch(() => caches.match(e.request)));
});
