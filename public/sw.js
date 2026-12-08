/* Service worker: makes the app installable and opens it quickly even on a bad connection.
   Only the app's own files are cached. API calls (the Render server) always go to the network. */
const CACHE = 'es-shell-2026.12.08-1046';
const SHELL = [
  './', 'index.html', 'help.html', 'favicon.svg', 'manifest.webmanifest', 'css/styles.css',
  'js/config.js', 'js/ui.js', 'js/app.js', 'js/template.js', 'js/history.js', 'js/lists.js', 'js/account.js', 'js/update.js', 'version.json',
  'assets/icons/icon-192.png', 'assets/icons/icon-512.png',
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  const url = new URL(req.url);
  // Never touch API calls, other sites, or anything that isn't a GET.
  if (req.method !== 'GET' || url.origin !== self.location.origin || url.pathname.startsWith('/api/')) return;
  // Network first (so updates show up at once), cached copy when offline.
  e.respondWith(
    fetch(req)
      .then((res) => {
        if (res.ok) {
          const copy = res.clone();
          caches.open(CACHE).then((c) => c.put(req, copy));
        }
        return res;
      })
      .catch(() => caches.match(req, { ignoreSearch: true }).then((hit) => hit || caches.match('index.html'))),
  );
});
