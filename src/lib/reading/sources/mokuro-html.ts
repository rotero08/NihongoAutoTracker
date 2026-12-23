/**
 * ── Mokuro HTML Volumes ──────────────────────────────────────────────────────
 *
 * The .html files the mokuro CLI writes, one volume per file: opened from disk or
 * served by another app (YomiYasu shows its manga in such a frame). The menu's
 * `#pageIdxDisplay` names the pages on screen ("3/200", or "3,4/200" for a
 * spread), page N is `#page{N-1}` and its OCR lines are `.textBox p`.
 *
 * The volume naming below is shared with the web reader (./mokuro-web).
 */

import { parseDocumentTitle } from '../../utils/text-parsing';
import { countReaderChars } from '../count';
import type { ReadingSnapshot, ReadingSource, ReadingSourceModule } from '../types';

/* ── Volume names ─────────────────────────────────────────────────────────── */

const MAX_NAME = 200;

/** Full-width digits and brackets as ASCII, one character for one (indexes keep). */
const toHalfWidth = (text: string) => text.replace(/[０-９（）［］]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0));

/** A marked number at the end: "[03]", "【第3巻】" or "#3". */
const MARKED_VOLUME = /\s*(?:(?:\[|【)\s*(?:vol(?:ume)?\.?\s*|v|第)?\s*(\d{1,3})\s*巻?\s*(?:\]|】)|\s#\s*(\d{1,3}))\s*$/i;
/** A name that is only a volume: "01", "v01", "Vol. 1", "第3巻". */
const BARE_VOLUME = /^(?:(?:vol(?:ume)?|v)\.?\s*|第)?\s*(\d{1,3})\s*(?:巻|卷)?$/i;
/** A name that is only a chapter: "ch 12", "第5話". */
const BARE_CHAPTER = /^(?:(?:(?:ch(?:apter)?|c)\.?\s*)\d{1,4}|第?\s*\d{1,4}\s*話)$/i;
/** Author, publisher and release tags around folder names: "(一般コミック) [作者] …". */
const LEADING_TAGS = /^(?:\s*(?:\[[^\]]*\]|【[^】]*】|\([^()]*\)|（[^（）]*）))+/;
const TRAILING_TAGS = /(?:\s*(?:\[[^[\]]*\]|【[^【】]*】))+\s*$/;
/** Release notes after the number: "v01 (2009) (Digital)", "01（デジタル版）". Group 1 is kept. */
const RELEASE_NOTES =
  /((?:^(?:(?:vol(?:ume)?|v)\.?\s*\d{1,3}|第\s*\d{1,3}|0\d{1,2})|(?:[\s_\-]v?|第|v|[\u3040-\u30ff\u4e00-\u9fff])[0-9０-９]{1,3})\s*巻?)(?:\s*(?:\([^()]*\)|（[^（）]*）))+\s*$/i;
