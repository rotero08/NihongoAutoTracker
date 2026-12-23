/**
 * ── Syosetu ──────────────────────────────────────────────────────────────────
 *
 * 小説家になろう (ncode) and its adult sister site (novel18), which share their
 * templates. A serial has a page per episode (`/n9669bk/2/`), a short story one
 * page (`/n9669bk/`), an address the serial's index shares: only pages with a
 * chapter body are read. Its preface and afterword are not the story.
 */

import type { ReadingSourceModule } from '../types';
import { createPageSource, textOf, withoutSuffix, type NovelPage } from './web/page-source';

const PATH = /^\/(n\d+[a-z]+)(?:\/(\d+))?\/?$/i;
const BODY = '.p-novel__body .p-novel__text:not(.p-novel__text--preface):not(.p-novel__text--afterword)';

/** The work's title, linked in the box above an episode. */
function workLink(doc: Document, loc: Location, ncode: string): string {
  for (const link of doc.querySelectorAll('.c-announce a[href]')) {
    const url = new URL(link.getAttribute('href')!, loc.href);
    if (url.pathname.toLowerCase() === `/${ncode}/`) return textOf(link);
  }
  return '';
}

export function describeSyosetu(loc: Location, doc: Document): NovelPage | null {
  const match = PATH.exec(loc.pathname);
  const container = match && doc.querySelector(BODY);
  if (!match || !container) return null;

  const ncode = match[1].toLowerCase();
  const episode = match[2];
  const heading = textOf(doc.querySelector('h1.p-novel__title'));
  const workKey = `syosetu:${ncode}`;
  return {
    workKey,
    // The heading of a short story is its title; an episode's page is titled "Work - Episode".
    workTitle: episode ? workLink(doc, loc, ncode) || withoutSuffix(doc.title, ` - ${heading}`) : heading || doc.title.trim(),
    unitKey: episode ? `${workKey}/${episode}` : workKey,
    unitTitle: episode ? heading : undefined,
    container,
  };
}

export default {
  id: 'syosetu',
  create: (loc, doc) => (PATH.test(loc.pathname) ? createPageSource(doc, () => describeSyosetu(loc, doc)) : null),
} satisfies ReadingSourceModule;
