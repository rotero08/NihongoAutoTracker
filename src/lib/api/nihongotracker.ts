/**
 * ── NihongoTracker API Client ────────────────────────────────────────────────
 *
 * Requests to the NihongoTracker backend: catalogue searches and lookups, the
 * account behind the API key and its stats. Logs themselves are built and sent
 * by the background queue (lib/queue).
 */

import { storage } from 'wxt/utils/storage';
import { bg } from '../messaging/client';
import type { ConfigPatch } from '../messaging/protocol';
import { configStorage } from '../storage/config';
import { addDebugLog } from '../storage/debug';
import type { WatchLogType } from '../types';
import { fetchWithTimeout } from '../utils/net';

/** Base URL for the NihongoTracker API */
const API_BASE = 'https://nihongotracker.app/api';
const API_ORIGIN = new URL(API_BASE).origin;

/** Catalogue searches and lookups are interactive or run inside a poll; neither may hang. */
const SEARCH_TIMEOUT_MS = 20_000;
/** Below the stats lock's expiry, so a slow fetch is not repeated alongside itself. */
const STATS_TIMEOUT_MS = 12_000;

/**
 * Centralized fetch helper for NihongoTracker API calls.
 *
 * Ensures consistent authorization and URL routing. The request carries the
 * user's API key, so any other host is refused.
 */
export async function fetchNHTApi(
  endpoint: string,
  options: RequestInit = {},
  timeoutMs?: number,
): Promise<Response> {
  const url = endpoint.startsWith('http') ? endpoint : `${API_BASE}${endpoint.startsWith('/') ? '' : '/'}${endpoint}`;
  if (new URL(url).origin !== API_ORIGIN) {
    throw new Error(`Refusing to send a NihongoTracker request to ${new URL(url).host}`);
  }

  const config = await configStorage.getValue();
  const apiKey = config?.apiKey ?? '';

  const headers = {
    'Accept': 'application/json',
    ...(apiKey ? { 'X-API-Key': apiKey } : {}),
    ...options.headers,
  } as Record<string, string>;

  const init = { ...options, headers };
  return timeoutMs ? fetchWithTimeout(url, init, timeoutMs) : fetch(url, init);
}

/** An error reply; `status` lets callers tell an outage from an answer. */
export function requestError(what: string, status: number): Error & { status: number } {
  return Object.assign(new Error(`${what} failed (${status})`), { status });
}

/** Whether a failed request is worth repeating later rather than taking as an answer. */
export function isTemporaryFailure(error: unknown): boolean {
  const status = (error as { status?: number })?.status;
  return status === undefined || status === 408 || status === 425 || status === 429 || status >= 500;
}

/**
 * Fetch YouTube video information from the NihongoTracker API.
 */
export async function fetchYoutubeVideoInfo(url: string): Promise<any> {
  const res = await fetchNHTApi(`/media/youtube/video?url=${encodeURIComponent(url)}`, {}, SEARCH_TIMEOUT_MS);
  if (!res.ok) throw new Error('Could not fetch video info');
  return res.json();
}

/**
 * Send a log built by the caller. The background is the only sender, so this
 * hands the payload over to it from any context.
 *
 * @param silent - Whether to suppress the success/failure notification
 */
export async function submitLog(
  payload: Record<string, unknown>,
  silent = false,
): Promise<{ success: boolean; status?: number; error?: string }> {
  const reply = await bg({ action: 'SUBMIT_LOG', payload, silent });
  return reply.ok
    ? { success: true, status: reply.status }
    : { success: false, status: reply.status, error: reply.error };
}

