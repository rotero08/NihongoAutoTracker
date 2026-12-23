/**
 * ── Log Payloads ─────────────────────────────────────────────────────────────
 *
 * Turns queue items into bodies of `POST /logs`, following the server's rules:
 * a type it knows, `mediaId` and `mediaData` together or not at all, minutes,
 * and no plain-string description in `mediaData`. Pure.
 */

import type {
  NtLogPayload,
  QueueName,
  QueueSession,
  QueuedReadingLog,
  QueuedStremioLog,
  QueuedVideoLog,
  ReadingMediaType,
} from '../types';
import { itemAdjust, itemTotals, logMinutes, sessionSums, type Totals } from '../utils/math';
import { normalizeLogType } from '../utils/media-type';
import { stripVideoTitle } from '../utils/text-parsing';

export type { NtLogPayload } from '../types';

export type AnyQueueItem = QueuedVideoLog | QueuedReadingLog | QueuedStremioLog;

export interface PlannedLog {
  /** Sessions this log covers, removed from the item once it is accepted. */
  sessionIds: string[];
  /** Idempotency key: the server answers a repeat with the log it already made. */
  key: string;
  payload: NtLogPayload;
  /** Carries the item's totals, hand adjustments included. */
  combined: boolean;
}

const UNMATCHED_READING_ID = 'web-reading';
const DESCRIPTION_LIMIT = 2000;

const logKey = (key: string) => key.replace(/[^A-Za-z0-9._:-]/g, '_').slice(0, 128);

const isoDate = (value: unknown): string => {
  const date = new Date(value as string);
  return Number.isNaN(date.getTime()) ? new Date().toISOString() : date.toISOString();
};

/** A catalogue id the server can be given: not a placeholder of ours. */
const realId = (value: unknown): string | undefined => {
  const id = value === undefined || value === null ? '' : String(value);
  return id && id !== UNMATCHED_READING_ID && id !== 'web-video' && !id.startsWith('trakt:') ? id : undefined;
};

function readingType(value: unknown): ReadingMediaType | undefined {
  const type = String(value ?? '').toLowerCase().replace(/[_\s]+/g, '-');
  if (type === 'light-novel' || type === 'manga' || type === 'vn' || type === 'reading') return type;
  if (type === 'novel') return 'light-novel';
  return undefined;
}

/** Catalogue data for the media the server may create: titles required, no plain description. */
function mediaFields(data: unknown, id: string, fallbackTitle: string): Record<string, unknown> {
  const media: Record<string, unknown> = { ...(data && typeof data === 'object' ? data : {}) };
  delete media.description;
  media.contentId = id;
  media.contentTitleNative = media.contentTitleNative || media.contentTitleRomaji || media.contentTitleEnglish || fallbackTitle;
  return media;
}

interface Base {
  type: NtLogPayload['type'];
  description: string;
  private: boolean;
  mediaId?: string;
  mediaData?: Record<string, unknown>;
  volume?: number;
  playlistBatchId?: string;
  playlistBatchTitle?: string;
}

function videoBase(item: QueuedVideoLog): Base {
  const data = item.mediaData;
  const id = realId(data?.channelId) ?? realId(item.channelId) ?? realId(item.mediaId);
  const base: Base = {
    type: 'video',
    description: stripVideoTitle(item.description || item.contentTitleNative || '') || 'YouTube Video',
    private: !!item.private,
  };
  if (id) {
    const media: Record<string, unknown> = {
      channelId: id,
      channelTitle: data?.channelTitle || item.channelTitle || item.contentTitleNative,
    };
    if (data?.channelImage) media.channelImage = data.channelImage;
    if (data?.channelDescription) media.channelDescription = data.channelDescription;
    base.mediaId = id;
    base.mediaData = media;
  }
  if (item.playlistBatch) {
    base.playlistBatchId = item.playlistBatch.id;
    base.playlistBatchTitle = item.playlistBatch.title;
  }
  return base;
}

function readingBase(item: QueuedReadingLog): Base {
  const id = realId(item.mediaId);
  const title = item.contentTitleNative || item.originalTitle || item.description || 'Unknown Title';
  const linkedType = id ? readingType((item.mediaData as { type?: unknown } | undefined)?.type) ?? readingType(item.mediaType) : undefined;
  let type: NtLogPayload['type'];
  if (id) type = linkedType === undefined || linkedType === 'reading' ? 'light-novel' : linkedType;
  else type = readingType(item.mediaType) ?? 'light-novel';

  const base: Base = {
    type,
    description: item.description || item.contentTitleNative || 'Unknown Title',
    private: !!item.private,
  };
  if (id) {
    base.mediaId = id;
    base.mediaData = mediaFields(item.mediaData, id, title);
  }
  if (type !== 'reading') base.volume = Math.max(1, Math.round(Number(item.volume) || 1));
  return base;
}

