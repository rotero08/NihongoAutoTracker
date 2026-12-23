/**
 * ── Consolidated Global Types ────────────────────────────────────────────────
 * Single source of truth for configurations, data structures, and adapter interfaces.
 */

import type { ReaderId } from './reading/types';

/** Reading log types NihongoTracker accepts; `reading` is free-form text with no catalogue media. */
export type ReadingMediaType = 'light-novel' | 'manga' | 'vn' | 'reading';

/** The three pending queues in local storage. */
export type QueueName = 'video' | 'reading' | 'stremio';

/** A host the user marked as running a reader (self-hosted ttsu, mokuro, YomiYasu...). */
export interface ReaderSiteRule {
  /** `location.host`: hostname plus a non-default port. */
  host: string;
  readerId: ReaderId;
}

/** Per-channel override of the video filters. */
export interface ChannelRule {
  rule: 'always' | 'never';
  name?: string;
}

/* ── Base Configuration ── */
export interface TrackerConfig {
  apiKey?: string;
  /** NihongoTracker account the API key belongs to; resolved from the key. */
  username?: string;
  autoSend?: boolean;
  logMode?: 'auto' | 'manual';
  thresholdType?: 'percent' | 'time';
  thresholdValue?: number;
  threshold?: number;
  queueThresholdType?: 'percent' | 'time';
  queueThresholdValue?: number;

  /* ── Interface Controls ── */
  hideButtons?: boolean;
  hideIfNotJapanese?: boolean;
  hideMusic?: boolean;
  enablePlaylistLogger?: boolean;
  playlistHideNonJapanese?: boolean;
  hidePlaylistBadgeIcon?: boolean;
  showTotalInBadge?: boolean;
  theme?: string;
  font?: string;

  /* ── Overlay Rules ── */
  trackTime?: boolean;
  overlayPosition?: string;
  allowListOnly?: boolean;
  /* Site lists. With `siteListsVersion: 2` they hold only the user's own changes
     on top of the built-in lists (lib/sites); older configs hold full lists. */
  siteListsVersion?: number;
  allowSites?: string[];
  skipSites?: string[];
  /** Sites set back to automatic detection although a built-in list names them. */
  autoSites?: string[];
  /** Built-in list entries the user switched off. */
  disabledDefaultSites?: string[];

  /* ── Reader Toggles ── */
  readerAutoSave?: boolean;
  readerDirectSend?: boolean;
  /** Hide reader dashboard controls that cannot be used right now instead of greying them out. */
  hideUnavailableActions?: boolean;
  ttuAutoSave?: boolean;
  ttuDirectSend?: boolean;
  ttuEnabled?: boolean;
  yatsuEnabled?: boolean;
  yomiyasuEnabled?: boolean;
  titleRegexes?: Array<{ desc: string; re: string }>;
  /** Extra hosts running a supported reader. */
  readerSites?: ReaderSiteRule[];
  /** Per-reader switches, on by default (ttsu, Yatsu and YomiYasu keep their old keys). */
  readersEnabled?: Partial<Record<ReaderId, boolean>>;
  /** Pause a reading timer after this long without input; 0 turns it off. Default 5. */
  readingIdlePauseMinutes?: number;
  /** Characters per hour for time estimates; 0 takes it from the stats, else 10000. */
  readingSpeedCharsPerHour?: number;

  /* ── Auto-Send Queue Settings ── */
  autoSendEndOfDay?: boolean;
  warnSendAll?: boolean;
  warnUnmatched?: boolean;
  debugMode?: boolean;

  /* ── Custom Theme Registers ── */
  customThemes?: CustomTheme[];
  customColors?: Record<string, string>;
  ttuThemeOverride?: string;
  ttuThemeOverrideId?: string;
  ttuCustomColors?: Record<string, string>;
  yatsuThemeOverride?: string;
  yatsuThemeOverrideId?: string;
  yatsuCustomColors?: Record<string, string>;
  yomiyasuThemeOverride?: string;
  yomiyasuThemeOverrideId?: string;
  yomiyasuCustomColors?: Record<string, string>;

  // Adaptive branding preferences
  useStaticToolbarIcon?: boolean;
  useStaticInPageLogo?: boolean;
  syncPopupWithReaderTheme?: boolean;
  logMusicVideos?: boolean;
  /** Also log Japanese videos that are subtitled in another language. Off by default. */
  logSubtitledVideos?: boolean;
  /** Keyed by channel id, or `name:<channel>` when the id is unknown. */
  channelRules?: Record<string, ChannelRule>;
  /** Count video time (default) or the real time spent watching. */
  videoTimeMode?: 'video' | 'real';
  dailyGoalMinutes?: number;
  /** Queue size on the toolbar icon; seeded from `showTotalInBadge`, which now only means the player badge. */
  showQueueCountOnIcon?: boolean;

