/**
 * ── Trakt Integration (Stremio history) ──────────────────────────────────────
 *
 * Device authentication, token upkeep, and the import of watched history into
 * the Stremio queue. What a history item *is* (anime, TV show, movie) and which
 * catalogue entry it maps to is decided in `trakt-matching.ts`. The import runs
 * in the background; in auto mode it sends through the queue like any other log.
 */

import { clearAnimeMappingCaches } from '@/lib/api/anime-mapping';
import { patchConfig } from '@/lib/api/nihongotracker';
import { matchTraktEpisode, matchTraktMovie, normalizeTitle, type TraktHistoryItem } from '@/lib/api/trakt-matching';
import { STREMIO_SYNC_STATE_KEY, USER_AGENT } from '@/lib/constants';
import type { ConfigPatch } from '@/lib/messaging/protocol';
import { configStorage } from '@/lib/storage/config';
import { addDebugLog } from '@/lib/storage/debug';
import {
  executeQueueTransaction,
  stremioProcessedStorage,
  stremioQueueStorage,
  updateStremioQueueAtomic,
} from '@/lib/storage/queues';
import type { QueuedStremioLog, TrackerConfig } from '@/lib/types';
import { withCrossContextLock } from '@/lib/utils/locks';
import { normalizeAdjust, writeTotals } from '@/lib/utils/math';
import { fetchWithTimeout } from '@/lib/utils/net';
import { submitQueueItem } from '@/lib/utils/queue-actions';
import { notify } from '@/lib/utils/toast';
import { storage } from 'wxt/utils/storage';

const TRAKT_BASE = 'https://api.trakt.tv';
const TRAKT_TIMEOUT_MS = 20_000;
const HISTORY_PAGE_SIZE = 100;
const HISTORY_MAX_PAGES = 10;
const PROCESSED_IDS_LIMIT = 5000;

const TOKEN_REFRESH_LOCK = 'nat:trakt-token-refresh';
const IMPORT_LOCK = 'nat:stremio-import';

/** Refresh this long before the access token actually expires. */
const TOKEN_EXPIRY_MARGIN_MS = 60_000;

const REAUTHORIZE_MESSAGE = 'Trakt authorization has expired. Authorize Trakt again in Settings → Stremio.';

/** Trakt no longer accepts the sign-in; only the user can fix that. */
class TraktAuthError extends Error {
  constructor() {
    super(REAUTHORIZE_MESSAGE);
  }
}

/* ── Device authentication ────────────────────────────────────────────────── */

/** A sign-in waiting for its code to be entered on trakt.tv. */
export interface PendingTraktAuth {
  clientId: string;
  deviceCode: string;
  userCode: string;
  verificationUrl: string;
  /** Seconds between polls. */
  interval: number;
  expiresIn: number;
  expiresAt: number;
}

/** Stored so the settings page can resume a sign-in after it was closed. */
const pendingAuthStorage = storage.defineItem<PendingTraktAuth | null>('local:traktDeviceAuth', { fallback: null });

/** The sign-in started with the current client id, while its code still works. */
export async function getPendingTraktAuth(): Promise<PendingTraktAuth | null> {
  const pending = await pendingAuthStorage.getValue();
  if (!pending) return null;
  const { traktClientId } = await configStorage.getValue();
  if (pending.expiresAt > Date.now() && pending.clientId === traktClientId) return pending;
  await pendingAuthStorage.removeValue();
  return null;
}

export const cancelTraktDeviceAuth = (): Promise<void> => pendingAuthStorage.removeValue();

export async function startTraktDeviceAuth(): Promise<PendingTraktAuth> {
  const config = await configStorage.getValue();
  requireTraktApp(config);

  const data = await traktFetch(config, '/oauth/device/code', {
    method: 'POST',
    auth: false,
    body: { client_id: config.traktClientId },
  });

  const pending: PendingTraktAuth = {
    clientId: config.traktClientId!,
    deviceCode: data.device_code,
    userCode: data.user_code,
    verificationUrl: data.verification_url,
    interval: data.interval ?? 5,
    expiresIn: data.expires_in,
    expiresAt: Date.now() + data.expires_in * 1000,
  };
  await pendingAuthStorage.setValue(pending);
  return pending;
}

/** Device token statuses that end a sign-in (Trakt's device flow). */
const DEVICE_CODE_ERRORS: Record<number, string> = {
  404: 'This Trakt code is not valid. Authorize Trakt again.',
  409: 'This Trakt code was already used. Authorize Trakt again.',
  410: 'The Trakt code expired. Authorize Trakt again.',
  418: 'The Trakt sign-in was declined.',
};

