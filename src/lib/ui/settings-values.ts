/**
 * ── Settings Values ──────────────────────────────────────────────────────────
 *
 * Checks for what is typed into the settings page, and the config patches the
 * reader switches write.
 */

import type { ReaderDescriptor, ReaderId } from '../reading/types';
import type { TrackerConfig } from '../types';

/**
 * The host of a reader address, as `location.host` reports it (lower case,
 * with a non-default port). Takes a bare host or a whole URL.
 */
export function parseReaderHost(input: string): string | null {
  const text = (input || '').trim();
  if (!text || /\s/.test(text)) return null;
  try {
    const url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : `http://${text}`);
    if (!/^https?:$/.test(url.protocol)) return null;
    return /^[a-z0-9.\-_[\]:]{1,255}$/.test(url.host) ? url.host : null;
  } catch {
    return null;
  }
}

/** A whole number within bounds; `fallback` for an empty or unreadable value. */
export function boundedInt(value: unknown, min: number, max: number, fallback: number): number {
  if (value === null || value === undefined || String(value).trim() === '') return fallback;
  const number = Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.min(max, Math.max(min, Math.round(number)));
}

/** ttsu, Yatsu and YomiYasu were switched on their own keys before the others existed. */
const OWN_SWITCH_KEYS: Partial<Record<ReaderId, 'ttuEnabled' | 'yatsuEnabled' | 'yomiyasuEnabled'>> = {
  ttsu: 'ttuEnabled',
  yatsu: 'yatsuEnabled',
  yomiyasu: 'yomiyasuEnabled',
};

/** The config patch switching one reader on or off (see `readerEnabled`). */
export function readerEnabledPatch(reader: ReaderDescriptor, on: boolean, cfg: TrackerConfig): Partial<TrackerConfig> {
  const key = OWN_SWITCH_KEYS[reader.id];
  return key ? { [key]: on } : { readersEnabled: { ...cfg.readersEnabled, [reader.id]: on } };
}
