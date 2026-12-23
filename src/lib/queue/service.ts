/**
 * ── Queue Service ────────────────────────────────────────────────────────────
 *
 * The only writer of the queues and the only sender. It runs in the background;
 * everything else asks it through `bg` (lib/messaging). No content script or
 * page may import this file.
 *
 * Writes go through one promise chain (`executeQueueTransaction`), sends through
 * a second one, so there is one POST at a time whoever asked.
 */

import { browser } from 'wxt/browser';
import { storage } from 'wxt/utils/storage';
import { LAST_LOG_SUBMITTED_AT_KEY } from '../constants';
import type {
  BookMedia,
  Consume,
  DirectLog,
  ErrorCode,
  Failure,
  ItemPatch,
  ItemRef,
  ReadingSessionInput,
  Reply,
  ReplyMap,
  SendReply,
  SendTarget,
  SessionPatch,
  UpsertReply,
  VideoSessionInput,
} from '../messaging/protocol';
import { addDebugLog } from '../storage/debug';
import {
  consumedSessionsStorage,
  mediaHistoryStorage,
  pruneConsumed,
  UNDO_LIMIT,
  UNDO_TTL_MS,
  undoStackStorage,
  type ConsumedSession,
  type MediaHistoryEntry,
  type UndoEntry,
} from '../storage/meta';
import {
  executeQueueTransaction,
  readingQueueStorage,
  stremioProcessedStorage,
  stremioQueueStorage,
  videoQueueStorage,
} from '../storage/queues';
import { ttuHistoryStorage, ttuLinkStorage } from '../storage/ttu';
import type {
  NtLogPayload,
  QueueName,
  QueueSession,
  QueuedReadingLog,
  QueuedStremioLog,
  QueuedVideoLog,
  TrackerConfig,
  TTUHistorySession,
  TTULinkedBook,
  WatchLogType,
} from '../types';
import { itemAdjust, normalizeAdjust, sessionSums, trimAdjust, writeTotals } from '../utils/math';
import { normalizeLogType } from '../utils/media-type';
import { isAutoSendEnabled } from '../utils/video-thresholds';
import {
  applyLink,
  applyReading,
  applyVideo,
  directItem,
  findBook,
  newReadingItem,
  newVideoItem,
  readingType,
  realId,
  sameWork,
  sessionValues,
  toLink,
  unlinkReading,
  upsertHistory,
} from './items';
import { normalizeLegacyPayload, planPayloads, type AnyQueueItem, type PlannedLog } from './payload';
import type { PostResult } from './post';

const RETRY_DELAYS_MIN = [1, 5, 15, 60, 240];
const LATE_RETRY_DELAY_MIN = 720;
export const MAX_ATTEMPTS = 20;
/** An auto-send video session this long without updates is finished. */
export const AUTOSEND_IDLE_MS = 30 * 60 * 1000;
/** End of day leaves sessions still being watched or read for the next round. */
export const EOD_MIN_AGE_MS = 3 * 60 * 1000;
const TABS_KEY = 'natAutoSendTabs';
const QUEUE_NAMES: QueueName[] = ['reading', 'video', 'stremio'];

export interface ServiceDeps {
  post(payload: NtLogPayload, key: string): Promise<PostResult>;
  config(): Promise<TrackerConfig>;
  /** A user notification; `tabId` asks for an in-page toast there. */
  notify(title: string, message: string, options?: { tabId?: number }): unknown;
  now(): number;
  newId(): string;
}

/* ── Storage transactions ─────────────────────────────────────────────────── */

interface Stores {
  video: QueuedVideoLog[];
  reading: QueuedReadingLog[];
  stremio: QueuedStremioLog[];
  consumed: Record<string, ConsumedSession>;
  history: Record<string, TTUHistorySession[]>;
  links: Record<string, TTULinkedBook>;
  undo: UndoEntry[];
  processed: string[];
  mediaHistory: Record<string, MediaHistoryEntry>;
}

type StoreKey = keyof Stores;

const STORES: { [K in StoreKey]: { getValue(): Promise<any>; setValue(value: any): Promise<void> } } = {
  video: videoQueueStorage,
  reading: readingQueueStorage,
  stremio: stremioQueueStorage,
  consumed: consumedSessionsStorage,
  history: ttuHistoryStorage,
  links: ttuLinkStorage,
  undo: undoStackStorage,
  processed: stremioProcessedStorage,
  mediaHistory: mediaHistoryStorage,
};

/* What protects data goes first, should the worker stop between two writes:
   the undo copy, then what trackers are told, then the queues. */
const WRITE_ORDER: StoreKey[] = ['undo', 'consumed', 'processed', 'links', 'history', 'video', 'reading', 'stremio', 'mediaHistory'];

const clone = <T>(value: T): T => (value === undefined ? value : (JSON.parse(JSON.stringify(value)) as T));

class Tx {
  private readonly loaded = new Map<StoreKey, { before: string; value: any }>();

  async get<K extends StoreKey>(key: K): Promise<Stores[K]> {
    let entry = this.loaded.get(key);
    if (!entry) {
      // A copy: getValue() hands out the shared fallback object when nothing is stored.
      const value = clone(await STORES[key].getValue());
      entry = { before: JSON.stringify(value), value };
      this.loaded.set(key, entry);
    }
    return entry.value as Stores[K];
  }

  async set<K extends StoreKey>(key: K, value: Stores[K]): Promise<void> {
    await this.get(key);
    this.loaded.get(key)!.value = value;
  }

  queue(name: QueueName): Promise<AnyQueueItem[]> {
    return this.get(name) as Promise<AnyQueueItem[]>;
  }

  async commit(now: number): Promise<void> {
    for (const key of WRITE_ORDER) {
      const entry = this.loaded.get(key);
      if (!entry) continue;
      let after = JSON.stringify(entry.value);
      if (after === entry.before) continue;
      if (key === 'consumed') after = JSON.stringify(pruneConsumed(entry.value, now));
      await STORES[key].setValue(JSON.parse(after));
    }
  }
}

/* ── Small helpers ────────────────────────────────────────────────────────── */