export async function pollTraktDeviceAuth(deviceCode: string): Promise<'pending' | 'authorized'> {
  const config = await configStorage.getValue();
  requireTraktApp(config);

  let token: any;
  try {
    token = await traktFetch(config, '/oauth/device/token', {
      method: 'POST',
      auth: false,
      body: {
        code: deviceCode,
        ...clientCredentials(config),
      },
    });
  } catch (error: any) {
    const status: number | undefined = error?.status;
    // Not approved yet, asked too often, or Trakt is unreachable: keep waiting.
    const waiting = status === undefined || status === 429 || status >= 500
      || (status === 400 && (!error.data || /authorization_pending|pending/i.test(String(error.data?.error))));
    if (waiting) return 'pending';
    await pendingAuthStorage.removeValue();
    throw new Error(DEVICE_CODE_ERRORS[status] ?? error.message);
  }

  const latest = await configStorage.getValue();
  await patchConfig({
    ...tokenFields(token),
    stremioActivatedAt: latest.stremioActivatedAt || new Date().toISOString(),
  });
  await pendingAuthStorage.removeValue();
  return 'authorized';
}

/** Forget the Trakt sign-in, finished or not (Disconnect, or a new client id). */
export function disconnectTrakt(): Promise<void> {
  // Under the refresh lock, so a refresh in progress cannot write tokens back.
  return withCrossContextLock(TOKEN_REFRESH_LOCK, async () => {
    await patchConfig(NO_TOKENS);
    await pendingAuthStorage.removeValue();
  });
}

/* ── Token upkeep ─────────────────────────────────────────────────────────── */

const NO_TOKENS: ConfigPatch = {
  traktAccessToken: null,
  traktRefreshToken: null,
  traktExpiresAt: null,
  traktRefreshBackoffUntil: null,
};

function tokenFields(token: any): Partial<TrackerConfig> {
  return {
    traktAccessToken: token.access_token,
    traktRefreshToken: token.refresh_token,
    traktExpiresAt: Date.now() + token.expires_in * 1000,
    traktRefreshBackoffUntil: 0,
  };
}

const needsRefresh = (config: TrackerConfig) =>
  !!config.traktRefreshToken && Date.now() >= Number(config.traktExpiresAt ?? 0) - TOKEN_EXPIRY_MARGIN_MS;

const isInvalidGrant = (error: any) =>
  error?.data?.error === 'invalid_grant' || /invalid_grant/i.test(String(error?.message ?? ''));

let refreshInFlight: Promise<TrackerConfig> | null = null;

/** Trakt rejected the sign-in: forget it and say so, once. */
async function dropTraktAuth(rejected?: string): Promise<void> {
  const latest = await configStorage.getValue();
  if (!latest.traktAccessToken && !latest.traktRefreshToken) return;
  // Signed in again meanwhile.
  if (rejected && latest.traktAccessToken !== rejected) return;
  await patchConfig(NO_TOKENS);
  notify('Trakt', REAUTHORIZE_MESSAGE);
}

/**
 * Config holding a usable access token.
 *
 * Trakt refresh tokens are single use: spending one invalidates it and returns
 * its successor. Two contexts refreshing at once (the background poll and
 * "Import Now" in settings) would therefore leave one of them holding a dead
 * token — and, if it then saved its view of the config, would overwrite the
 * live one. Refreshes are serialised across contexts, and each starts from the
 * stored config rather than from a copy read earlier.
 */
async function ensureFreshTraktToken(): Promise<TrackerConfig> {
  const config = await configStorage.getValue();
  if (!needsRefresh(config)) return config;

  refreshInFlight ??= withCrossContextLock(TOKEN_REFRESH_LOCK, () => refreshTraktToken()).finally(() => {
    refreshInFlight = null;
  });
  return refreshInFlight;
}