  /* ── Optional Stremio via Trakt integration ── */
  stremioEnabled?: boolean;
  traktClientId?: string;
  traktClientSecret?: string;
  traktAccessToken?: string;
  traktRefreshToken?: string;
  traktExpiresAt?: number;
  traktRefreshBackoffUntil?: number;
  traktUserAgent?: string;
  stremioQueueMode?: 'queue' | 'auto';
  stremioPollMinutes?: number;
  stremioDaysBack?: number;
  stremioJapaneseOnly?: boolean;
  stremioActivatedAt?: string;
}

/** Reader "Direct Send" button, including the pre-4.0 ttsu key. */
export const directSendEnabled = (cfg: TrackerConfig): boolean =>
  cfg.readerDirectSend ?? cfg.ttuDirectSend ?? false;

/** Reader auto-sync to the queue, including the pre-4.0 ttsu key. */
export const autoSaveEnabled = (cfg: TrackerConfig): boolean =>
  cfg.readerAutoSave ?? cfg.ttuAutoSave ?? true;

/* ── Custom Theme Schemas ── */
export interface CustomTheme {
  id: string;
  name: string;
  colors: Record<string, string>;
}

/* ── Queued Immersion Logs ── */
export interface QueueSession {
  id: string;
  secs: number;
  date: string;
  chars?: number;
  pages?: number;
  season?: number;
  episode?: number;
  traktHistoryId?: string;
  episodeTitle?: string;
  /** Present once the tracker no longer owns the session. Holds what the tracker had then. */
  sealed?: { secs: number; chars: number; pages: number };
  /** Video direct mode: send this session when it ends. */
  autoSend?: boolean;
  /** Minutes this session was posted as, so a retry posts the same log. */
  postedMinutes?: number;
}

/** Hand edits of an item's totals: total = sum of its sessions + adjust. */
export interface QueueAdjust {
  secs?: number;
  chars?: number;
  pages?: number;
  episodes?: number;
}

/** Progress of a send; absent while an item just waits in the queue. */
export interface SendState {
  state: 'pending' | 'sending' | 'failed';
  attempts: number;
  lastAttemptAt?: number;
  error?: string;
  status?: number;
  /** Sent without the user asking (end of day, direct mode), so it may be retried. */
  auto?: boolean;
  nextRetryAt?: number;
  /** Set when only some sessions of the item were asked for. */
  only?: string[];
  /** Combined log: the sessions and key of that log, so a retry repeats it. */
  group?: { sessionIds: string[]; key: string };
}

/** Fields the user changed by hand, which trackers must not overwrite. */
export interface EditedFields {
  title?: boolean;
  description?: boolean;
  date?: boolean;
  volume?: boolean;
}

/** Fields every queue item shares. */
export interface QueueItemState {
  adjust?: QueueAdjust;
  send?: SendState;
  edited?: EditedFields;
}

export interface TTUHistorySession {
  id: string;
  date: string;
  timeMs: number;
  chars: number;
  /** The volume read, for manga: one book key spans a whole series there. */
  volume?: number;
}

export interface TTULinkedBook {
  mediaId: string | number;
  volume?: number;
  mediaData: ReadingMediaData;
}

export interface QueuedVideoLog extends QueueItemState {
  id: string;
  contentTitleNative: string;
  contentTitleEnglish: string;
  description?: string;
  time: number;
  date: string;
  private: boolean;
  tags: string[];
  sessions: QueueSession[];
  channelId?: string;
  channelTitle?: string;
  mediaId?: string;
  mediaData?: VideoMediaData;
  playlistBatch?: { id: string; title: string };
}

export interface QueuedReadingLog extends QueueItemState {
  id: string;
  /** Names the queue, not the log type: that comes from `mediaType`. */
  type: 'reading';
  mediaType?: ReadingMediaType;
  pages?: number;
  contentTitleNative: string;
  contentTitleEnglish?: string;
  description?: string;
  chars: number;
  time: number;
  date: string;
  volume?: number;
  private: boolean;
  tags: string[];
  sessions: QueueSession[];
  mediaId?: string;
  mediaData?: ReadingMediaData;
  originalTitle?: string;
  readerName?: string;
}

/** Log types NihongoTracker files watched (non-YouTube) media under. */
export type WatchLogType = 'anime' | 'movie' | 'tv show';

export interface QueuedStremioLog extends QueueItemState {
  id: string;
  traktShowId?: string;
  type: 'stremio';
  logType: WatchLogType;
  contentTitleNative: string;
  contentTitleEnglish?: string;
  contentTitleRomaji?: string;
  description?: string;
  episodes: number;
  time: number;
  date: string;
  private: boolean;
  tags: string[];
  sessions: QueueSession[];
  mediaId?: string;
  mediaData?: AnimeMediaData;
  traktHistoryId: string;
  traktHistoryIds?: string[];
  traktType: 'episode' | 'movie';
  season?: number;
  episode?: number;
}

