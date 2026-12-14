import { getBook, getCatalog, getIndex, decodePostings } from './data.js';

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

export async function searchCorpus(query, scope = 'all', limit = 100) {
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
