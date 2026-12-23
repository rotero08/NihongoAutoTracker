/**
 * ── Reader Position ──────────────────────────────────────────────────────────
 *
 * Where a ttu-family reader is: ttu's own count (live, else its database), else
 * an estimate from the page.
 */

import type { CountSource, PositionSample } from '@/lib/reading/ttu-controller';
import { clearExtractorCache, extractAdvancedCharCount, extractAllSectionTotals } from '@/lib/utils/reader-char-extractor';
import { resetTtuLive, readTtuLiveExplored } from '@/lib/utils/ttu-live';
import { readTtuDbProgress } from '@/lib/utils/ttu-progress-db';
import { GeometricPosition } from './geometry';

/** A chapter is being swapped in: nothing on the page is reliable. */
export function isChapterLoading(doc: Document): boolean {
  if (doc.querySelector('.fixed.inset-0.flex.items-center.justify-center svg')) return true;
  const content = doc.querySelector('.book-content-container');
  return !!content && content.children.length === 0;
}

/** The first number of the reader's progress display, which rises through the book. */
export function readReaderProgress(doc: Document): number | null {
  const text = doc.querySelector('div[title="Click to copy Progress"]')?.textContent;
  const match = text?.replace(/,/g, '').match(/-?\d+(?:\.\d+)?/);
  return match ? parseFloat(match[0]) : null;
}

export class ReaderPosition {
  private readonly geometry = new GeometricPosition();
  private changedAt = 0;

  /** A different book: readings from before are stale. */
  reset(): void {
    this.geometry.reset();
    clearExtractorCache();
    resetTtuLive();
    this.changedAt = Date.now();
  }

  sample(counting: boolean): PositionSample | null {
    if (isChapterLoading(document)) return null;

    const live = readTtuLiveExplored();
    if (live !== null) return this.exact(live, 'live');

    // The database's open book must be this one (another tab may have opened its own).
    const db = readTtuDbProgress();
    const urlId = new URLSearchParams(window.location.search).get('id');
    if (db && db.ts >= this.changedAt && (!urlId || String(db.dataId) === urlId)) return this.exact(db.explored, 'db');

    const reading = extractAdvancedCharCount();
    if (!reading) return null;
    const result = this.geometry.observe({
      reading,
      progress: readReaderProgress(document),
      sectionTotals: extractAllSectionTotals,
      running: counting,
    });
    if (result.kind === 'hold') return null;
    if (result.kind === 'skipped') return { kind: 'skipped', frame: result.frame, at: result.at, from: 'fallback' };
    return { kind: 'position', frame: result.frame, at: result.at, firm: result.firm, from: 'fallback' };
  }

  private exact(value: number, from: CountSource): PositionSample {
    // The estimate starts over if it is needed again.
    this.geometry.reset();
    return { kind: 'position', frame: 'exact', at: () => value, firm: true, from };
  }
}