/** A media entry from NihongoTracker's catalogue, in one consistent shape. */
export interface MediaSearchResult {
  contentId: string | number;
  title: {
    contentTitleNative?: string;
    contentTitleEnglish?: string;
    contentTitleRomaji?: string;
  };
  contentTitleNative?: string;
  contentTitleEnglish?: string;
  contentTitleRomaji?: string;
  synonyms?: string[];
  coverImage?: string;
  contentImage?: string;
  /** Catalogue type as NihongoTracker spells it: "anime", "movie", "tv show", "manga"… */
  type?: string;
  chapters?: number;
  volumes?: number;
  episodes?: number;
  episodeDuration?: number;
  runtime?: number;
  isAdult?: boolean;
}

/**
 * Normalise a catalogue entry. The search and lookup endpoints do not agree on
 * where titles and images live, so every consumer reads them through here.
 */
export function normalizeMediaResult(raw: any): MediaSearchResult {
  const plainTitle = typeof raw?.title === 'string' ? raw.title : undefined;
  const nestedTitle = raw?.title && typeof raw.title === 'object' ? raw.title : {};

  const contentTitleNative = nestedTitle.contentTitleNative ?? raw?.contentTitleNative ?? undefined;
  const contentTitleEnglish = nestedTitle.contentTitleEnglish ?? raw?.contentTitleEnglish ?? plainTitle;
  const contentTitleRomaji = nestedTitle.contentTitleRomaji ?? raw?.contentTitleRomaji ?? plainTitle;

  // Prefer the portrait artwork; the landscape banner is only a fallback.
  const image = raw?.contentImage || raw?.coverImage || raw?.poster || undefined;

  return {
    ...raw,
    contentId: raw?.contentId ?? raw?.id ?? raw?._id,
    title: { contentTitleNative, contentTitleEnglish, contentTitleRomaji },
    contentTitleNative,
    contentTitleEnglish,
    contentTitleRomaji,
    contentImage: image,
    coverImage: image,
  };
}

/**
 * Search the catalogue by title.
 *
 * @throws when the search itself failed (network, 401/403, 429, 5xx), so an
 *   outage is never taken for "no such title"
 */
export async function searchMedia(input: {
  search: string;
  type: 'anime' | 'movie' | 'tv_show' | 'manga' | 'reading' | 'vn' | 'game' | 'novel';
  perPage?: number;
}): Promise<MediaSearchResult[]> {
  const typeLower = input.type.toLowerCase();
  const isAnilistType = ['anime', 'manga', 'novel'].includes(typeLower);

  let endpoint: string;
  if (isAnilistType) {
    const typeUpper = typeLower === 'novel' ? 'MANGA' : input.type.toUpperCase();
    const params = new URLSearchParams({
      search: input.search,
      type: typeUpper,
      page: '1',
      perPage: String(input.perPage ?? 5),
    });
    if (typeLower === 'novel') {
      params.append('format', 'NOVEL');
    }
    endpoint = `/media/anilist/search?${params}`;
  } else {
    const params = new URLSearchParams({
      search: input.search,
      type: input.type,
      page: '1',
      perPage: String(input.perPage ?? 5),
    });
    endpoint = `/media/search?${params}`;
  }

  const response = await fetchNHTApi(endpoint, {}, SEARCH_TIMEOUT_MS);
  // A rejected query or nothing at this address is an answer: there are no results.
  if (response.status === 400 || response.status === 404) return [];
  if (!response.ok) throw requestError('Search', response.status);
  const data = await response.json();

  let rawResults: any[] = [];
  if (Array.isArray(data)) {
    rawResults = data;
  } else if (Array.isArray(data?.results)) {
    rawResults = data.results;
  } else if (Array.isArray(data?.data)) {
    rawResults = data.data;
  } else if (Array.isArray(data?.media)) {
    rawResults = data.media;
  }

  return rawResults.filter(Boolean).map(normalizeMediaResult);
}

/**
 * Look a catalogue entry up by its id: an AniList id for anime, `s<tmdb id>`
 * for TV shows, `m<tmdb id>` for movies.
 *
 * @returns the entry, or null when NihongoTracker has no such media
 * @throws when the lookup itself failed, so "not found" stays distinguishable
 */
