/**
 * ── NihongoTracker Reads ─────────────────────────────────────────────────────
 *
 * Lookups the background makes for content scripts (`NT_*` messages): book
 * search, the user's history of one media, and YouTube playlist/video data.
 */

import { fetchNHTApi, resolveUsername, searchMedia, type MediaSearchResult } from '../api/nihongotracker';
import { configStorage } from '../storage/config';
import { executeQueueTransaction } from '../storage/queues';
import { mediaHistoryStorage } from '../storage/meta';
import type { ReadingMediaType } from '../types';

const TIMEOUT_MS = 20_000;
const HISTORY_TTL_MS = 5 * 60 * 1000;
const HISTORY_CACHE_LIMIT = 50;

/** One entry of `GET /users/:username/logs`. */
export interface NtHistoryLog {
  _id: string;
  type: string;
  mediaId?: string;
  description?: string;
  mediaTitle?: string;
  volume?: number;
  pages?: number;
  chars?: number;
  episodes?: number;
  /** Minutes. */
  time?: number;
  date: string;
  unknownDate?: boolean;
  private?: boolean;
  xp?: number;
  tags?: unknown[];
  media?: unknown;
}

/** Manga are searched as AniList manga, everything else as novels. */
export function searchReadingMedia(query: string, mediaType: ReadingMediaType): Promise<MediaSearchResult[]> {
  return searchMedia({ search: query, type: mediaType === 'manga' ? 'manga' : 'novel', perPage: 10 });
}

async function getJson(path: string, what: string): Promise<any> {
  const response = await fetchNHTApi(path, {}, TIMEOUT_MS);
  if (!response.ok) {
    throw Object.assign(new Error(`${what} failed (${response.status})`), { status: response.status });
  }
  return response.json();
}

/**
 * The user's logs of one media, newest first. Cached per account for 5 minutes;
 * a stale copy of the same account's logs beats an error.
 */
export async function getMediaHistory(
  mediaId: string,
  force = false,
  retried = false,
): Promise<{ logs: NtHistoryLog[]; fetchedAt: number; stale?: boolean }> {
  const { apiKey, username: account } = await configStorage.getValue();
  const entry = (await mediaHistoryStorage.getValue())[mediaId];
  const cached = entry && account && entry.user === account ? entry : undefined;
  if (!force && cached && Date.now() - cached.at < HISTORY_TTL_MS) {
    return { logs: cached.logs, fetchedAt: cached.at };
  }

  try {
    const username = await resolveUsername();
    if (!username) throw Object.assign(new Error('Add your API key to see your history'), { status: 401 });
    const query = new URLSearchParams({ mediaId, limit: '0', sortBy: 'date', sortDirection: 'desc' });
    const logs = await getJson(`/users/${encodeURIComponent(username)}/logs?${query}`, 'History lookup');
    if (!Array.isArray(logs)) throw new Error('Unexpected history reply');

    // The key was replaced while the request ran: these logs belong to the old account.
    if ((await configStorage.getValue()).apiKey !== apiKey) {
      if (!retried) return getMediaHistory(mediaId, true, true);
      throw new Error('The API key changed. Try again.');
    }

    const fetchedAt = Date.now();
    await executeQueueTransaction(async () => {
      const cache = { ...(await mediaHistoryStorage.getValue()), [mediaId]: { at: fetchedAt, user: username, logs } };
      const newest = Object.entries(cache).sort((a, b) => b[1].at - a[1].at).slice(0, HISTORY_CACHE_LIMIT);
      await mediaHistoryStorage.setValue(Object.fromEntries(newest));
    });
    return { logs, fetchedAt };
  } catch (err) {
    if (cached && (await configStorage.getValue()).apiKey === apiKey) {
      return { logs: cached.logs, fetchedAt: cached.at, stale: true };
    }
    throw err;
  }
}

export function getPlaylist(url: string): Promise<any> {
  return getJson(`/media/youtube/playlist?url=${encodeURIComponent(url)}`, 'Playlist lookup');
}

export function getVideoInfo(url: string): Promise<any> {
  return getJson(`/media/youtube/video?url=${encodeURIComponent(url)}`, 'Video lookup');
}