/** @param rejected - An access token Trakt refused; it is replaced even if it has not expired. */
async function refreshTraktToken(rejected?: string): Promise<TrackerConfig> {
  // Whoever held the lock before us may already have refreshed.
  const config = await configStorage.getValue();
  if (rejected ? config.traktAccessToken !== rejected : !needsRefresh(config)) return config;
  if (!config.traktRefreshToken) {
    await dropTraktAuth(rejected);
    throw new TraktAuthError();
  }

  const backoffUntil = Number(config.traktRefreshBackoffUntil ?? 0);
  if (Date.now() < backoffUntil) {
    throw new Error(`Trakt token refresh is paused until ${new Date(backoffUntil).toLocaleTimeString()} after an earlier failure.`);
  }

  const spentRefreshToken = config.traktRefreshToken;
  try {
    const token = await traktFetch(config, '/oauth/token', {
      method: 'POST',
      auth: false,
      body: {
        refresh_token: spentRefreshToken,
        ...clientCredentials(config),
        redirect_uri: 'urn:ietf:wg:oauth:2.0:oob',
        grant_type: 'refresh_token',
      },
    });
    await patchConfig(tokenFields(token));
    return await configStorage.getValue();
  } catch (error: any) {
    // A context without Web Locks may have rotated the token under us; if the
    // stored one is newer and valid, the "failure" is just us being late.
    const latest = await configStorage.getValue();
    if (latest.traktRefreshToken && latest.traktRefreshToken !== spentRefreshToken && !needsRefresh(latest)) {
      return latest;
    }

    if (isInvalidGrant(error)) {
      // The refresh token is revoked or expired: retrying can never succeed.
      // Drop the credentials so the settings page shows "not authorized".
      await dropTraktAuth(config.traktAccessToken);
      throw new TraktAuthError();
    }

    let backoffMs = error?.status === 429 ? 30 * 60 * 1000 : 15 * 60 * 1000;
    const waitMatch = String(error?.message || '').match(/wait\s+(\d+)\s+seconds/i);
    if (waitMatch) {
      backoffMs = (parseInt(waitMatch[1], 10) + 10) * 1000;
    }

    try {
      await patchConfig({ traktRefreshBackoffUntil: Date.now() + backoffMs });
    } catch (storageError) {
      // Without the stored backoff the next poll simply retries the refresh.
      await addDebugLog('WARN', 'Stremio', 'Could not store Trakt refresh backoff', storageError);
    }
    throw error;
  }
}

/* ── History import ───────────────────────────────────────────────────────── */

export interface StremioImportResult {
  imported: number;
  checked: number;
  filteredOut: number;
  /** Could not be looked up because a service failed; retried by the next import. */
  unresolved: number;
  /** Auto mode: logs NihongoTracker accepted, and logs left in the queue. */
  sent: number;
  failed: number;
  /** Trakt reported no new activity, so its history was not downloaded. */
  skipped?: boolean;
}

interface StremioSyncState {
  /** Settings the last import ran with; a change invalidates the markers. */
  fingerprint: string;
  episodesWatchedAt: string;
  moviesWatchedAt: string;
}

/**
 * Import newly watched Trakt history into the Stremio queue.
 *
 * @param options.force - Download the history even when Trakt reports no new activity.
 */
export function importStremioFromTrakt(options: { force?: boolean } = {}): Promise<StremioImportResult> {
  // One import at a time, in any context: two overlapping runs would each see
  // the same items as new and queue (or auto-send) them twice.
  return withCrossContextLock(IMPORT_LOCK, async () => {
    try {
      return await runImport(options.force === true);
    } finally {
      clearAnimeMappingCaches();
    }
  });
}

