/**
 * ── Manual Log Form ──────────────────────────────────────────────────────────
 * The minutes rules of the manual video log.
 */

/** Minutes offered for a manual log: the time watched, plus earlier sessions that get cleared. */
export function defaultLogMinutes(sessionSecs: number, earlierSecs: number, clearEarlier: boolean): number {
  const secs = sessionSecs + (clearEarlier ? earlierSecs : 0);
  return Math.max(1, Math.round((Number.isFinite(secs) ? secs : 0) / 60));
}

/** The whole video, or null for live streams and unknown lengths. */
export function fullVideoMinutes(durationSecs: number, isLive: boolean): number | null {
  if (isLive || !Number.isFinite(durationSecs) || durationSecs <= 0) return null;
  return Math.max(1, Math.round(durationSecs / 60));
}

/** A typed number of minutes, or null when it cannot be logged. */
export function parseMinutes(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const minutes = Math.floor(Number(value));
  return Number.isFinite(minutes) && minutes >= 1 && minutes <= 100_000 ? minutes : null;
}
