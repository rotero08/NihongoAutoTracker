/**
 * ── Message Host ─────────────────────────────────────────────────────────────
 *
 * Answers the protocol requests (lib/messaging/protocol) with the queue service
 * and the background's lookups. Content-script input is validated here.
 * Background only.
 */

import type { MediaSearchResult } from '../api/nihongotracker';
import {
  checkContentRequest,
  isProtocolAction,
  type ErrorCode,
  type Failure,
  type Request,
  type SearchMediaType,
  type SenderKind,
} from '../messaging/protocol';
import { findDescriptor } from '../reading/readers';
import { setSiteRule } from '../sites/rules';
import { configStorage } from '../storage/config';
import { addDebugLog } from '../storage/debug';
import { executeQueueTransaction } from '../storage/queues';
import { directSendEnabled, type TrackerConfig } from '../types';
import type { QueueService } from './service';

export interface HostExtras {
  search(mediaType: SearchMediaType, query: string): Promise<MediaSearchResult[]>;
  mediaHistory(mediaId: string, force: boolean): Promise<{ logs: any[]; fetchedAt: number; stale?: boolean }>;
  playlist(url: string): Promise<any>;
  videoInfo(url: string): Promise<any>;
  importTrakt(): Promise<unknown>;
}

export interface Sender {
  kind: SenderKind;
  tabId?: number;
}

const fail = (error: string, code?: ErrorCode, status?: number): Failure => ({ ok: false, error, code, status });

function failureOf(err: unknown): Failure {
  const status = (err as { status?: number })?.status;
  const error = err instanceof Error ? err.message : String(err);
  const code: ErrorCode | undefined =
    status === 401 || status === 403 ? 'auth' : status === undefined && /network|fetch|timed out/i.test(error) ? 'network' : undefined;
  return fail(error, code, status);
}

/** Read-modify-write of the configuration, one change at a time. */
export async function updateConfig(change: (cfg: TrackerConfig) => TrackerConfig): Promise<void> {
  await executeQueueTransaction(async () => {
    const current = (await configStorage.getValue()) ?? {};
    const next = change(JSON.parse(JSON.stringify(current)) as TrackerConfig);
    if (JSON.stringify(next) !== JSON.stringify(current)) await configStorage.setValue(next);
  });
}

export function createMessageHost(service: QueueService, extras: HostExtras) {
  async function dispatch(request: Request, from: Sender): Promise<any> {
    const fromPage = from.kind !== 'content';
    switch (request.action) {
      case 'QUEUE_UPSERT':
        return request.queue === 'video'
          ? service.upsertVideo(request.session, from.tabId)
          : service.upsertReading(request.session);
      case 'QUEUE_END_SESSION':
        return { ok: true, ...(await service.endSession(request.queue, request.sessionId, request.send)) };
      case 'QUEUE_SEND': {
        if (!fromPage && !directSendEnabled(await configStorage.getValue())) {
          return fail('Direct Send is turned off', 'disabled');
        }
        // A send from a content script is a reader's Direct Send.
        const result = await service.send(request.targets, { auto: fromPage && request.auto === true, direct: !fromPage, tabId: from.tabId });
        return { ok: true, ...result };
      }
      case 'LOG_DIRECT':
        return service.logDirect(request.log, request.key, request.consume, from.tabId);
      case 'QUEUE_EDIT_ITEM':
        return service.editItem(request.queue, request.itemId, request.patch);
      case 'QUEUE_EDIT_SESSION':
        return service.editSession(request.queue, request.itemId, request.sessionId, request.patch);
      case 'QUEUE_LINK':
        return service.link(request.queue, request.itemId, request.fields);
      case 'QUEUE_UNLINK':
        return service.unlink(request.queue, request.itemId);
      case 'QUEUE_SET_LOG_TYPE':
        return service.setLogType(request.itemId, request.logType);
      case 'QUEUE_REMOVE_SESSIONS':
        return service.removeSessions(request.queue, request.itemId, request.sessionIds);
      case 'QUEUE_REMOVE_ITEMS':
        return service.removeItems(request.items);
      case 'QUEUE_CLEAR':
        return service.clear(request.queues);
      case 'QUEUE_UNDO':
        return service.undo(request.token);
      case 'BOOK_LINK':
        return service.bookLink(request.bookKey, request.media, request.volume);
      case 'BOOK_UNLINK':
        return service.bookUnlink(request.bookKey);
      case 'BOOK_SET_VOLUME':
        return service.bookSetVolume(request.bookKey, request.volume);
      case 'HISTORY_DELETE':
        return service.historyDelete(request.bookKey, request.sessionId);
      case 'NT_SEARCH':
        return { ok: true, results: await extras.search(request.mediaType, request.query) };
      case 'NT_MEDIA_HISTORY':
        return { ok: true, ...(await extras.mediaHistory(request.mediaId, request.force === true)) };
      case 'NT_PLAYLIST':
        return { ok: true, data: await extras.playlist(request.url) };
      case 'NT_VIDEO_INFO':
        return { ok: true, data: await extras.videoInfo(request.url) };
      case 'CONFIG_PATCH':
        await updateConfig((cfg) => {
          const next = cfg as Record<string, unknown>;
          for (const [key, value] of Object.entries(request.patch)) {
            if (value === null) delete next[key];
            else next[key] = value;
          }
          return cfg;
        });
        return { ok: true };
      case 'SITE_RULE_SET':
        await updateConfig((cfg) => ({ ...cfg, ...setSiteRule(cfg, request.hostname, request.rule) }));
        return { ok: true };
      case 'CHANNEL_RULE_SET':
        await updateConfig((cfg) => {
          const rules = { ...(cfg.channelRules ?? {}) };
          if (request.rule === null) delete rules[request.channelKey];
          else rules[request.channelKey] = { rule: request.rule, name: request.name };
          return { ...cfg, channelRules: rules };
        });
        return { ok: true };
      case 'READER_SITE_SET': {
        const host = String(request.host ?? '').trim().toLowerCase();
        if (!/^[a-z0-9.\-_[\]:]{1,255}$/.test(host)) return fail('Invalid site', 'invalid');
        if (request.readerId !== null && !findDescriptor(request.readerId)?.selfHosted) return fail('Unknown reader', 'invalid');
        await updateConfig((cfg) => {
          const sites = (cfg.readerSites ?? []).filter((s) => s.host !== host);
          if (request.readerId !== null) sites.push({ host, readerId: request.readerId });
          return { ...cfg, readerSites: sites };
        });
        return { ok: true };
      }
      case 'TRAKT_IMPORT':
        return { ok: true, result: await extras.importTrakt() };
      case 'SUBMIT_LOG': {
        const type = (request.payload as { type?: unknown })?.type;
        if (!fromPage && type !== 'video' && !directSendEnabled(await configStorage.getValue())) {
          return fail('Direct Send is turned off', 'disabled');
        }
        return service.submitLegacy(request.payload, request.silent === true, from.tabId);
      }
      default:
        return fail('Unknown request', 'invalid');
    }
  }

  return {
    async handle(message: unknown, from: Sender = { kind: 'background' }): Promise<any> {
      let request = message as Request;
      if (from.kind === 'content') {
        const checked = checkContentRequest(message);
        if ('error' in checked) return fail(checked.error, 'invalid');
        request = checked.request;
      } else if (!isProtocolAction(request?.action)) {
        return fail('Unknown request', 'invalid');
      }
      try {
        return await dispatch(request, from);
      } catch (err) {
        await addDebugLog('ERROR', 'Background', `Request "${request.action}" failed`, err);
        return failureOf(err);
      }
    },
  };
}
