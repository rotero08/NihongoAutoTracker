/**
 * ── Queue Items ──────────────────────────────────────────────────────────────
 *
 * How sessions, book links and direct logs shape queue items. Used by the queue
 * service only.
 */

import type { BookMedia, DirectLog, ReadingSessionInput, VideoSessionInput } from '../messaging/protocol';
import type {
  QueueName,
  QueueSession,
  QueuedReadingLog,
  QueuedVideoLog,
  ReadingMediaData,
  ReadingMediaType,
  SendState,
  TrackerConfig,
  TTUHistorySession,
  TTULinkedBook,
} from '../types';
import { writeTotals } from '../utils/math';
import { parseDocumentTitle } from '../utils/text-parsing';

export const UNMATCHED_READING_ID = 'web-reading';
/** Reader ids prefix the book keys of generic readers (`syosetu:n9669bk`). */
const WORK_KEY_RE = /^(?:ttsu|yatsu|yomiyasu|mokuro|mokuro-html|syosetu|kakuyomu|aozora|satori|pixiv):/;

const clone = <T>(value: T): T => (value === undefined ? value : (JSON.parse(JSON.stringify(value)) as T));

export const realId = (value: unknown): string | undefined => {
  const id = value === undefined || value === null ? '' : String(value);
  return id && id !== UNMATCHED_READING_ID && !id.startsWith('trakt:') ? id : undefined;
};

export const realChannel = (value: unknown): string | undefined => {
  const id = typeof value === 'string' ? value : '';
  return id && id !== 'web-video' ? id : undefined;
};

export const sessionValues = (session: QueueSession) => ({
  secs: Math.max(0, Number(session.secs) || 0),
  chars: Math.max(0, Number(session.chars) || 0),
  pages: Math.max(0, Number(session.pages) || 0),
});

export function readingType(value: unknown): ReadingMediaType | undefined {
  const type = String(value ?? '').toLowerCase().replace(/[_\s]+/g, '-');
  if (type === 'light-novel' || type === 'manga' || type === 'vn' || type === 'reading') return type;
  return type === 'novel' ? 'light-novel' : undefined;
}

/** Sessions of `items` under a key another item already has: the same video, or the same book and volume. */
export function sameWork(queue: QueueName, a: any, b: any): boolean {
  if (queue === 'video') return !!a.contentTitleEnglish && a.contentTitleEnglish === b.contentTitleEnglish;
  if (queue === 'reading') return !!a.originalTitle && a.originalTitle === b.originalTitle && (a.volume ?? 1) === (b.volume ?? 1);
  return a.id === b.id;
}

/* ── Items ────────────────────────────────────────────────────────────────── */

function mergeChannel(
  previous: QueuedVideoLog['mediaData'],
  next: QueuedVideoLog['mediaData'],
  channelId: string,
  channelTitle: string,
): QueuedVideoLog['mediaData'] {
  const media: Record<string, unknown> = { ...(previous ?? {}) };
  for (const [key, value] of Object.entries(next ?? {})) {
    if (value) media[key] = value;
  }
  media.channelId = channelId;
  media.channelTitle = media.channelTitle || channelTitle;
  return media as QueuedVideoLog['mediaData'];
}

export function newVideoItem(id: string, input: VideoSessionInput): QueuedVideoLog {
  return {
    id,
    contentTitleNative: input.channelName,
    contentTitleEnglish: input.url,
    description: input.title,
    time: 0,
    date: input.date,
    private: false,
    tags: [],
    sessions: [],
    channelTitle: input.channelName,
  };
}