/** Left over once the parser took the number off: "Title -", "Title, Vol.". */
const DANGLING = /(?:[\s,、\-_–—:：#]|\b(?:vol(?:ume)?\.?|v\.))+$/i;

export interface VolumeName {
  series: string;
  volume?: number;
}

/** Stable across spellings of the same title. */
export const workSlug = (title: string) => title.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim();

export function stripTags(name: string): string {
  const trimmed = name.slice(0, MAX_NAME).trim();
  return trimmed.replace(LEADING_TAGS, '').replace(TRAILING_TAGS, '').replace(RELEASE_NOTES, '$1').trim() || trimmed;
}

/** A volume name split into its series (when it carries one) and volume number. */
export function parseVolumeName(name: string): { series?: string; volume?: number } {
  let rest = name.slice(0, MAX_NAME).trim();
  let volume: number | undefined;
  const marked = toHalfWidth(rest).match(MARKED_VOLUME);
  if (marked) {
    volume = Number(marked[1] ?? marked[2]);
    rest = rest.slice(0, marked.index).trim();
  }
  rest = stripTags(rest);
  const half = toHalfWidth(rest);
  const bare = half.match(BARE_VOLUME);
  if (bare) return { volume: volume ?? Number(bare[1]) };
  if (!rest || BARE_CHAPTER.test(half)) return { volume };

  const parsed = parseDocumentTitle(rest);
  const series = parsed.volume === undefined ? parsed.query : parsed.query.replace(DANGLING, '');
  return { series: series || rest, volume: volume ?? parsed.volume };
}

/** The number of a volume named after its series ("Yotsuba01" in "Yotsuba"), or null if it is not. */
function volumeWithin(series: string, name: string): { volume?: number } | null {
  const home = workSlug(series);
  const own = workSlug(stripTags(name));
  if (!home || !own.startsWith(home)) return null;
  const rest = own.slice(home.length).replace(/^[\s\-_–—:,.・]+/, '');
  if (!rest) return {};
  const parsed = parseVolumeName(rest);
  return parsed.series === undefined ? { volume: parsed.volume } : null;
}

/** Series and volume of a volume whose series title is known. */
export function nameInSeries(seriesTitle: string, volumeTitle: string): VolumeName {
  const series = stripTags(seriesTitle);
  // A single imported volume can be its own series: take its number off.
  if (workSlug(volumeTitle) === workSlug(seriesTitle)) {
    const parsed = parseVolumeName(volumeTitle);
    return { series: parsed.series ?? series, volume: parsed.volume };
  }
  return { series, volume: volumeWithin(series, volumeTitle)?.volume ?? parseVolumeName(volumeTitle).volume };
}

/** Series and volume of an HTML volume: from its name, else from the folder holding it. */
export function nameInFolder(volumeName: string, folder: string): VolumeName {
  const home = stripTags(folder);
  const within = home ? volumeWithin(home, volumeName) : null;
  if (within) return { series: home, volume: within.volume ?? parseVolumeName(volumeName).volume };
  const parsed = parseVolumeName(volumeName);
  return { series: parsed.series ?? (home || stripTags(volumeName)), volume: parsed.volume };
}

/* ── The page ─────────────────────────────────────────────────────────────── */

const DISPLAY = /^\s*(\d{1,5})(?:\s*,\s*(\d{1,5}))?\s*\/\s*(\d{1,5})\s*$/;
const YOMIYASU_TITLE = /^(.*?)\s*[·|]\s*YomiYasu(?: Reader)?\s*$/i;
/** YomiYasu's titles while the book is still loading. */
const YOMIYASU_PLACEHOLDER = /^(?:lector(?: de novelas)?)?$/i;

/** The name of the volume: what YomiYasu calls it, else the file's title or name. */
function volumeNameOf(loc: Location, doc: Document): string {
  try {
    const top = doc.defaultView?.top;
    if (top && top !== doc.defaultView) {
      const name = top.document.title.match(YOMIYASU_TITLE)?.[1].trim();
      if (name && !YOMIYASU_PLACEHOLDER.test(name)) return name;
    }
  } catch {
    /* Another origin. */
  }
  const title = doc.title.replace(/\s*\|\s*mokuro\s*$/i, '').trim();
  if (title) return title;
  return decode(loc.pathname.split('/').pop() ?? '').replace(/\.x?html?$/i, '') || 'mokuro';
}

/** The folder of the file: with mokuro's layout, the series. */
function folderOf(pathname: string): string {
  const folder = decode(pathname.split('/').filter(Boolean).at(-2) ?? '');
  return /^[a-z]:$/i.test(folder) ? '' : folder;
}

function decode(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

/** Characters of the pages before page index i, at index i. */
function pageSums(doc: Document, pages: number): number[] {
  const sums = [0];
  for (let i = 0; i < pages; i++) {
    let chars = 0;
    for (const line of doc.getElementById(`page${i}`)?.querySelectorAll('.textBox p') ?? []) {
      chars += countReaderChars(line.textContent ?? '');
      // Readings added by furigana tools are not text read.
      for (const reading of line.querySelectorAll('rt')) chars -= countReaderChars(reading.textContent ?? '');
    }
    sums.push(sums[i] + chars);
  }
  return sums;
}

function createMokuroHtmlSource(loc: Location, doc: Document): ReadingSource | null {
  if (!doc.getElementById('pagesContainer') || !doc.getElementById('pageIdxDisplay')) return null;

  let sums: number[] | null = null;
  /** Fixed when the volume is first read. */
  let opened: Omit<ReadingSnapshot, 'position' | 'page' | 'unitLength'> | null = null;

  function open(first: number, pageSum: number[]): NonNullable<typeof opened> {
    const volumeName = volumeNameOf(loc, doc);
    const { series, volume } = nameInFolder(volumeName, folderOf(loc.pathname));
    const workKey = `mokuro-html:${workSlug(series)}`;
    return {
      workKey,
      workTitle: series,
      unitKey: `${workKey}/${workSlug(volumeName.slice(0, MAX_NAME))}`,
      unitTitle: volumeName.slice(0, MAX_NAME),
      volume: volume ?? 1,
      start: pageSum[first - 1],
      pageStart: first - 1,
    };
  }

  return {
    read() {
      const shown = doc.getElementById('pageIdxDisplay')?.textContent?.match(DISPLAY);
      if (!shown) return null;
      const total = Number(shown[3]);
      const numbers = [Number(shown[1]), Number(shown[2] ?? shown[1])];
      const first = Math.max(1, Math.min(...numbers));
      const last = Math.min(total, Math.max(...numbers));
      if (first > last) return null;
      if (sums?.length !== total + 1) sums = pageSums(doc, total);
      opened ??= open(first, sums);
      return { ...opened, position: sums[last], page: last, unitLength: sums[total] };
    },
    watch(onChange) {
      const display = doc.getElementById('pageIdxDisplay');
      if (!display) return () => {};
      const observer = new MutationObserver(() => onChange());
      observer.observe(display, { childList: true, characterData: true, subtree: true });
      return () => observer.disconnect();
    },
  };
}

export default { id: 'mokuro-html', create: createMokuroHtmlSource } satisfies ReadingSourceModule;
