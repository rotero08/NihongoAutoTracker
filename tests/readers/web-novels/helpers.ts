/**
 * Fixture pages in jsdom, which has no layout: `fakeLayout` puts each given
 * element on a line of its own, so scrolling can be acted out.
 */

import { readFileSync } from 'node:fs';
import { vi } from 'vitest';
import { SETTLE_MS } from '@/lib/reading/sources/web/page-source';
import type { ReadingSnapshot, ReadingSource } from '@/lib/reading/types';

export function loadFixture(name: string): void {
  const html = readFileSync(`tests/readers/web-novels/fixtures/${name}`, 'utf8');
  const page = new DOMParser().parseFromString(html, 'text/html');
  document.replaceChild(document.adoptNode(page.documentElement), document.documentElement);
}

export const at = (url: string) => new URL(url) as unknown as Location;

/** How far the page is scrolled down. */
export const screen = { scroll: 0, width: 600 };

export const LINE = 100;

const rect = (top: number, height: number, width: number) =>
  ({ top, bottom: top + height, left: 0, right: width, width, height, x: 0, y: top }) as DOMRect;

/**
 * Line `i` of `lines` (which may grow) is `LINE` px high, at `i * LINE`; what is
 * inside it shares its box, elements around the lines cover them all, and
 * anything else has no box. jsdom's window is 768px high.
 */
export function fakeLayout(lines: () => Element[]): void {
  screen.scroll = 0;
  screen.width = 600;
  const boxOf = (node: Node): DOMRect => {
    const element = node.nodeType === 1 ? (node as Element) : node.parentElement!;
    const all = lines();
    const line = all.findIndex((l) => l.contains(element));
    if (line >= 0) return rect(line * LINE - screen.scroll, LINE, screen.width);
    if (all.some((l) => element.contains(l))) return rect(-screen.scroll, all.length * LINE, screen.width);
    return rect(0, 0, 0);
  };
  Element.prototype.getBoundingClientRect = function () {
    return boxOf(this);
  };
  Range.prototype.getBoundingClientRect = function () {
    return boxOf(this.startContainer);
  };
}

export const paragraphs = (selector = 'p') => () => Array.from(document.querySelectorAll(selector));

/** The first snapshot of a new source, once it has let the page settle (fake timers). */
export async function firstRead(source: ReadingSource): Promise<ReadingSnapshot | null> {
  await vi.advanceTimersByTimeAsync(SETTLE_MS);
  return source.read();
}