export async function fetchMediaById(
  type: WatchLogType,
  contentId: string | number,
): Promise<MediaSearchResult | null> {
  const response = await fetchNHTApi(
    `/media/${encodeURIComponent(type)}/${encodeURIComponent(String(contentId))}`,
    {},
    SEARCH_TIMEOUT_MS,
  );
  if (response.status === 404) return null;
  if (!response.ok) throw requestError('Media lookup', response.status);
  return normalizeMediaResult(await response.json());
}

/* ── Account ──────────────────────────────────────────────────────────────── */

/** Change settings through the background, the one writer of the config. `null` removes a key. */
export async function patchConfig(patch: ConfigPatch): Promise<void> {
  const reply = await bg({ action: 'CONFIG_PATCH', patch });
  if (!reply.ok) throw new Error(reply.error);
}

/**
 * Check an API key and learn whose it is.
 *
 * `/users/me` is the endpoint that accepts API keys; `/auth/verify` is for
 * browser sessions only and answers 403 "API keys cannot access this endpoint".
 */
export async function verifyApiKey(key: string): Promise<{ success: boolean; username?: string; error?: string; stats?: any }> {
  try {
    const response = await fetchNHTApi('/users/me', { headers: { 'X-API-Key': key } }, SEARCH_TIMEOUT_MS);
    if (response.ok) {
      const user = await response.json();
      if (user?.username) {
        return { success: true, username: user.username, stats: user.stats };
      }
    }
    if (response.status === 401 || response.status === 403) {
      return { success: false, error: 'Invalid API Key' };
    }
    return { success: false, error: `Could not verify the API key (${response.status})` };
  } catch (err: any) {
    return { success: false, error: `Could not reach NihongoTracker: ${err.message}` };
  }
}

/** Everything cached for one account; the server's history of each media included. */
const ACCOUNT_CACHE_KEYS = [
  'local:userStats',
  'local:userStatsLastFetched',
  'local:userStatsFetchingLock',
  'local:mediaHistory',
] as const;

/**
 * Save an API key (empty removes it) and check whose it is. A different key is
 * a different account: its username and everything cached for the old one are
 * dropped first.
 */
export async function connectApiKey(key: string): Promise<{ username?: string; error?: string }> {
  const current = (await configStorage.getValue())?.apiKey ?? '';
  if (current !== key) {
    await patchConfig({ apiKey: key || null, username: null, userStatsCache: null } as ConfigPatch);
    await Promise.all(ACCOUNT_CACHE_KEYS.map((cacheKey) => storage.removeItem(cacheKey)));
  }
  if (!key) return {};

  const result = await verifyApiKey(key);
  if (!result.success || !result.username) return { error: result.error ?? 'Could not verify the API key' };
  // Another key may have been saved while this one was being checked.
  if ((await configStorage.getValue()).apiKey !== key) return {};
  await patchConfig({ username: result.username });
  return { username: result.username };
}

/**
 * Username the stored API key belongs to. Stats are fetched per username, and
 * a key that was saved without one (pre-filled from `.env`, or saved while
 * verification was failing) would otherwise leave the dashboard empty for good.
 */
export async function resolveUsername(): Promise<string | undefined> {
  const config = await configStorage.getValue();
  if (config.username) return config.username;
  if (!config.apiKey) return undefined;

  const result = await verifyApiKey(config.apiKey);
  if (!result.success || !result.username) {
    await addDebugLog('WARN', 'API', 'Could not resolve the username for the stored API key', result.error);
    return undefined;
  }

  // The key may have been replaced while it was being checked.
  if ((await configStorage.getValue()).apiKey !== config.apiKey) return undefined;
  try {
    await patchConfig({ username: result.username });
  } catch (err) {
    // Only the next lookup is slower; a content script may not save settings at all.
    await addDebugLog('WARN', 'API', 'Could not store the username', err);
  }
  return result.username;
}

/* ── Stats ────────────────────────────────────────────────────────────────── */

