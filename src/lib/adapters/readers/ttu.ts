import type { TtuReader } from './types';

export const ttuAdapter: TtuReader = {
  id: 'ttsu',
  name: 'TTU Reader',
  hostname: 'reader.ttsu.app',

  isEnabled(config) {
    return config.ttuEnabled !== false;
  },

  isReadingViewActive(doc) {
    return !!doc.querySelector('.book-content-container, .book-content');
  },

  getTitle(rawTitle) {
    return rawTitle.replace(/\s*\|\s*ッツ Ebook Reader\s*/i, '')
      .replace(/\s*[–—-]\s*ttu.*$/i, '')
      .trim() || rawTitle;
  },

  isPlaceholderTitle(title) {
    return !title || title === 'ッツ Ebook Reader';
  },
};
