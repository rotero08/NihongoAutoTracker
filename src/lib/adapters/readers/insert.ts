/**
 * ── Button Placement ─────────────────────────────────────────────────────────
 */

import type { TtuReaderId } from './types';

export interface InsertPoint {
  el: Element;
  pos: InsertPosition;
}

const HOST_ID = 'nt-ttu-chrono-wrapper';

/**
 * Where the button goes in the reader's footer, or null to float it in the
 * bottom-left corner (no footer: Yatsu's zen mode, or YomiYasu, whose bar hides
 * with its contents).
 */
export function findReaderInsertPoint(id: TtuReaderId, doc: Document): InsertPoint | null {
  if (id === 'yomiyasu') return null;

  const footer = doc.getElementById('ttu-page-footer');
  if (footer) {
    const groups = Array.from(footer.children).filter((el) =>
      el.id !== HOST_ID && el.classList.contains('flex') && !el.classList.contains('fixed') && !el.classList.contains('absolute'));
    return groups.length > 0 ? { el: groups[groups.length - 1], pos: 'beforeend' } : { el: footer, pos: 'afterbegin' };
  }

  const bar = doc.querySelector('div[title="Click to copy Progress"]')?.parentElement;
  if (!bar) return null;
  const left = Array.from(bar.children).find((el) => el.id !== HOST_ID && el.classList.contains('flex') && el.classList.contains('h-full'));
  return left ? { el: left, pos: 'beforeend' } : { el: bar, pos: 'afterbegin' };
}

/** YomiYasu shows its own tracker button in the same corner. */
export function floatingButtonOffset(id: string, doc: Document): boolean {
  return id === 'yomiyasu' && !!doc.querySelector('[title="Click to open Tracker Menu or Double Click to toggle Tracker"]');
}
