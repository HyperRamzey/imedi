/* Hybrid caching service worker.
   - Navigations: network-first with a 1.2 s race against the cached shell.
     The network request goes to a unique `?_b=<timestamp>` URL with
     cache:'no-store' and redirect:'manual': GitHub Pages sends
     cache-control: max-age=600 and cannot be configured, and `no-store` only
     bypasses the browser cache — Fastly in front of Pages keys on the full
     target URI, so only a unique URL is guaranteed to reach the origin.
     `redirect: 'manual'` ensures captive portals and 30x redirects pass
     straight through as `opaqueredirect` instead of failing with a
     FetchEvent NetworkError. Navigation preload is disabled because it
     fetches the un-timestamped URL and could return an edge copy up to
     10 minutes old. The document URL itself never changes.
   - Hashed bundles (/assets/) and static art/fonts (/scripts/, /icons/,
     /fonts/): cache-first. Unhashed paths use cache:'reload' on SW cache
     miss so a new deploy never locks a stale HTTP-cached asset into Cache
     Storage.
   - Every other same-origin GET: network-first, falling back to cache on
     network errors or HTTP >= 500 responses. version.json is fetched by the
     page with its own unique URL and is never intercepted, so it cannot
     flood the cache with per-load entries.

   All 11 sites share one origin (https://hyperramzey.github.io), and Cache
   Storage is origin-scoped. Cache names are therefore namespaced per
   registration scope ("xlam-hub:<slug>:<build>") and activate() only deletes
   caches carrying this site's own prefix (plus the orphaned pre-Vite
   'xlam-hub-v1' cache on root), so one site can never wipe another site's
   offline data. */

const SCOPE = new URL(self.registration.scope).pathname; // '/' or '/xhub/'
const SLUG =
  SCOPE === '/'
    ? 'root'
    : SCOPE.replace(/^\/|\/$/g, '').replace(/\//g, '-');
const PREFIX = `xlam-hub:${SLUG}:`;
const VERSION = '__BUILD_ID__'; // replaced by the Vite plugin at build time
const CACHE = `${PREFIX}${VERSION}`;
const OFFLINE = new URL('offline.html', self.registration.scope).href;
const NAV_TIMEOUT = 1200;

// Content-addressed bundles plus art/fonts refreshed whenever VERSION changes.
const CACHE_FIRST = /\/(?:assets|scripts|icons|fonts)\//;
const HASHED_ASSET = /\/assets\//;

// Root-owned paths only. Anything under a sibling site's slug (e.g. /xhub/)
// must be handled by that site's own service worker, never by the root one.
const ROOT_OWNED =
  /^\/(?:$|index\.html$|assets\/|icons\/|scripts\/|fonts\/|manifest\.webmanifest$|offline\.html$|404\.html$|robots\.txt$|sitemap\.xml$|preview\.png$)/;

function owns(pathname) {
  return SCOPE === '/' ? ROOT_OWNED.test(pathname) : pathname.startsWith(SCOPE);
}

function stripSearch(href) {
  const url = new URL(href);
  url.search = '';
  if (url.pathname === `${SCOPE}index.html`) {
    url.pathname = SCOPE;
  }
  return url.href;
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE)
      .then((cache) => cache.add(new Request(OFFLINE, { cache: 'reload' })))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(
        keys
          .filter(
            (key) =>
              (key.startsWith(PREFIX) && key !== CACHE) ||
              (SCOPE === '/' && key === 'xlam-hub-v1')
          )
          .map((key) => caches.delete(key))
      );
      try {
        // Preload would fetch the plain navigation URL, which Fastly can
        // answer from its 600 s copy. The page's own timestamped fetch is the
        // freshness path; leave preload off.
        await self.registration.navigationPreload?.disable();
      } catch {
        /* navigation preload is optional */
      }
      await self.clients.claim();
    })()
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  event.waitUntil(
    (async () => {
      const windowClients = await self.clients.matchAll({
        type: 'window',
        includeUncontrolled: true,
      });
      for (const client of windowClients) {
        const clientUrl = new URL(client.url);
        if (
          clientUrl.origin === self.location.origin &&
          owns(clientUrl.pathname) &&
          'focus' in client
        ) {
          await client.focus();
          return;
        }
      }
      await self.clients.openWindow(self.registration.scope);
    })()
  );
});

