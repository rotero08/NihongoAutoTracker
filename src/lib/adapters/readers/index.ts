/**
 * ── Reader Adapters ──────────────────────────────────────────────────────────
 *
 * Page details of the ttu family (ッツ, Yatsu, YomiYasu). Which reader runs on
 * a page is decided by the registry in lib/reading/readers, by exact host.
 */

import type { ReaderId } from '@/lib/reading/types';
import { ttuAdapter } from './ttu';
import type { TtuReader } from './types';
import { yatsuAdapter } from './yatsu';
import { yomiyasuAdapter } from './yomiyasu';

export type { TtuReader, TtuReaderId } from './types';

export const READER_ADAPTERS: TtuReader[] = [ttuAdapter, yatsuAdapter, yomiyasuAdapter];

export const readerAdapter = (id: ReaderId | null | undefined): TtuReader | null =>
  READER_ADAPTERS.find((a) => a.id === id) ?? null;

let resolved: TtuReader | null | undefined;

/**
 * The text tracker knows the configuration, so it says which reader runs here:
 * also on the user's own hosts. `undefined` goes back to the built-in hosts.
 */
export function setActiveReader(id: ReaderId | null | undefined): void {
  resolved = id === undefined ? undefined : readerAdapter(id);
}

/** The reader running in this frame. */
export function getActiveReaderAdapter(): TtuReader | null {
  if (resolved !== undefined) return resolved;
  if (typeof window === 'undefined') return null;
  const host = window.location.hostname;
  return (host && READER_ADAPTERS.find((a) => a.hostname === host)) || null;
}
