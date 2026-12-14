(function () {
const IS_NATIVE_ANDROID = navigator.userAgent.includes('TCMOffline/1.0');

const catalogState = { promise: null };
const bookCache = new Map();
const indexCache = new Map();
let rulesPromise;

async function fetchJson(url) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`无法读取数据：${url}（${response.status}）`);
  return response.json();
}

function getCatalog() {
  if (!catalogState.promise) {
    catalogState.promise = fetchJson('./data/catalog.json').catch((error) => {
      catalogState.promise = null;
      throw error;
    });
  }
  return catalogState.promise;
}

function getBook(id) {
  if (!bookCache.has(id)) {
    const promise = fetchJson(`./data/books/${id}.json`).catch((error) => {
      bookCache.delete(id);
      throw error;
    });
    bookCache.set(id, promise);
  }
  return bookCache.get(id);
}

function getIndex(id) {
  if (!indexCache.has(id)) {
    const promise = fetchJson(`./data/indexes/${id}.json`).catch((error) => {
      indexCache.delete(id);
      throw error;
    });
    indexCache.set(id, promise);
  }
  return indexCache.get(id);
}

function getRules() {
  if (!rulesPromise) {
    rulesPromise = fetchJson('./data/rules.json').catch((error) => {
      rulesPromise = null;
      throw error;
    });
  }
  return rulesPromise;
}

function decodePostings(value) {
  if (!value) return [];
  const result = [];
  let current = 0;
  for (const part of value.split(',')) {
    current += Number(part);
    result.push(current);
  }
  return result;
}

async function getOfflineStatus() {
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

async function refreshOfflineCache() {
  if (IS_NATIVE_ANDROID) return getOfflineStatus();
  const registrations = await navigator.serviceWorker.getRegistrations();
  await Promise.all(registrations.map((registration) => registration.update()));
  return getOfflineStatus();
}

const DB_NAME = 'tcm-mobile';
const DB_VERSION = 1;
let databasePromise;

function openDatabase() {
  if (!databasePromise) {
    databasePromise = new Promise((resolve, reject) => {
      const request = indexedDB.open(DB_NAME, DB_VERSION);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains('settings')) db.createObjectStore('settings');
        if (!db.objectStoreNames.contains('progress')) db.createObjectStore('progress', { keyPath: 'bookId' });
        if (!db.objectStoreNames.contains('bookmarks')) db.createObjectStore('bookmarks', { keyPath: 'id' });
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
      request.onblocked = () => reject(new Error('本地数据库被其他页面占用，请关闭旧页面后重试。'));
    });
  }
  return databasePromise;
}

async function operation(storeName, mode, action) {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(storeName, mode);
    const request = action(transaction.objectStore(storeName));
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
    transaction.onerror = () => reject(transaction.error);
  });
}

async function getSetting(key, fallback = null) {
  const value = await operation('settings', 'readonly', (store) => store.get(key));
  return value === undefined ? fallback : value;
}

async function setSetting(key, value) {
  await operation('settings', 'readwrite', (store) => store.put(value, key));
}

async function saveProgress(bookId, index, chapter) {
  const value = { bookId, index, chapter, updatedAt: Date.now() };
  await operation('progress', 'readwrite', (store) => store.put(value));
  return value;
}

async function getProgress(bookId) {
  return operation('progress', 'readonly', (store) => store.get(bookId));
}

async function getRecentProgress() {
  const values = await operation('progress', 'readonly', (store) => store.getAll());
  return values.sort((a, b) => b.updatedAt - a.updatedAt);
}

async function toggleBookmark(book, index) {
  const id = `${book.id}:${index}`;
  const existing = await operation('bookmarks', 'readonly', (store) => store.get(id));
  if (existing) {
    await operation('bookmarks', 'readwrite', (store) => store.delete(id));
    return null;
  }
  const paragraph = book.paragraphs[index];
  const bookmark = {
    id,
    bookId: book.id,
    bookTitle: book.title,
    index,
    chapter: paragraph.chapter,
    excerpt: paragraph.text.slice(0, 150),
    createdAt: Date.now(),
  };
  await operation('bookmarks', 'readwrite', (store) => store.put(bookmark));
  return bookmark;
}

async function isBookmarked(bookId, index) {
  const value = await operation('bookmarks', 'readonly', (store) => store.get(`${bookId}:${index}`));
  return Boolean(value);
}

async function getBookmarks() {
  const values = await operation('bookmarks', 'readonly', (store) => store.getAll());
  return values.sort((a, b) => b.createdAt - a.createdAt);
}

async function removeBookmark(id) {
  await operation('bookmarks', 'readwrite', (store) => store.delete(id));
}



function normalize(value) {
  return value.toLowerCase().replace(/\s+/g, ' ').trim();
}

function queryParts(query) {
  return normalize(query).split(' ').filter(Boolean);
}