async function runImport(force: boolean): Promise<StremioImportResult> {
  const result: StremioImportResult = { imported: 0, checked: 0, filteredOut: 0, unresolved: 0, sent: 0, failed: 0 };

  const stored = await configStorage.getValue();
  if (!stored.stremioEnabled || !stored.traktAccessToken) return result;

  const config = await ensureFreshTraktToken();

  const activatedAt = config.stremioActivatedAt ? new Date(config.stremioActivatedAt).getTime() : Date.now();
  const startAt = new Date(Number.isFinite(activatedAt) ? activatedAt : Date.now()).toISOString();
  const japaneseOnly = config.stremioJapaneseOnly !== false;

  // Ask what changed before downloading anything: the history since activation
  // only grows, and most polls find nothing new in it.
  const fingerprint = `${startAt}|${japaneseOnly}`;
  const previous = await storage.getItem<StremioSyncState>(STREMIO_SYNC_STATE_KEY);
  const activity = await fetchLastActivity();
  const sameSettings = !force && !!activity && previous?.fingerprint === fingerprint;
  const episodesChanged = !sameSettings || previous?.episodesWatchedAt !== activity!.episodesWatchedAt;
  const moviesChanged = !sameSettings || previous?.moviesWatchedAt !== activity!.moviesWatchedAt;

  if (!episodesChanged && !moviesChanged) {
    return { ...result, skipped: true };
  }

  const [episodes, movies] = await Promise.all([
    episodesChanged ? fetchTraktHistory('episodes', startAt) : [],
    moviesChanged ? fetchTraktHistory('movies', startAt) : [],
  ]);

  const history = [...episodes, ...movies].sort(
    (a, b) => new Date(a.watched_at).getTime() - new Date(b.watched_at).getTime(),
  );
  result.checked = history.length;

  const processed = new Set(await stremioProcessedStorage.getValue());
  const currentQueue = await stremioQueueStorage.getValue();
  const queued = new Set(currentQueue.flatMap((item) => [...historyIds(item)]));

  const importedItems: QueuedStremioLog[] = [];

  for (const item of history) {
    const historyId = String(item.id);
    if (processed.has(historyId) || queued.has(historyId)) continue;
    if (japaneseOnly && !isJapaneseTraktItem(item)) {
      result.filteredOut += 1;
      continue;
    }

    try {
      const queuedItem = await toQueuedStremioLog(item, history);
      if (queuedItem) importedItems.push(queuedItem);
    } catch (error) {
      // One item that cannot be resolved right now must not cost the rest of
      // the batch. It stays unprocessed and is picked up by the next import.
      result.unresolved += 1;
      await addDebugLog('WARN', 'Stremio', `Could not resolve Trakt history item ${historyId}; it will be retried`, error);
    }
  }
  result.imported = importedItems.length;

  if (importedItems.length > 0) {
    const auto = config.stremioQueueMode === 'auto';
    let cards: QueuedStremioLog[] = [];
    await updateStremioQueueAtomic((queue) => {
      const merged = mergeStremioQueueItems(queue, importedItems, takesEpisodes(auto));
      cards = merged.cards;
      return merged.queue;
    });
    // Queued first and then sent: once queued, nothing is lost or imported twice.
    await markProcessed(importedItems.map((item) => item.traktHistoryId));
    if (auto) await sendCards(cards, result);
  }

  // Remember the activity markers only when everything seen was dealt with;
  // otherwise the next poll would skip the items that still need a retry.
  if (activity && result.unresolved === 0) {
    await storage.setItem<StremioSyncState>(STREMIO_SYNC_STATE_KEY, { fingerprint, ...activity });
  }

  return result;
}

/** Add ids to the processed list, which removing a queued card writes as well. */
function markProcessed(ids: string[]): Promise<void> {
  return executeQueueTransaction(async () => {
    const stored = await stremioProcessedStorage.getValue();
    await stremioProcessedStorage.setValue([...new Set([...stored, ...ids])].slice(-PROCESSED_IDS_LIMIT));
  });
}

/** Auto mode: send the cards that received new history, through the queue. */
async function sendCards(cards: QueuedStremioLog[], result: StremioImportResult): Promise<void> {
  for (const card of cards) {
    const outcome = await submitQueueItem(card, 'stremio', { auto: true, silent: true });
    result.sent += outcome.sent;
    result.failed += outcome.failed;
  }
}

/** When the user last watched an episode / a movie, per Trakt. Null when the probe itself fails. */
async function fetchLastActivity(): Promise<Pick<StremioSyncState, 'episodesWatchedAt' | 'moviesWatchedAt'> | null> {
  try {
    const activities = await traktApi('/sync/last_activities');
    return {
      episodesWatchedAt: String(activities?.episodes?.watched_at ?? ''),
      moviesWatchedAt: String(activities?.movies?.watched_at ?? ''),
    };
  } catch (error) {
    if (error instanceof TraktAuthError) throw error;
    await addDebugLog('WARN', 'Stremio', 'Trakt activity probe failed; downloading full history', error);
    return null;
  }
}

async function fetchTraktHistory(
  type: 'episodes' | 'movies',
  startAt: string,
): Promise<TraktHistoryItem[]> {
  const items: TraktHistoryItem[] = [];

  for (let page = 1; page <= HISTORY_MAX_PAGES; page += 1) {
    const query = `start_at=${encodeURIComponent(startAt)}&extended=full&page=${page}&limit=${HISTORY_PAGE_SIZE}`;
    const pageItems = await traktApi(`/sync/history/${type}?${query}`);
    if (!Array.isArray(pageItems) || pageItems.length === 0) break;

    items.push(...pageItems);
    if (pageItems.length < HISTORY_PAGE_SIZE) break;
  }

  return items;
}

/* ── Merging into the queue ───────────────────────────────────────────────── */

