/**
 * ── Queue Bookkeeping Storage ────────────────────────────────────────────────
 *
 * State the background keeps beside the queues. Only the background writes it.
 */

import { storage } from 'wxt/utils/storage';
import type { NtHistoryLog } from '../nt/reads';
import type { QueueName, TTUHistorySession } from '../types';

export const STORAGE_VERSION = 2;

/** Version of the stored data; lib/queue/migrate brings older data up to date. */
export const storageVersionStorage = storage.defineItem<number>('local:storageVersion', { fallback: 0 });

/**
 * Sessions that left the queue. A tracker still running such a session gets
 * `sealed` (sent) or `removed` back instead of queueing it again.
 */
export interface ConsumedSession {
  reason: 'sent' | 'removed';
  secs: number;
  chars: number;
  pages: number;
  at: number;
}

export const consumedSessionsStorage = storage.defineItem<Record<string, ConsumedSession>>('local:consumedSessions', {
  fallback: {},
});

export const CONSUMED_TTL_MS = 14 * 24 * 60 * 60 * 1000;
export const CONSUMED_LIMIT = 2000;

export function pruneConsumed(map: Record<string, ConsumedSession>, now: number): Record<string, ConsumedSession> {
  let entries = Object.entries(map).filter(([, c]) => now - c.at <= CONSUMED_TTL_MS);
  if (entries.length > CONSUMED_LIMIT) {
    entries = entries.sort((a, b) => b[1].at - a[1].at).slice(0, CONSUMED_LIMIT);
  }
  return Object.fromEntries(entries);
}

/** One removal, restorable for a while. */
export interface UndoEntry {
  token: string;
  at: number;
  /** Each affected item as it was, and which of its sessions went (null: the whole item). */
  items: Array<{ queue: QueueName; index: number; item: any; sessionIds: string[] | null }>;
  history: Array<{ bookKey: string; row: TTUHistorySession }>;
  /** Session ids recorded as removed. */
  consumed: string[];
  /** Trakt history ids this removal marked as processed. */
  processed: string[];
}

export const undoStackStorage = storage.defineItem<UndoEntry[]>('local:undoStack', { fallback: [] });

export const UNDO_LIMIT = 10;
export const UNDO_TTL_MS = 10 * 60 * 1000;

/** Server history per media id, cached for the reader dashboard. */
export interface MediaHistoryEntry {
  at: number;
  /** The account whose logs these are; another one never sees them. */
  user?: string;
  logs: NtHistoryLog[];
}

export const mediaHistoryStorage = storage.defineItem<Record<string, MediaHistoryEntry>>('local:mediaHistory', {
  fallback: {},
});