/* ── Platform Metadata ── */
export interface VideoMediaData {
  channelId?: string;
  channelTitle?: string;
  channelImage?: string;
  channelDescription?: string;
}

export interface ReadingMediaData {
  contentId?: string | number;
  contentTitleNative?: string;
  contentTitleEnglish?: string;
  contentTitleRomaji?: string;
  contentImage?: string;
  coverImage?: string;
  chapters?: number;
  volumes?: number;
  type?: ReadingMediaType;
}

export interface AnimeMediaData {
  contentId?: string | number;
  contentTitleNative?: string;
  contentTitleEnglish?: string;
  contentTitleRomaji?: string;
  contentImage?: string;
  coverImage?: string;
  description?: unknown;
  type?: string;
  episodes?: number;
  episodeDuration?: number;
  runtime?: number;
  isAdult?: boolean;
}

/* ── Log Submissions ── */
/** Body of `POST /logs`. Built by lib/queue/payload. */
export interface NtLogPayload {
  type: 'video' | 'light-novel' | 'manga' | 'vn' | 'reading' | 'anime' | 'movie' | 'tv show';
  description: string;
  /** Minutes. */
  time: number;
  date: string;
  chars: number;
  pages: number;
  episodes: number;
  volume?: number;
  private: boolean;
  unknownDate: false;
  mediaId?: string;
  mediaData?: Record<string, unknown>;
  playlistBatchId?: string;
  playlistBatchTitle?: string;
}


/* ── System Debug Logs ── */
export interface DebugLogEntry {
  level: 'INFO' | 'WARN' | 'ERROR';
  source: string;
  message: string;
  data?: string;
  timestamp: string;
}

/* ── Theme Compilation Colors ── */
export interface UIThemeColors {
  background: string;
  surface: string;
  surfaceAlt: string;
  border: string;
  borderHover: string;
  text: string;
  muted: string;
  accent: string;
  accentHover: string;
  success: string;
  error: string;
  [key: string]: string;
}

export interface UIThemeTypography {
  mono: string;
  sans: string;
}

export interface UITheme {
  name?: string;
  colors: UIThemeColors;
  typography: UIThemeTypography;
  borderRadius: number;
  borderRadiusSmall: number;
}

/* ── Default System Theme Configuration ── */
export const DEFAULT_THEME: UITheme = {
  name: 'Dark Amber (Default)',
  colors: {
    background: '#07070e',
    surface: '#0d0d1c',
    surfaceAlt: '#10101f',
    border: '#1a2235',
    borderHover: '#222d42',
    text: '#dde4f0',
    muted: '#7a8ca5',
    accent: '#f0b429',
    accentHover: '#ffd060',
    success: '#3ddc84',
    error: '#f0706a',
  },
  typography: {
    mono: "ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace",
    sans: "system-ui, -apple-system, sans-serif",
  },
  borderRadius: 6,
  borderRadiusSmall: 4,
};

/* ── Base Site Adapters ── */
export interface ReaderAdapter {
  readonly name: string;
  readonly hostname: string;
  isEnabled(config: TrackerConfig): boolean;
  findInsertPoint(): { el: Element; pos: InsertPosition } | null;
  extractCharCount(): number | null;
  getTitle(rawTitle?: string): string;
  onUpdateStyles?(wrapper: HTMLElement): void;
  getThemeOverride?(config: TrackerConfig): string | undefined;

  // Category 7 Interface Abstract Queries
  isReadingViewActive(doc: Document): boolean;
  onTick(ttuState: any, stateRefs: any): void;
}

export interface VideoSiteAdapter {
  readonly name: string;
  readonly matchPatterns: string[];
  isEnabled(config: TrackerConfig): boolean;
  getChannelId(): Promise<string | null>;
  getChannelName(): Promise<string>;
  isLikelyJapanese(): boolean;
  isMusic(): boolean;
  /** Whether the current video is Japanese audio subtitled in another language (translated clips). */
  isForeignSubtitled?(): boolean;
  /** Whether the current video is a broadcast that is live right now. */
  isLive?(): boolean;
  /** Title of the current video from a source tied to its id; empty when unknown. */
  getVideoTitle?(): string;
  /**
   * Canonical URL of the video playing in `vid`, used as the session/queue key.
   * Returns null when the element must not be tracked (hover previews, Shorts,
   * pages that are not a video). Defaults to the cleaned page URL when omitted.
   */
  getTrackingUrl?(vid: HTMLVideoElement): string | null;
  getTimestampContainer?(vid: HTMLVideoElement): HTMLElement | null;

  // Category 7 Interface Abstract Queries
  isAdPlaying(doc: Document): boolean;
  getPlaylistContainers(doc: Document): HTMLElement[];
  injectPlaylistButton(container: HTMLElement, btn: HTMLButtonElement): void;
}