export async function fetchUserStats(username: string): Promise<any> {
  // Days are grouped in this computer's time zone, the one "today" is read in.
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const query = zone && zone !== 'Etc/Unknown' ? `?timezone=${encodeURIComponent(zone)}` : '';
  const response = await fetchNHTApi(`/users/${encodeURIComponent(username)}/stats${query}`, {}, STATS_TIMEOUT_MS);
  if (!response.ok) throw requestError('Fetching stats', response.status);
  return await response.json();
}

/** Profile XP and day start hour, which only the key's own account reports. */
async function fetchOwnProfile(): Promise<{ profile?: any; error?: string }> {
  try {
    const response = await fetchNHTApi('/users/me', {}, STATS_TIMEOUT_MS);
    if (response.ok) return { profile: await response.json() };
    if (response.status === 401 || response.status === 403) return { error: 'NihongoTracker rejected your API key' };
  } catch {
    /* The stats request reports outages; the profile only adds to them. */
  }
  return {};
}

const FETCH_COOLDOWN_MS = 5 * 60 * 1000;
const LOCK_TIMEOUT_MS = 15_000;

/**
 * The account's stats, fetched at most every 5 minutes (unless `force`) and by
 * one context at a time, through a storage-backed lock. `local:userStats` is
 * stamped with its owner, so one account's cache is never shown for another.
 *
 * @returns the freshest stats available, and why they could not be refreshed
 */
export async function refreshUserStats(username: string, force = false): Promise<{ stats: any; error?: string }> {
  const lockKey = 'local:userStatsFetchingLock';
  const lastFetchedKey = 'local:userStatsLastFetched';
  const statsKey = 'local:userStats';
  let cached: any = null;

  try {
    const stored = await storage.getItem<any>(statsKey);
    cached = stored && (!stored.natUsername || stored.natUsername === username) ? stored : null;
    const lastFetched = (await storage.getItem<number>(lastFetchedKey)) || 0;
    const now = Date.now();

    if (!force && cached && now - lastFetched <= FETCH_COOLDOWN_MS) return { stats: cached };

    // Another context is already fetching; its result arrives through storage.
    const lockActiveSince = await storage.getItem<number>(lockKey);
    if (lockActiveSince && now - lockActiveSince < LOCK_TIMEOUT_MS) return { stats: cached };

    await storage.setItem(lockKey, now);
    try {
      const apiKey = (await configStorage.getValue())?.apiKey;
      const [stats, { profile, error }] = await Promise.all([fetchUserStats(username), fetchOwnProfile()]);

      const own = profile?.username === username ? profile : undefined;
      if (own?.stats) {
        stats.userXp = own.stats.userXp;
        stats.userLevel = own.stats.userLevel;
        stats.userXpToNextLevel = own.stats.userXpToNextLevel;
        stats.userXpToCurrentLevel = own.stats.userXpToCurrentLevel;
      }
      // "Today" starts at this hour for this account (the server groups days by it).
      const dayStartHour = own?.settings?.dayStartHour ?? cached?.dayStartHour;
      if (Number.isInteger(dayStartHour)) stats.dayStartHour = dayStartHour;
      stats.natUsername = username;

      // The key was changed meanwhile: these belong to the previous account.
      if ((await configStorage.getValue())?.apiKey !== apiKey) return { stats: null };
      await storage.setItem(statsKey, stats);
      await storage.setItem(lastFetchedKey, Date.now());
      return { stats, error };
    } finally {
      // Release lock — use removeItem for reliable cleanup across all storage backends
      await storage.removeItem(lockKey);
    }
  } catch (err: any) {
    await addDebugLog('WARN', 'API', 'Failed to fetch and cache user stats', err);
    return { stats: cached, error: err?.message || 'Could not fetch stats' };
  }
}

export async function fetchAndCacheUserStats(username: string, force = false): Promise<any> {
  return (await refreshUserStats(username, force)).stats;
}
