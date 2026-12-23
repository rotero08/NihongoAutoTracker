import type { TtuReader } from './types';

/** The title suffixes older versions knew. */
const legacyTitle = (rawTitle: string) => rawTitle.replace(/\s*\|\s*YomiYasu Reader\s*/i, '')
  .replace(/^YomiYasu\s*-\s*/i, '')
  .trim() || rawTitle;

/**
 * YomiYasu is self-hosted and opens a book in a frame under /ebook/b; the
 * registry decides which frame it is.
 */
export const yomiyasuAdapter: TtuReader = {
  id: 'yomiyasu',
  name: 'YomiYasu Reader',
  hostname: '',

  isEnabled(config) {
    return config.yomiyasuEnabled !== false;
  },

  isReadingViewActive(doc) {
    return !!doc.querySelector('.book-content-container, .book-content, .reader-container, .writing-container, #writing-container');
  },

  getTitle(rawTitle) {
    // Current YomiYasu titles its pages "<book> · YomiYasu".
    return legacyTitle(rawTitle).replace(/\s*[·|]\s*YomiYasu(\s+Reader)?\s*$/i, '').trim() || rawTitle;
  },

  isPlaceholderTitle(title) {
    // "Lector de novelas · YomiYasu" is shown while the book loads.
    return !title || /^(YomiYasu( Reader)?|Lector de novelas(\s*·\s*YomiYasu)?)$/i.test(title);
  },

  legacyTitles(rawTitle) {
    const old = legacyTitle(rawTitle);
    return old === this.getTitle(rawTitle) ? [] : [old];
  },
};