const historyIds = (card: QueuedStremioLog): Set<string> =>
  new Set([card.traktHistoryId, ...(card.traktHistoryIds ?? [])].filter(Boolean));

/** The catalogue entry a card is linked to; '' when unmatched. */
const mediaKey = (card: QueuedStremioLog): string => {
  const id = String(card.mediaId || card.mediaData?.contentId || '');
  return id.startsWith('trakt:') ? '' : id;
};

const seriesTitle = (card: QueuedStremioLog): string => {
  const title = card.contentTitleRomaji || card.contentTitleEnglish || card.contentTitleNative || '';
  return normalizeTitle(title) || title;
};

/** Whether an imported episode belongs on a queued card. */
function isSameSeries(card: QueuedStremioLog, item: QueuedStremioLog): boolean {
  if (card.traktType !== 'episode') return false;
  const cardMedia = mediaKey(card);
  const itemMedia = mediaKey(item);
  // A linked card only takes episodes matched to the same catalogue entry.
  if (cardMedia || itemMedia) return cardMedia === itemMedia;
  // Cards from older versions have no show id: their titles must do.
  if (card.traktShowId && item.traktShowId) {
    if (card.traktShowId !== item.traktShowId) return false;
  } else if (seriesTitle(card) !== seriesTitle(item)) {
    return false;
  }
  // AniList has one entry per season, so unmatched anime seasons stay apart.
  return item.logType !== 'anime'
    || card.season === item.season
    || !!card.sessions?.some((session) => session.season === item.season);
}

/**
 * Which queued cards may take new episodes. Auto mode sends the cards it adds
 * to, so it only adds to ones that were already going out by themselves; queue
 * mode keeps clear of those still being retried.
 */
const takesEpisodes = (auto: boolean) => (card: QueuedStremioLog): boolean => {
  if (auto) return card.send?.auto === true;
  return !(card.send?.auto && (card.send.state !== 'failed' || card.send.nextRetryAt !== undefined));
};

/**
 * Add imported history to the queue: a movie gets its own card, an episode joins
 * the card of its series. Hand edits of a card are kept.
 *
 * @param takes - Which already queued cards may take new episodes
 * @returns the new queue, and the cards that received something
 */
export function mergeStremioQueueItems(
  queue: QueuedStremioLog[],
  items: QueuedStremioLog[],
  takes: (card: QueuedStremioLog) => boolean = () => true,
): { queue: QueuedStremioLog[]; cards: QueuedStremioLog[] } {
  const next = [...queue];
  const touched = new Set<string>();

  for (const item of items) {
    if (next.some((card) => historyIds(card).has(item.traktHistoryId))) continue;
    const index = item.traktType === 'episode'
      ? next.findIndex((card) => (touched.has(card.id) || takes(card)) && isSameSeries(card, item))
      : -1;

    if (index === -1) {
      next.push(item.traktType === 'episode' ? { ...item, traktHistoryIds: [item.traktHistoryId] } : item);
      touched.add(item.id);
      continue;
    }

    const card = { ...next[index] };
    const ids = historyIds(card);
    // Hand-edited totals go into `adjust` before the sessions change, so they survive it.
    normalizeAdjust(card, 'stremio');
    card.sessions = [...(card.sessions ?? []), ...item.sessions]
      .sort((a, b) => new Date(a.date).getTime() - new Date(b.date).getTime());
    if (!card.edited?.date) card.date = card.sessions[0]?.date ?? card.date;
    card.traktHistoryIds = [...ids, item.traktHistoryId];
    card.traktShowId ??= item.traktShowId;
    writeTotals(card, 'stremio');
    next[index] = card;
    touched.add(card.id);
  }

  return { queue: next, cards: next.filter((card) => touched.has(card.id)) };
}

