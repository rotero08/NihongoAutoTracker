/**
 * ── Web Novel Pages ──────────────────────────────────────────────────────────
 *
 * What the web novel sources share. A page shows the text of one unit (an
 * episode, a file, one page of a long work) in one element, read by scrolling:
 * each source says what its page shows, this measures how far it has been read.
 *
 * Not a source itself: only the files directly in `sources/` are.
 */

import { DEFAULT_JUMP_LIMIT } from '../../engine';
import { createTextProgress, type TextProgress } from '../../text-walker';
import type { ReadingSource } from '../../types';

/** What a page shows. */
export interface NovelPage {
  workKey: string;
  workTitle: string;
  unitKey: string;
  unitTitle?: string;
  /** The element holding the text shown. */
  container: Element;
  /** Characters of the unit before the ones shown (its earlier pages). */
  before?: number;
  /** Characters in the whole unit, when only part of it is shown. */
  length?: number;
  /** Elements in the container whose text is not the story (ruby readings never count). */
  reject?: (el: Element) => boolean;
  /** For text the walker cannot measure. */
  measure?: (container: Element, vertical: boolean) => TextProgress;
}

/** The browser restores the scroll position around `load`: before that, the screen shown is not the one read. */
export const SETTLE_MS = 300;
/** A page that never finishes loading (adverts) is read anyway. */
const LOAD_WAIT_MS = 3000;
/** A step through this many screens of text is still reading; more is a jump. */
const SCREENS_PER_STEP = 1.8;

export const textOf = (element: Element | null | undefined): string => element?.textContent?.trim() ?? '';

export const withoutSuffix = (text: string, suffix: string): string =>
  suffix && text.endsWith(suffix) ? text.slice(0, -suffix.length).trim() : text.trim();

interface Shown {
  key: string;
  container: Element;
  vertical: boolean;
  box: HTMLElement | null;
  progress: TextProgress;
  observer: MutationObserver;
  /** The text changed (another extension, a late render): index it again. */
  changed: boolean;
}

/** The position from how far a sideways box is scrolled: its text is clipped by it, not by the window. */
function boxProgress(box: HTMLElement, text: TextProgress): TextProgress {
  const view = box.ownerDocument.defaultView!;
  let start: number | null = null;
  let last: number | null = null;
  // Right to left boxes scroll into negative values.
  const share = (width: number) => Math.round(text.total() * Math.min(1, Math.max(0, width / box.scrollWidth)));
  const onScreen = () => {
    const rect = box.getBoundingClientRect();
    const visible = Math.min(rect.bottom, view.innerHeight) - Math.max(rect.top, 0);
    return visible > 0 && visible >= Math.min(rect.height, view.innerHeight) / 2;
  };
  const begin = () => (start ??= share(Math.abs(box.scrollLeft)));
  return {
    total: () => text.total(),
    start: begin,
    position() {
      if (onScreen()) last = share(Math.abs(box.scrollLeft) + box.clientWidth);
      return last ?? begin();
    },
    invalidate() {
      text.invalidate();
      start = null;
    },
  };
}

export function createPageSource(doc: Document, describe: () => NovelPage | null): ReadingSource {
  const view = doc.defaultView!;
  const born = Date.now();
  let shown: Shown | null = null;
  /** A read that was waiting (on a request) must not watch the page again. */
  let disposed = false;

  const settled = () => {
    const age = Date.now() - born;
    return age >= LOAD_WAIT_MS || (age >= SETTLE_MS && doc.readyState === 'complete');
  };

  const isVertical = (element: Element) => (view.getComputedStyle(element).writingMode || '').startsWith('vertical');

  /** A box that scrolls vertical text sideways (otherwise the window does). */
  function sidewaysBox(element: Element): HTMLElement | null {
    for (let box: Element | null = element; box && box !== doc.body && box !== doc.documentElement; box = box.parentElement) {
      if (!/^(auto|scroll)$/.test(view.getComputedStyle(box).overflowX)) continue;
      // One wider than the window that does not scroll itself leaves that to the page.
      const scrolls = box.scrollWidth > box.clientWidth + 1;
      if (box.clientWidth && (scrolls || box.clientWidth <= view.innerWidth)) return box as HTMLElement;
    }
    return null;
  }

  function open(key: string, page: NovelPage, vertical: boolean): Shown {
    const box = vertical ? sidewaysBox(page.container) : null;
    const text =
      page.measure?.(page.container, vertical) ?? createTextProgress(page.container, { reject: page.reject, vertical });
    const observer = new MutationObserver(() => (entry.changed = true));
    const entry: Shown = {
      key,
      container: page.container,
      vertical,
      box,
      progress: box ? boxProgress(box, text) : text,
      observer,
      changed: false,
    };
    observer.observe(page.container, { childList: true, characterData: true, subtree: true });
    return entry;
  }

  /** Roughly, from the size of the text and the window. */
  function charsPerScreen({ container, vertical, box, progress }: Shown): number {
    if (box) return (progress.total() * box.clientWidth) / box.scrollWidth;
    const style = view.getComputedStyle(container);
    const font = parseFloat(style.fontSize) || 16;
    let line = parseFloat(style.lineHeight) || font * 1.75;
    if (line < 4) line *= font; // a plain factor
    const rect = container.getBoundingClientRect();
    const across = (vertical ? rect.height : rect.width) || (vertical ? view.innerHeight : view.innerWidth);
    const along = vertical ? view.innerWidth : view.innerHeight;
    return (across / font) * (along / line);
  }

  return {
    read() {
      if (disposed || !settled()) return null;
      const page = describe();
      if (!page) return null;
      const rect = page.container.getBoundingClientRect();
      if (!rect.width && !rect.height) return null; // not on the page

      const vertical = isVertical(page.container);
      const key = `${page.unitKey}|${page.before ?? 0}|${vertical}`;
      if (shown?.key !== key || shown.container !== page.container) {
        shown?.observer.disconnect();
        shown = open(key, page, vertical);
      } else if (shown.changed) {
        shown.changed = false;
        shown.progress.invalidate();
      }

      const total = shown.progress.total();
      if (!total) return null;
      const before = page.before ?? 0;
      return {
        workKey: page.workKey,
        workTitle: page.workTitle,
        unitKey: page.unitKey,
        unitTitle: page.unitTitle,
        start: before + shown.progress.start(),
        position: before + shown.progress.position(),
        unitLength: page.length ?? total,
      };
    },
    /* Wide pages (Aozora has no column) show more than the usual limit in one screen. */
    get jumpLimit() {
      if (!shown) return undefined;
      const chars = Math.round(SCREENS_PER_STEP * charsPerScreen(shown));
      return Number.isFinite(chars) ? { chars: Math.max(DEFAULT_JUMP_LIMIT.chars, chars) } : undefined;
    },
    dispose() {
      disposed = true;
      shown?.observer.disconnect();
      shown = null;
    },
  };
}
