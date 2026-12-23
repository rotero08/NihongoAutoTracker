/**
 * ── Mokuro Reader ────────────────────────────────────────────────────────────
 *
 * reader.mokuro.app and self-hosted copies of it. The open volume is in the
 * address (`#/reader/<series>/<volume>`, `/text` for its text view) and its
 * progress in `localStorage.volumes[<volume>]`: `progress` is the page shown,
 * `chars` the characters through it (zeros are left out). Both go to the first
 * page of a double spread; its second is named by the page counter on screen.
 * The reader's database has the titles and the count of every page; without it
 * only the page shown when a volume opens is not counted.
 */

import type { ReadingSnapshot, ReadingSource, ReadingSourceModule } from '../types';
import { nameInSeries } from './mokuro-html';

const DATABASE = 'mokuro_v3';
const DATABASE_TIMEOUT_MS = 3000;
/** A volume missing from the database is looked for again after this long. */
const RETRY_MS = 30_000;

export interface VolumeMetadata {
  series_title?: unknown;
  volume_title?: unknown;
  /** Characters through each page. */
  page_char_counts?: unknown;
}

export type MetadataReader = (volumeId: string) => Promise<VolumeMetadata | null>;

/** The series and volume ids of a reader address, parsed as the reader does. */
export function parseReaderRoute(hash: string): { series: string; volume: string } | null {
  try {
    const [view, series, volume] = hash.split('?')[0].replace(/^#\/?/, '').split('/').filter(Boolean);
    if (view !== 'reader' || !series || !volume) return null;
    return { series: decodeURIComponent(series), volume: decodeURIComponent(volume) };
  } catch {
    return null;
  }
}

/**
 * The volume's row in the reader's database (content scripts share the page's
 * origin). Opened without a version, so it is never created or upgraded.
 */
export function readVolumeMetadata(volumeId: string): Promise<VolumeMetadata | null> {
  return new Promise((resolve) => {
    const none = () => resolve(null);
    setTimeout(none, DATABASE_TIMEOUT_MS);
    try {
      const request = indexedDB.open(DATABASE);
      request.onupgradeneeded = () => request.transaction?.abort(); // it did not exist
      request.onerror = (event) => {
        event.preventDefault();
        none();
      };
      request.onsuccess = () => {
        const db = request.result;
        db.onversionchange = () => db.close();
        try {
          const get = db.transaction('volumes', 'readonly').objectStore('volumes').get(volumeId);
          get.onsuccess = () => resolve((get.result as VolumeMetadata | undefined) ?? null);
          get.onerror = none;
        } catch {
          none();
        } finally {
          db.close(); // after the pending read
        }
      };
    } catch {
      none();
    }
  });
}

const text = (value: unknown) => (typeof value === 'string' ? value.trim() : '');
const whole = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.floor(value) : 0);

/** Characters through each page, when the database has them. */
function pageCounts(meta: VolumeMetadata | null): number[] | null {
  const counts = meta?.page_char_counts;
  return Array.isArray(counts) && counts.length > 0 && counts.every((n) => Number.isFinite(n)) ? (counts as number[]) : null;
}

