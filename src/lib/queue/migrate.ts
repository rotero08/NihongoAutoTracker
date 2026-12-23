/**
 * ── Storage Migration ────────────────────────────────────────────────────────
 *
 * Brings data stored by earlier versions up to date when the background starts.
 * Idempotent, never removes a queued item, and leaves storage alone when a step
 * fails.
 */

import { storageVersionStorage, STORAGE_VERSION } from '../storage/meta';
import { configStorage } from '../storage/config';
import { addDebugLog } from '../storage/debug';
import {
  executeQueueTransaction,
  readingQueueStorage,
  stremioQueueStorage,
  videoQueueStorage,
} from '../storage/queues';
import type { QueueName, QueueSession, SendState } from '../types';
import { itemAdjust } from '../utils/math';

/** A session holding the whole item, for items stored without sessions. */
function sessionFromTotals(item: any, queue: QueueName, id: string): QueueSession {
  const secs = queue === 'reading' ? Number(item.time) || 0 : (Number(item.time) || 0) * 60;
  const session: QueueSession = { id, secs: Math.max(0, secs), date: item.date ?? new Date().toISOString() };
  if (queue === 'reading') session.chars = Math.max(0, Number(item.chars) || 0);
  if (queue === 'stremio') {
    if (item.traktHistoryId) session.traktHistoryId = String(item.traktHistoryId);
    if (item.season !== undefined) session.season = item.season;
    if (item.episode !== undefined) session.episode = item.episode;
  }
  return session;
}

function upgradeItem(item: any, queue: QueueName, newId: () => string): void {
  if (!Array.isArray(item.sessions) || item.sessions.length === 0) {
    const id = queue === 'stremio' ? `${item.id}:session` : newId();
    item.sessions = [sessionFromTotals(item, queue, id)];
  }
  // Totals changed by hand (also lowered ones) are kept as adjustments.
  const adjust = itemAdjust(item, queue);
  if (Object.keys(adjust).length > 0) item.adjust = adjust;
  // Books queued before there was a media type were light novels.
  if (queue === 'reading') item.mediaType ??= 'light-novel';
}

export async function migrate(options: { now: () => number; newId: () => string }): Promise<void> {
  await executeQueueTransaction(async () => {
    try {
      const version = await storageVersionStorage.getValue();
      const queues = [
        ['video', videoQueueStorage],
        ['reading', readingQueueStorage],
        ['stremio', stremioQueueStorage],
      ] as const;

      // Every queue is prepared before the first is written: a failure changes nothing.
      const changed: Array<() => Promise<void>> = [];
      for (const [queue, store] of queues) {
        const items = JSON.parse(JSON.stringify((await store.getValue()) ?? [])) as any[];
        const before = JSON.stringify(items);
        for (const item of items) {
          if (version < 2) upgradeItem(item, queue, options.newId);
          // Every start: a send that was cut off failed. Automatic ones are retried with the same key.
          const send = item.send as SendState | undefined;
          if (send?.state === 'sending') {
            item.send = { ...send, state: 'failed', error: 'Interrupted' };
            if (send.auto) item.send.nextRetryAt = options.now();
          }
        }
        if (JSON.stringify(items) !== before) changed.push(() => (store as { setValue(v: any[]): Promise<void> }).setValue(items));
      }
      for (const write of changed) await write();

      if (version < STORAGE_VERSION) {
        const config = await configStorage.getValue();
        if (config.showQueueCountOnIcon === undefined && config.showTotalInBadge !== undefined) {
          await configStorage.setValue({ ...config, showQueueCountOnIcon: config.showTotalInBadge });
        }
        await storageVersionStorage.setValue(STORAGE_VERSION);
      }
    } catch (err) {
      await addDebugLog('ERROR', 'Migration', 'Could not upgrade stored data', err);
    }
  });
}