function candidatesForPart(postings, part) {
  const direct = postings[part];
  if (direct) return decodePostings(direct);
  if (part.length === 1) return null;
  let best = null;
  let bestLength = 0;
  const maxLength = Math.min(8, part.length - 1);
  for (let length = maxLength; length >= 2; length -= 1) {
    for (let start = 0; start <= part.length - length; start += 1) {
      const token = part.slice(start, start + length);
      if (!postings[token]) continue;
      const candidates = decodePostings(postings[token]);
      if (!best || candidates.length < best.length || length > bestLength + 2) {
        best = candidates;
        bestLength = length;
      }
    }
    if (best && bestLength === length) break;
  }
  return best;
}

function intersect(left, right) {
  if (!left) return right;
  if (!right) return left;
  const other = new Set(right);
  return left.filter((value) => other.has(value));
}

function occurrences(text, query) {
  let count = 0;
  let position = 0;
  while ((position = text.indexOf(query, position)) !== -1) {
    count += 1;
    position += query.length;
  }
  return count;
}

function highlight(text, parts) {
  const escaped = text.replace(/[&<>"']/g, (character) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]);
  const sorted = [...parts].sort((a, b) => b.length - a.length).map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  if (!sorted.length) return escaped;
  return escaped.replace(new RegExp(`(${sorted.join('|')})`, 'gi'), '<mark>$1</mark>');
}

async function searchCorpus(query, scope = 'all', limit = 100) {
  const parts = queryParts(query);
  if (!parts.length) return { results: [], total: 0, booksSearched: 0 };
  const catalog = await getCatalog();
  const books = scope === 'all' ? catalog.books : catalog.books.filter((book) => book.id === scope || book.category === scope);
  const settled = await Promise.allSettled(books.map(async (meta) => {
    const index = await getIndex(meta.id);
    let candidates = null;
    for (const part of parts) {
      candidates = intersect(candidates, candidatesForPart(index.postings, part));
      if (candidates && candidates.length === 0) return [];
    }
    const book = await getBook(meta.id);
    const indexes = candidates || book.paragraphs.map((_, index) => index);
    const matches = [];
    for (const paragraphIndex of indexes) {
      const paragraph = book.paragraphs[paragraphIndex];
      const text = normalize(paragraph.text);
      if (!parts.every((part) => text.includes(part))) continue;
      const phraseCount = occurrences(text, normalize(query));
      const termCount = parts.reduce((sum, part) => sum + occurrences(text, part), 0);
      matches.push({
        bookId: book.id,
        bookTitle: book.title,
        category: book.category,
        index: paragraphIndex,
        chapter: paragraph.chapter,
        text: paragraph.text,
        score: phraseCount * 20 + termCount * 3 + (paragraph.chapter.includes(query) ? 5 : 0),
      });
    }
    return matches;
  }));

  const results = [];
  let failed = 0;
  for (const result of settled) {
    if (result.status === 'fulfilled') results.push(...result.value);
    else failed += 1;
  }
  results.sort((a, b) => b.score - a.score || a.bookTitle.localeCompare(b.bookTitle, 'zh-CN') || a.index - b.index);
  return {
    results: results.slice(0, limit).map((item) => ({ ...item, html: highlight(item.text.length > 700 ? `${item.text.slice(0, 700)}…` : item.text, parts) })),
    total: results.length,
    booksSearched: books.length - failed,
    failed,
  };
}




const STOP_WORDS = new Set(['患者', '症状', '证候', '现在', '目前', '伴有', '出现', '感觉', '比较', '明显', '一点', '有点', '以及', '而且', '但是']);

function matchChannels(input, channels) {
  return channels.map((channel) => {
    const matched = channel.keywords.filter((keyword) => input.includes(keyword));
    const longMatches = matched.filter((keyword) => keyword.length >= 3).length;
    const explicit = input.includes(`${channel.name}病`) || input.includes(channel.definition);
    return {
      ...channel,
      matched,
      score: matched.reduce((sum, keyword) => sum + Math.min(keyword.length, 4), 0) + longMatches + (explicit ? 8 : 0),
    };
  }).filter((channel) => channel.score > 0).sort((a, b) => b.score - a.score);
}

function matchTranslations(input, translations) {
  return translations.filter((item) => input.includes(item.framework) || input.includes(item.stage) || input.includes(item.channel));
}

function matchRemedies(input, remedies) {
  return remedies.map((remedy) => {
    const matchedGroups = remedy.groups.map((group) => {
      const herbs = group.herbs.filter((herb) => input.includes(herb));
      const purposeMatched = input.includes(remedy.category) || input.includes(group.purpose);
      return { ...group, matchedHerbs: herbs, purposeMatched };
    }).filter((group) => group.matchedHerbs.length || group.purposeMatched);
    return { ...remedy, matchedGroups };
  }).filter((remedy) => remedy.matchedGroups.length);
}

async function analyzeSymptoms(rawInput) {
  const input = rawInput.replace(/\s+/g, '').trim();
  if (input.length < 2) throw new Error('请输入至少 2 个字的症状或证候描述。');
  const rules = await getRules();
  const channels = matchChannels(input, rules.channels);
  const translations = matchTranslations(input, rules.translations);
  const directRemedies = matchRemedies(input, rules.remedies);
  const remedyNames = new Set(directRemedies.map((item) => item.category));
  for (const channel of channels.slice(0, 3)) {
    for (const name of channel.remedyCategories) remedyNames.add(name);
  }
  const remedies = rules.remedies.filter((item) => remedyNames.has(item.category));

  const keywords = [...new Set(channels.flatMap((channel) => channel.matched))]
    .filter((word) => !STOP_WORDS.has(word))
    .sort((a, b) => b.length - a.length);
  const citationQuery = keywords.slice(0, 2).join(' ') || channels[0]?.matched[0] || input.slice(0, 12);
  const citations = await searchCorpus(citationQuery, 'all', 24);
  const preferred = citations.results.sort((a, b) => {
    const aClassic = ['伤寒论', '金匮要略', '温热论', '温病条辨'].includes(a.bookTitle) ? 1 : 0;
    const bClassic = ['伤寒论', '金匮要略', '温热论', '温病条辨'].includes(b.bookTitle) ? 1 : 0;
    return bClassic - aClassic || b.score - a.score;
  }).slice(0, 10);

  let shanghan = null;
  if (channels.length) {
    shanghan = await getBook('shanghan-lun');
    for (const channel of channels) {
      if (channel.reference) channel.reference.bookTitle = shanghan.title;
    }
  }
  return { channels, translations, directRemedies, remedies, citations: preferred, citationQuery, disclaimer: rules.disclaimer };
}




async function getAiCapability() {
  const enabled = IS_NATIVE_ANDROID ? false : await getSetting('aiEnabled', false);
  const supported = !IS_NATIVE_ANDROID && Boolean(navigator.gpu);
  return {
    enabled,
    supported,
    status: IS_NATIVE_ANDROID
      ? '安卓离线安装版未内置生成式模型；阅读、检索与规则辨证均可离线使用。'
      : !supported
      ? '此设备未提供 WebGPU，本地模型不可用；阅读、检索与规则辨证不受影响。'
      : enabled
        ? '实验入口已开启。模型与推理库需要另行下载，当前交付默认使用全离线规则版。'
        : '设备检测到 WebGPU。实验入口默认关闭，当前不下载模型、不执行生成。',
  };
}

async function setAiEnabled(enabled) {
  const supported = Boolean(navigator.gpu);
  const value = Boolean(enabled && supported && !IS_NATIVE_ANDROID);
  await setSetting('aiEnabled', value);
  return value;
}







const app = document.querySelector('#app');
const header = document.querySelector('#app-header');
const bottomNav = document.querySelector('#bottom-nav');
const settingsDialog = document.querySelector('#settings-dialog');
const settingsContent = document.querySelector('#settings-content');
const state = { catalog: null, category: '全部', routeSequence: 0, diagnosisInput: '', diagnosisResult: null };
let deferredInstallPrompt = null;
let readerCleanup = null;
let toastTimer;

function icon(name) {
  return `<svg aria-hidden="true"><use href="#i-${name}"/></svg>`;
}

function escapeHtml(value = '') {
  return String(value).replace(/[&<>"']/g, (character) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]);
}

function formatChars(value) {
  return value >= 10000 ? `约 ${(value / 10000).toFixed(value >= 100000 ? 0 : 1)} 万字` : `${value} 字`;
}

function toast(message) {
  const element = document.querySelector('#toast');
  element.textContent = message;
  element.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => element.classList.remove('show'), 2400);
}

function routeInfo() {
  const raw = location.hash.replace(/^#\/?/, '') || 'library';
  const [path, query = ''] = raw.split('?');
  const parts = path.split('/');
  return { name: parts[0], id: parts[1], params: new URLSearchParams(query) };
}

function setChrome(route, bookTitle = '') {
  const isReader = route === 'read';
  document.body.classList.toggle('reader-mode', isReader);
  document.querySelector('#brand').classList.toggle('hidden', isReader);
  document.querySelector('#reader-heading').classList.toggle('hidden', !isReader);
  document.querySelector('#reader-back').classList.toggle('hidden', !isReader);
  bottomNav.classList.toggle('hidden', isReader);
  document.querySelector('#reader-title').textContent = bookTitle;
  bottomNav.querySelectorAll('a').forEach((link) => link.classList.toggle('active', link.dataset.route === route));
  document.title = `${isReader && bookTitle ? `${bookTitle} · ` : ''}中医研读`;
}

function emptyState(title, description, symbol = 'books') {
  return `<div class="empty-state">${icon(symbol)}<h2>${escapeHtml(title)}</h2><p>${escapeHtml(description)}</p></div>`;
}

function renderError(error) {
  console.error(error);
  app.innerHTML = `${emptyState('暂时无法打开', error.message || '数据读取失败，请检查本地服务后重试。', 'info')}<p style="text-align:center"><a class="secondary-button" href="#/library">返回书架</a></p>`;
}

async function updateOfflineBanner() {
  const banner = document.querySelector('#offline-banner');
  if (!banner) return;
  try {
    const status = await getOfflineStatus();
    const current = document.querySelector('#offline-banner');
    if (!current) return;
    current.classList.toggle('pending', !status.ready);
    current.innerHTML = `${icon(status.ready ? 'check' : 'info')}<span><strong>${escapeHtml(status.text)}</strong><br>${escapeHtml(status.detail)}</span>`;
  } catch (error) {
    console.warn(error);
  }
}

async function renderLibrary() {
  setChrome('library');
  const [catalog, recent] = await Promise.all([getCatalog(), getRecentProgress()]);
  const categories = ['全部', ...catalog.categories];
  let continueHtml = '';
  if (recent.length) {
    const progress = recent[0];
    const book = catalog.books.find((item) => item.id === progress.bookId);
    if (book) {
      continueHtml = `<a class="continue-card" href="#/read/${book.id}?p=${progress.index}">
        <span class="book-glyph">${icon('books')}</span><span class="continue-copy"><small>继续上次阅读</small><h2>${escapeHtml(book.title)}</h2><p>${escapeHtml(progress.chapter || '回到上次位置')}</p></span><span class="go">${icon('arrow')}</span>
      </a>`;
    }
  }
  app.innerHTML = `
    <div class="page-heading"><div><p class="eyebrow">OFFLINE CLASSICS</p><h1>古籍书房</h1><p>六类二十五部，藏于本机，随时研读。</p></div></div>
    <div class="offline-banner pending" id="offline-banner">${icon('info')}<span>正在检查离线书库…</span></div>
    ${continueHtml}
    <div class="filter-scroll" aria-label="书籍分类">${categories.map((category) => `<button class="chip ${state.category === category ? 'active' : ''}" data-category="${escapeHtml(category)}">${escapeHtml(category)}</button>`).join('')}</div>
    <div id="library-list"></div>`;
  const visibleCategories = state.category === '全部' ? catalog.categories : [state.category];
  const list = document.querySelector('#library-list');
  list.innerHTML = visibleCategories.map((category) => {
    const books = catalog.books.filter((book) => book.category === category);
    return `<section class="category-block"><div class="category-heading"><h2>${escapeHtml(category)}</h2><span>${books.length} 部</span></div><div class="book-list">${books.map((book) => `
      <a class="book-row" href="#/read/${book.id}"><span class="book-number">${String(book.number).padStart(2, '0')}</span><span class="book-copy"><h3>${escapeHtml(book.title)}</h3><p>${formatChars(book.charCount)} · ${book.paragraphCount} 个研读段落</p></span>${icon('arrow')}</a>`).join('')}</div></section>`;
  }).join('');
  updateOfflineBanner();
}

function scopeOptions(catalog, selected) {
  const categoryOptions = catalog.categories.map((category) => `<option value="${escapeHtml(category)}" ${selected === category ? 'selected' : ''}>分类：${escapeHtml(category)}</option>`).join('');
  const bookOptions = catalog.books.map((book) => `<option value="${book.id}" ${selected === book.id ? 'selected' : ''}>${escapeHtml(book.title)}</option>`).join('');
  return `<option value="all" ${selected === 'all' ? 'selected' : ''}>全部 25 本</option><optgroup label="按分类">${categoryOptions}</optgroup><optgroup label="按书籍">${bookOptions}</optgroup>`;
}

async function renderSearch(params) {
  setChrome('search');
  const catalog = await getCatalog();
  const query = (params.get('q') || '').trim();
  const scope = params.get('scope') || 'all';
  app.innerHTML = `
    <div class="page-heading"><div><p class="eyebrow">FULL TEXT SEARCH</p><h1>全文检索</h1><p>以关键词追寻条文、方证与医案出处。</p></div></div>
    <form class="search-panel" id="search-form"><label class="search-box">${icon('search')}<input id="search-input" name="q" type="search" value="${escapeHtml(query)}" placeholder="如：往来寒热、桂枝汤、但欲寐" autocomplete="off" enterkeyhint="search"><button type="button" data-clear-search aria-label="清空">${query ? icon('close') : ''}</button></label>
      <div class="search-actions"><div class="select-wrap"><select name="scope" aria-label="检索范围">${scopeOptions(catalog, scope)}</select></div><button class="primary-button" type="submit">${icon('search')}检索</button></div>
      <p class="search-tips">多个关键词用空格分隔，表示同段同时包含。检索完全在本机进行。</p><div class="quick-terms">${['太阳之为病', '往来寒热', '小柴胡汤', '温邪上受', '脉微细'].map((term) => `<button type="button" data-search-term="${term}">${term}</button>`).join('')}</div>
    </form><div id="search-results"></div>`;
  if (query) await runSearch(query, scope);
}

async function runSearch(query, scope) {
  const container = document.querySelector('#search-results');
  if (!container) return;
  container.innerHTML = `<div class="loading-view"><span class="loading-mark">检</span><p>正在检索二十五部典籍…</p></div>`;
  const sequence = state.routeSequence;
  try {
    const result = await searchCorpus(query, scope);
    if (sequence !== state.routeSequence || !document.querySelector('#search-results')) return;
    if (!result.total) {
      container.innerHTML = emptyState('未找到相符段落', '可缩短关键词、减少组合条件，或改选“全部 25 本”。', 'search');
      return;
    }
    container.innerHTML = `<p class="results-meta">共命中 ${result.total} 段${result.total > result.results.length ? `，按相关度显示前 ${result.results.length} 段` : ''} · 已检索 ${result.booksSearched} 本${result.failed ? ` · ${result.failed} 本读取失败` : ''}</p><div class="result-list">${result.results.map((item) => `
      <a class="result-card" href="#/read/${item.bookId}?p=${item.index}&q=${encodeURIComponent(query)}"><small>${escapeHtml(item.bookTitle)} · ${escapeHtml(item.chapter)} · 第 ${item.index + 1} 段</small><p>${item.html}</p></a>`).join('')}</div>`;
  } catch (error) {
    container.innerHTML = emptyState('检索未完成', error.message, 'info');
  }
}

function chapterForIndex(book, index) {
  let chapter = book.chapters[0];
  for (const item of book.chapters) {
    if (item.index <= index) chapter = item;
    else break;
  }
  return chapter;
}

async function renderReader(id, params) {
  setChrome('read');
  app.innerHTML = `<section class="loading-view"><span class="loading-mark">阅</span><p>正在展开书卷…</p></section>`;
  const book = await getBook(id);
  setChrome('read', book.title);
  let target = Number.parseInt(params.get('p') || '', 10);
  if (!Number.isInteger(target) || target < 0 || target >= book.paragraphs.length) {
    const progress = (await getRecentProgress()).find((item) => item.bookId === id);
    target = progress && progress.index < book.paragraphs.length ? progress.index : 0;
  }
  const chapterMap = new Map(book.chapters.map((chapter) => [chapter.index, chapter.title]));
  let article = '';
  book.paragraphs.forEach((paragraph, index) => {
    if (chapterMap.has(index)) article += `<h1 class="reader-chapter" id="chapter-${index}">${escapeHtml(chapterMap.get(index))}</h1>`;
    article += `<p class="reader-paragraph ${index === target && params.has('p') ? 'highlight' : ''}" id="p-${index}" data-index="${index}">${escapeHtml(paragraph.text)}</p>`;
  });
  const currentChapter = chapterForIndex(book, target);
  app.innerHTML = `
    <div class="reader-toolbar"><div class="chapter-select"><select id="chapter-select" aria-label="章节导航">${book.chapters.map((chapter) => `<option value="${chapter.index}" ${chapter.index === currentChapter?.index ? 'selected' : ''}>${escapeHtml(chapter.title)}</option>`).join('')}</select></div><button class="icon-button secondary-button" id="bookmark-button" data-bookmark="${target}" aria-label="为当前段落添加或取消书签" title="书签">${icon('bookmark')}</button></div>
    <article class="reader-article">${article}</article>
    <div class="reader-footer"><button class="secondary-button" id="previous-chapter">上一章</button><button class="secondary-button" id="next-chapter">下一章</button></div>`;
  const chapterIndex = book.chapters.indexOf(currentChapter);
  const previous = book.chapters[chapterIndex - 1];
  const next = book.chapters[chapterIndex + 1];
  const previousButton = document.querySelector('#previous-chapter');
  const nextButton = document.querySelector('#next-chapter');
  previousButton.disabled = !previous;
  nextButton.disabled = !next;
  previousButton.addEventListener('click', () => { if (previous) location.hash = `#/read/${id}?p=${previous.index}`; });
  nextButton.addEventListener('click', () => { if (next) location.hash = `#/read/${id}?p=${next.index}`; });
  document.querySelector('#chapter-select').addEventListener('change', (event) => {
    const index = Number(event.target.value);
    document.querySelector(`#p-${index}`)?.scrollIntoView({ block: 'start' });
  });
  const fontSize = await getSetting('fontSize', 19);
  document.documentElement.style.setProperty('--font-size', `${fontSize}px`);
  const paragraphs = [...document.querySelectorAll('.reader-paragraph')];
  let currentIndex = target;
  let ticking = false;
  let saveTimer;
  const updateCurrent = () => {
    ticking = false;
    const threshold = window.scrollY + 180;
    let low = 0;
    let high = paragraphs.length - 1;
    let found = 0;
    while (low <= high) {
      const middle = (low + high) >> 1;
      if (paragraphs[middle].offsetTop <= threshold) {
        found = middle;
        low = middle + 1;
      } else high = middle - 1;
    }
    currentIndex = found;
    const chapter = chapterForIndex(book, found);
    document.querySelector('#reader-progress').textContent = `${Math.round((found + 1) / paragraphs.length * 100)}% · ${chapter?.title || ''}`;
    document.querySelector('#bookmark-button').dataset.bookmark = String(found);
    const select = document.querySelector('#chapter-select');
    if (select && chapter && Number(select.value) !== chapter.index) select.value = String(chapter.index);
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => saveProgress(id, found, chapter?.title || ''), 450);
  };
  const onScroll = () => {
    if (!ticking) {
      ticking = true;
      requestAnimationFrame(updateCurrent);
    }
  };
  window.addEventListener('scroll', onScroll, { passive: true });
  readerCleanup = () => {
    window.removeEventListener('scroll', onScroll);
    clearTimeout(saveTimer);
    const chapter = chapterForIndex(book, currentIndex);
    saveProgress(id, currentIndex, chapter?.title || '').catch(() => {});
  };
  requestAnimationFrame(() => {
    if (target > 0) document.querySelector(`#p-${target}`)?.scrollIntoView({ block: 'start', behavior: 'instant' });
    updateCurrent();
  });
}

async function renderDiagnosis() {
  setChrome('diagnosis');
  app.innerHTML = `
    <div class="page-heading"><div><p class="eyebrow">SIX CHANNELS REFERENCE</p><h1>六经辨证参考</h1><p>据症寻经，以原文互证；不作病名推断。</p></div></div>
    <div class="diagnosis-intro"><strong>仅供古籍学习，不用于看病开方</strong>此处只按已整理的规则匹配六经提纲、方药功效维度与古籍条文，不生成医疗诊断或剂量建议。</div>
    <form id="diagnosis-form"><label for="symptoms" class="eyebrow">症状 / 证候描述</label><textarea class="symptom-input" id="symptoms" name="symptoms" placeholder="请录入客观表现与舌脉，例如：往来寒热，胸胁苦满，口苦，咽干，心烦喜呕。">${escapeHtml(state.diagnosisInput)}</textarea>
      <div class="diagnosis-examples"><p>试用学习示例</p><div class="quick-terms"><button type="button" data-example="发热，恶寒，头痛，头项强痛，脉浮，无汗。">太阳表证</button><button type="button" data-example="往来寒热，胸胁苦满，口苦，咽干，目眩，心烦喜呕。">少阳证</button><button type="button" data-example="脉微细，但欲寐，畏寒，四肢厥冷，下利清谷。">少阴证</button></div></div>
      <button class="primary-button diagnosis-submit" type="submit">${icon('pulse')}生成学习参考</button>
    </form><div id="diagnosis-results"></div>`;
  if (state.diagnosisResult) displayDiagnosis(state.diagnosisResult);
}

function displayDiagnosis(result) {
  const container = document.querySelector('#diagnosis-results');
  if (!container) return;
  let html = '';
  if (!result.channels.length) {
    html += `<div class="rule-summary"><h2>暂未形成六经定位</h2><p>规则未匹配到足够的典型提纲表现。请补充寒热、汗、饮食、二便、胸腹表现及舌脉；下方仍列出原文检索结果，不作推断。</p></div>`;
  } else {
    html += `<div class="rule-summary"><h2>规则匹配：${result.channels.slice(0, 3).map((item) => item.name).join('、')}</h2><p>按关键词重合度排列，仅供定位学习。兼证、传变与寒热错杂需结合完整条文和临床背景研读。</p></div>`;
    html += result.channels.slice(0, 3).map((channel) => `<section class="rule-card"><div class="rule-card-head"><span class="channel-name">${channel.name}</span><div><h3>${escapeHtml(channel.definition)}</h3><small>病位：${escapeHtml(channel.location)} · 病性：${escapeHtml(channel.nature)}</small></div><span class="match-score">命中 ${channel.matched.length} 项</span></div><div class="rule-card-body"><div class="matched-terms">${channel.matched.map((term) => `<span>${escapeHtml(term)}</span>`).join('')}</div><blockquote class="original-quote">${escapeHtml(channel.anchor)}<br><a href="#/read/shanghan-lun?p=${channel.reference.index}">查看出处：《伤寒论》· ${escapeHtml(channel.reference.chapter)}</a></blockquote></div></section>`).join('');
  }
  if (result.translations.length) {
    html += `<section class="remedy-dimensions"><h3>温病框架 → 六经翻译</h3>${result.translations.map((item) => `<div class="remedy-item"><strong>${escapeHtml(item.framework)} → ${escapeHtml(item.channel)}</strong><p>${escapeHtml(item.note)}</p></div>`).join('')}</section>`;
  }
  if (result.remedies.length) {
    html += `<section class="remedy-dimensions"><h3>方药功效维度 <small>（学习索引，非组方）</small></h3>${result.remedies.map((remedy) => remedy.groups.map((group) => `<div class="remedy-item"><strong>${escapeHtml(remedy.category)} · ${escapeHtml(group.purpose)}</strong><p>${escapeHtml(group.herbs.join('、'))}</p></div>`).join('')).join('')}</section>`;
  }
  if (result.citations.length) {
    html += `<div class="section-title"><h2>相关古籍原文</h2><span>检索：${escapeHtml(result.citationQuery)}</span></div><div class="result-list">${result.citations.map((item) => `<a class="result-card" href="#/read/${item.bookId}?p=${item.index}&q=${encodeURIComponent(result.citationQuery)}"><small>${escapeHtml(item.bookTitle)} · ${escapeHtml(item.chapter)}</small><p>${item.html}</p></a>`).join('')}</div>`;
  } else {
    html += emptyState('未检索到对应原文', '请调整症状用语，或前往全文检索分段查询。', 'search');
  }
  html += `<div class="diagnosis-intro" style="margin-top:20px"><strong>学习边界</strong>${escapeHtml(result.disclaimer)}</div>`;
  container.innerHTML = html;
}

async function runDiagnosis(input) {
  state.diagnosisInput = input;
  state.diagnosisResult = null;
  const container = document.querySelector('#diagnosis-results');
  container.innerHTML = `<div class="loading-view"><span class="loading-mark">辨</span><p>正在匹配规则并检索原文…</p></div>`;
  try {
    const result = await analyzeSymptoms(input);
    state.diagnosisResult = result;
    displayDiagnosis(result);
  } catch (error) {
    container.innerHTML = emptyState('无法生成学习参考', error.message, 'info');
  }
}

async function renderBookmarks() {
  setChrome('bookmarks');
  const bookmarks = await getBookmarks();
  app.innerHTML = `<div class="page-heading"><div><p class="eyebrow">READING MARKS</p><h1>我的书签</h1><p>标记重要段落，回到原书继续研读。</p></div></div><div id="bookmark-content">${bookmarks.length ? `<div class="bookmark-list">${bookmarks.map((item) => `<article class="bookmark-card"><a href="#/read/${item.bookId}?p=${item.index}"><small>${escapeHtml(item.bookTitle)} · ${escapeHtml(item.chapter)}</small><h3>第 ${item.index + 1} 段</h3><p>${escapeHtml(item.excerpt)}</p></a><button class="icon-button delete-bookmark" data-delete-bookmark="${escapeHtml(item.id)}" aria-label="删除书签">${icon('trash')}</button></article>`).join('')}</div>` : emptyState('还没有书签', '打开任一本书，点阅读页右上角的书签按钮即可收藏当前段落。', 'bookmark')}</div>`;
}

async function renderSettings() {
  const fontSize = await getSetting('fontSize', 19);
  const [offline, ai] = await Promise.all([getOfflineStatus(), getAiCapability()]);
  const installButton = IS_NATIVE_ANDROID ? '' : '<button type="button" class="primary-button" data-install>安装 / 添加到主屏幕</button>';
  const installHelp = IS_NATIVE_ANDROID
    ? '当前为安卓离线安装版。全部书籍已内置，书签与阅读进度保存在本机，无需添加主屏幕或联网。'
    : '安卓 Chrome / Edge：浏览器菜单 → 安装应用或添加到主屏幕。<br>iPhone Safari：分享 → 添加到主屏幕。<br>首次需保持联网直至显示“全库已离线”；之后可断网打开。';
  settingsContent.innerHTML = `
    <div class="setting-row"><div><h3>正文字号</h3><p>当前 ${fontSize} 像素，设置会保存在本机。</p></div><div class="font-controls"><button type="button" class="icon-button" data-font="down" aria-label="减小字号">${icon('minus')}</button><strong id="font-size-value">${fontSize}</strong><button type="button" class="icon-button" data-font="up" aria-label="增大字号">${icon('plus')}</button></div></div>
    <div class="setting-row"><div><h3>离线书库</h3><p>书籍、索引、书签和进度均保存在此设备。</p></div></div><div class="setting-status" id="settings-offline"><strong>${escapeHtml(offline.text)}</strong><br>${escapeHtml(offline.detail)}</div>
    <div class="setting-actions"><button type="button" class="secondary-button" data-refresh-offline>${icon('check')}检查并修复离线缓存</button>${installButton}</div>
    <div class="setting-row"><div><h3>本地 AI 讲解（实验）</h3><p>${escapeHtml(ai.status)}</p></div><label class="switch"><input type="checkbox" data-ai-toggle ${ai.enabled ? 'checked' : ''} ${!ai.supported ? 'disabled' : ''}><span></span></label></div>
    <div class="setting-row"><div><h3>${IS_NATIVE_ANDROID ? '离线安装版' : '手机安装方法'}</h3><p>${installHelp}</p></div></div>`;
}

async function router() {
  const sequence = ++state.routeSequence;
  if (readerCleanup) {
    readerCleanup();
    readerCleanup = null;
  }
  const route = routeInfo();
  window.scrollTo(0, 0);
  try {
    if (route.name === 'library') await renderLibrary();
    else if (route.name === 'search') await renderSearch(route.params);
    else if (route.name === 'read' && route.id) await renderReader(route.id, route.params);
    else if (route.name === 'diagnosis') await renderDiagnosis();
    else if (route.name === 'bookmarks') await renderBookmarks();
    else location.replace('#/library');
  } catch (error) {
    if (sequence === state.routeSequence) renderError(error);
  }
}

document.addEventListener('click', async (event) => {
  const button = event.target.closest('button');
  if (!button) return;
  if (button.dataset.category) {
    state.category = button.dataset.category;
    await renderLibrary();
  } else if (button.dataset.searchTerm) {
    const input = document.querySelector('#search-input');
    input.value = button.dataset.searchTerm;
    document.querySelector('#search-form').requestSubmit();
  } else if (button.hasAttribute('data-clear-search')) {
    const input = document.querySelector('#search-input');
    input.value = '';
    input.focus();
    button.innerHTML = '';
  } else if (button.dataset.example) {
    const input = document.querySelector('#symptoms');
    input.value = button.dataset.example;
    input.focus();
  } else if (button.dataset.bookmark !== undefined) {
    const route = routeInfo();
    const book = await getBook(route.id);
    const index = Number(button.dataset.bookmark);
    const bookmark = await toggleBookmark(book, index);
    toast(bookmark ? '已收藏当前段落' : '已取消该书签');
  } else if (button.dataset.deleteBookmark) {
    await removeBookmark(button.dataset.deleteBookmark);
    await renderBookmarks();
    toast('书签已删除');
  } else if (button.dataset.font) {
    const current = Number(document.querySelector('#font-size-value').textContent);
    const value = Math.max(15, Math.min(28, current + (button.dataset.font === 'up' ? 1 : -1)));
    await setSetting('fontSize', value);
    document.documentElement.style.setProperty('--font-size', `${value}px`);
    document.querySelector('#font-size-value').textContent = String(value);
    document.querySelector('#font-size-value').previousElementSibling?.setAttribute('aria-label', '减小字号');
    const description = document.querySelector('#font-size-value').closest('.setting-row').querySelector('p');
    description.textContent = `当前 ${value} 像素，设置会保存在本机。`;
  } else if (button.hasAttribute('data-refresh-offline')) {
    button.disabled = true;
    button.textContent = '正在检查缓存…';
    try {
      const status = await refreshOfflineCache();
      toast(status.text);
      await renderSettings();
      updateOfflineBanner();
    } catch (error) {
      toast(`缓存检查失败：${error.message}`);
      button.disabled = false;
      button.textContent = '重试离线缓存';
    }
  } else if (button.hasAttribute('data-install')) {
    if (deferredInstallPrompt) {
      deferredInstallPrompt.prompt();
      await deferredInstallPrompt.userChoice;
      deferredInstallPrompt = null;
    } else {
      toast('请按下方“手机安装方法”，使用浏览器菜单添加到主屏幕。');
    }
  }
});

document.addEventListener('submit', (event) => {
  if (event.target.id === 'search-form') {
    event.preventDefault();
    const data = new FormData(event.target);
    const query = String(data.get('q') || '').trim();
    const scope = String(data.get('scope') || 'all');
    if (!query) return toast('请输入要检索的关键词。');
    const nextHash = `#/search?q=${encodeURIComponent(query)}&scope=${encodeURIComponent(scope)}`;
    if (location.hash === nextHash) router();
    else location.hash = nextHash;
  } else if (event.target.id === 'diagnosis-form') {
    event.preventDefault();
    const input = String(new FormData(event.target).get('symptoms') || '').trim();
    runDiagnosis(input);
  }
});

document.addEventListener('change', async (event) => {
  if (event.target.matches('[data-ai-toggle]')) {
    const enabled = await setAiEnabled(event.target.checked);
    toast(enabled ? '已开启本地 AI 实验入口；当前仍未下载模型。' : '本地 AI 实验入口已关闭。');
    await renderSettings();
  }
});

document.querySelector('#settings-button').addEventListener('click', async () => {
  settingsDialog.showModal();
  settingsContent.innerHTML = '<p>正在读取本机设置…</p>';
  await renderSettings();
});
document.querySelector('#reader-back').addEventListener('click', () => { location.hash = '#/library'; });
window.addEventListener('hashchange', router);
window.addEventListener('beforeinstallprompt', (event) => {
  event.preventDefault();
  deferredInstallPrompt = event;
});
window.addEventListener('appinstalled', () => {
  deferredInstallPrompt = null;
  toast('已安装到主屏幕。');
});
document.addEventListener('offline-changed', () => {
  updateOfflineBanner();
  if (settingsDialog.open) renderSettings();
});

async function init() {
  try {
    state.catalog = await getCatalog();
    const fontSize = await getSetting('fontSize', 19);
    document.documentElement.style.setProperty('--font-size', `${fontSize}px`);
    if (!location.hash) history.replaceState(null, '', '#/library');
    await router();
    if (!IS_NATIVE_ANDROID && 'serviceWorker' in navigator && /^https?:$/.test(location.protocol)) {
      navigator.serviceWorker.register('./sw.js').then(() => navigator.serviceWorker.ready).then(() => {
        document.dispatchEvent(new Event('offline-changed'));
      }).catch((error) => {
        console.warn('离线服务注册失败', error);
        updateOfflineBanner();
      });
    }
  } catch (error) {
    renderError(error);
  }
}

init();

})();
