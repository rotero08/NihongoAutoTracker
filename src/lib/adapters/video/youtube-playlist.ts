/**
 * ── YouTube Playlists ────────────────────────────────────────────────────────
 *
 * The videos of a playlist, from NihongoTracker or else from the rows on the
 * page, and logging a selection of them. A video's channel is only ever its own,
 * never the one of the page the list is on.
 */

import { bg } from '@/lib/messaging/client';
import type { TrackerConfig } from '@/lib/types';
import { newId } from '@/lib/utils/ids';
import { stripVideoTitle } from '@/lib/utils/text-parsing';
import { channelRuleFor, isJapaneseContent } from '@/lib/utils/youtube-classification';
import type { YouTubeVideoData } from '@/lib/utils/youtube-extraction';
import { getYouTubeVideoId } from '@/lib/utils/youtube-player-response';

export interface PlaylistVideo {
  id: string;
  title: string;
  /** Null when not known yet. */
  minutes: number | null;
  channelName: string;
  channelId?: string;
  description?: string;
}

export interface Playlist {
  title: string;
  videos: PlaylistVideo[];
  /** NihongoTracker lists at most 200 videos. */
  truncated: boolean;
}

export interface PlaylistRow extends PlaylistVideo {
  isJp: boolean;
  /** Its channel is set to "never track". */
  blocked: boolean;
  inQueue: boolean;
}

export const watchUrlOf = (videoId: string) => `https://www.youtube.com/watch?v=${videoId}`;

const VIDEO_ID_RE = /^[\w-]{6,20}$/;
const realChannelId = (id: unknown): string | undefined =>
  typeof id === 'string' && /^UC[\w-]{10,}$/.test(id) ? id : undefined;
const titleOf = (entry: any): string =>
  String(entry?.title?.contentTitleNative || entry?.title?.contentTitleEnglish || '').trim();

/** Keeps the first occurrence of each video. */
function unique(videos: PlaylistVideo[]): PlaylistVideo[] {
  const seen = new Map<string, PlaylistVideo>();
  for (const video of videos) if (!seen.has(video.id)) seen.set(video.id, video);
  return [...seen.values()];
}

/** The answer of `GET /media/youtube/playlist`. */
export function parsePlaylistResponse(data: any): Playlist | null {
  if (!data || !Array.isArray(data.videos)) return null;
  const videos = data.videos.flatMap((entry: any): PlaylistVideo[] => {
    const id = entry?.video?.contentId;
    if (typeof id !== 'string' || !VIDEO_ID_RE.test(id)) return [];
    const duration = Number(entry.video.episodeDuration);
    const description = entry.video.description?.[0]?.description;
    return [{
      id,
      title: titleOf(entry.video) || id,
      // Zero for live streams and videos under half a minute: looked up when logged.
      minutes: Number.isFinite(duration) && duration > 0 ? Math.max(1, Math.round(duration)) : null,
      channelName: titleOf(entry.channel),
      channelId: realChannelId(entry.channel?.contentId),
      description: typeof description === 'string' ? description : undefined,
    }];
  });
  if (videos.length === 0) return null;
  return { title: String(data.playlistTitle || 'YouTube Playlist'), videos: unique(videos), truncated: data.truncated === true };
}

/* ── Rows on the page ─────────────────────────────────────────────────────── */

const PANEL_ROWS = 'ytd-playlist-panel-video-renderer';
/** Rows that only ever list a playlist. */
const PLAYLIST_ROWS = 'ytd-playlist-video-renderer, ytd-podcast-episode-row-renderer';
/** Layouts also used for recommendations: only read inside the playlist's page. */
const GENERIC_ROWS = 'yt-lockup-view-model, ytd-rich-item-renderer, ytd-compact-video-renderer';
const TITLES = ['#video-title', 'a#video-title-link', '.yt-lockup-metadata-view-model__title', '.ytLockupMetadataViewModelTitle', 'h3 a', 'h3'];
const TIME_BADGES = 'ytd-thumbnail-overlay-time-status-renderer, #time-status, badge-shape, .badge-shape-wiz__text, .yt-badge-shape__text, .ytBadgeShapeText';
const CHANNEL_NAMES = 'ytd-channel-name a, ytd-channel-name yt-formatted-string, #byline, .yt-content-metadata-view-model__metadata-row, .ytContentMetadataViewModelMetadataRow';

