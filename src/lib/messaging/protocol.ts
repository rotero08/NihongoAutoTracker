/**
 * ── Message Protocol ─────────────────────────────────────────────────────────
 *
 * The requests the background answers, their replies, who may send each one and
 * the limits content-script input is held to. Pure, so every bundle can use it;
 * send requests with `bg` from ./client.
 */

import type { MediaSearchResult } from '../api/nihongotracker';
import type { NtHistoryLog } from '../nt/reads';
import type { ReaderId } from '../reading/types';
import type {
  QueueName,
  ReadingMediaType,
  TrackerConfig,
  TTULinkedBook,
  VideoMediaData,
  WatchLogType,
} from '../types';

/* ── Replies ──────────────────────────────────────────────────────────────── */

export type ErrorCode = 'busy' | 'not-found' | 'disabled' | 'auth' | 'network' | 'invalid';

export interface Failure {
  ok: false;
  error: string;
  status?: number;
  code?: ErrorCode;
}

export type Reply<T = unknown> = ({ ok: true } & T) | Failure;

/* ── Inputs ───────────────────────────────────────────────────────────────── */

export interface VideoSessionInput {
  sessionId: string;
  secs: number;
  date: string;
  url: string;
  title: string;
  channelName: string;
  channelId?: string;
  mediaData?: VideoMediaData;
  autoSend?: boolean;
}

export interface ReadingSessionInput {
  sessionId: string;
  secs: number;
  chars: number;
  pages?: number;
  date: string;
  bookKey: string;
  title: string;
  volume?: number;
  mediaType: ReadingMediaType;
  readerName: string;
}

export type DirectLog =
  | {
      kind: 'video';
      url: string;
      title: string;
      channelName: string;
      channelId?: string;
      minutes: number;
      date: string;
      playlistBatch?: { id: string; title: string };
    }
  | { kind: 'web'; title: string; url: string; chars: number; minutes: number; date: string };

/** Queued video sessions that a direct log covers. */
export interface Consume {
  queue: 'video';
  sessionIds: string[];
  /** The item's video URL. */
  itemKey?: string;
  /** Also drop the earlier sessions of that video. */
  clearItem?: boolean;
}

export interface ItemRef {
  queue: QueueName;
  itemId: string;
}

export interface SendTarget extends ItemRef {
  sessionId?: string;
}

export interface ItemPatch {
  title?: string;
  description?: string;
  contentTitleNative?: string;
  /** Seconds for reading items, minutes for video and Stremio ones. */
  time?: number;
  chars?: number;
  pages?: number;
  volume?: number;
  episodes?: number;
  date?: string;
}

export interface SessionPatch {
  mins?: number;
  chars?: number;
  date?: string;
  season?: number;
  episode?: number;
}

/** What `BOOK_LINK` accepts: a search result, or an already built link. */
export type BookMedia = MediaSearchResult | Pick<TTULinkedBook, 'mediaId' | 'mediaData'>;

export type SearchMediaType = ReadingMediaType | 'anime' | 'movie' | 'tv show';

export type ChannelRuleValue = 'always' | 'never' | null;

export type SiteRuleValue = 'auto' | 'allow' | 'skip';

/** Config keys to set; `null` removes a key. */
export type ConfigPatch = { [K in keyof TrackerConfig]?: TrackerConfig[K] | null };

/* ── Requests ─────────────────────────────────────────────────────────────── */

