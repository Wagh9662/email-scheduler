/* Service worker: makes the app installable and opens it quickly even on a bad connection.
   Only the app's own files are cached. API calls (the Render server) always go to the network. */
const CACHE = 'es-shell-2026.12.08-1534';
// Files kept for offline use. A missing file is skipped (it never breaks the install).
const SHELL = [
  './', 'index.html', 'help.html', 'favicon.svg', 'manifest.webmanifest', 'css/styles.css', 'css/help.css',
  'js/config.js', 'js/ui.js', 'js/app.js', 'js/template.js', 'js/history.js', 'js/lists.js',
  'js/account.js', 'js/jobfinder.js', 'js/update.js', 'js/reset.js',
  'js/documents.js', 'js/hrcontacts.js', 'js/apply.js', 'js/tracker.js', 'js/jobstats.js',
  'assets/icons/icon-192.png', 'assets/icons/icon-512.png', 'assets/icons/maskable-192.png',
  'assets/icons/maskable-512.png', 'assets/icons/apple-touch-icon.png',
];
// Never answered from the cache: the server API, the keep-awake ping, the release number
// (must always be the live one) and the big APK download.
const NETWORK_ONLY = /^\/(api|health)(\/|$)|\/version\.json$|\/download\//;
const NAV_TIMEOUT_MS = 4000; // slow network: show the saved page instead of a blank screen

self.addEventListener('install', (e) => {
  e.waitUntil(
    caches.open(CACHE)
      // One by one, and past the browser's HTTP cache, so one missing file or a stale copy cannot break the install.
      .then((c) => Promise.allSettled(SHELL.map((path) => c.add(new Request(path, { cache: 'reload' })))))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith('es-shell-') && k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

// One saved copy per file: ?v=... and ?invite=... do not create extra entries.
const cacheKey = (url) => url.origin + url.pathname;

async function fromCache(url, isPage) {
  const cache = await caches.open(CACHE);
  const hit = await cache.match(cacheKey(url), { ignoreSearch: true });
  if (hit) return hit;
  // Offline and the page itself is not saved: open the app shell instead.
  if (isPage) return (await cache.match('index.html')) || (await cache.match('./'));
  return undefined;
}

async function networkFirst(e, url, isPage) {
  const network = fetch(e.request);
  // Save a copy in the background (also when the saved page was shown first because the network was slow).
  // Only complete, same-site, non-redirected answers are saved.
  e.waitUntil(network.then((res) => {
    if (!res.ok || res.type !== 'basic' || res.redirected) return undefined;
    const copy = res.clone();
    return caches.open(CACHE).then((c) => c.put(cacheKey(url), copy));
  }).catch(() => {}));
  try {
    if (!isPage) return await network;
    // Pages: wait a few seconds for the network, then fall back to the saved copy if there is one.
    const timeout = new Promise((resolve) => setTimeout(resolve, NAV_TIMEOUT_MS));
    const first = await Promise.race([network, timeout.then(() => fromCache(url, false))]);
    if (first) {
      if (first.status >= 500) return (await fromCache(url, true)) || first; // server asleep / down
      return first;
    }
    return await network; // nothing saved yet: keep waiting
  } catch {
    const hit = await fromCache(url, isPage);
    if (hit) return hit;
    return Response.error();
  }
}

self.addEventListener('fetch', (e) => {
  const req = e.request;
  const url = new URL(req.url);
  // Never touch API calls, other sites (the Render API), anything that isn't a GET, or partial downloads.
  if (req.method !== 'GET' || url.origin !== self.location.origin || req.headers.has('range')) return;
  if (NETWORK_ONLY.test(url.pathname)) return;
  // Network first (so updates show up at once), saved copy when offline.
  e.respondWith(networkFirst(e, url, req.mode === 'navigate'));
});
