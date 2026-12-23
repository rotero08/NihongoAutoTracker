/**
 * ── Book History View ────────────────────────────────────────────────────────
 *
 * What the reader dashboard shows of a book: the user's logs on NihongoTracker,
 * sessions still waiting in the queue, and the local history. Display only:
 * nothing here counts characters.
 */

import type { NtHistoryLog } from '@/lib/nt/reads';
import type { QueuedReadingLog, TTUHistorySession } from '@/lib/types';

export interface HistoryRow {
  /** A session id (queue and local rows) or a server log id. */
  id: string;
  /** Null when the server does not know it. */
  date: string | null;
  volume: number | null;
  chars: number;
  pages: number;
  minutes: number;
  source: 'server' | 'pending' | 'local';
  /** The local history key of the row, for deleting it. */
  bookKey?: string;
}

export interface HistoryGroup {
  volume: number | null;
  rows: HistoryRow[];
  chars: number;
  minutes: number;
}

export interface Totals {
  chars: number;
  minutes: number;
}

const newestFirst = (a: HistoryRow, b: HistoryRow) => (b.date ? Date.parse(b.date) : 0) - (a.date ? Date.parse(a.date) : 0);

export function serverRows(logs: NtHistoryLog[]): HistoryRow[] {
  return logs.map((log) => ({
    id: String(log._id),
    date: log.unknownDate || !log.date ? null : log.date,
    volume: log.volume ?? null,
    chars: log.chars ?? 0,
    pages: log.pages ?? 0,
    minutes: log.time ?? 0,
    source: 'server' as const,
  }));
}

/** Sessions of this book still waiting to be sent. */
export function pendingRows(queue: QueuedReadingLog[], bookKeys: string[], mediaId: string | null): HistoryRow[] {
  const rows: HistoryRow[] = [];
  for (const item of queue) {
    const ours = (!!item.originalTitle && bookKeys.includes(item.originalTitle)) ||
      (!!mediaId && String(item.mediaId ?? '') === mediaId);
    if (!ours) continue;
    for (const session of item.sessions ?? []) {
      rows.push({
        id: session.id,
        date: session.date,
        volume: item.volume ?? null,
        chars: session.chars ?? 0,
        pages: session.pages ?? 0,
        minutes: session.secs / 60,
        source: 'pending',
        bookKey: item.originalTitle ?? bookKeys[0],
      });
    }
  }
  return rows;
}

/** Rows without a volume of their own belong to the open one. */
export function localRows(history: Record<string, TTUHistorySession[]>, bookKeys: string[], volume: number): HistoryRow[] {
  return bookKeys.flatMap((bookKey) => (history[bookKey] ?? []).map((row) => ({
    id: row.id,
    date: row.date,
    volume: row.volume ?? volume,
    chars: row.chars,
    pages: 0,
    minutes: row.timeMs / 60_000,
    source: 'local' as const,
    bookKey,
  })));
}

/** Grouped by volume, the open one first; newest rows first. */
export function groupByVolume(rows: HistoryRow[], currentVolume: number): HistoryGroup[] {
  const groups = new Map<number | null, HistoryRow[]>();
  for (const row of rows) {
    const list = groups.get(row.volume);
    if (list) list.push(row);
    else groups.set(row.volume, [row]);
  }
  const order = (volume: number | null) => (volume === currentVolume ? -1 : volume === null ? Infinity : volume);
  return [...groups.entries()]
    .sort((a, b) => order(a[0]) - order(b[0]))
    .map(([volume, list]) => ({ volume, rows: list.sort(newestFirst), ...sumRows(list) }));
}

export function sumRows(rows: HistoryRow[]): Totals {
  return rows.reduce((sum, row) => ({ chars: sum.chars + row.chars, minutes: sum.minutes + row.minutes }), { chars: 0, minutes: 0 });
}

/** Totals of a book including the running session, which may already be among the rows. */
export function withSession(rows: HistoryRow[], session: { id: string | null; chars: number; timeMs: number }): Totals {
  const others = session.id ? rows.filter((row) => row.id !== session.id) : rows;
  const sum = sumRows(others);
  return { chars: sum.chars + session.chars, minutes: sum.minutes + session.timeMs / 60_000 };
}

export function charsPerHour(chars: number, minutes: number): number {
  return minutes > 0 ? Math.round((chars / minutes) * 60) : 0;
}

/** "1:02:03", "12:34" or a number of minutes, in milliseconds. Null when unreadable or empty. */
export function parseDuration(text: string): number | null {
  const parts = text.trim().split(':');
  if (parts.length > 3 || parts.some((part) => !/^\d+$/.test(part.trim()))) return null;
  const [a, b, c] = parts.map(Number);
  if (parts.length === 1) return a * 60_000;
  if (parts.length === 2) return (a * 60 + b) * 1000;
  return (a * 3600 + b * 60 + c) * 1000;
}

/** A character or page count such as "12,345". Null when unreadable or empty. */
export function parseCount(text: string): number | null {
  const digits = text.replace(/[\s,._]/g, '');
  return /^\d+$/.test(digits) ? Number(digits) : null;
}