/** `querySelectorAll` that also looks into open shadow roots. */
function queryAll(root: ParentNode, selector: string): Element[] {
  const found = Array.from(root.querySelectorAll(selector));
  for (const el of Array.from(root.querySelectorAll('*'))) {
    if (el.shadowRoot) found.push(...queryAll(el.shadowRoot, selector));
  }
  return found;
}

const textOf = (el: Element | null | undefined): string => el?.textContent?.replace(/\s+/g, ' ').trim() ?? '';

/** "1:02:03" or "4:05" in seconds; null for "LIVE", "SHORTS" and the like. */
export function parseClockTime(text: string): number | null {
  const match = /^(?:(\d{1,3}):)?([0-5]?\d):([0-5]\d)$/.exec(text.trim());
  if (!match) return null;
  return Number(match[1] ?? 0) * 3600 + Number(match[2]) * 60 + Number(match[3]);
}

function videoIdIn(href: string): string | null {
  try {
    return getYouTubeVideoId(new URL(href, 'https://www.youtube.com').href);
  } catch {
    return null;
  }
}

function rowVideo(row: Element): PlaylistVideo | null {
  const links = queryAll(row, 'a[href]');
  const id = links.map((a) => videoIdIn(a.getAttribute('href') ?? '')).find((v) => !!v);
  if (!id) return null;
  const title = TITLES.map((selector) => textOf(queryAll(row, selector)[0])).find((t) => !!t);
  const seconds = queryAll(row, TIME_BADGES).map((el) => parseClockTime(textOf(el))).find((s) => s !== null);
  const channelLink = links.map((a) => a.getAttribute('href') ?? '').find((href) => href.includes('/channel/UC'));
  return {
    id,
    title: title || id,
    minutes: seconds ? Math.max(1, Math.round(seconds / 60)) : null,
    channelName: textOf(queryAll(row, CHANNEL_NAMES)[0]),
    channelId: realChannelId(channelLink?.split('/channel/')[1]?.split(/[/?]/)[0]),
  };
}

const shown = (el: Element | null): Element | null => (el && !el.closest('[hidden]') ? el : null);

function firstShown(doc: Document, selector: string): Element | null {
  return Array.from(doc.querySelectorAll(selector)).find((el) => !!shown(el)) ?? null;
}

function pageRows(doc: Document, trigger: Element | null, inline: boolean): { rows: Element[]; container: Element | null } {
  if (inline) {
    const panel = trigger?.closest('ytd-playlist-panel-renderer') ?? firstShown(doc, 'ytd-playlist-panel-renderer');
    if (!panel) return { rows: [], container: null };
    const listed = queryAll(panel, PANEL_ROWS);
    return { rows: listed.length ? listed : queryAll(panel, GENERIC_ROWS), container: panel };
  }
  const browse = trigger?.closest('ytd-browse') ?? firstShown(doc, 'ytd-browse');
  if (browse) {
    const listed = queryAll(browse, PLAYLIST_ROWS);
    if (listed.length) return { rows: listed, container: browse };
    // The first section holds the playlist; later ones are recommendations.
    const section = Array.from(browse.querySelectorAll('ytd-item-section-renderer'))
      .find((s) => queryAll(s, GENERIC_ROWS).length > 0);
    return { rows: queryAll(section ?? browse, GENERIC_ROWS), container: browse };
  }
  return { rows: queryAll(doc, PLAYLIST_ROWS), container: null };
}

function playlistTitleOn(doc: Document, container: Element | null, inline: boolean): string {
  const selectors = inline
    ? ['#header-description h3 a', '#header-description h3', 'h3 a.yt-simple-endpoint']
    : ['yt-page-header-view-model h1', 'ytd-playlist-header-renderer #title', 'ytd-playlist-header-renderer h1', 'yt-page-header-renderer h1'];
  const root: ParentNode = container ?? doc;
  return selectors.map((s) => textOf(root.querySelector(s))).find((t) => !!t)
    ?? (stripVideoTitle(doc.title) || 'YouTube Playlist');
}

/** The playlist as the page lists it (only what YouTube has loaded so far). */
export function readPlaylistFromPage(doc: Document, trigger: Element | null, inline: boolean): Playlist | null {
  const { rows, container } = pageRows(doc, trigger, inline);
  const videos = unique(rows.flatMap((row) => rowVideo(row) ?? []));
  if (videos.length === 0) return null;
  return { title: playlistTitleOn(doc, container, inline), videos, truncated: false };
}

