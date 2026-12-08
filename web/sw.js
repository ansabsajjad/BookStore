/* Bookstore Manager — service worker.

   Its only job is to make the app itself openable with no connection. Business
   data does not pass through here; that lives in IndexedDB and the outbox
   inside the page.

   One version at a time. Every file of the app is served from the cache of
   ONE version, so a deploy can never leave new HTML running with old scripts
   (they share one global scope, and a mix breaks the app). A new deploy is
   downloaded in the background into its own cache; the page then offers to
   switch, and otherwise it takes over the next time the app is opened.

   The version name below is stamped at deploy time by scripts/stamp-sw.mjs
   (Vercel runs it as the build command), so it changes on every deploy
   without anyone having to remember to bump it. */

const VERSION = '__BUILD_ID__';
const CACHE = 'bookstore-shell-' + VERSION;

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

/* A copy that came through a redirect (a host that sends /index.html on to /,
   say) is marked "redirected", and the browser refuses to open a page from
   such a copy (ERR_FAILED). Rebuild it as a plain answer before it is stored
   or served. */
function unredirected(res){
  if(!res || !res.redirected) return res;
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers: res.headers });
}

self.addEventListener('install', event => {
  event.waitUntil(
    caches.open(CACHE).then(c => Promise.all(SHELL.map(url =>
      /* cache:'reload' skips the browser's HTTP cache, so the new version is
         really the new files. One file at a time, not addAll(): a single
         missing file (a font, say) must not stop the whole app working
         offline — a missing font just means the fallback font. */
      fetch(new Request(url, { cache: 'reload' }))
        .then(res => { if(res.ok) return c.put(url, unredirected(res)); throw new Error(res.status + ' ' + url); })
        .catch(err => console.warn('sw: could not cache', url, err))
    )))
  );
  // no skipWaiting() here: the page asks for it when the user chooses to update
});

self.addEventListener('message', event => {
  if(event.data === 'skipWaiting') self.skipWaiting();
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k.startsWith('bookstore-shell-') && k !== CACHE).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', event => {
  const req = event.request;
  if(req.method !== 'GET') return;

  const url = new URL(req.url);

  // Never cache Supabase traffic — the sync engine needs real answers, and a
  // cached "success" would make the app think a write had landed.
  if(url.origin !== self.location.origin) return;

  /* Pages: the cached index.html of THIS version, so the page always matches
     the scripts it loads. Only when this version has no copy yet (the very
     first visit) is the network asked. */
  if(req.mode === 'navigate'){
    event.respondWith(
      caches.open(CACHE).then(c => c.match('./index.html').then(hit => hit ? unredirected(hit) : fetch(req).then(res => {
        if(res.ok) c.put('./index.html', unredirected(res.clone()));
        return res;
      })))
    );
    return;
  }

  /* Everything else: this version's copy, or the network for anything not in
     the list. Only successful answers are ever stored — a 404 or 500 page is
     never kept and served back later. */
  event.respondWith(
    caches.open(CACHE).then(c => c.match(req, { ignoreSearch: true }).then(hit => hit ? unredirected(hit) : fetch(req).then(res => {
      if(res && res.ok && res.type === 'basic') c.put(req, unredirected(res.clone()));
      return res;
    })))
  );
});
