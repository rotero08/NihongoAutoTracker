/**
 * ── Text Progress ────────────────────────────────────────────────────────────
 *
 * How far the reader got through the text of an element: characters counted as
 * ttu counts them (ruby readings excluded), located by where lines are on
 * screen. Works for scrolled pages, horizontal and vertical (right to left).
 */

import { countReaderChars } from './count';

export interface TextProgress {
  /** Characters in the whole container. */
  total(): number;
  /** Characters before the first thing visible at the first call. */
  start(): number;
  /** Characters up to the last line fully read. */
  position(): number;
  /** The content changed: index it again (and take a new start). */
  invalidate(): void;
}

interface Piece {
  node: Node;
  chars: number;
  /** Characters up to and including this piece. */
  end: number;
}

const SKIPPED = new Set(['RT', 'RP', 'SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE']);

export function createTextProgress(
  container: Element,
  options: { reject?: (el: Element) => boolean; vertical?: boolean } = {},
): TextProgress {
  const doc = container.ownerDocument;
  let pieces: Piece[] | null = null;
  let startChars: number | null = null;

  function index(): Piece[] {
    if (pieces) return pieces;
    pieces = [];
    let sum = 0;
    const walker = doc.createTreeWalker(container, 0x1 | 0x4 /* SHOW_ELEMENT | SHOW_TEXT */, {
      acceptNode(node) {
        if (node.nodeType !== 1) return 1; // FILTER_ACCEPT
        const el = node as Element;
        if (SKIPPED.has(el.tagName.toUpperCase()) || options.reject?.(el)) return 2; // FILTER_REJECT
        // Glyphs shipped as images count as one character.
        return el.tagName.toUpperCase() === 'IMG' && el.classList.contains('gaiji') ? 1 : 3;
      },
    });
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const chars = node.nodeType === 1 ? 1 : countReaderChars(node.nodeValue ?? '');
      if (!chars) continue;
      sum += chars;
      pieces.push({ node, chars, end: sum });
    }
    return pieces;
  }

  const view = () => doc.defaultView!;

  function rectOf(node: Node, length?: number): DOMRect {
    if (node.nodeType === 1) return (node as Element).getBoundingClientRect();
    const range = doc.createRange();
    range.setStart(node, 0);
    range.setEnd(node, length ?? node.nodeValue!.length);
    return range.getBoundingClientRect();
  }

  const laidOut = (rect: DOMRect) => rect.width > 0 || rect.height > 0;

  /** Ahead of the reading edge: not fully read yet. */
  const unread = (rect: DOMRect) => (options.vertical ? rect.left < 0 : rect.bottom > view().innerHeight);

  /** Not scrolled past: still visible or ahead. */
  const reached = (rect: DOMRect) => (options.vertical ? rect.left < view().innerWidth : rect.bottom > 0);

  /** First index whose laid-out rect passes `test` (tests are false, then true, down the text). */
  function firstWhere(list: Piece[], test: (rect: DOMRect) => boolean): number {
    let low = 0;
    let high = list.length;
    while (low < high) {
      const mid = (low + high) >> 1;
      // Hidden pieces have no box: judge by the next one that has.
      let probe = mid;
      let rect = rectOf(list[probe].node);
      while (!laidOut(rect) && probe + 1 < high) rect = rectOf(list[++probe].node);
      if (laidOut(rect) && !test(rect)) low = probe + 1;
      else high = mid;
    }
    return low;
  }

  /** Characters of a partly read text node, to the last line fully read. */
  function readPart(node: Node): number {
    const text = node.nodeValue ?? '';
    let low = 0;
    let high = text.length;
    while (low < high) {
      const mid = Math.ceil((low + high) / 2);
      if (unread(rectOf(node, mid))) high = mid - 1;
      else low = mid;
    }
    return countReaderChars(text.slice(0, low));
  }

  return {
    total() {
      return index().at(-1)?.end ?? 0;
    },
    start() {
      if (startChars !== null) return startChars;
      const list = index();
      if (list.length === 0) return 0;
      const first = firstWhere(list, reached);
      startChars = first === 0 ? 0 : list[first - 1].end;
      return startChars;
    },
    position() {
      const list = index();
      const first = firstWhere(list, unread);
      if (first >= list.length) return list.at(-1)?.end ?? 0;
      const before = first === 0 ? 0 : list[first - 1].end;
      const piece = list[first];
      return piece.node.nodeType === 3 ? before + readPart(piece.node) : before;
    },
    invalidate() {
      pieces = null;
      startChars = null;
    },
  };
}
