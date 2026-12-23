/**
 * ── Satori Reader ────────────────────────────────────────────────────────────
 *
 * satorireader.com/articles/*. The page's script writes the text into
 * `#article-content`, a word as `.wp > (.fg) .wpt .wpr` (reading above, the
 * word, the reading again) and punctuation as `.nw`. Which of them show depends
 * on the reader's kanji and furigana settings, so the words are measured, not
 * the text: `.wpt` counts, whatever is on screen. A subscribers' episode has no
 * text.
 */

import { countReaderChars } from '../count';
import type { TextProgress } from '../text-walker';
import type { ReadingSourceModule } from '../types';
import { createPageSource, textOf, type NovelPage } from './web/page-source';

const PATH = /^\/articles\/([^/]+)\/?$/;
/** English explanations, and the word lookup box. */
const NOT_STORY = '.paragraph.exposition, .paragraph.instructions, .tooltip';

/** Progress by word elements, as the text walker does it by text. */
export function wordProgress(container: Element, vertical: boolean): TextProgress {
  const view = container.ownerDocument.defaultView!;
  let words: Array<{ element: Element; end: number }> | null = null;
  let startChars: number | null = null;

  function index() {
    if (words) return words;
    words = [];
    let sum = 0;
    for (const element of container.querySelectorAll('.wp, .nw')) {
      if (element.closest(NOT_STORY)) continue;
      const text = element.classList.contains('wp') ? element.querySelector('.wpt') : element;
      const chars = countReaderChars(text?.textContent ?? '');
      if (!chars) continue;
      sum += chars;
      words.push({ element, end: sum });
    }
    return words;
  }

  /** Characters before the first word that fails `passed` (words pass, then fail, down the page). */
  function countWhile(passed: (rect: DOMRect) => boolean): number {
    const list = index();
    let low = 0;
    let high = list.length;
    while (low < high) {
      const mid = (low + high) >> 1;
      // A hidden word has no box: judge by the next one that has.
      let probe = mid;
      let rect = list[probe].element.getBoundingClientRect();
      while (!rect.width && !rect.height && probe + 1 < high) rect = list[++probe].element.getBoundingClientRect();
      if ((rect.width || rect.height) && passed(rect)) low = probe + 1;
      else high = mid;
    }
    return low ? list[low - 1].end : 0;
  }

  return {
    total: () => index().at(-1)?.end ?? 0,
    start: () => (startChars ??= countWhile((rect) => (vertical ? rect.left >= view.innerWidth : rect.bottom <= 0))),
    position: () => countWhile((rect) => (vertical ? rect.left >= 0 : rect.bottom <= view.innerHeight)),
    invalidate() {
      words = null;
      startChars = null;
    },
  };
}

export function describeSatori(loc: Location, doc: Document): NovelPage | null {
  const match = PATH.exec(loc.pathname);
  const container = match && doc.getElementById('article-content');
  if (!match || !container?.querySelector('.article')) return null;

  // Editions of an episode are other recordings of the same text.
  const slug = match[1].replace(/-edition-[a-z0-9]+$/i, '');
  const series = slug.replace(/-episode-\d+.*$/i, '');
  const title = textOf(doc.querySelector('.article-title'));
  const number = textOf(doc.querySelector('.article-episode-number'));
  return {
    workKey: `satori:${series}`,
    // "Satori Reader | Episode title [Series]"
    workTitle: /\[([^\]]+)\]\s*$/.exec(doc.title)?.[1].trim() || title || series,
    unitKey: `satori:${slug}`,
    unitTitle: [number, title].filter(Boolean).join(' ') || undefined,
    container,
    measure: wordProgress,
  };
}

export default {
  id: 'satori',
  create: (loc, doc) => (PATH.test(loc.pathname) ? createPageSource(doc, () => describeSatori(loc, doc)) : null),
} satisfies ReadingSourceModule;
