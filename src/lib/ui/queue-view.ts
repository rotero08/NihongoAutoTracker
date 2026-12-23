/**
 * ── Queue View Helpers ───────────────────────────────────────────────────────
 *
 * What the popup and the settings queue cards derive from an item: send state,
 * pending totals, dates typed into `datetime-local` fields and retry targets.
 */

import type { SendTarget } from '../messaging/protocol';
import type { QueueName, ReadingMediaType, SendState } from '../types';
import { itemAdjust, itemTotals, logMinutes } from '../utils/math';

/* ── Dates ────────────────────────────────────────────────────────────────── */

/* A half typed year ("0202") arrives as a value too; only plausible dates count. */
const MIN_YEAR = 1970;
const MAX_YEAR = 2100;

/** A `datetime-local` value as ISO, or null while it is incomplete or implausible. */
export function parseDateInput(value: string): string | null {
  const year = Number(/^(\d+)-\d\d-\d\dT\d\d:\d\d/.exec(value ?? '')?.[1]);
  if (!(year >= MIN_YEAR && year <= MAX_YEAR)) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

const dayBefore = (now: Date) => {
  const day = new Date(now);
  day.setDate(day.getDate() - 1);
  return day;
};

/** Yesterday's date (local), keeping the time of day of `iso`. */
export function yesterdayAt(iso: string, now: Date = new Date()): string {
  const from = new Date(iso);
  const time = Number.isNaN(from.getTime()) ? now : from;
  const result = dayBefore(now);
  result.setHours(time.getHours(), time.getMinutes(), time.getSeconds(), time.getMilliseconds());
  return result.toISOString();
}

export function isYesterday(iso: string, now: Date = new Date()): boolean {
  return new Date(iso).toDateString() === dayBefore(now).toDateString();
}

/**
 * Whether "Yesterday" is offered for a card, given its own date and then its
 * sessions'. Not when it is already there, nor when the sessions span several
 * days: they all move as far as the first one, so a later day's session would
 * land today or in the future.
 */
export function canMoveToYesterday(dates: string[], now: Date = new Date()): boolean {
  const [shown, ...rest] = dates.map((date) => new Date(date).toDateString());
  return rest.every((day) => day === shown) && !isYesterday(dates[0], now);
}

/* ── Numbers typed into the cards ─────────────────────────────────────────── */

/** Whether a number field holds a whole number of at least `min`. */
export function isCount(value: string, min = 0): boolean {
  const n = Number(value);
  return value.trim() !== '' && Number.isFinite(n) && n >= min;
}

export const toCount = (value: string): number => Math.round(Number(value));

/* ── Totals ───────────────────────────────────────────────────────────────── */

export interface PendingTotals {
  minutes: number;
  chars: number;
}

/** Minutes and characters waiting in one queue, as they would be logged. */
export function pendingTotals(items: ReadonlyArray<Parameters<typeof itemTotals>[0]>, queue: QueueName): PendingTotals {
  let minutes = 0;
  let chars = 0;
  for (const item of items) {
    const totals = itemTotals(item, queue);
    minutes += logMinutes(queue, totals.secs, totals.chars);
    chars += totals.chars;
  }
  return { minutes, chars };
}

export const addTotals = (...parts: PendingTotals[]): PendingTotals =>
  parts.reduce((sum, part) => ({ minutes: sum.minutes + part.minutes, chars: sum.chars + part.chars }), { minutes: 0, chars: 0 });

/** "1 h 5 min · 12,300 chars" */
export function formatTotals({ minutes, chars }: PendingTotals): string {
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  const time = hours ? `${hours} h${rest ? ` ${rest} min` : ''}` : `${rest} min`;
  return chars > 0 ? `${time} · ${chars.toLocaleString('en-US')} chars` : time;
}

/* ── Sending ──────────────────────────────────────────────────────────────── */

export interface SendView {
  /** A send is under way: editing, sending and removing wait for it. */
  busy: boolean;
  /** Why the last attempt failed. */
  failure?: string;
  /** When a send the user did not ask for is tried again. */
  retryAt?: number;
}

export function sendView(send: SendState | undefined): SendView {
  if (!send) return { busy: false };
  if (send.state !== 'failed') return { busy: true };
  const reason = send.error || 'Unknown error';
  return {
    busy: false,
    failure: send.status && !reason.includes(String(send.status)) ? `${reason} (HTTP ${send.status})` : reason,
    retryAt: send.auto ? send.nextRetryAt : undefined,
  };
}

/**
 * What "Retry" sends: the sessions of the failed attempt, else the whole item.
 * A total edited by hand is the whole card's, so then it is the item too.
 */
export function retryTargets(
  item: Parameters<typeof itemAdjust>[0] & { id: string; send?: SendState },
  queue: QueueName,
): SendTarget[] {
  const edited = Object.keys(itemAdjust(item, queue)).length > 0;
  const only = edited ? [] : (item.send?.only ?? []).filter((id) => item.sessions?.some((s) => s.id === id));
  if (only.length) return only.map((sessionId) => ({ queue, itemId: item.id, sessionId }));
  return [{ queue, itemId: item.id }];
}

/* ── Reading items ────────────────────────────────────────────────────────── */

const READING_KINDS: Record<ReadingMediaType, string> = {
  'light-novel': 'Light novel',
  manga: 'Manga',
  vn: 'Visual novel',
  reading: 'Reading',
};

function knownKind(value: unknown): ReadingMediaType | undefined {
  const type = String(value ?? '').toLowerCase().replace(/[_\s]+/g, '-');
  if (type === 'light-novel' || type === 'manga' || type === 'vn' || type === 'reading') return type;
  return type === 'novel' ? 'light-novel' : undefined;
}

/** The log type a reading item is sent as (the rules of the payload builder). */
export function readingLogType(item: { mediaId?: string; mediaType?: string; mediaData?: { type?: unknown } }): ReadingMediaType {
  if (!item.mediaId || item.mediaId === 'web-reading') return knownKind(item.mediaType) ?? 'light-novel';
  const linked = knownKind(item.mediaData?.type) ?? knownKind(item.mediaType);
  return !linked || linked === 'reading' ? 'light-novel' : linked;
}

export const readingKindLabel = (item: Parameters<typeof readingLogType>[0]): string => READING_KINDS[readingLogType(item)];