/** Unique URL per navigation: Fastly sees a different cache key every time,
 *  so a max-age=600 edge copy can never satisfy it. The document URL is
 *  unchanged; the extra parameter exists only on the wire. */
function freshNavigationFetch(request) {
  const url = new URL(request.url);
  url.searchParams.set('_b', Date.now().toString(36));
  return fetch(url.href, {
    cache: 'no-store',
    credentials: 'same-origin',
    redirect: 'manual',
  });
}

/** Fetch fresh, then write the result to the cache under the query-stripped
 *  URL so every ?s= / ?q= deep link shares one shell entry. Captive portals
 *  and off-origin redirects pass through untouched and are never cached;
 *  HTTP >= 500 server/edge failures throw so the cached shell wins. */
async function networkNavigation(event, bgWrites) {
  const request = event.request;
  const response = await freshNavigationFetch(request);
  if (response.type === 'opaqueredirect') return response;
  if (response.status >= 500) {
    throw new Error(`HTTP ${response.status}`);
  }
  if (response.ok && new URL(response.url).origin === self.location.origin) {
    const writing = caches
      .open(CACHE)
      .then((cache) => cache.put(stripSearch(request.url), response.clone()))
      .catch(() => {});
    bgWrites.push(writing);
    try {
      event.waitUntil(writing);
    } catch {
      /* event lifetime already settled */
    }
  }
  return response;
}

async function handleNavigation(event) {
  const bgWrites = [];
  const network = networkNavigation(event, bgWrites);
  let timerId;
  const timeout = new Promise((resolve) => {
    timerId = setTimeout(() => resolve(undefined), NAV_TIMEOUT);
  });
  // Race a fast network against the cached shell: after 1.2 s the shell wins
  // and the slow request keeps filling the cache in the background.
  const winner = await Promise.race([
    network.catch(() => undefined),
    timeout,
  ]);
  clearTimeout(timerId);
  if (winner) return winner;

  const cache = await caches.open(CACHE);
  const cached = await cache.match(stripSearch(event.request.url));
  if (cached) {
    event.waitUntil(
      network.catch(() => undefined).then(() => Promise.all(bgWrites))
    );
    return cached;
  }
  try {
    return await network;
  } catch {
    return (await cache.match(OFFLINE)) || Response.error();
  }
}

async function handleCacheFirst(event) {
  const request = event.request;
  const cache = await caches.open(CACHE);
  const cached = await cache.match(request);
  if (cached) return cached;
  try {
    const pathname = new URL(request.url).pathname;
    const response = HASHED_ASSET.test(pathname)
      ? await fetch(request)
      : await fetch(request, { cache: 'reload' });
    if (response.ok) {
      const writing = cache.put(request, response.clone()).catch(() => {});
      try {
        event.waitUntil(writing);
      } catch {
        /* event lifetime already settled */
      }
    }
    return response;
  } catch {
    return (await cache.match(request)) || Response.error();
  }
}

async function handleNetworkFirst(event) {
  const request = event.request;
  const cache = await caches.open(CACHE);
  try {
    const response = await fetch(request, { cache: 'no-store' });
    if (response.status >= 500) {
      const cached = await cache.match(request);
      if (cached) return cached;
      return response;
    }
    if (response.ok) {
      const writing = cache.put(request, response.clone()).catch(() => {});
      try {
        event.waitUntil(writing);
      } catch {
        /* event lifetime already settled */
      }
    }
    return response;
  } catch {
    return (await cache.match(request)) || Response.error();
  }
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  // The page's freshness probe carries its own unique URL; touching it here
  // would add a cache entry per load for no benefit.
  if (url.pathname.endsWith('/version.json')) return;
  if (!owns(url.pathname)) return;

  if (request.mode === 'navigate') {
    event.respondWith(handleNavigation(event));
  } else if (CACHE_FIRST.test(url.pathname)) {
    event.respondWith(handleCacheFirst(event));
  } else {
    event.respondWith(handleNetworkFirst(event));
  }
});