function stremioBase(item: QueuedStremioLog): Base {
  const data = item.mediaData as Record<string, unknown> | undefined;
  const id = realId(item.mediaId) ?? realId(data?.contentId);
  const title = (data?.contentTitleNative as string) || item.contentTitleNative || item.description || 'Unknown Title';
  const base: Base = { type: normalizeLogType(item.logType), description: title, private: !!item.private };
  if (id) {
    base.mediaId = id;
    base.mediaData = mediaFields(data, id, item.contentTitleNative || title);
  }
  return base;
}

function baseOf(item: AnyQueueItem, queue: QueueName): Base {
  if (queue === 'video') return videoBase(item as QueuedVideoLog);
  if (queue === 'reading') return readingBase(item as QueuedReadingLog);
  return stremioBase(item as QueuedStremioLog);
}

function payload(base: Base, values: { time: number; date: unknown; chars: number; pages: number; episodes: number }): NtLogPayload {
  return {
    ...base,
    description: base.description.slice(0, DESCRIPTION_LIMIT),
    time: values.time,
    date: isoDate(values.date),
    chars: values.chars,
    pages: values.pages,
    episodes: values.episodes,
    unknownDate: false,
  };
}

/** The log of one session with its own values; `minutes` from the caller. */
function sessionLog(base: Base, queue: QueueName, session: QueueSession, minutes: number): PlannedLog {
  return {
    sessionIds: [session.id],
    combined: false,
    key: logKey(`nat:${session.id}`),
    payload: payload(base, {
      time: minutes,
      date: session.date,
      chars: queue === 'reading' ? Math.max(0, Number(session.chars) || 0) : 0,
      pages: Math.max(0, Number(session.pages) || 0),
      // NihongoTracker counts watched logs in episodes; a movie is one.
      episodes: queue === 'stremio' ? 1 : 0,
    }),
  };
}

/** One log carrying the given totals. */
function combinedLog(base: Base, queue: QueueName, sessions: QueueSession[], totals: Totals, key: string, date: unknown): PlannedLog {
  return {
    sessionIds: sessions.map((s) => s.id),
    combined: true,
    key: logKey(key),
    payload: payload(base, {
      time: logMinutes(queue, totals.secs, totals.chars),
      date: sessions[0]?.date ?? date,
      chars: queue === 'reading' ? totals.chars : 0,
      pages: totals.pages,
      episodes: queue === 'stremio' ? Math.max(1, totals.episodes) : 0,
    }),
  };
}

/**
 * Minutes per session, adding up to the rounded total (largest remainder).
 * Sessions already posted once keep the minutes they were posted with.
 */
function allocateMinutes(queue: QueueName, sessions: QueueSession[]): number[] {
  const open = sessions.filter((s) => s.postedMinutes === undefined);
  const exact = open.map((s) => Math.max(0, Number(s.secs) || 0) / 60);
  const totalSecs = open.reduce((sum, s) => sum + Math.max(0, Number(s.secs) || 0), 0);
  const total = queue === 'reading' && totalSecs <= 0 ? 0 : Math.max(1, Math.round(totalSecs / 60));
  const minutes = exact.map(Math.floor);
  let rest = total - minutes.reduce((sum, m) => sum + m, 0);
  const byRemainder = exact
    .map((value, index) => ({ index, remainder: value - Math.floor(value) }))
    .sort((a, b) => b.remainder - a.remainder || a.index - b.index);
  for (const { index } of byRemainder) {
    if (rest <= 0) break;
    minutes[index]++;
    rest--;
  }
  let next = 0;
  return sessions.map((s) => s.postedMinutes ?? minutes[next++]);
}

/** A session that would be logged with no time (and nothing else to show for it). */
function emptyLog(queue: QueueName, session: QueueSession, minutes: number): boolean {
  if (minutes > 0) return false;
  return !(queue === 'reading' && !(session.secs > 0) && ((session.chars ?? 0) > 0 || (session.pages ?? 0) > 0));
}

/**
 * The logs an item goes out as.
 *
 * One per session, keyed by the session, unless its totals were edited by hand
 * or a session is too short to carry a minute: then one combined log. A send that
 * failed as a combined log is repeated with the same sessions and key. `only`
 * sends that session's own values and leaves the hand adjustments on the item;
 * a session of such a failed log goes out as that log again, or the server could
 * count it twice.
 */
