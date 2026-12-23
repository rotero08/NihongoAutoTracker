/**
 * ── Aozora Bunko ─────────────────────────────────────────────────────────────
 *
 * 青空文庫's XHTML files (`/cards/<author>/files/<card>_<file>.html`), a whole
 * work on one long page. Editors' notes are not part of the text; glyphs shipped
 * as images (`img.gaiji`) count as a character.
 */

import type { ReadingSourceModule } from '../types';
import { createPageSource, textOf, type NovelPage } from './web/page-source';

const PATH = /^\/cards\/([^/]+)\/files\/([^/]+)\.html$/;

export function describeAozora(loc: Location, doc: Document): NovelPage | null {
  const match = PATH.exec(loc.pathname);
  const container = match && doc.querySelector('div.main_text');
  if (!match || !container) return null;
  const [, author, file] = match;

  return {
    // The card number is the work's: its files (versions) share it.
    workKey: `aozora:${/^(\d+)_/.exec(file)?.[1] ?? file}`,
    workTitle: textOf(doc.querySelector('h1.title')) || doc.title.trim(),
    unitKey: `aozora:${author}/${file}`,
    unitTitle: textOf(doc.querySelector('h2.subtitle')) || undefined,
    container,
    reject: (element) => element.classList.contains('notes'),
  };
}

export default {
  id: 'aozora',
  create: (loc, doc) => (PATH.test(loc.pathname) ? createPageSource(doc, () => describeAozora(loc, doc)) : null),
} satisfies ReadingSourceModule;
