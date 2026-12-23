/**
 * ── Reading Speed ────────────────────────────────────────────────────────────
 */

import type { TrackerConfig } from '../types';

export const DEFAULT_CHARS_PER_HOUR = 10_000;
const WINDOW_MS = 30 * 24 * 60 * 60 * 1000;
const MIN_MINUTES = 30;
const TYPES = ['light-novel', 'reading', 'book', 'vn'];

/** `readingSpeedData` of the NihongoTracker stats; `time` is in minutes. */
export interface ReadingSpeedStats {
  readingSpeedData?: Array<{ date: string; type: string; time?: number; chars?: number }>;
}

/** Characters per hour: the setting, else the last 30 days of stats, else 10000. */
export function estimateReadingSpeed(stats: ReadingSpeedStats | null | undefined, cfg: TrackerConfig, now = Date.now()): number {
  if ((cfg.readingSpeedCharsPerHour ?? 0) > 0) return cfg.readingSpeedCharsPerHour!;

  let minutes = 0;
  let chars = 0;
  for (const entry of stats?.readingSpeedData ?? []) {
    const age = now - Date.parse(entry.date);
    if (!TYPES.includes(entry.type) || !(age <= WINDOW_MS) || !((entry.time ?? 0) > 0) || !((entry.chars ?? 0) > 0)) continue;
    minutes += entry.time!;
    chars += entry.chars!;
  }
  return minutes >= MIN_MINUTES ? Math.round((chars / minutes) * 60) : DEFAULT_CHARS_PER_HOUR;
}