export function planPayloads(item: AnyQueueItem, queue: QueueName, only?: string): PlannedLog[] {
  const sessions: QueueSession[] = item.sessions ?? [];
  const base = baseOf(item, queue);

  const group = item.send?.group;
  if (only !== undefined) {
    const session = sessions.find((s) => s.id === only);
    if (!session) return [];
    if (group?.sessionIds.includes(only)) return planPayloads(item, queue).filter((log) => log.key === logKey(group.key));
    return [sessionLog(base, queue, session, session.postedMinutes ?? logMinutes(queue, session.secs, session.chars ?? 0))];
  }

  const members = group ? sessions.filter((s) => group.sessionIds.includes(s.id)) : [];
  if (group && (members.length > 0 || sessions.length === 0)) {
    const rest = sessions.filter((s) => !group.sessionIds.includes(s.id));
    const all = itemTotals(item, queue);
    const later = sessionSums(rest);
    const totals: Totals = {
      secs: Math.max(0, all.secs - later.secs),
      chars: Math.max(0, all.chars - later.chars),
      pages: Math.max(0, all.pages - later.pages),
      episodes: Math.max(0, all.episodes - later.episodes),
    };
    const minutes = allocateMinutes(queue, rest);
    return [
      combinedLog(base, queue, members, totals, group.key, item.date),
      ...rest.map((s, i) => sessionLog(base, queue, s, minutes[i])),
    ];
  }

  if (sessions.length === 0) {
    return [combinedLog(base, queue, [], itemTotals(item, queue), `nat:c:${item.id}`, item.date)];
  }

  const minutes = allocateMinutes(queue, sessions);
  const adjusted = Object.keys(itemAdjust(item, queue)).length > 0;
  if (adjusted || sessions.some((s, i) => emptyLog(queue, s, minutes[i]))) {
    // A lone session keeps its own key, so a retry after a lost reply cannot log it twice.
    const key = sessions.length === 1 ? `nat:${sessions[0].id}` : `nat:c:${sessions[0].id}`;
    return [combinedLog(base, queue, sessions, itemTotals(item, queue), key, item.date)];
  }
  return sessions.map((session, i) => sessionLog(base, queue, session, minutes[i]));
}

/* ── Payloads built elsewhere ─────────────────────────────────────────────── */

const num = (value: unknown, max: number) => {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? Math.min(max, Math.round(n)) : 0;
};

/**
 * Bring a payload built by older code (`SUBMIT_LOG`) to the server's rules.
 * Unknown fields are dropped.
 */
export function normalizeLegacyPayload(raw: any): NtLogPayload {
  const source: Record<string, any> = raw && typeof raw === 'object' ? raw : {};
  const rawType = String(source.type ?? '');
  const data: Record<string, any> | undefined =
    source.mediaData && typeof source.mediaData === 'object' ? source.mediaData : undefined;
  const title = String(data?.contentTitleNative || data?.contentTitleRomaji || data?.contentTitleEnglish || '');
  const id = realId(source.mediaId);

  const result: NtLogPayload = {
    type: 'video',
    description: String(source.description ?? '').slice(0, DESCRIPTION_LIMIT) || title || 'Unknown Title',
    time: num(source.time, 100_000),
    date: isoDate(source.date ?? Date.now()),
    chars: num(source.chars, 10_000_000),
    pages: num(source.pages, 100_000),
    episodes: num(source.episodes, 10_000),
    private: !!source.private,
    unknownDate: false,
  };

  if (rawType === 'video') {
    const channel = id ?? realId(data?.channelId);
    if (channel) {
      const media: Record<string, unknown> = { channelId: channel };
      for (const key of ['channelTitle', 'channelImage', 'channelDescription'] as const) {
        if (data?.[key]) media[key] = data[key];
      }
      result.mediaId = channel;
      result.mediaData = media;
    }
  } else if (/^(anime|movie|tv([ _-]?show)?)$/.test(rawType)) {
    result.type = normalizeLogType(rawType);
    if (id && title) {
      result.mediaId = id;
      result.mediaData = mediaFields(data, id, title);
    }
  } else if (rawType === 'reading' && data?.type === 'web') {
    result.type = 'reading';
  } else {
    const linked = id && title ? id : undefined;
    const type = (linked ? readingType(data?.type) : undefined) ?? readingType(rawType) ?? 'light-novel';
    // Older builds called every book "reading", which is now the type of free-form web text.
    result.type = type === 'reading' ? 'light-novel' : type;
    if (linked) {
      result.mediaId = linked;
      result.mediaData = mediaFields(data, linked, title);
    }
  }

  if (['light-novel', 'manga', 'vn'].includes(result.type) && source.volume) {
    result.volume = Math.max(1, num(source.volume, 100_000));
  }
  if (source.playlistBatchId) {
    result.playlistBatchId = String(source.playlistBatchId).slice(0, 100);
    result.playlistBatchTitle = String(source.playlistBatchTitle ?? '').slice(0, 500);
  }
  return result;
}