export function applyVideo(item: QueuedVideoLog, input: VideoSessionInput): void {
  item.sessions ??= [];
  let session = item.sessions.find((s) => s.id === input.sessionId);
  if (!session) {
    session = { id: input.sessionId, secs: 0, date: input.date };
    item.sessions.push(session);
  } else if (!item.edited?.date) {
    session.date = input.date;
  }
  session.secs = input.secs;
  if (input.autoSend) session.autoSend = true;
  else delete session.autoSend;

  if (input.title && !item.edited?.title && !item.edited?.description) item.description = input.title;
  const channelName = input.channelName || item.channelTitle || item.contentTitleNative;
  item.contentTitleNative = channelName;
  item.channelTitle = channelName;
  const channelId =
    realChannel(input.mediaData?.channelId) ?? realChannel(input.channelId) ?? realChannel(item.channelId) ?? realChannel(item.mediaId);
  if (channelId) item.channelId = channelId;
  item.mediaId = channelId ?? 'web-video';
  item.mediaData = mergeChannel(item.mediaData, input.mediaData, item.mediaId, channelName);
}

export function newReadingItem(id: string, input: ReadingSessionInput, cfg: TrackerConfig): QueuedReadingLog {
  const parsedVolume = parseDocumentTitle(input.bookKey, cfg.titleRegexes).volume;
  const volume = input.volume ?? (WORK_KEY_RE.test(input.bookKey) ? 1 : parsedVolume) ?? 1;
  return {
    id,
    type: 'reading',
    mediaType: input.mediaType,
    contentTitleNative: input.title || input.bookKey,
    contentTitleEnglish: '',
    originalTitle: input.bookKey,
    description: input.title || input.bookKey,
    chars: 0,
    time: 0,
    volume: Math.max(1, volume),
    date: input.date,
    private: false,
    tags: [],
    sessions: [],
    readerName: input.readerName,
  };
}

/** The queued item of a book: by key, else (for titles) by parsed title and volume. */
export function findBook(
  items: QueuedReadingLog[],
  input: ReadingSessionInput,
  link: TTULinkedBook | undefined,
  cfg: TrackerConfig,
): QueuedReadingLog | undefined {
  const manga = input.mediaType === 'manga' && input.volume !== undefined;
  const exact = items.find((q) => q.originalTitle === input.bookKey && (!manga || q.volume === input.volume));
  if (exact || manga || WORK_KEY_RE.test(input.bookKey)) return exact;

  const parsed = parseDocumentTitle(input.bookKey, cfg.titleRegexes);
  const volume = Math.max(1, Number((link ? link.volume : parsed.volume) || 1));
  return items.find((q) => {
    if (q.readerName === 'Web' || (q.mediaType ?? 'light-novel') !== input.mediaType) return false;
    const other = parseDocumentTitle(q.originalTitle || q.contentTitleNative || '', cfg.titleRegexes);
    return other.query === parsed.query && (other.volume || 1) === volume;
  });
}

export function applyReading(item: QueuedReadingLog, input: ReadingSessionInput): void {
  item.sessions ??= [];
  let session = item.sessions.find((s) => s.id === input.sessionId);
  if (!session) {
    session = { id: input.sessionId, secs: 0, chars: 0, date: input.date };
    item.sessions.push(session);
  } else if (!item.edited?.date) {
    session.date = input.date;
  }
  session.secs = input.secs;
  session.chars = input.chars;
  if (input.pages !== undefined) session.pages = input.pages;

  item.originalTitle ||= input.bookKey;
  item.readerName = input.readerName;
  item.mediaType ??= input.mediaType;
  item.contentTitleNative ||= input.title;
  if (!item.volume && input.volume) item.volume = input.volume;
}

/** Tie an item to the media its book is linked to. `volume` keeps a source's own volume. */
export function applyLink(item: QueuedReadingLog, link: TTULinkedBook, volume?: number): void {
  const data: ReadingMediaData = link.mediaData ?? {};
  item.mediaId = String(link.mediaId);
  item.mediaData = data;
  const type = readingType(data.type);
  if (type && type !== 'reading') item.mediaType = type;
  if (!item.edited?.volume) item.volume = Math.max(1, Number(volume ?? link.volume ?? item.volume) || 1);
  if (!item.edited?.title) {
    item.contentTitleNative = data.contentTitleNative || item.contentTitleNative;
    if (data.contentTitleEnglish) item.contentTitleEnglish = data.contentTitleEnglish;
    if (!item.edited?.description) item.description = data.contentTitleNative || item.contentTitleNative;
  }
}