export function createMokuroWebSource(
  loc: Location,
  doc: Document,
  metadata: MetadataReader = readVolumeMetadata,
): ReadingSource {
  const win = doc.defaultView!;
  const known = new Map<string, { meta: VolumeMetadata | null; at: number }>();
  const loading = new Map<string, Promise<void>>();
  let stored: string | null = null;
  let volumes: Record<string, unknown> = {};
  /** Where the open volume was opened. */
  let opened: { unitKey: string; start: number; pageStart: number } | null = null;

  /** The wait for the volume's database row, or null when there is none. */
  function load(volumeId: string): Promise<void> | null {
    const row = known.get(volumeId);
    if (row && (row.meta || Date.now() - row.at < RETRY_MS)) return null;
    let wait = loading.get(volumeId);
    if (!wait) {
      wait = metadata(volumeId)
        .catch(() => null)
        .then((meta) => {
          known.set(volumeId, { meta, at: Date.now() });
          loading.delete(volumeId);
        });
      loading.set(volumeId, wait);
    }
    return wait;
  }

  function progressOf(volumeId: string): Record<string, unknown> | null {
    let next: string | null;
    try {
      next = win.localStorage.getItem('volumes');
    } catch {
      return null; // storage blocked
    }
    // Parsed only when it changes: a large library makes it large.
    if (next !== stored) {
      stored = next;
      try {
        volumes = JSON.parse(next ?? '{}') ?? {};
      } catch {
        volumes = {};
      }
    }
    const entry = Object.prototype.hasOwnProperty.call(volumes, volumeId) ? volumes[volumeId] : null;
    return entry && typeof entry === 'object' ? (entry as Record<string, unknown>) : null;
  }

  /** The page counter reads "3,4 / 180" while pages 3 and 4 are side by side. */
  function spreadStartsAt(page: number): boolean {
    return Array.from(doc.querySelectorAll('#page-num p')).some((line) => {
      const shown = /^\s*(\d+),(\d+)\s*\//.exec(line.textContent ?? '');
      return shown !== null && Number(shown[1]) === page && Number(shown[2]) === page + 1;
    });
  }

  function snapshot(): ReadingSnapshot | null {
    const route = parseReaderRoute(loc.hash);
    const row = route && known.get(route.volume);
    if (!route || !row) return null; // left, or moved on while the database answered
    const entry = progressOf(route.volume);
    if (!entry) return null;

    const counts = pageCounts(row.meta);
    // A new volume has no progress yet and shows its first page.
    const page = Math.min(whole(entry.progress) || 1, counts?.length ?? Infinity);
    let last = page; // the last page on screen
    let position = whole(entry.chars) || (counts?.[page - 1] ?? 0);
    if (counts && page < counts.length && spreadStartsAt(page)) {
      last = page + 1;
      position += counts[page] - counts[page - 1];
    }

    // A fresh pass after "restart series" counts again.
    const passes = Array.isArray(entry.archivedReads) ? entry.archivedReads.length : 0;
    const unitKey = `mokuro:${route.volume}${passes ? `:${passes}` : ''}`;
    if (opened?.unitKey !== unitKey) {
      // What is shown on opening is read from here; without per page counts its
      // characters cannot be told apart from those before it.
      const onScreen = counts ? counts[last - 1] - (counts[page - 2] ?? 0) : page > 1 ? 0 : position;
      const unknown = !counts && page > 1;
      opened = { unitKey, start: Math.max(0, position - onScreen), pageStart: unknown ? page : page - 1 };
    }

    const volumeTitle = text(row.meta?.volume_title) || text(entry.volume_title);
    const seriesTitle = text(row.meta?.series_title) || text(entry.series_title) || 'Mokuro manga';
    const { series, volume } = nameInSeries(seriesTitle, volumeTitle);
    return {
      workKey: `mokuro:${route.series}`,
      workTitle: series,
      unitKey,
      unitTitle: volumeTitle || undefined,
      volume: volume ?? 1,
      start: opened.start,
      position,
      unitLength: counts?.at(-1),
      page: last,
      pageStart: opened.pageStart,
    };
  }

  return {
    read() {
      const route = parseReaderRoute(loc.hash);
      if (!route) {
        opened = null; // the next visit is a new opening
        return null;
      }
      const wait = load(route.volume);
      return wait ? wait.then(snapshot) : snapshot();
    },
    watch(onChange) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      // The reader saves the position right around its page event.
      const later = () => {
        clearTimeout(timer);
        timer = setTimeout(onChange, 100);
      };
      const targets: Array<[EventTarget, string]> = [
        [doc, 'mokuro-reader:page.change'],
        [doc, 'mokuro-reader:reader.closed'],
        [win, 'popstate'],
        [win, 'hashchange'],
      ];
      for (const [target, type] of targets) target.addEventListener(type, later);
      return () => {
        clearTimeout(timer);
        for (const [target, type] of targets) target.removeEventListener(type, later);
      };
    },
  };
}

export default { id: 'mokuro', create: (loc, doc) => createMokuroWebSource(loc, doc) } satisfies ReadingSourceModule;
