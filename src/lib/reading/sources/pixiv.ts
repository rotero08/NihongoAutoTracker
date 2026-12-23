/**
 * ── Pixiv Novels ─────────────────────────────────────────────────────────────
 *
 * pixiv.net/novel/show.php. A long novel is split into pages (`#2`, `#3`) and
 * one is shown: the marker elements inside the text name the novel and the page.
 * The titles and every page's length come from the site's own
 * `/ajax/novel/<id>`; how far the shown page is read, from the page. A series
 * is one work, each of its novels a unit.
 */

import { countReaderChars } from '../count';
import type { ReadingSource, ReadingSourceModule } from '../types';
import { createPageSource, type NovelPage } from './web/page-source';

export interface PixivNovel {
  title: string;
  /** Characters of each page. */
  pages: number[];
  series?: { id: string; title: string };
  japanese: boolean;
}

export type PixivLoader = (id: string) => Promise<PixivNovel | null>;

const PATH = /^\/novel\/show\.php$/;
const TIMEOUT_MS = 15_000;
/** A failed request is made again after this long. */
const RETRY_MS = 30_000;
const KANA = /[\u3041-\u3096\u30a1-\u30fa]/;

/* Pixiv's markup: ruby keeps its base and links their text; images and page jumps are no text. */
const MARKUP: Array<[RegExp, string]> = [
  [/\[\[(?:rb|jumpuri):\s*(.*?)\s*>.*?\]\]/g, '$1'],
  [/\[(?:pixivimage|uploadedimage|jump):[^\]]*\]/g, ''],
  [/\[(?:chapter|b|i|u|s):\s*([^\]]*)\]/g, '$1'],
];

/** Characters of each page of a novel's `content`. */
export function pixivPageChars(content: string): number[] {
  return content.split('[newpage]').map((page) => countReaderChars(MARKUP.reduce((text, [re, to]) => text.replace(re, to), page)));
}

/** The reply of `/ajax/novel/<id>`; null when it holds no text (not logged in, an error). */
export function parsePixivNovel(data: any): PixivNovel | null {
  const body = data?.error ? null : data?.body;
  const content = typeof body?.content === 'string' ? body.content : '';
  if (!content) return null;
  const series = body.seriesNavData;
  return {
    title: String(body.title ?? '').trim(),
    pages: pixivPageChars(content),
    series: series?.seriesId ? { id: String(series.seriesId), title: String(series.title ?? '').trim() } : undefined,
    // Pixiv hosts other languages too; Japanese has kana.
    japanese: KANA.test(content),
  };
}

/* Firefox's content scripts fetch as the page (with the reader's session) through `content`. */
declare const content: { fetch?: typeof fetch } | undefined;

async function fetchNovel(id: string, origin: string): Promise<PixivNovel | null> {
  const url = `${origin}/ajax/novel/${id}`;
  const init: RequestInit = { credentials: 'same-origin' };
  const request = typeof content !== 'undefined' && content?.fetch ? content.fetch(url, init) : fetch(url, init);
  const timeout = new Promise<never>((_, reject) => setTimeout(() => reject(new Error('timeout')), TIMEOUT_MS));
  const response = await Promise.race([request, timeout]);
  return response.ok ? parsePixivNovel(JSON.parse(await response.text())) : null;
}

/* Kept for the page's lifetime: turning a page makes a new source. */
const requests = new Map<string, Promise<PixivNovel | null>>();

function loadNovel(id: string, origin: string): Promise<PixivNovel | null> {
  let request = requests.get(id);
  if (!request) {
    request = fetchNovel(id, origin).catch(() => null);
    requests.set(id, request);
    void request.then((novel) => novel || setTimeout(() => requests.delete(id), RETRY_MS));
  }
  return request;
}

const novelId = (loc: Location) => (PATH.test(loc.pathname) ? /^\d+$/.exec(new URLSearchParams(loc.search).get('id') ?? '')?.[0] : undefined);

const sum = (numbers: number[]) => numbers.reduce((total, n) => total + n, 0);

/** The marker of the novel in the address: the previous one may still be on screen. */
const markerOf = (doc: Document, id: string) => doc.querySelector(`[data-novel-id="${id}"][data-current-page]`);

export function describePixiv(doc: Document, id: string, novel: PixivNovel): NovelPage | null {
  const marker = markerOf(doc, id);
  const container = marker?.parentElement;
  if (!marker || !container || !novel.japanese) return null;
  if (marker.getAttribute('data-using-translator') === '1') return null; // a translation is shown

  const page = Math.max(1, Number(marker.getAttribute('data-current-page')) || 1);
  return {
    workKey: novel.series ? `pixiv:series-${novel.series.id}` : `pixiv:${id}`,
    workTitle: novel.series?.title || novel.title || doc.title,
    unitKey: `pixiv:${id}`,
    unitTitle: novel.title || undefined,
    container,
    before: sum(novel.pages.slice(0, page - 1)),
    length: sum(novel.pages),
    // Pixiv's analytics leave hidden values among the paragraphs.
    reject: (element) => element.id.startsWith('gtm-'),
  };
}

export function createPixivSource(loc: Location, doc: Document, load: PixivLoader = (id) => loadNovel(id, loc.origin)): ReadingSource {
  const novels = new Map<string, PixivNovel>();
  const page = createPageSource(doc, () => {
    const id = novelId(loc);
    const novel = id ? novels.get(id) : undefined;
    return id && novel ? describePixiv(doc, id, novel) : null;
  });

  return {
    read() {
      const id = novelId(loc);
      if (!id) return null;
      // Nothing is asked for a page without text (not rendered yet, a login wall).
      if (novels.has(id) || !markerOf(doc, id)) return page.read();
      return load(id).then((novel) => {
        if (novel) novels.set(id, novel);
        return page.read();
      });
    },
    get jumpLimit() {
      return page.jumpLimit;
    },
    dispose: () => page.dispose?.(),
  };
}

export default {
  id: 'pixiv',
  create: (loc, doc) => (PATH.test(loc.pathname) ? createPixivSource(loc, doc) : null),
} satisfies ReadingSourceModule;