export function unlinkReading(item: QueuedReadingLog): void {
  item.mediaId = UNMATCHED_READING_ID;
  delete item.mediaData;
}

export function toLink(media: BookMedia): { mediaId: string; mediaData: ReadingMediaData } | null {
  const raw = media as Record<string, any>;
  if (raw.mediaData && raw.mediaId !== undefined) return { mediaId: String(raw.mediaId), mediaData: { ...raw.mediaData } };

  const contentId = raw.contentId ?? raw.mediaId;
  if (contentId === undefined || contentId === null || contentId === '') return null;
  const title = (key: string) => raw[key] || raw.title?.[key] || undefined;
  const native = title('contentTitleNative') || title('contentTitleEnglish') || title('contentTitleRomaji') || 'Unknown';
  const image = raw.coverImage || raw.contentImage || undefined;
  const type = readingType(raw.type);
  const data: ReadingMediaData = {
    contentId: String(contentId),
    contentTitleNative: native,
    contentTitleEnglish: title('contentTitleEnglish'),
    contentTitleRomaji: title('contentTitleRomaji'),
    contentImage: image,
    coverImage: image,
    chapters: raw.chapters || undefined,
    volumes: raw.volumes || undefined,
    type: type === 'reading' ? undefined : type,
  };
  return { mediaId: String(contentId), mediaData: clone(data) };
}

/** `volume` only for works whose book key spans several volumes. */
export function upsertHistory(
  history: Record<string, TTUHistorySession[]>,
  bookKey: string,
  session: QueueSession,
  volume?: number,
): void {
  const rows = history[bookKey] ?? [];
  const row: TTUHistorySession = { id: session.id, date: session.date, timeMs: session.secs * 1000, chars: session.chars ?? 0 };
  if (volume) row.volume = volume;
  const index = rows.findIndex((r) => r.id === session.id);
  if (index >= 0) rows[index] = row;
  else rows.push(row);
  history[bookKey] = rows;
}

/** A queued item for a log sent without queueing first. */
export function directItem(log: DirectLog, key: string, itemId: string, sessionId: string): QueuedVideoLog | QueuedReadingLog {
  const send: SendState = { state: 'pending', attempts: 0, auto: true, group: { sessionIds: [sessionId], key } };
  if (log.kind === 'video') {
    const channelId = realChannel(log.channelId);
    const item: QueuedVideoLog = {
      id: itemId,
      contentTitleNative: log.channelName,
      contentTitleEnglish: log.url,
      description: log.title,
      time: 0,
      date: log.date,
      private: false,
      tags: [],
      sessions: [{ id: sessionId, secs: log.minutes * 60, date: log.date }],
      channelTitle: log.channelName,
      mediaId: channelId ?? 'web-video',
      mediaData: { channelId: channelId ?? 'web-video', channelTitle: log.channelName },
      send,
    };
    if (channelId) item.channelId = channelId;
    if (log.playlistBatch) item.playlistBatch = log.playlistBatch;
    writeTotals(item, 'video');
    return item;
  }
  const item: QueuedReadingLog = {
    id: itemId,
    type: 'reading',
    mediaType: 'reading',
    contentTitleNative: log.title,
    contentTitleEnglish: log.url,
    description: `'${log.title}' from '${log.url}'`,
    chars: 0,
    time: 0,
    date: log.date,
    private: false,
    tags: [],
    sessions: [{ id: sessionId, secs: log.minutes * 60, chars: log.chars, date: log.date }],
    readerName: 'Web',
    send,
  };
  writeTotals(item, 'reading');
  return item;
}
