/**
 * ── Kakuyomu ─────────────────────────────────────────────────────────────────
 *
 * カクヨム episode pages (`/works/<work>/episodes/<episode>`), written
 * horizontally or vertically.
 */

import type { ReadingSourceModule } from '../types';
import { createPageSource, textOf, type NovelPage } from './web/page-source';

const PATH = /^\/works\/(\d+)\/episodes\/(\d+)\/?$/;

/** The work, from a page title "Episode - Work（Author） - カクヨム". */
function workFromTitle(title: string): string {
  const name = title.replace(/\s*-\s*カクヨム\s*$/, '').replace(/（[^（）]*）\s*$/, '');
  return name.slice(name.indexOf(' - ') < 0 ? 0 : name.indexOf(' - ') + 3).trim();
}

export function describeKakuyomu(loc: Location, doc: Document): NovelPage | null {
  const match = PATH.exec(loc.pathname);
  const container = match && doc.querySelector('.widget-episodeBody.js-episode-body');
  if (!match || !container) return null;
  const [, work, episode] = match;

  // The body names its own episode: skip the previous one left on screen while the next loads.
  const own = container.getAttribute('data-viewer-history-path');
  if (own && !own.includes(`/episodes/${episode}/`)) return null;

  const workKey = `kakuyomu:${work}`;
  return {
    workKey,
    workTitle: textOf(doc.querySelector('#worksEpisodesEpisodeHeader-breadcrumbs h1 a')) || workFromTitle(doc.title),
    unitKey: `${workKey}/${episode}`,
    unitTitle: textOf(doc.querySelector('#contentMain-header .widget-episodeTitle')) || undefined,
    container,
  };
}

export default {
  id: 'kakuyomu',
  create: (loc, doc) => (PATH.test(loc.pathname) ? createPageSource(doc, () => describeKakuyomu(loc, doc)) : null),
} satisfies ReadingSourceModule;