const ok = <T extends object>(data: T = {} as T): { ok: true } & T => ({ ok: true, ...data });

const fail = (error: string, code?: ErrorCode, status?: number): Failure => ({ ok: false, error, code, status });

const notFound = () => fail('That entry is no longer in the queue', 'not-found');
const busy = () => fail('This entry is being sent right now; try again in a moment', 'busy');

const count = (value: unknown, max = 10_000_000): number => {
  const n = Math.round(Number(value) || 0);
  return Math.min(max, Math.max(0, n));
};

const stopsItem = (f: Extract<PostResult, { ok: false }>) =>
  f.status === undefined || [401, 403, 408, 425, 429].includes(f.status) || f.status >= 500;

const isRetryable = (f: Extract<PostResult, { ok: false }>) =>
  f.code !== 'auth' && (f.status === undefined || [408, 425, 429].includes(f.status) || f.status >= 500);

export const retryDelayMs = (attempts: number): number =>
  (RETRY_DELAYS_MIN[Math.max(0, attempts - 1)] ?? LATE_RETRY_DELAY_MIN) * 60_000;

/** A replayed log (same key sent before) that does not match what was sent now. */
const isReplay = (log: { time?: number; chars?: number } | undefined, payload: NtLogPayload): boolean =>
  !!log && typeof log === 'object' && (Number(log.time ?? 0) !== payload.time || Number(log.chars ?? 0) !== payload.chars);

/* ── Service ──────────────────────────────────────────────────────────────── */

interface SendContext {
  authFailed: boolean;
  duplicate: boolean;
}

interface Group {
  queue: QueueName;
  itemId: string;
  only: string[] | null;
}

interface RemoveTarget {
  queue: QueueName;
  itemId: string;
  sessionIds: string[] | null;
}

