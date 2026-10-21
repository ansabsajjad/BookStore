/* Bookstore Manager — service worker.

   Its only job is to make the app itself openable with no connection. Business
   data does not pass through here; that lives in IndexedDB and the outbox
   inside the page. Bump CACHE when you deploy so old shells are cleared out. */

const CACHE = 'bookstore-shell-v6';

const SHELL = [
  './',
  './index.html',
  './app.css',
  './js/01-config.js',
  './js/02-storage.js',
  './js/03-sync.js',
  './js/04-auth.js',
  './js/05-shell.js',
  './js/06-inventory.js',
  './js/07-customers.js',
  './js/08-billing.js',
  './js/09-sales.js',
  './js/10-credit.js',
  './js/11-dashboard.js',
  './js/12-settings.js',
  './js/13-widgets.js',
  './js/14-utils.js',
  './js/15-boot.js',
  './vendor/supabase.js',
  './fonts/open-sans-latin-400-normal.woff2',
  './fonts/open-sans-latin-600-normal.woff2',
  './fonts/open-sans-latin-700-normal.woff2',
  './fonts/montserrat-latin-600-normal.woff2',
  './fonts/montserrat-latin-700-normal.woff2',
  './manifest.webmanifest',
  './icons/icon-192.png',
  './icons/icon-512.png'
];

self.addEventListener('install', event => {
  event.waitUntil(
    caches.open(CACHE)
      /* One file at a time, not addAll(): addAll() fails the whole install if a
         single file is missing (it did — web/fonts was never committed, so the
         deployed site had no fonts), and then the app never works offline at
         all. A missing font now just means the fallback font. */
      .then(c => Promise.all(SHELL.map(url =>
        c.add(url).catch(err => console.warn('sw: could not cache', url, err))
      )))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', event => {
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);

  // Never cache Supabase traffic — the sync engine needs real answers, and a
  // cached "success" would make the app think a write had landed.
  if (url.origin !== self.location.origin) return;

  // Pages: try the network first so a new deploy is picked up on the next
  // launch, fall back to the cached shell when there is nothing to reach.
  if (req.mode === 'navigate') {
    event.respondWith(
      fetch(req)
        .then(res => {
          const copy = res.clone();
          caches.open(CACHE).then(c => c.put('./index.html', copy));
          return res;
        })
        .catch(() => caches.match('./index.html').then(r => r || caches.match('./')))
    );
    return;
  }

  // Everything else: serve from cache, refresh it in the background.
  event.respondWith(
    caches.match(req).then(hit => {
      const live = fetch(req).then(res => {
        if (res && res.status === 200 && res.type === 'basic') {
          const copy = res.clone();
          caches.open(CACHE).then(c => c.put(req, copy));
        }
        return res;
      }).catch(() => hit);
      return hit || live;
    })
  );
});
