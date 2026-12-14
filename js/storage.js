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

export async function getSetting(key, fallback = null) {
  const value = await operation('settings', 'readonly', (store) => store.get(key));
  return value === undefined ? fallback : value;
}

export async function setSetting(key, value) {
  await operation('settings', 'readwrite', (store) => store.put(value, key));
}

export async function saveProgress(bookId, index, chapter) {
  const value = { bookId, index, chapter, updatedAt: Date.now() };
  await operation('progress', 'readwrite', (store) => store.put(value));
  return value;
}

export async function getProgress(bookId) {
  return operation('progress', 'readonly', (store) => store.get(bookId));
}

export async function getRecentProgress() {
  const values = await operation('progress', 'readonly', (store) => store.getAll());
  return values.sort((a, b) => b.updatedAt - a.updatedAt);
}

export async function toggleBookmark(book, index) {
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

export async function isBookmarked(bookId, index) {
  const value = await operation('bookmarks', 'readonly', (store) => store.get(`${bookId}:${index}`));
  return Boolean(value);
}

export async function getBookmarks() {
  const values = await operation('bookmarks', 'readonly', (store) => store.getAll());
  return values.sort((a, b) => b.createdAt - a.createdAt);
}

export async function removeBookmark(id) {
  await operation('bookmarks', 'readwrite', (store) => store.delete(id));
}