/** NihongoTracker knows the whole list; the page is the fallback (private lists, mixes). */
export async function loadPlaylist(
  pageUrl: string,
  doc: Document,
  trigger: Element | null,
  inline: boolean,
): Promise<Playlist | null> {
  let list: string | null = null;
  try {
    list = new URL(pageUrl).searchParams.get('list');
  } catch {
    /* Not a URL: only the page can be read. */
  }
  if (list) {
    const reply = await bg({ action: 'NT_PLAYLIST', url: `https://www.youtube.com/playlist?list=${encodeURIComponent(list)}` });
    const listed = reply.ok ? parsePlaylistResponse(reply.data) : null;
    if (listed) return listed;
  }
  return readPlaylistFromPage(doc, trigger, inline);
}

/* ── Choosing and logging ─────────────────────────────────────────────────── */

export function classifyRows(videos: PlaylistVideo[], cfg: TrackerConfig, queuedUrls: Set<string>): PlaylistRow[] {
  return videos.map((video) => {
    const rule = channelRuleFor(cfg.channelRules, video.channelId, video.channelName);
    const isJp = rule === 'always' || isJapaneseContent({
      title: video.title,
      author: video.channelName,
      description: video.description ?? '',
      keywords: '',
      category: '',
      isLiveNow: false,
      spokenLanguage: 'unknown',
      songs: [],
      uploadedCaptionLanguages: [],
    });
    return { ...video, isJp, blocked: rule === 'never', inQueue: queuedUrls.has(watchUrlOf(video.id)) };
  });
}

export interface BulkResult {
  logged: number;
  /** Not sent: kept in the queue and retried. */
  queued: number;
  /** No known length. */
  skipped: number;
  failed: number;
  cancelled: boolean;
  authFailed: boolean;
}

export interface BulkOptions {
  playlistTitle: string;
  /** The video's watch page, for what the list did not say. */
  lookup(videoId: string): Promise<YouTubeVideoData | null>;
  onProgress?(done: number, total: number): void;
  isCancelled?(): boolean;
}

/** One log per video, in order; queued time of the same videos is replaced. */
export async function logPlaylistVideos(videos: PlaylistVideo[], options: BulkOptions): Promise<BulkResult> {
  const playlistBatch = { id: newId(), title: options.playlistTitle };
  const result: BulkResult = { logged: 0, queued: 0, skipped: 0, failed: 0, cancelled: false, authFailed: false };

  for (const [index, video] of videos.entries()) {
    if (options.isCancelled?.()) {
      result.cancelled = true;
      break;
    }
    options.onProgress?.(index, videos.length);

    let { minutes, channelId, channelName } = video;
    if (minutes === null || !channelId || !channelName) {
      const data = await options.lookup(video.id).catch(() => null);
      minutes ??= data?.video.episodeDuration ?? null;
      channelId ??= realChannelId(data?.channel.contentId);
      channelName = data?.channel.title?.contentTitleNative || channelName;
    }
    if (minutes === null) {
      result.skipped++;
      continue;
    }

    const url = watchUrlOf(video.id);
    const reply = await bg({
      action: 'LOG_DIRECT',
      log: {
        kind: 'video',
        url,
        title: stripVideoTitle(video.title),
        channelName,
        channelId,
        minutes,
        date: new Date().toISOString(),
        playlistBatch,
      },
      key: `nat:pl:${playlistBatch.id}:${video.id}`,
      consume: { queue: 'video', sessionIds: [], itemKey: url, clearItem: true },
    });

    if (!reply.ok) result.failed++;
    else if (reply.logged) result.logged++;
    else result.queued++;
    // Every other log would fail the same way.
    if (reply.status === 401 || reply.status === 403 || /api key/i.test(reply.error ?? '')) {
      result.authFailed = true;
      break;
    }
  }
  options.onProgress?.(videos.length, videos.length);
  return result;
}

export function bulkSummary(result: BulkResult, total: number): { message: string; error: boolean } {
  const parts = [`Logged ${result.logged}/${total} videos`];
  if (result.queued) parts.push(`${result.queued} kept in the queue`);
  if (result.skipped) parts.push(`${result.skipped} skipped (unknown length)`);
  if (result.failed) parts.push(`${result.failed} failed`);
  if (result.authFailed) parts.push('check your API key');
  if (result.cancelled) parts.push('stopped');
  return { message: parts.join(', '), error: result.logged === 0 };
}
