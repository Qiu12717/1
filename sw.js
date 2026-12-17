importScripts('./asset-list.js');

const CACHE = self.TCM_CACHE_VERSION;
const CORE = self.TCM_CORE_ASSETS;
const DATA = self.TCM_DATA_ASSETS;

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    await cache.addAll(CORE);
    await cache.addAll(DATA.slice(0, 6));
    await self.skipWaiting();
  })());
});

async function warmRemaining(cache) {
  for (let i = 6; i < DATA.length; i += 6) {
    const batch = DATA.slice(i, i + 6);
    try {
      const misses = [];
      for (const asset of batch) {
        const hit = await cache.match(asset);
        if (!hit) misses.push(asset);
      }
      if (misses.length) await cache.addAll(misses);
    } catch (error) {
      // 单批补齐失败不阻断后续批次，下次访问会继续补
    }
  }
}

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter((key) => key.startsWith('tcm-mobile-') && key !== CACHE).map((key) => caches.delete(key)));
    await self.clients.claim();
    const cache = await caches.open(CACHE);
    await warmRemaining(cache);
  })());
});

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  if (request.mode === 'navigate') {
    event.respondWith((async () => {
      try {
        const response = await fetch(request);
        const cache = await caches.open(CACHE);
        cache.put('./index.html', response.clone());
        return response;
      } catch (error) {
        return (await caches.match('./index.html')) || Response.error();
      }
    })());
    return;
  }

  event.respondWith((async () => {
    const isCatalog = url.pathname.endsWith('/data/catalog.json');
    if (isCatalog) {
      try {
        const response = await fetch(request);
        if (response.ok) {
          const cache = await caches.open(CACHE);
          cache.put(request, response.clone());
        }
        return response;
      } catch (error) {
        return (await caches.match(request)) || Response.error();
      }
    }
    const cached = await caches.match(request);
    if (cached) return cached;
    const response = await fetch(request);
    if (response.ok) {
      const cache = await caches.open(CACHE);
      cache.put(request, response.clone());
    }
    return response;
  })());
});