export type Request =
  | { action: 'QUEUE_UPSERT'; queue: 'video'; session: VideoSessionInput }
  | { action: 'QUEUE_UPSERT'; queue: 'reading'; session: ReadingSessionInput }
  | { action: 'QUEUE_END_SESSION'; queue: 'video' | 'reading'; sessionId: string; send: boolean }
  | { action: 'QUEUE_SEND'; targets: SendTarget[]; source?: 'reader-direct'; auto?: boolean }
  | { action: 'LOG_DIRECT'; log: DirectLog; key: string; consume?: Consume }
  | { action: 'QUEUE_EDIT_ITEM'; queue: QueueName; itemId: string; patch: ItemPatch }
  | { action: 'QUEUE_EDIT_SESSION'; queue: QueueName; itemId: string; sessionId: string; patch: SessionPatch }
  | { action: 'QUEUE_LINK'; queue: QueueName; itemId: string; fields: Record<string, unknown> }
  | { action: 'QUEUE_UNLINK'; queue: QueueName; itemId: string; fields?: Record<string, unknown> }
  | { action: 'QUEUE_SET_LOG_TYPE'; itemId: string; logType: WatchLogType }
  | { action: 'QUEUE_REMOVE_SESSIONS'; queue: QueueName; itemId: string; sessionIds: string[] }
  | { action: 'QUEUE_REMOVE_ITEMS'; items: ItemRef[] }
  | { action: 'QUEUE_CLEAR'; queues: QueueName[] }
  | { action: 'QUEUE_UNDO'; token: string }
  | { action: 'BOOK_LINK'; bookKey: string; media: BookMedia; volume?: number }
  | { action: 'BOOK_UNLINK'; bookKey: string }
  | { action: 'BOOK_SET_VOLUME'; bookKey: string; volume: number }
  | { action: 'HISTORY_DELETE'; bookKey: string; sessionId: string }
  | { action: 'NT_SEARCH'; mediaType: SearchMediaType; query: string }
  | { action: 'NT_MEDIA_HISTORY'; mediaId: string; force?: boolean }
  | { action: 'NT_PLAYLIST'; url: string }
  | { action: 'NT_VIDEO_INFO'; url: string }
  | { action: 'CONFIG_PATCH'; patch: ConfigPatch }
  | { action: 'SITE_RULE_SET'; hostname: string; rule: SiteRuleValue }
  | { action: 'CHANNEL_RULE_SET'; channelKey: string; name?: string; rule: ChannelRuleValue }
  | { action: 'READER_SITE_SET'; host: string; readerId: ReaderId | null }
  | { action: 'TRAKT_IMPORT' }
  | { action: 'SUBMIT_LOG'; payload: Record<string, unknown>; silent?: boolean };

export type Action = Request['action'];

export type UpsertReply =
  | { status: 'saved'; itemId: string }
  | { status: 'sealed'; counted: { secs: number; chars: number; pages: number } }
  | { status: 'removed' };

export interface SendReply {
  sent: number;
  failed: number;
  skipped: number;
  errors: string[];
  status?: number;
}

export interface LogDirectReplyFields {
  logged: boolean;
  /** Not sent: kept in the queue and retried. */
  queued: boolean;
  duplicate?: boolean;
  error?: string;
  status?: number;
}

export interface ReplyMap {
  QUEUE_UPSERT: UpsertReply;
  QUEUE_END_SESSION: { sent: boolean };
  QUEUE_SEND: SendReply;
  LOG_DIRECT: LogDirectReplyFields;
  QUEUE_EDIT_ITEM: unknown;
  QUEUE_EDIT_SESSION: unknown;
  QUEUE_LINK: unknown;
  QUEUE_UNLINK: unknown;
  QUEUE_SET_LOG_TYPE: unknown;
  QUEUE_REMOVE_SESSIONS: { undoToken: string };
  QUEUE_REMOVE_ITEMS: { undoToken: string };
  QUEUE_CLEAR: { undoToken: string; removed: number };
  QUEUE_UNDO: unknown;
  BOOK_LINK: unknown;
  BOOK_UNLINK: unknown;
  BOOK_SET_VOLUME: unknown;
  HISTORY_DELETE: { undoToken: string };
  NT_SEARCH: { results: MediaSearchResult[] };
  NT_MEDIA_HISTORY: { logs: NtHistoryLog[]; fetchedAt: number; stale?: boolean };
  NT_PLAYLIST: { data: any };
  NT_VIDEO_INFO: { data: any };
  CONFIG_PATCH: unknown;
  SITE_RULE_SET: unknown;
  CHANNEL_RULE_SET: unknown;
  READER_SITE_SET: unknown;
  TRAKT_IMPORT: { result: any };
  SUBMIT_LOG: { success: true; status?: number };
}

export type ReplyFor<R extends Request> = Reply<ReplyMap[R['action']]>;

/* ── Senders ──────────────────────────────────────────────────────────────── */

export type SenderKind = 'page' | 'content' | 'background';

/** Every action of this protocol, and whether a content script may send it. */
export const ACTIONS: Record<Action, { content: boolean }> = {
  QUEUE_UPSERT: { content: true },
  QUEUE_END_SESSION: { content: true },
  // Reading items only, and only with Direct Send enabled (checked by the handler).
  QUEUE_SEND: { content: true },
  LOG_DIRECT: { content: true },
  QUEUE_EDIT_ITEM: { content: false },
  QUEUE_EDIT_SESSION: { content: false },
  QUEUE_LINK: { content: false },
  QUEUE_UNLINK: { content: false },
  QUEUE_SET_LOG_TYPE: { content: false },
  QUEUE_REMOVE_SESSIONS: { content: false },
  QUEUE_REMOVE_ITEMS: { content: false },
  QUEUE_CLEAR: { content: false },
  QUEUE_UNDO: { content: true },
  BOOK_LINK: { content: true },
  BOOK_UNLINK: { content: true },
  BOOK_SET_VOLUME: { content: true },
  HISTORY_DELETE: { content: true },
  NT_SEARCH: { content: true },
  NT_MEDIA_HISTORY: { content: true },
  NT_PLAYLIST: { content: true },
  NT_VIDEO_INFO: { content: true },
  // `showTotalInBadge` only (checked by `checkContentRequest`).
  CONFIG_PATCH: { content: true },
  SITE_RULE_SET: { content: true },
  CHANNEL_RULE_SET: { content: true },
  READER_SITE_SET: { content: false },
  TRAKT_IMPORT: { content: false },
  SUBMIT_LOG: { content: true },
};

