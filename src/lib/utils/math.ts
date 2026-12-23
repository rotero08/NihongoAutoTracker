/**
 * ── Stateless Numeric Form Helpers ──────────────────────────────────────────
 * Simple arithmetic operations for form counters, and queue totals.
 */

import type { QueueAdjust, QueueName, QueueSession } from '../types';

/**
 * Increments or decrements a number within a specified lower boundary.
 * 
 * @param current - The current numeric value
 * @param direction - Direction of the step adjustment
 * @param step - The step size increment
 * @param minimum - The lower boundary clamp
 */
export function stepValue(current: number, direction: 'up' | 'down', step = 1, minimum = 1): number {
  return direction === 'up' ? current + step : Math.max(minimum, current - step);
}

/* ── Queue totals ─────────────────────────────────────────────────────────── */

/* An item's totals are the sum of its sessions plus `adjust` (hand edits).
   Video and Stremio items store `time` in minutes, reading items in seconds.
   Where the stored totals disagree with that sum, the stored ones are what the
   queue card shows, so they are what counts. */

export interface Totals {
  secs: number;
  chars: number;
  pages: number;
  episodes: number;
}

type TotalsItem = {
  sessions?: QueueSession[];
  adjust?: QueueAdjust;
  time?: number;
  chars?: number;
  pages?: number;
  episodes?: number;
  traktType?: string;
};

const positive = (value: unknown): number => Math.max(0, Number(value) || 0);
const roundedMinutes = (secs: number): number => Math.max(1, Math.round(secs / 60));
/** A movie is one episode however many sessions it has, so its count is left alone. */
const countsEpisodes = (item: TotalsItem, queue: QueueName) => queue === 'stremio' && item.traktType !== 'movie';

export function sessionSums(sessions: QueueSession[] = []): Totals {
  const totals = { secs: 0, chars: 0, pages: 0, episodes: sessions.length };
  for (const session of sessions) {
    totals.secs += positive(session.secs);
    totals.chars += positive(session.chars);
    totals.pages += positive(session.pages);
  }
  return totals;
}

/** Minutes a log of this much time is sent as. A reading log with characters only may have none. */
export function logMinutes(queue: QueueName, secs: number, chars: number): number {
  if (queue === 'reading' && secs <= 0 && chars > 0) return 0;
  return roundedMinutes(secs);
}

/** The item's totals (time in seconds) as its queue card shows them. */
export function itemTotals(item: TotalsItem, queue: QueueName): Totals {
  const sums = sessionSums(item.sessions);
  const adjust = item.adjust ?? {};

  let secs = sums.secs + (adjust.secs ?? 0);
  if (item.time !== undefined) {
    if (queue === 'reading') {
      if (Math.round(positive(item.time) / 60) !== Math.round(secs / 60)) secs = positive(item.time);
    } else if (positive(item.time) !== roundedMinutes(secs)) {
      secs = positive(item.time) * 60;
    }
  }

  let chars = sums.chars + (adjust.chars ?? 0);
  if (queue === 'reading' && item.chars !== undefined && positive(item.chars) !== chars) chars = positive(item.chars);

  let pages = sums.pages + (adjust.pages ?? 0);
  if (item.pages !== undefined && positive(item.pages) !== pages) pages = positive(item.pages);

  let episodes = positive(item.episodes);
  if (countsEpisodes(item, queue) && item.episodes === undefined) episodes = sums.episodes + (adjust.episodes ?? 0);

  return { secs: positive(secs), chars: positive(chars), pages: positive(pages), episodes: positive(episodes) };
}

/** How the totals differ from the sessions, at the precision they are logged with. */
export function itemAdjust(item: TotalsItem, queue: QueueName): QueueAdjust {
  const sums = sessionSums(item.sessions);
  const totals = itemTotals(item, queue);
  const adjust: QueueAdjust = {};
  if (roundedMinutes(totals.secs) !== roundedMinutes(sums.secs)) adjust.secs = totals.secs - sums.secs;
  if (totals.chars !== sums.chars) adjust.chars = totals.chars - sums.chars;
  if (totals.pages !== sums.pages) adjust.pages = totals.pages - sums.pages;
  if (countsEpisodes(item, queue) && totals.episodes !== sums.episodes) adjust.episodes = totals.episodes - sums.episodes;
  return adjust;
}

/** Record hand-edited totals in `adjust` before the sessions change, so they survive it. */
export function normalizeAdjust(item: TotalsItem, queue: QueueName): void {
  const adjust = itemAdjust(item, queue);
  if (Object.keys(adjust).length > 0) item.adjust = adjust;
  else delete item.adjust;
}

/** Drop negative adjustments that would take a total to zero, after sessions were removed. */
export function trimAdjust(item: TotalsItem): void {
  if (!item.adjust) return;
  const sums = sessionSums(item.sessions);
  for (const key of ['secs', 'chars', 'pages', 'episodes'] as const) {
    const delta = item.adjust[key];
    if (delta !== undefined && delta < 0 && sums[key] + delta <= 0) delete item.adjust[key];
  }
  if (Object.keys(item.adjust).length === 0) delete item.adjust;
}

/** Store the totals (sessions plus `adjust`) in the item, in its queue's units. */
export function writeTotals(item: TotalsItem, queue: QueueName): void {
  const sums = sessionSums(item.sessions);
  const adjust = item.adjust ?? {};
  const secs = positive(sums.secs + (adjust.secs ?? 0));
  const chars = positive(sums.chars + (adjust.chars ?? 0));
  const pages = positive(sums.pages + (adjust.pages ?? 0));

  if (queue === 'reading') {
    item.time = secs;
    item.chars = chars;
    if (pages > 0 || item.pages !== undefined) item.pages = pages;
  } else {
    item.time = roundedMinutes(secs);
    if (countsEpisodes(item, queue)) item.episodes = positive(sums.episodes + (adjust.episodes ?? 0));
  }
}
