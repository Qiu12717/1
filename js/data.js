export const IS_NATIVE_ANDROID = navigator.userAgent.includes('TCMOffline/1.0');

const catalogState = { promise: null };
const bookCache = new Map();
const indexCache = new Map();
let rulesPromise;

async function fetchJson(url) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`无法读取数据：${url}（${response.status}）`);
  return response.json();
}

export function getCatalog() {
  if (!catalogState.promise) {
    catalogState.promise = fetchJson('./data/catalog.json').catch((error) => {
      catalogState.promise = null;
      throw error;
    });
  }
  return catalogState.promise;
}

export function getBook(id) {
  if (!bookCache.has(id)) {
    const promise = fetchJson(`./data/books/${id}.json`).catch((error) => {
      bookCache.delete(id);
      throw error;
    });
    bookCache.set(id, promise);
  }
  return bookCache.get(id);
}

export function getIndex(id) {
  if (!indexCache.has(id)) {
    const promise = fetchJson(`./data/indexes/${id}.json`).catch((error) => {
      indexCache.delete(id);
      throw error;
    });
    indexCache.set(id, promise);
  }
  return indexCache.get(id);
}

export function getRules() {
  if (!rulesPromise) {
    rulesPromise = fetchJson('./data/rules.json').catch((error) => {
      rulesPromise = null;
      throw error;
    });
  }
  return rulesPromise;
}

export function decodePostings(value) {
  if (!value) return [];
  const result = [];
  let current = 0;
  for (const part of value.split(',')) {
    current += Number(part);
    result.push(current);
  }
  return result;
}

export async function getOfflineStatus() {
  if (IS_NATIVE_ANDROID) {
    const catalog = await getCatalog();
    return { ready: true, text: '全库已离线', detail: `${catalog.bookCount} 本书与检索索引已内置在安装包中，无需联网。` };
  }
  if (!('caches' in window) || !('serviceWorker' in navigator)) {
    return { ready: false, text: '当前浏览器不支持离线应用', detail: '请使用新版 Chrome、Edge 或 Safari。' };
  }
  const keys = await caches.keys();
  const key = keys.filter((name) => name.startsWith('tcm-mobile-')).sort().pop();
  if (!key) return { ready: false, text: '离线书库尚未就绪', detail: '首次打开需联网，完成缓存后即可断网使用。' };
  const cache = await caches.open(key);
  const catalog = await getCatalog();
  const samples = await Promise.all([
    cache.match('./index.html'),
    cache.match('./data/rules.json'),
    cache.match(`./data/books/${catalog.books.at(-1).id}.json`),
    cache.match(`./data/indexes/${catalog.books[0].id}.json`),
  ]);
  if (samples.every(Boolean)) {
    return { ready: true, text: '全库已离线', detail: `${catalog.bookCount} 本书与检索索引已保存在本机。` };
  }
  return { ready: false, text: '正在缓存离线书库', detail: '请保持页面打开并联网，缓存完成后会显示“全库已离线”。' };
}

export async function refreshOfflineCache() {
  if (IS_NATIVE_ANDROID) return getOfflineStatus();
  const registrations = await navigator.serviceWorker.getRegistrations();
  await Promise.all(registrations.map((registration) => registration.update()));
  return getOfflineStatus();
}