export const isProtocolAction = (action: unknown): action is Action =>
  typeof action === 'string' && Object.prototype.hasOwnProperty.call(ACTIONS, action);

/** Who sent a runtime message. Extension pages (also when opened in a tab) come first. */
export function senderKind(sender: { url?: string; tab?: unknown } | undefined, extensionBaseUrl: string): SenderKind | 'unknown' {
  if (sender?.url && sender.url.startsWith(extensionBaseUrl)) return 'page';
  if (sender?.tab) return 'content';
  return 'unknown';
}

/* ── Input limits ─────────────────────────────────────────────────────────── */

export const LIMITS = {
  minutes: 100_000,
  secs: 6_000_000,
  chars: 10_000_000,
  pages: 100_000,
  volume: 100_000,
  description: 2000,
  title: 500,
  bookKey: 1000,
  url: 4096,
} as const;

/** Session ids: UUIDs, or `stremio:<history id>:session` for imported entries. */
export const isSessionId = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9._:-]{1,120}$/.test(value);

/** Idempotency keys as the server accepts them. */
export const isLogKey = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9._:-]{1,128}$/.test(value);

const isObject = (value: unknown): value is Record<string, any> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

class Invalid extends Error {}

function number(value: unknown, max: number, name: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > max) {
    throw new Invalid(`Invalid ${name}`);
  }
  return value;
}

function isoDate(value: unknown): string {
  const date = new Date(typeof value === 'string' ? value : Number.NaN);
  const year = date.getUTCFullYear();
  if (Number.isNaN(date.getTime()) || year < 1970 || year > 2100) throw new Invalid('Invalid date');
  return date.toISOString();
}

function text(value: unknown, max: number, name: string, required = false): string {
  if (typeof value !== 'string') {
    if (required) throw new Invalid(`Missing ${name}`);
    return '';
  }
  if (required && !value.trim()) throw new Invalid(`Missing ${name}`);
  return value.slice(0, max);
}

const optionalText = (value: unknown, max: number): string | undefined =>
  typeof value === 'string' && value ? value.slice(0, max) : undefined;

function id(value: unknown, name = 'id'): string {
  if (!isSessionId(value)) throw new Invalid(`Invalid ${name}`);
  return value;
}

/** A queue item id: ours are UUIDs or `stremio:<history id>`; older ones may differ. */
const itemIdOf = (value: unknown): string => text(value, 200, 'item id', true);

function webUrl(value: unknown): string {
  const url = text(value, LIMITS.url, 'URL', true);
  if (!/^(?:https?|file):/i.test(url)) throw new Invalid('Invalid URL');
  return url;
}

const READING_TYPES: readonly ReadingMediaType[] = ['light-novel', 'manga', 'vn', 'reading'];

function readingType(value: unknown): ReadingMediaType {
  if (!READING_TYPES.includes(value as ReadingMediaType)) throw new Invalid('Invalid media type');
  return value as ReadingMediaType;
}

function channelMedia(value: unknown): VideoMediaData | undefined {
  if (!isObject(value)) return undefined;
  const media: Record<string, string> = {};
  for (const [key, max] of [['channelId', 100], ['channelTitle', 300], ['channelImage', LIMITS.url], ['channelDescription', LIMITS.description]] as const) {
    const field = optionalText(value[key], max);
    if (field) media[key] = field;
  }
  return media as unknown as VideoMediaData;
}

function videoSession(raw: unknown): VideoSessionInput {
  if (!isObject(raw)) throw new Invalid('Missing session');
  return {
    sessionId: id(raw.sessionId, 'session id'),
    secs: number(raw.secs, LIMITS.secs, 'time'),
    date: isoDate(raw.date),
    url: webUrl(raw.url),
    title: text(raw.title, LIMITS.description, 'title'),
    channelName: text(raw.channelName, LIMITS.title, 'channel name'),
    channelId: optionalText(raw.channelId, 100),
    mediaData: channelMedia(raw.mediaData),
    autoSend: raw.autoSend === true,
  };
}