async function toQueuedStremioLog(
  item: TraktHistoryItem,
  history: TraktHistoryItem[],
): Promise<QueuedStremioLog | null> {
  const historyId = String(item.id);
  const common = {
    id: `stremio:${historyId}`,
    type: 'stremio' as const,
    date: item.watched_at,
    private: false,
    tags: [],
    traktHistoryId: historyId,
  };

  if (item.type === 'episode') {
    const title = item.show?.title;
    if (!title || !item.episode) return null;

    const match = await matchTraktEpisode(item, history);
    const media = match.mediaData;
    const season = Number.isInteger(item.episode.season) ? (item.episode.season as number) : 1;
    const episode = match.episode ?? item.episode.number ?? 1;
    const minutes = item.episode.runtime || item.show?.runtime || media?.episodeDuration || 24;

    return {
      ...common,
      traktShowId: item.show?.ids?.trakt ? String(item.show.ids.trakt) : undefined,
      logType: match.logType,
      contentTitleNative: media?.contentTitleNative || title,
      contentTitleEnglish: media?.contentTitleEnglish || title,
      contentTitleRomaji: media?.contentTitleRomaji || title,
      description: media?.contentTitleNative || media?.contentTitleRomaji || media?.contentTitleEnglish || title,
      episodes: 1,
      time: minutes,
      sessions: [{
        id: `stremio:${historyId}:session`,
        secs: minutes * 60,
        date: item.watched_at,
        season,
        episode,
        traktHistoryId: historyId,
        episodeTitle: item.episode.title,
      }],
      mediaId: media?.contentId ? String(media.contentId) : undefined,
      mediaData: media,
      traktType: 'episode',
      season,
      episode,
    };
  }

  if (item.type === 'movie') {
    const title = item.movie?.title;
    if (!title) return null;

    const match = await matchTraktMovie(item);
    const media = match.mediaData;
    const minutes = item.movie?.runtime || media?.runtime || media?.episodeDuration || 0;

    return {
      ...common,
      logType: match.logType,
      contentTitleNative: media?.contentTitleNative || title,
      contentTitleEnglish: media?.contentTitleEnglish || title,
      contentTitleRomaji: media?.contentTitleRomaji || title,
      description: `Trakt: ${title}${item.movie?.year ? ` (${item.movie.year})` : ''}`,
      episodes: 0,
      time: minutes,
      sessions: [{ id: `stremio:${historyId}:session`, secs: Math.max(1, minutes) * 60, date: item.watched_at }],
      mediaId: media?.contentId ? String(media.contentId) : undefined,
      mediaData: media,
      traktType: 'movie',
    };
  }

  return null;
}

/* ── HTTP ─────────────────────────────────────────────────────────────────── */

/** An API call on the user's behalf. A rejected token is refreshed once, then dropped. */
async function traktApi(path: string): Promise<any> {
  const config = await ensureFreshTraktToken();
  if (!config.traktAccessToken) throw new TraktAuthError();
  try {
    return await traktFetch(config, path);
  } catch (error: any) {
    if (error?.status !== 401) throw error;
  }

  const refreshed = await withCrossContextLock(TOKEN_REFRESH_LOCK, () => refreshTraktToken(config.traktAccessToken));
  try {
    return await traktFetch(refreshed, path);
  } catch (error: any) {
    if (error?.status !== 401) throw error;
    await dropTraktAuth(refreshed.traktAccessToken);
    throw new TraktAuthError();
  }
}

async function traktFetch(config: TrackerConfig, path: string, options: any = {}) {
  const response = await fetchWithTimeout(`${TRAKT_BASE}${path}`, {
    method: options.method ?? 'GET',
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/json',
      'trakt-api-version': '2',
      'trakt-api-key': config.traktClientId || '',
      'User-Agent': config.traktUserAgent || USER_AGENT,
      ...(options.auth === false ? {} : { Authorization: `Bearer ${config.traktAccessToken}` }),
    },
    body: options.body ? JSON.stringify(options.body) : undefined,
  }, TRAKT_TIMEOUT_MS);
  const text = await response.text();
  const data = text ? tryJson(text) : null;
  if (!response.ok) {
    const error: any = new Error(data?.error_description || data?.error || text || response.statusText);
    error.status = response.status;
    error.data = data;
    throw error;
  }
  return data;
}

function requireTraktApp(config: TrackerConfig) {
  if (!config.traktClientId) {
    throw new Error('Missing Trakt client ID.');
  }
}

/**
 * Trakt apps created since October 2026 are issued no client secret, and the
 * device-code sign-in works with the client id alone. Apps created earlier
 * still have one, which is sent when the user provided it.
 */
function clientCredentials(config: TrackerConfig): { client_id?: string; client_secret?: string } {
  return {
    client_id: config.traktClientId,
    ...(config.traktClientSecret ? { client_secret: config.traktClientSecret } : {}),
  };
}

function isJapaneseTraktItem(item: TraktHistoryItem): boolean {
  const media = item.type === 'episode' ? item.show : item.movie;
  const lang = String(media?.language || '').toLowerCase();
  return lang === 'ja' || lang === 'jpn' || lang === 'japanese';
}

function tryJson(text: string) {
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}