export function createQueueService(deps: ServiceDeps) {
  /** Run `work` with exclusive access to the storage it touches, then write what changed. */
  function transact<T>(work: (tx: Tx) => Promise<T>): Promise<T> {
    return executeQueueTransaction(async () => {
      const tx = new Tx();
      const result = await work(tx);
      await tx.commit(deps.now());
      return result;
    });
  }

  /* Items a send of this worker already covers; resumePending() leaves them to it. */
  const inFlight = new Map<string, number>();
  function hold(groups: Array<{ queue: QueueName; itemId: string }>, delta: 1 | -1): void {
    for (const { queue, itemId } of groups) {
      const key = `${queue}:${itemId}`;
      const count = (inFlight.get(key) ?? 0) + delta;
      if (count > 0) inFlight.set(key, count);
      else inFlight.delete(key);
    }
  }

  /* One POST at a time, whoever asked. */
  let sendTail: Promise<unknown> = Promise.resolve();
  function inSendOrder<T>(work: () => Promise<T>): Promise<T> {
    const next = sendTail.then(work, work);
    sendTail = next.catch(() => null);
    return next;
  }

  /* Tabs with video sessions to send when they close; kept in session storage
     as well, for a worker that is restarted in between. */
  const tabs = new Map<number, Set<string>>();
  let tabsLoaded: Promise<void> | null = null;
  const sessionArea = () => (browser.storage as any)?.session as
    | { get(key: string): Promise<Record<string, any>>; set(items: Record<string, unknown>): Promise<void> }
    | undefined;

  function loadTabs(): Promise<void> {
    tabsLoaded ??= (async () => {
      try {
        const stored = (await sessionArea()?.get(TABS_KEY))?.[TABS_KEY] ?? {};
        for (const [tab, ids] of Object.entries(stored)) tabs.set(Number(tab), new Set(ids as string[]));
      } catch {
        /* No session storage: the memory copy has to do. */
      }
    })();
    return tabsLoaded;
  }

  async function saveTabs(): Promise<void> {
    try {
      await sessionArea()?.set({ [TABS_KEY]: Object.fromEntries([...tabs].map(([tab, ids]) => [tab, [...ids]])) });
    } catch {
      /* As above. */
    }
  }

  async function rememberTab(tabId: number, sessionId: string): Promise<void> {
    await loadTabs();
    const ids = tabs.get(tabId) ?? new Set<string>();
    if (ids.has(sessionId)) return;
    ids.add(sessionId);
    tabs.set(tabId, ids);
    await saveTabs();
  }

  async function forgetSession(sessionId: string): Promise<void> {
    await loadTabs();
    let changed = false;
    for (const [tab, ids] of tabs) {
      if (ids.delete(sessionId)) changed = true;
      if (ids.size === 0) tabs.delete(tab);
    }
    if (changed) await saveTabs();
  }

  /* ── Tracker updates ─────────────────────────────────────────────────────── */

  const consumedReply = (c: ConsumedSession): { ok: true } & UpsertReply =>
    c.reason === 'removed'
      ? ok({ status: 'removed' as const })
      : ok({ status: 'sealed' as const, counted: { secs: c.secs, chars: c.chars, pages: c.pages } });

  async function upsertVideo(input: VideoSessionInput, tabId?: number): Promise<Reply<UpsertReply>> {
    const reply = await transact<Reply<UpsertReply>>(async (tx) => {
      const consumed = (await tx.get('consumed'))[input.sessionId];
      if (consumed) return consumedReply(consumed);

      const queue = await tx.get('video');
      let item = queue.find((q) => q.sessions?.some((s) => s.id === input.sessionId));
      const sealed = item?.sessions.find((s) => s.id === input.sessionId)?.sealed;
      if (sealed) return ok({ status: 'sealed' as const, counted: { ...sealed } });

      item ??= queue.find((q) => q.contentTitleEnglish === input.url);
      if (item) normalizeAdjust(item, 'video');
      else {
        item = newVideoItem(deps.newId(), input);
        queue.push(item);
      }
      applyVideo(item, input);
      writeTotals(item, 'video');
      return ok({ status: 'saved' as const, itemId: item.id });
    });
    if (reply.ok && reply.status === 'saved' && input.autoSend && tabId !== undefined) {
      await rememberTab(tabId, input.sessionId);
    }
    return reply;
  }

  async function upsertReading(input: ReadingSessionInput): Promise<Reply<UpsertReply>> {
    const cfg = await deps.config();
    return transact<Reply<UpsertReply>>(async (tx) => {
      const consumed = (await tx.get('consumed'))[input.sessionId];
      if (consumed) return consumedReply(consumed);

      const queue = await tx.get('reading');
      const link = (await tx.get('links'))[input.bookKey];
      let item = queue.find((q) => q.sessions?.some((s) => s.id === input.sessionId));
      const sealed = item?.sessions.find((s) => s.id === input.sessionId)?.sealed;
      if (sealed) return ok({ status: 'sealed' as const, counted: { ...sealed } });

      item ??= findBook(queue, input, link, cfg);
      if (item) normalizeAdjust(item, 'reading');
      else {
        item = newReadingItem(deps.newId(), input, cfg);
        queue.push(item);
      }
      applyReading(item, input);
      if (link && realId(link.mediaId)) applyLink(item, link, input.mediaType === 'manga' ? input.volume : undefined);
      writeTotals(item, 'reading');
      const session = item.sessions.find((s) => s.id === input.sessionId)!;
      upsertHistory(await tx.get('history'), input.bookKey, session, input.mediaType === 'manga' ? item.volume : undefined);
      return ok({ status: 'saved' as const, itemId: item.id });
    });
  }

  /* ── Sending ─────────────────────────────────────────────────────────────── */

  async function stamp(log: PlannedLog): Promise<void> {
    try {
      await storage.setItem(LAST_LOG_SUBMITTED_AT_KEY, deps.now());
      if (log.payload.mediaId) {
        await transact(async (tx) => {
          delete (await tx.get('mediaHistory'))[log.payload.mediaId!];
        });
      }
    } catch (err) {
      // The log itself went through; only a refresh hint was lost.
      await addDebugLog('WARN', 'Queue', 'Could not flag stats as stale after logging', err);
    }
  }

  /** Remove what one accepted log covered. */
  async function settle(group: Group, log: PlannedLog): Promise<void> {
    await transact(async (tx) => {
      const queue = await tx.queue(group.queue);
      const index = queue.findIndex((i) => i.id === group.itemId);
      const item = queue[index] as AnyQueueItem | undefined;
      const sent = new Set(log.sessionIds);
      const consumed = await tx.get('consumed');
      for (const session of item?.sessions ?? []) {
        if (sent.has(session.id)) consumed[session.id] = { reason: 'sent', ...(session.sealed ?? sessionValues(session)), at: deps.now() };
      }
      if (!item) return;

      item.sessions = (item.sessions ?? []).filter((s) => !sent.has(s.id));
      if (log.combined) delete item.adjust;
      const grouped = item.send?.group;
      if (grouped) {
        grouped.sessionIds = grouped.sessionIds.filter((id) => !sent.has(id));
        if (log.combined || grouped.sessionIds.length === 0) delete item.send!.group;
      }

      if (item.sessions.length > 0) writeTotals(item, group.queue);
      else if (!log.combined && Object.values(item.adjust ?? {}).some((v) => (v ?? 0) > 0)) {
        // Sessions gone but a hand adjustment remains (a single session was sent): keep it.
        const adjust = item.adjust!;
        item.sessions = [{
          id: deps.newId(),
          secs: Math.max(0, adjust.secs ?? 0),
          chars: Math.max(0, adjust.chars ?? 0),
          pages: Math.max(0, adjust.pages ?? 0),
          date: new Date(deps.now()).toISOString(),
        }];
        delete item.adjust;
        writeTotals(item, group.queue);
      } else queue.splice(index, 1);
    });
    await stamp(log);
  }

  /** Record how a send of an item ended. */
  async function finish(group: Group, failure: Extract<PostResult, { ok: false }> | undefined): Promise<void> {
    await transact(async (tx) => {
      const item = (await tx.queue(group.queue)).find((i) => i.id === group.itemId);
      if (!item?.send) return;
      if (!failure) {
        delete item.send;
        return;
      }
      const retry = item.send.auto && isRetryable(failure) && item.send.attempts < MAX_ATTEMPTS;
      item.send = {
        ...item.send,
        state: 'failed',
        error: failure.error,
        status: failure.status,
        nextRetryAt: retry ? deps.now() + retryDelayMs(item.send.attempts) : undefined,
      };
    });
  }

  async function sendItem(group: Group, result: SendReply, context: SendContext): Promise<void> {
    const logs = await transact(async (tx) => {
      const item = (await tx.queue(group.queue)).find((i) => i.id === group.itemId);
      if (!item) return null;
      normalizeAdjust(item, group.queue);
      const wanted = group.only
        ? group.only.flatMap((id) => planPayloads(item, group.queue, id))
        : planPayloads(item, group.queue);
      // Two sessions of one failed combined log ask for that log twice.
      const planned = [...new Map(wanted.map((log) => [log.key, log])).values()];
      if (planned.length === 0) {
        // Nothing left of what was asked for; a retry another send scheduled stays.
        if (item.send?.state === 'pending') delete item.send;
        return null;
      }
      const combined = planned.find((log) => log.combined);
      item.send = {
        state: 'sending',
        attempts: (item.send?.attempts ?? 0) + 1,
        lastAttemptAt: deps.now(),
        auto: item.send?.auto,
        only: group.only ?? undefined,
        group: combined ? { sessionIds: combined.sessionIds, key: combined.key } : item.send?.group,
      };
      for (const log of planned) {
        for (const session of item.sessions ?? []) {
          if (!log.sessionIds.includes(session.id)) continue;
          session.sealed ??= sessionValues(session);
          if (!log.combined) session.postedMinutes = log.payload.time;
        }
      }
      return planned;
    });
    if (!logs) {
      result.skipped++;
      return;
    }

    let failure: Extract<PostResult, { ok: false }> | undefined;
    try {
      for (const log of logs) {
        const posted = await deps.post(log.payload, log.key);
        if (posted.ok) {
          await settle(group, log);
          result.sent++;
          if (isReplay(posted.log, log.payload)) context.duplicate = true;
          continue;
        }
        failure = posted;
        result.failed++;
        result.errors.push(posted.error);
        if (posted.status !== undefined) result.status = posted.status;
        if (posted.code === 'auth') context.authFailed = true;
        await addDebugLog('ERROR', 'Queue', `Log submission failed: ${log.payload.description}`, posted.error);
        if (stopsItem(posted)) break;
      }
    } catch (err) {
      // Left as sending, the item could not be edited until a restart. It is retried with the same key.
      failure = { ok: false, error: String((err as Error)?.message ?? err) };
      result.failed++;
      result.errors.push(failure.error);
      await addDebugLog('ERROR', 'Queue', 'Sending a queued log was interrupted', err);
    }
    await finish(group, failure);
  }

  async function report(context: SendContext, tabId?: number): Promise<void> {
    if (context.authFailed) await deps.notify('NihongoTracker', 'Logs could not be sent. Check your API key in the settings.', { tabId });
    if (context.duplicate) {
      await deps.notify('NihongoTracker', 'A log was already on NihongoTracker with other values, so it was not added again.', { tabId });
    }
  }

  async function send(
    targets: SendTarget[],
    options: { auto?: boolean; resumed?: boolean; direct?: boolean; tabId?: number } = {},
  ): Promise<SendReply & { duplicate?: boolean }> {
    const byItem = new Map<string, Group>();
    for (const target of targets) {
      const key = `${target.queue}:${target.itemId}`;
      const group = byItem.get(key) ?? { queue: target.queue, itemId: target.itemId, only: [] };
      if (!target.sessionId) group.only = null;
      else group.only?.push(target.sessionId);
      byItem.set(key, group);
    }
    const groups = [...byItem.values()];
    const result: SendReply = { sent: 0, failed: 0, skipped: 0, errors: [] };
    const context: SendContext = { authFailed: false, duplicate: false };

    hold(groups, 1);
    try {
      // Marked first, so an interrupted batch is finished by resumePending().
      await transact(async (tx) => {
        for (const group of groups) {
          const item = (await tx.queue(group.queue)).find((i) => i.id === group.itemId);
          if (!item || item.send?.state === 'sending') continue;
          const prior = item.send;
          // An automatic send keeps the sessions an earlier one still has to retry.
          if (group.only && options.auto && prior?.auto) {
            group.only = prior.only ? [...new Set([...prior.only, ...group.only])] : null;
          }
          // A total edited by hand is the whole card's. A send covering all of it carries that
          // total; an automatic one covering only part leaves the card queued. (Sending from a
          // session's own row logs that session's values.)
          const unattended = options.auto || (options.resumed && prior?.auto);
          if (group.only && (unattended || options.direct) && Object.keys(itemAdjust(item, group.queue)).length > 0) {
            const only = group.only;
            if ((item.sessions ?? []).every((s) => only.includes(s.id))) group.only = null;
            else if (unattended) {
              // Nothing to send: sendItem() clears a pending mark, and a failure stays shown.
              group.only = [];
              delete prior?.nextRetryAt;
              continue;
            }
          }
          item.send = {
            state: 'pending',
            attempts: prior?.attempts ?? 0,
            auto: options.auto || prior?.auto,
            only: group.only ?? undefined,
            group: prior?.group,
          };
        }
      });

      for (const group of groups) await inSendOrder(() => sendItem(group, result, context));
    } finally {
      hold(groups, -1);
    }
    await report(context, options.tabId);
    return context.duplicate ? { ...result, duplicate: true } : result;
  }

  async function logDirect(
    log: DirectLog,
    key: string,
    consume?: Consume,
    tabId?: number,
  ): Promise<Reply<ReplyMap['LOG_DIRECT']>> {
    const queue: QueueName = log.kind === 'video' ? 'video' : 'reading';
    const itemId = await transact(async (tx) => {
      if (consume) await applyConsume(tx, consume, log.minutes);
      const items = await tx.queue(queue);
      // The same key again (a double click): that entry is sent again, not added twice.
      const existing = items.find((i) => i.send?.group?.key === key);
      if (existing) return existing.id;
      const item = directItem(log, key, deps.newId(), deps.newId());
      items.push(item);
      return item.id;
    });

    const result: SendReply = { sent: 0, failed: 0, skipped: 0, errors: [] };
    const context: SendContext = { authFailed: false, duplicate: false };
    const target = { queue, itemId, only: null };
    hold([target], 1);
    try {
      await inSendOrder(() => sendItem(target, result, context));
    } finally {
      hold([target], -1);
    }
    await report(context, tabId);

    const left = ((await STORES[queue].getValue()) as AnyQueueItem[]).find((i) => i.id === itemId);
    if (!left) return ok({ logged: true, queued: false, duplicate: context.duplicate || undefined });
    return ok({ logged: false, queued: true, error: left.send?.error ?? result.errors[0], status: result.status });
  }

  /** Drop queued video sessions a direct log covers, so they are not sent twice. */
  async function applyConsume(tx: Tx, consume: Consume, minutes: number): Promise<void> {
    const video = await tx.get('video');
    const consumed = await tx.get('consumed');
    const at = deps.now();
    for (let i = video.length - 1; i >= 0; i--) {
      const item = video[i];
      if (item.send?.state === 'sending') continue;
      const whole = !!consume.clearItem && !!consume.itemKey && item.contentTitleEnglish === consume.itemKey;
      const drop = (item.sessions ?? []).filter((s) => whole || consume.sessionIds.includes(s.id));
      if (drop.length === 0) continue;
      for (const s of drop) consumed[s.id] = { reason: 'sent', ...sessionValues(s), at };
      normalizeAdjust(item, 'video');
      item.sessions = item.sessions.filter((s) => !drop.includes(s));
      if (whole || item.sessions.length === 0) video.splice(i, 1);
      else {
        trimAdjust(item);
        writeTotals(item, 'video');
      }
    }
    // Sessions the log covers that were never queued must not be queued later.
    for (const sessionId of consume.sessionIds) {
      consumed[sessionId] ??= { reason: 'sent', secs: minutes * 60, chars: 0, pages: 0, at };
    }
  }

  /** A log built by the caller (`SUBMIT_LOG`, older code paths). */
  async function submitLegacy(raw: unknown, silent: boolean, tabId?: number): Promise<Reply<ReplyMap['SUBMIT_LOG']>> {
    const payload = normalizeLegacyPayload(raw);
    const posted = await inSendOrder(() => deps.post(payload, `nat:l:${deps.newId()}`));
    if (posted.ok) {
      await stamp({ sessionIds: [], key: '', payload, combined: false });
      if (!silent) await deps.notify('Success', 'Log sent to NihongoTracker!', { tabId });
      return ok({ success: true as const, status: posted.status });
    }
    await addDebugLog('ERROR', 'Queue', `Log failed: ${payload.description}`, posted.error);
    if (!silent) await deps.notify('Error', `Log failed: ${posted.error.slice(0, 100)}`, { tabId });
    return { ...fail(posted.error, posted.code, posted.status), success: false } as Failure;
  }

  /* ── Video session ends ──────────────────────────────────────────────────── */

  async function endSession(queue: 'video' | 'reading', sessionId: string, wanted: boolean): Promise<{ sent: boolean }> {
    await forgetSession(sessionId);
    if (!wanted || queue !== 'video' || !isAutoSendEnabled(await deps.config())) return { sent: false };
    const item = (await videoQueueStorage.getValue()).find((q) => q.sessions?.some((s) => s.id === sessionId));
    if (!item?.sessions.find((s) => s.id === sessionId)?.autoSend) return { sent: false };
    const result = await send([{ queue: 'video', itemId: item.id, sessionId }], { auto: true });
    return { sent: result.sent > 0 };
  }

  async function tabClosed(tabId: number): Promise<void> {
    await loadTabs();
    const ids = tabs.get(tabId);
    if (!ids) return;
    tabs.delete(tabId);
    await saveTabs();
    for (const sessionId of ids) await endSession('video', sessionId, true);
  }

  /** Auto-send sessions that stopped updating (the page is gone without saying so). */
  async function sendIdle(): Promise<void> {
    if (!isAutoSendEnabled(await deps.config())) return;
    const limit = deps.now() - AUTOSEND_IDLE_MS;
    const targets: SendTarget[] = [];
    for (const item of await videoQueueStorage.getValue()) {
      // An item already tried is left to its retry schedule.
      if (item.send) continue;
      for (const s of item.sessions ?? []) {
        if (s.autoSend && Date.parse(s.date) <= limit) targets.push({ queue: 'video', itemId: item.id, sessionId: s.id });
      }
    }
    if (targets.length) await send(targets, { auto: true });
  }

  /* ── Schedules ───────────────────────────────────────────────────────────── */

  /** Finish interrupted sends and retry failed automatic ones that are due. */
  async function resumePending(): Promise<void> {
    const now = deps.now();
    const targets: SendTarget[] = [];
    for (const queue of QUEUE_NAMES) {
      for (const item of (await STORES[queue].getValue()) as AnyQueueItem[]) {
        const state = item.send;
        if (!state || inFlight.has(`${queue}:${item.id}`)) continue;
        const due = state.state === 'pending'
          || (state.state === 'failed' && !!state.auto && state.nextRetryAt !== undefined && state.nextRetryAt <= now);
        if (!due) continue;
        if (state.only?.length) targets.push(...state.only.map((sessionId) => ({ queue, itemId: item.id, sessionId })));
        else targets.push({ queue, itemId: item.id });
      }
    }
    if (targets.length) await send(targets, { resumed: true });
  }

  /** Send what was last updated by `cutoff`. */
  async function endOfDay(cutoff: number): Promise<SendReply> {
    const recent = deps.now() - EOD_MIN_AGE_MS;
    const due = (date: string) => {
      const time = Date.parse(date);
      return !Number.isNaN(time) && time <= cutoff && time < recent;
    };
    const targets: SendTarget[] = [];
    for (const queue of QUEUE_NAMES) {
      for (const item of (await STORES[queue].getValue()) as AnyQueueItem[]) {
        if (item.send?.state === 'pending' || item.send?.state === 'sending') continue;
        const sessions = item.sessions ?? [];
        const ready = sessions.filter((s) => due(s.date));
        if (sessions.length === 0 ? due(item.date) : ready.length === sessions.length) {
          targets.push({ queue, itemId: item.id });
        } else {
          targets.push(...ready.map((s) => ({ queue, itemId: item.id, sessionId: s.id })));
        }
      }
    }
    if (targets.length === 0) return { sent: 0, failed: 0, skipped: 0, errors: [] };
    return send(targets, { auto: true });
  }

  /** Whether something is waiting that the retry alarm has to get to. */
  async function needsRetryAlarm(cfg: TrackerConfig): Promise<boolean> {
    const autoSend = isAutoSendEnabled(cfg);
    for (const queue of QUEUE_NAMES) {
      for (const item of (await STORES[queue].getValue()) as AnyQueueItem[]) {
        const state = item.send;
        if (state && (state.state !== 'failed' || (state.auto && state.nextRetryAt !== undefined))) return true;
        if (!state && autoSend && queue === 'video' && item.sessions?.some((s) => s.autoSend)) return true;
      }
    }
    return false;
  }

  /* ── User changes ────────────────────────────────────────────────────────── */

  async function editable(tx: Tx, queue: QueueName, itemId: string): Promise<AnyQueueItem | Failure> {
    const item = (await tx.queue(queue)).find((i) => i.id === itemId);
    if (!item) return notFound();
    return item.send?.state === 'sending' ? busy() : item;
  }

  const isFailure = (value: AnyQueueItem | Failure): value is Failure => (value as Failure).ok === false;

  async function editItem(queueName: QueueName, itemId: string, patch: ItemPatch): Promise<Reply> {
    return transact<Reply>(async (tx) => {
      const found = await editable(tx, queueName, itemId);
      if (isFailure(found)) return found;
      const item = found as any;
      normalizeAdjust(item, queueName);
      const edited = { ...(item.edited ?? {}) };
      const sums = sessionSums(item.sessions);

      if (patch.title !== undefined) {
        const title = String(patch.title).trim();
        item.description = title;
        if (queueName === 'stremio' || (queueName === 'reading' && !realId(item.mediaId))) item.contentTitleNative = title;
        edited.title = true;
      }
      if (patch.description !== undefined) {
        item.description = String(patch.description);
        edited.description = true;
      }
      if (patch.contentTitleNative !== undefined) {
        item.contentTitleNative = String(patch.contentTitleNative);
        edited.title = true;
      }

      const adjust = { ...(item.adjust ?? {}) };
      const setAdjust = (key: 'secs' | 'chars' | 'pages' | 'episodes', total: number, sum: number) => {
        const same = total === sum || (key === 'secs' && sum > 0 && Math.round(total / 60) === Math.round(sum / 60));
        if (same) delete adjust[key];
        else adjust[key] = total - sum;
      };
      if (patch.time !== undefined) {
        const time = count(patch.time, 6_000_000);
        setAdjust('secs', queueName === 'reading' ? time : time * 60, sums.secs);
      }
      if (patch.chars !== undefined && queueName === 'reading') setAdjust('chars', count(patch.chars), sums.chars);
      if (patch.pages !== undefined) setAdjust('pages', count(patch.pages, 100_000), sums.pages);
      if (patch.episodes !== undefined && queueName === 'stremio') {
        const episodes = Math.max(1, count(patch.episodes, 10_000));
        if (item.traktType === 'movie') item.episodes = episodes;
        else setAdjust('episodes', episodes, sums.episodes);
      }
      if (Object.keys(adjust).length > 0) item.adjust = adjust;
      else delete item.adjust;

      if (patch.volume !== undefined) {
        item.volume = Math.max(1, count(patch.volume, 100_000));
        edited.volume = true;
        if (queueName === 'reading' && item.originalTitle) {
          const link = (await tx.get('links'))[item.originalTitle];
          if (link) link.volume = item.volume;
          const sessions = new Set((item.sessions ?? []).map((s: QueueSession) => s.id));
          for (const row of (await tx.get('history'))[item.originalTitle] ?? []) {
            if (row.volume !== undefined && sessions.has(row.id)) row.volume = item.volume;
          }
        }
      }

      if (patch.date !== undefined) {
        const next = Date.parse(patch.date);
        if (Number.isNaN(next)) return fail('Invalid date', 'invalid');
        const reference = Date.parse(item.sessions?.[0]?.date ?? item.date);
        const delta = Number.isNaN(reference) ? 0 : next - reference;
        const shift = (date: string) => {
          const time = Date.parse(date);
          return new Date(Number.isNaN(time) || Number.isNaN(reference) ? next : time + delta).toISOString();
        };
        const history = queueName === 'reading' && item.originalTitle ? (await tx.get('history'))[item.originalTitle] : undefined;
        for (const session of (item.sessions ?? []) as QueueSession[]) {
          // Sealed, so a tracker still running keeps its hands off the new date.
          session.sealed ??= sessionValues(session);
          session.date = shift(session.date);
          const row = history?.find((r) => r.id === session.id);
          if (row) row.date = session.date;
        }
        item.date = item.sessions?.length ? shift(item.date) : new Date(next).toISOString();
        edited.date = true;
      }

      if (Object.keys(edited).length > 0) item.edited = edited;
      writeTotals(item, queueName);
      return ok();
    });
  }

  async function editSession(queueName: QueueName, itemId: string, sessionId: string, patch: SessionPatch): Promise<Reply> {
    return transact<Reply>(async (tx) => {
      const found = await editable(tx, queueName, itemId);
      if (isFailure(found)) return found;
      const item = found as any;
      const session: QueueSession | undefined = item.sessions?.find((s: QueueSession) => s.id === sessionId);
      if (!session) return notFound();

      normalizeAdjust(item, queueName);
      session.sealed ??= sessionValues(session);
      if (patch.mins !== undefined) {
        session.secs = Math.max(1, Number(patch.mins) || 1) * 60;
        delete session.postedMinutes;
      }
      if (patch.chars !== undefined) session.chars = count(patch.chars);
      if (patch.date !== undefined && !Number.isNaN(Date.parse(patch.date))) session.date = new Date(patch.date).toISOString();
      if (patch.season !== undefined) session.season = count(patch.season, 10_000);
      if (patch.episode !== undefined) session.episode = count(patch.episode, 100_000);
      writeTotals(item, queueName);

      if (queueName === 'reading' && item.originalTitle) {
        const row = (await tx.get('history'))[item.originalTitle]?.find((r) => r.id === sessionId);
        if (row) Object.assign(row, { date: session.date, timeMs: session.secs * 1000, chars: session.chars ?? 0 });
      }
      return ok();
    });
  }

  const LINK_KEYS = ['description', 'contentTitleNative', 'contentTitleEnglish', 'contentTitleRomaji', 'mediaId', 'mediaData', 'logType', 'volume'];

  /** Tie a queued item to a catalogue entry (fields from `buildMatchFields`). */
  async function link(queueName: QueueName, itemId: string, fields: Record<string, unknown>): Promise<Reply> {
    return transact<Reply>(async (tx) => {
      const found = await editable(tx, queueName, itemId);
      if (isFailure(found)) return found;
      const item = found as any;
      for (const key of LINK_KEYS) {
        if (!(key in fields)) continue;
        const value = fields[key];
        if (value === undefined || value === null) delete item[key];
        else item[key] = key === 'mediaId' ? String(value) : clone(value);
      }
      if (item.edited) {
        delete item.edited.title;
        delete item.edited.description;
      }

      if (queueName === 'reading') {
        const type = readingType(item.mediaData?.type);
        if (type && type !== 'reading') item.mediaType = type;
        if (item.originalTitle && realId(item.mediaId)) {
          const entry: TTULinkedBook = { mediaId: item.mediaId, volume: item.volume ?? 1, mediaData: item.mediaData ?? {} };
          (await tx.get('links'))[item.originalTitle] = entry;
          for (const other of await tx.get('reading')) {
            if (other.id !== item.id && other.originalTitle === item.originalTitle && other.send?.state !== 'sending') {
              applyLink(other, entry, other.volume);
            }
          }
        }
      }
      return ok();
    });
  }

  async function unlink(queueName: QueueName, itemId: string): Promise<Reply> {
    return transact<Reply>(async (tx) => {
      const found = await editable(tx, queueName, itemId);
      if (isFailure(found)) return found;
      const item = found as any;
      if (queueName === 'video') return fail('Videos have no catalogue match to remove', 'invalid');
      if (queueName === 'stremio') {
        delete item.mediaId;
        delete item.mediaData;
        return ok();
      }
      unlinkReading(item);
      if (item.originalTitle) {
        delete (await tx.get('links'))[item.originalTitle];
        for (const other of await tx.get('reading')) {
          if (other.originalTitle === item.originalTitle && other.send?.state !== 'sending') unlinkReading(other);
        }
      }
      return ok();
    });
  }

  /** Change what a Stremio item is logged as; a match of another type is dropped. */
  async function setLogType(itemId: string, logType: WatchLogType): Promise<Reply> {
    return transact<Reply>(async (tx) => {
      const found = await editable(tx, 'stremio', itemId);
      if (isFailure(found)) return found;
      const item = found as QueuedStremioLog;
      const linkedType = normalizeLogType((item.mediaData as any)?.type, normalizeLogType(item.logType));
      item.logType = normalizeLogType(logType);
      if (linkedType !== item.logType) {
        delete item.mediaId;
        delete item.mediaData;
      }
      return ok();
    });
  }

  /* ── Removing, with undo ─────────────────────────────────────────────────── */

  const newUndoEntry = (): UndoEntry => ({ token: deps.newId(), at: deps.now(), items: [], history: [], consumed: [], processed: [] });

  async function pushUndo(tx: Tx, entry: UndoEntry): Promise<void> {
    const kept = (await tx.get('undo')).filter((e) => deps.now() - e.at <= UNDO_TTL_MS);
    await tx.set('undo', [...kept, entry].slice(-UNDO_LIMIT));
  }

  /** Remove whole items or some of their sessions, recording how to undo it. */
  async function removeTargets(tx: Tx, targets: RemoveTarget[], entry: UndoEntry): Promise<{ removed: number; busy: number }> {
    const consumed = await tx.get('consumed');
    const at = deps.now();
    let removed = 0;
    let skipped = 0;
    for (const target of targets) {
      const queue = await tx.queue(target.queue);
      const index = queue.findIndex((i) => i.id === target.itemId);
      if (index === -1) continue;
      const item = queue[index] as any;
      if (item.send?.state === 'sending') {
        skipped++;
        continue;
      }
      const sessions: QueueSession[] = item.sessions ?? [];
      const gone = target.sessionIds ? sessions.filter((s) => target.sessionIds!.includes(s.id)) : sessions;
      if (target.sessionIds && gone.length === 0) continue;
      const whole = !target.sessionIds || gone.length === sessions.length;
      entry.items.push({ queue: target.queue, index, item: clone(item), sessionIds: whole ? null : gone.map((s) => s.id) });

      for (const session of gone) {
        consumed[session.id] = { reason: 'removed', ...sessionValues(session), at };
        entry.consumed.push(session.id);
      }

      if (target.queue === 'reading' && item.originalTitle) {
        const history = await tx.get('history');
        const rows = history[item.originalTitle];
        if (rows) {
          const ids = new Set(gone.map((s) => s.id));
          for (const row of rows.filter((r) => ids.has(r.id))) entry.history.push({ bookKey: item.originalTitle, row });
          history[item.originalTitle] = rows.filter((r) => !ids.has(r.id));
          if (history[item.originalTitle].length === 0) delete history[item.originalTitle];
        }
      }

      if (target.queue === 'stremio') {
        const processed = await tx.get('processed');
        const ids = [...gone.map((s) => s.traktHistoryId), ...(whole ? [item.traktHistoryId, ...(item.traktHistoryIds ?? [])] : [])];
        for (const id of ids) {
          if (id && !processed.includes(String(id))) {
            processed.push(String(id));
            entry.processed.push(String(id));
          }
        }
        if (processed.length > 5000) await tx.set('processed', processed.slice(-5000));
      }

      removed++;
      if (whole) {
        queue.splice(index, 1);
        continue;
      }
      normalizeAdjust(item, target.queue);
      item.sessions = sessions.filter((s) => !gone.includes(s));
      trimAdjust(item);
      const group = item.send?.group;
      if (group) {
        group.sessionIds = group.sessionIds.filter((id: string) => !gone.some((s) => s.id === id));
        if (group.sessionIds.length === 0) delete item.send.group;
      }
      writeTotals(item, target.queue);
    }
    return { removed, busy: skipped };
  }

  async function remove(targets: RemoveTarget[]): Promise<Reply<{ undoToken: string; removed: number }>> {
    return transact<Reply<{ undoToken: string; removed: number }>>(async (tx) => {
      const entry = newUndoEntry();
      const result = await removeTargets(tx, targets, entry);
      if (result.removed === 0 && result.busy > 0) return busy();
      if (entry.items.length > 0) await pushUndo(tx, entry);
      return ok({ undoToken: entry.token, removed: result.removed });
    });
  }

  const removeSessions = (queue: QueueName, itemId: string, sessionIds: string[]) =>
    remove([{ queue, itemId, sessionIds }]);

  const removeItems = (items: ItemRef[]) => remove(items.map((i) => ({ queue: i.queue, itemId: i.itemId, sessionIds: null })));

  async function clear(queues: QueueName[]) {
    const targets: RemoveTarget[] = [];
    for (const queue of queues) {
      for (const item of (await STORES[queue].getValue()) as AnyQueueItem[]) targets.push({ queue, itemId: item.id, sessionIds: null });
    }
    return remove(targets);
  }

  async function undo(token: string): Promise<Reply> {
    return transact<Reply>(async (tx) => {
      const stack = (await tx.get('undo')).filter((e) => deps.now() - e.at <= UNDO_TTL_MS);
      const entry = stack.find((e) => e.token === token);
      if (!entry) return fail('Nothing left to undo', 'not-found');

      // Backwards, so each index is the one the item had when it was removed.
      for (const record of [...entry.items].reverse()) {
        const queue = await tx.queue(record.queue);
        const before = record.item;
        const removed = new Set(record.sessionIds ?? (before.sessions ?? []).map((s: QueueSession) => s.id));
        const current = (queue.find((i) => i.id === before.id) ?? queue.find((i) => sameWork(record.queue, i, before))) as any;
        if (!current) {
          const restored = clone(before);
          // A send that was waiting is not started again by an undo.
          if (restored.send && restored.send.state !== 'failed') delete restored.send;
          // The card is gone: what this removal left on it may have been sent
          // since, so only what it took comes back, without the old hand edit.
          if (record.sessionIds && (restored.sessions ?? []).some((s: QueueSession) => !removed.has(s.id))) {
            restored.sessions = restored.sessions.filter((s: QueueSession) => removed.has(s.id));
            delete restored.adjust;
            delete restored.send;
            writeTotals(restored, record.queue);
          }
          queue.splice(Math.min(record.index, queue.length), 0, restored);
          continue;
        }
        normalizeAdjust(current, record.queue);
        const back = (before.sessions ?? []).filter(
          (s: QueueSession) => removed.has(s.id) && !current.sessions.some((c: QueueSession) => c.id === s.id),
        );
        current.sessions = [...back, ...current.sessions].sort((a, b) => Date.parse(a.date) - Date.parse(b.date));
        if (current.id === before.id) {
          if (before.adjust) current.adjust = clone(before.adjust);
          else delete current.adjust;
        }
        writeTotals(current, record.queue);
      }

      const history = await tx.get('history');
      for (const { bookKey, row } of entry.history) {
        const rows = history[bookKey] ?? [];
        if (!rows.some((r) => r.id === row.id)) history[bookKey] = [...rows, row].sort((a, b) => Date.parse(a.date) - Date.parse(b.date));
      }
      const consumed = await tx.get('consumed');
      for (const id of entry.consumed) {
        if (consumed[id]?.reason === 'removed') delete consumed[id];
      }
      if (entry.processed.length > 0) {
        const processed = await tx.get('processed');
        await tx.set('processed', processed.filter((id) => !entry.processed.includes(id)));
      }
      await tx.set('undo', stack.filter((e) => e.token !== token));
      return ok();
    });
  }

  /* ── Books ───────────────────────────────────────────────────────────────── */

  async function bookLink(bookKey: string, media: BookMedia, volume?: number): Promise<Reply> {
    const entry = toLink(media);
    if (!entry || !realId(entry.mediaId)) return fail('Invalid media entry', 'invalid');
    return transact<Reply>(async (tx) => {
      const links = await tx.get('links');
      const book: TTULinkedBook = { ...entry, volume: Math.max(1, Math.round(volume ?? links[bookKey]?.volume ?? 1)) };
      links[bookKey] = book;
      for (const item of await tx.get('reading')) {
        if (item.originalTitle !== bookKey || item.send?.state === 'sending') continue;
        // A manga series keeps each item's own volume.
        const keep = item.mediaType === 'manga' || book.mediaData.type === 'manga' ? item.volume : undefined;
        applyLink(item, book, keep);
      }
      return ok();
    });
  }

  async function bookUnlink(bookKey: string): Promise<Reply> {
    return transact<Reply>(async (tx) => {
      delete (await tx.get('links'))[bookKey];
      for (const item of await tx.get('reading')) {
        if (item.originalTitle === bookKey && item.send?.state !== 'sending') unlinkReading(item);
      }
      return ok();
    });
  }

  async function bookSetVolume(bookKey: string, volume: number): Promise<Reply> {
    const next = Math.max(1, Math.round(volume));
    return transact<Reply>(async (tx) => {
      const link = (await tx.get('links'))[bookKey];
      if (link) link.volume = next;
      const items = (await tx.get('reading')).filter((i) => i.originalTitle === bookKey && i.send?.state !== 'sending');
      // Volumes of a manga series are separate items: only the latest one changes.
      const latest = items.filter((i) => i.mediaType === 'manga')
        .sort((a, b) => Date.parse(b.sessions?.at(-1)?.date ?? b.date) - Date.parse(a.sessions?.at(-1)?.date ?? a.date))[0];
      for (const item of items) {
        if (item.mediaType === 'manga' && item !== latest) continue;
        item.volume = next;
        item.edited = { ...item.edited, volume: true };
      }
      return ok();
    });
  }

  async function historyDelete(bookKey: string, sessionId: string): Promise<Reply<{ undoToken: string }>> {
    return transact<Reply<{ undoToken: string }>>(async (tx) => {
      const queue = await tx.get('reading');
      const item = queue.find((q) => q.sessions?.some((s) => s.id === sessionId));
      if (item?.send?.state === 'sending') return busy();

      const entry = newUndoEntry();
      const history = await tx.get('history');
      const rows = history[bookKey] ?? [];
      const row = rows.find((r) => r.id === sessionId);
      if (row) {
        entry.history.push({ bookKey, row });
        history[bookKey] = rows.filter((r) => r.id !== sessionId);
        if (history[bookKey].length === 0) delete history[bookKey];
      }
      if (item) await removeTargets(tx, [{ queue: 'reading', itemId: item.id, sessionIds: [sessionId] }], entry);
      else {
        const consumed = await tx.get('consumed');
        consumed[sessionId] = {
          reason: 'removed',
          secs: Math.round((row?.timeMs ?? 0) / 1000),
          chars: row?.chars ?? 0,
          pages: 0,
          at: deps.now(),
        };
        entry.consumed.push(sessionId);
      }
      await pushUndo(tx, entry);
      return ok({ undoToken: entry.token });
    });
  }

  return {
    upsertVideo,
    upsertReading,
    endSession,
    send,
    logDirect,
    submitLegacy,
    editItem,
    editSession,
    link,
    unlink,
    setLogType,
    removeSessions,
    removeItems,
    clear,
    undo,
    bookLink,
    bookUnlink,
    bookSetVolume,
    historyDelete,
    tabClosed,
    sendIdle,
    resumePending,
    endOfDay,
    needsRetryAlarm,
  };
}

export type QueueService = ReturnType<typeof createQueueService>;