function readingSession(raw: unknown): ReadingSessionInput {
  if (!isObject(raw)) throw new Invalid('Missing session');
  return {
    sessionId: id(raw.sessionId, 'session id'),
    secs: number(raw.secs, LIMITS.secs, 'time'),
    chars: number(raw.chars, LIMITS.chars, 'character count'),
    pages: raw.pages === undefined ? undefined : number(raw.pages, LIMITS.pages, 'page count'),
    date: isoDate(raw.date),
    bookKey: text(raw.bookKey, LIMITS.bookKey, 'book', true),
    title: text(raw.title, LIMITS.title, 'title'),
    volume: raw.volume === undefined ? undefined : number(raw.volume, LIMITS.volume, 'volume'),
    mediaType: readingType(raw.mediaType),
    readerName: text(raw.readerName, 100, 'reader name'),
  };
}

function directLog(raw: unknown): DirectLog {
  if (!isObject(raw)) throw new Invalid('Missing log');
  const shared = {
    url: webUrl(raw.url),
    title: text(raw.title, LIMITS.description, 'title'),
    minutes: number(raw.minutes, LIMITS.minutes, 'time'),
    date: isoDate(raw.date),
  };
  if (raw.kind === 'web') return { kind: 'web', ...shared, chars: number(raw.chars, LIMITS.chars, 'character count') };
  if (raw.kind !== 'video') throw new Invalid('Invalid log');
  const batch = isObject(raw.playlistBatch) ? raw.playlistBatch : undefined;
  return {
    kind: 'video',
    ...shared,
    channelName: text(raw.channelName, LIMITS.title, 'channel name'),
    channelId: optionalText(raw.channelId, 100),
    playlistBatch: batch
      ? { id: text(batch.id, 100, 'playlist id', true), title: text(batch.title, LIMITS.title, 'playlist title') }
      : undefined,
  };
}

function consume(raw: unknown): Consume | undefined {
  if (raw === undefined) return undefined;
  if (!isObject(raw) || raw.queue !== 'video' || !Array.isArray(raw.sessionIds) || raw.sessionIds.length > 100) {
    throw new Invalid('Invalid request');
  }
  return {
    queue: 'video',
    sessionIds: raw.sessionIds.map((s: unknown) => id(s, 'session id')),
    itemKey: optionalText(raw.itemKey, LIMITS.url),
    clearItem: raw.clearItem === true,
  };
}

function bookMedia(raw: unknown): BookMedia {
  if (!isObject(raw)) throw new Invalid('Missing media');
  const mediaId = String(raw.mediaId ?? raw.contentId ?? '');
  if (!/^[A-Za-z0-9._-]{1,64}$/.test(mediaId)) throw new Invalid('Invalid media id');
  if (JSON.stringify(raw).length > 20_000) throw new Invalid('Media entry too large');
  return raw as unknown as BookMedia;
}

/**
 * Validated copy of a request from a content script (strings cut to length,
 * numbers range-checked), or why it is refused.
 */
export function checkContentRequest(message: unknown): { request: Request } | { error: string } {
  if (!isObject(message) || !isProtocolAction(message.action)) return { error: 'Unknown request' };
  if (!ACTIONS[message.action].content) return { error: 'Not allowed from a web page' };
  const m = message as Record<string, any>;
  try {
    switch (message.action) {
      case 'QUEUE_UPSERT':
        if (m.queue === 'video') return { request: { action: 'QUEUE_UPSERT', queue: 'video', session: videoSession(m.session) } };
        if (m.queue === 'reading') return { request: { action: 'QUEUE_UPSERT', queue: 'reading', session: readingSession(m.session) } };
        throw new Invalid('Invalid queue');
      case 'QUEUE_END_SESSION': {
        if (m.queue !== 'video' && m.queue !== 'reading') throw new Invalid('Invalid queue');
        return { request: { action: 'QUEUE_END_SESSION', queue: m.queue, sessionId: id(m.sessionId, 'session id'), send: m.send === true } };
      }
      case 'QUEUE_SEND': {
        if (!Array.isArray(m.targets) || m.targets.length === 0 || m.targets.length > 20) throw new Invalid('Invalid request');
        const targets = m.targets.map((t: unknown): SendTarget => {
          if (!isObject(t) || t.queue !== 'reading') throw new Invalid('Only reading logs can be sent from a page');
          return { queue: 'reading', itemId: itemIdOf(t.itemId), sessionId: t.sessionId === undefined ? undefined : id(t.sessionId, 'session id') };
        });
        return { request: { action: 'QUEUE_SEND', targets, source: m.source === 'reader-direct' ? 'reader-direct' : undefined } };
      }
      case 'LOG_DIRECT': {
        if (!isLogKey(m.key)) throw new Invalid('Invalid key');
        return { request: { action: 'LOG_DIRECT', log: directLog(m.log), key: m.key, consume: consume(m.consume) } };
      }
      case 'QUEUE_UNDO':
        return { request: { action: 'QUEUE_UNDO', token: id(m.token, 'token') } };
      case 'BOOK_LINK':
        return {
          request: {
            action: 'BOOK_LINK',
            bookKey: text(m.bookKey, LIMITS.bookKey, 'book', true),
            media: bookMedia(m.media),
            volume: m.volume === undefined ? undefined : number(m.volume, LIMITS.volume, 'volume'),
          },
        };
      case 'BOOK_UNLINK':
        return { request: { action: 'BOOK_UNLINK', bookKey: text(m.bookKey, LIMITS.bookKey, 'book', true) } };
      case 'BOOK_SET_VOLUME':
        return {
          request: {
            action: 'BOOK_SET_VOLUME',
            bookKey: text(m.bookKey, LIMITS.bookKey, 'book', true),
            volume: number(m.volume, LIMITS.volume, 'volume'),
          },
        };
      case 'HISTORY_DELETE':
        return {
          request: { action: 'HISTORY_DELETE', bookKey: text(m.bookKey, LIMITS.bookKey, 'book', true), sessionId: id(m.sessionId, 'session id') },
        };
      case 'NT_SEARCH': {
        if (![...READING_TYPES, 'anime', 'movie', 'tv show'].includes(m.mediaType)) throw new Invalid('Invalid media type');
        return { request: { action: 'NT_SEARCH', mediaType: m.mediaType, query: text(m.query, 200, 'search', true) } };
      }
      case 'NT_MEDIA_HISTORY': {
        if (typeof m.mediaId !== 'string' || !/^[A-Za-z0-9._-]{1,64}$/.test(m.mediaId)) throw new Invalid('Invalid media id');
        return { request: { action: 'NT_MEDIA_HISTORY', mediaId: m.mediaId, force: m.force === true } };
      }
      case 'NT_PLAYLIST':
      case 'NT_VIDEO_INFO':
        return { request: { action: message.action, url: webUrl(m.url) } };
      case 'CONFIG_PATCH': {
        const patch = m.patch;
        if (!isObject(patch) || Object.keys(patch).some((key) => key !== 'showTotalInBadge')) {
          throw new Invalid('Not allowed from a web page');
        }
        const value = patch.showTotalInBadge;
        if (value !== null && typeof value !== 'boolean') throw new Invalid('Invalid setting');
        return { request: { action: 'CONFIG_PATCH', patch: { showTotalInBadge: value } } };
      }
      case 'SITE_RULE_SET': {
        if (!['auto', 'allow', 'skip'].includes(m.rule)) throw new Invalid('Invalid rule');
        return { request: { action: 'SITE_RULE_SET', hostname: text(m.hostname, 253, 'site', true), rule: m.rule } };
      }
      case 'CHANNEL_RULE_SET': {
        if (m.rule !== null && m.rule !== 'always' && m.rule !== 'never') throw new Invalid('Invalid rule');
        return {
          request: {
            action: 'CHANNEL_RULE_SET',
            channelKey: text(m.channelKey, 300, 'channel', true),
            name: optionalText(m.name, 300),
            rule: m.rule,
          },
        };
      }
      case 'SUBMIT_LOG': {
        if (!isObject(m.payload) || JSON.stringify(m.payload).length > 100_000) throw new Invalid('Invalid log');
        const { time, chars, description } = m.payload;
        if (time !== undefined && !(Number(time) >= 0 && Number(time) <= LIMITS.minutes)) throw new Invalid('Invalid time');
        if (chars !== undefined && !(Number(chars) >= 0 && Number(chars) <= LIMITS.chars)) throw new Invalid('Invalid character count');
        const payload = typeof description === 'string'
          ? { ...m.payload, description: description.slice(0, LIMITS.description) }
          : m.payload;
        return { request: { action: 'SUBMIT_LOG', payload, silent: m.silent === true } };
      }
      default:
        return { error: 'Not allowed from a web page' };
    }
  } catch (err) {
    if (err instanceof Invalid) return { error: err.message };
    throw err;
  }
}
