/**
 * ── Video Tracker Content Script ─────────────────────────────────────────────
 * Binds browser player event loops, watched threshold aggregators, and manual modals.
 */

import { defineContentScript } from '#imports';
import '@/assets/video-tracker.css';
import { getActiveVideoAdapter } from '@/lib/adapters/video';
import { PlayerTrackerEngine, type ManualLog, type VideoClassification } from '@/lib/core/player-tracker-engine';
import { bg } from '@/lib/messaging/client';
import { configStorage } from '@/lib/storage/config';
import { addDebugLog } from '@/lib/storage/debug';
import { videoQueueStorage } from '@/lib/storage/queues';
import type { TrackerConfig, VideoSiteAdapter } from '@/lib/types';
import { cleanupPlaylistModal, showPlaylistSelectorModal } from '@/lib/ui/playlist-modal';
import { applyThemeToDocument, getTheme, resolveThemeColors } from '@/lib/ui/themes';
import { BADGE_ID, badgeStatus, isBadgeHidden } from '@/lib/ui/video-badge';
import { cleanupActiveModal, injectModalStyles, showNTEditModal } from '@/lib/ui/video-modal';
import { BadgeRenderer } from '@/lib/utils/badge-renderer';
import { setSafeHTML } from '@/lib/utils/dom';
import { hostMatches } from '@/lib/utils/hosts';
import { stripVideoTitle } from '@/lib/utils/text-parsing';
import { showToast } from '@/lib/utils/toast';
import { cleanUrl } from '@/lib/utils/url';
import { isAutoSendEnabled } from '@/lib/utils/video-thresholds';
import { channelKeyOf, channelRuleFor, notTrackedReason } from '@/lib/utils/youtube-classification';
import { clearExtractionCaches, fetchYouTubeVideoData } from '@/lib/utils/youtube-extraction';
import { getYouTubeVideoId } from '@/lib/utils/youtube-player-response';

let cachedConfig: TrackerConfig = {};
let channelPollInterval: ReturnType<typeof setInterval> | null = null;
/** What the badge last showed, to skip repaints within the same second. */
let lastRendered = '';

let trackedVideo: HTMLVideoElement | null = null;
/** Session key of the tracked video; empty while nothing is tracked. */
let currentUrl = '';
let lastTickTime = 0;
let isManualLogging = false;

function isYouTubeShorts(): boolean {
  return typeof window !== 'undefined' && window.location.pathname.startsWith('/shorts/');
}

/** Session key for the video playing in `vid`, or null when it must not be tracked. */
function resolveTrackingUrl(adapter: VideoSiteAdapter, vid: HTMLVideoElement): string | null {
  return adapter.getTrackingUrl ? adapter.getTrackingUrl(vid) : cleanUrl(window.location.href);
}

/** The page's primary player element, as opposed to a hover-preview player. */
function findMainVideo(): HTMLVideoElement | null {
  return document.querySelector<HTMLVideoElement>('#movie_player video')
    ?? document.querySelector<HTMLVideoElement>('video');
}

function getVideoTitle(): string {
  const title = getActiveVideoAdapter()?.getVideoTitle?.();
  if (title) return title;
  // The page title only describes the tracked video on its own watch page.
  const id = getYouTubeVideoId();
  return id && currentUrl.endsWith(`=${id}`) ? stripVideoTitle(document.title) : '';
}

function reportError(message: string, err: unknown) {
  void addDebugLog('ERROR', 'VideoTracker', message, err);
  if (import.meta.env.DEV) {
    console.error(`[NAT DEV - VideoTracker] ${message}`, err);
  }
}

/* ── Language / music classification ── */

const CLASSIFICATION_TTL_MS = 1000;
const UNKNOWN_CLASSIFICATION: VideoClassification = { isJapanese: false, isMusic: false, isForeignSubtitled: false, isLive: false };

let classification = UNKNOWN_CLASSIFICATION;
let classificationUrl = '';
let classificationAt = 0;

function invalidateClassification() {
  classification = UNKNOWN_CLASSIFICATION;
  classificationUrl = '';
  classificationAt = 0;
}

/**
 * Verdict for the tracked video. It is only ever cached for a moment: right
 * after an SPA navigation the page still describes the previous video, so a
 * verdict pinned to a URL would stick a wrong answer to the new one.
 *
 * @param fresh - Re-evaluate now; used right before a queue/send decision.
 */
function classifyVideo(fresh = false): VideoClassification {
  const adapter = getActiveVideoAdapter();
  if (!adapter || !currentUrl) return UNKNOWN_CLASSIFICATION;

  const now = performance.now();
  const cached = classificationUrl === currentUrl;
  if (!fresh && cached && now - classificationAt < CLASSIFICATION_TTL_MS) {
    return classification;
  }
  // The page has moved on to something else: keep what was known about this video.
  if (!trackedVideo || resolveTrackingUrl(adapter, trackedVideo) !== currentUrl) {
    return cached ? classification : UNKNOWN_CLASSIFICATION;
  }

  const meta = engine.view()?.meta;
  classification = {
    isJapanese: adapter.isLikelyJapanese(),
    isMusic: adapter.isMusic(),
    isForeignSubtitled: adapter.isForeignSubtitled?.() ?? false,
    isLive: adapter.isLive?.() ?? false,
    channelRule: channelRuleFor(cachedConfig.channelRules, meta?.channelId, meta?.channelName ?? ''),
  };
  classificationUrl = currentUrl;
  classificationAt = now;
  return classification;
}

let _adPlayingCached = false;
let _adPlayingLastCheck = 0;

function isAdPlaying(): boolean {
  const now = performance.now();
  if (now - _adPlayingLastCheck < 500) return _adPlayingCached;
  _adPlayingLastCheck = now;

  const adapter = getActiveVideoAdapter();
  _adPlayingCached = adapter ? adapter.isAdPlaying(document) : false;
  return _adPlayingCached;
}

const engine = new PlayerTrackerEngine({
  classify: classifyVideo,
  config: () => cachedConfig,
  onUpdate: (currentSecs, totalSecs) => {
    if (!trackedVideo || !currentUrl || isYouTubeShorts()) return;
    const rendered = `${Math.floor(currentSecs)}|${Math.floor(totalSecs)}|${currentUrl}`;
    if (rendered === lastRendered) return;
    lastRendered = rendered;
    paintBadge(currentSecs, totalSecs);
  },
  onSent: (title) => showToast('Success', `Sent to NihongoTracker: ${title || 'video'}`),
});

const badgeRenderer = new BadgeRenderer(
  (vid) => getActiveVideoAdapter()?.getTimestampContainer?.(vid) || null,
  () => {
    const video = classifyVideo();
    return {
      hidden: isAdPlaying() || isBadgeHidden(cachedConfig, video),
      status: badgeStatus(engine.view(), notTrackedReason(video, cachedConfig), isAutoSendEnabled(cachedConfig)),
    };
  },
  // Theme colours are set on the elements themselves.
  () => applyCachedTheme(cachedConfig),
);

function paintBadge(currentSecs: number = engine.getLiveWatched(), totalSecs: number = engine.getTotal(currentSecs)) {
  if (!trackedVideo) return;
  badgeRenderer.ensureCounter(currentSecs, totalSecs, cachedConfig, trackedVideo, handleBadgeClick);
}

/** Repaint with the current status (queued, not tracked, hidden). */
function refreshBadge() {
  badgeRenderer.invalidate();
  paintBadge();
}

/* ── Manual log ── */

async function submitManualLog(entry: ManualLog): Promise<boolean> {
  const reply = await engine.logManually(entry);
  if (!reply.ok) {
    showToast('Error', `Log failed: ${reply.error}`, true);
    return false;
  }
  if (!reply.logged) {
    showToast('NihongoTracker', `Not sent yet (${reply.error ?? 'no connection'}). Kept in the queue and retried.`, true);
  } else if (!reply.duplicate) {
    showToast('Success', 'Log sent to NihongoTracker!');
  }
  refreshBadge();
  return true;
}

async function setChannelRule(channelKey: string, channelName: string, rule: 'always' | 'never' | null): Promise<boolean> {
  // A rule saved by name, before the channel id was known, would still apply.
  const nameKey = `name:${channelName.trim()}`;
  if (channelKey !== nameKey && cachedConfig.channelRules?.[nameKey]) {
    await bg({ action: 'CHANNEL_RULE_SET', channelKey: nameKey, rule: null });
  }
  const reply = await bg({ action: 'CHANNEL_RULE_SET', channelKey, name: channelName, rule });
  if (!reply.ok) showToast('Error', reply.error, true);
  return reply.ok;
}

async function handleBadgeClick() {
  if (isYouTubeShorts()) return;
  if (document.getElementById('nt-modal-popup')) {
    cleanupActiveModal();
    return;
  }
  const adapter = getActiveVideoAdapter();
  const view = engine.view();
  if (isManualLogging || !adapter || !view || !trackedVideo) return;
  isManualLogging = true;

  try {
    const channelName = view.meta.channelName || await adapter.getChannelName();
    let title = view.meta.title || getVideoTitle();
    if (!title && hostMatches(window.location.hostname, 'youtube.com')) {
      const data = await fetchYouTubeVideoData(view.url);
      title = data?.video?.title?.contentTitleNative || data?.video?.title?.contentTitleEnglish || '';
    }
    const config = await configStorage.getValue();

    // The page may have moved on while these were read.
    const badgeEl = document.getElementById(BADGE_ID);
    if (!badgeEl || !trackedVideo || engine.view()?.url !== view.url) {
      isManualLogging = false;
      return;
    }
    engine.setMeta({ title, channelName });
    const session = engine.view()!;
    const video = classifyVideo(true);
    const channelKey = channelKeyOf(session.meta.channelId, channelName);
    const duration = trackedVideo.duration;

    await showNTEditModal(badgeEl, cachedConfig.theme ?? 'dark-amber', {
      channelName,
      videoTitle: stripVideoTitle(title),
      sessionSecs: session.secs,
      earlierSecs: session.earlierSecs,
      durationSecs: duration,
      isLive: video.isLive || duration === Infinity,
      showTotal: config.showTotalInBadge ?? true,
      channelRule: video.channelRule,
    }, {
      onConfirm: submitManualLog,
      onToggleShowTotal: (showTotalInBadge) => {
        void bg({ action: 'CONFIG_PATCH', patch: { showTotalInBadge } });
      },
      onChannelRule: channelKey ? (rule) => setChannelRule(channelKey, channelName, rule) : undefined,
    }, () => {
      isManualLogging = false;
    });
  } catch (err) {
    isManualLogging = false;
    reportError('Failed to open the manual log', err);
  }
}

/* ── Player binding ── */

let activeVideoElement: HTMLVideoElement | null = null;
let boundVideoListeners: Record<string, EventListener> = {};

function unbindActiveVideoListeners() {
  if (activeVideoElement) {
    for (const [event, listener] of Object.entries(boundVideoListeners)) {
      activeVideoElement.removeEventListener(event, listener);
    }
    boundVideoListeners = {};
    activeVideoElement = null;
  }
  if (channelPollInterval) {
    clearInterval(channelPollInterval);
    channelPollInterval = null;
  }
}

/** Stop following the element; the engine keeps the session in case the video comes back. */
function release() {
  // Written while the page may still describe this video.
  engine.detach();
  unbindActiveVideoListeners();
  trackedVideo = null;
  currentUrl = '';
  lastRendered = '';
  invalidateClassification();
  document.getElementById(BADGE_ID)?.remove();
}

function bindVideo(adapter: VideoSiteAdapter, vid: HTMLVideoElement, trackingUrl: string) {
  const onPlaying = () => {
    if (isAdPlaying() || isYouTubeShorts()) return;
    engine.startPlayClock(vid);
  };
  const onPlay = () => {
    onPlaying();
    if (!isAdPlaying()) engine.handleRestart(vid);
  };
  const onPause = () => {
    engine.flushPlayClock();
    if (!isAdPlaying()) void engine.sync();
  };
  const onWaiting = () => { engine.flushPlayClock(); };
  const onSeeking = () => { engine.handleSeeking(); };
  const onSeeked = () => {
    if (isYouTubeShorts()) return;
    engine.handleSeeked(vid);
    engine.handleRestart(vid);
  };
  const onRateChange = () => { engine.handleRateChange(); };
  const onTimeUpdate = () => {
    if (isYouTubeShorts()) return;

    // Checked before the clock is touched: an ad plays in this same element,
    // and none of its positions may be measured against the video's.
    if (isAdPlaying()) {
      engine.interruptPlayback();
      document.getElementById(BADGE_ID)?.remove();
      return;
    }

    const now = performance.now();
    if (now - lastTickTime < 1000) {
      engine.updateBadgeLive(vid);
      return;
    }
    lastTickTime = now;

    // The element may have moved on to another video without a navigation event.
    if (resolveTrackingUrl(adapter, vid) !== trackingUrl) {
      attach(vid);
      return;
    }
    engine.setMeta({ title: getVideoTitle() });
    engine.updateBadgeLive(vid);
    engine.tick();
  };
  const onEnded = () => {
    if (isAdPlaying() || isYouTubeShorts()) return;
    engine.ended().then(refreshBadge).catch((err) => reportError('Failed to record the finished video', err));
  };
  const onEmptied = () => {
    // The element was handed a new source: an ad break, or the next video
    // loaded into it before any navigation event reached this script.
    engine.interruptPlayback();
    if (resolveTrackingUrl(adapter, vid) !== trackingUrl) release();
  };

  activeVideoElement = vid;
  boundVideoListeners = {
    playing: onPlaying, play: onPlay, pause: onPause, waiting: onWaiting, seeking: onSeeking,
    seeked: onSeeked, ratechange: onRateChange, timeupdate: onTimeUpdate, ended: onEnded, emptied: onEmptied
  };
  for (const [event, listener] of Object.entries(boundVideoListeners)) {
    vid.addEventListener(event, listener);
  }
}

/** The channel shows up a moment after the video; ask until it does. */
function pollChannel(adapter: VideoSiteAdapter, vid: HTMLVideoElement, trackingUrl: string) {
  const isCurrent = () => trackedVideo === vid && currentUrl === trackingUrl;

  const tryChannel = async () => {
    const foundId = await adapter.getChannelId();
    const foundName = await adapter.getChannelName();

    // The lookups are async; drop results that arrive after a navigation.
    if (!isCurrent()) return;

    const meta = engine.view()?.meta;
    if ((foundId && foundId !== meta?.channelId) || (foundName && foundName !== meta?.channelName)) {
      engine.setMeta({ channelId: foundId, channelName: foundName });
      invalidateClassification();
      refreshBadge();
    }
  };
  const run = () => tryChannel().catch((err) => reportError('Channel lookup failed', err));

  void run();
  let attempts = 0;
  const poll = setInterval(async () => {
    await run();
    const meta = engine.view()?.meta;
    // Compare against this timer, not the shared handle: by the time the lookup
    // resolves the handle may already belong to the next video's poll.
    if ((meta?.channelId && meta.channelName) || attempts++ > 20 || !isCurrent()) {
      clearInterval(poll);
      if (channelPollInterval === poll) channelPollInterval = null;
    }
  }, 500);
  channelPollInterval = poll;
}

const attach = (vid: HTMLVideoElement) => {
  const adapter = getActiveVideoAdapter();
  if (!adapter) return;

  const trackingUrl = resolveTrackingUrl(adapter, vid);
  if (!trackingUrl) {
    // Shorts, hover previews and pages without a video are never tracked; only
    // stop when the tracked element is the one that stopped qualifying.
    if (trackedVideo && (isYouTubeShorts() || vid === trackedVideo)) release();
    return;
  }

  if (currentUrl === trackingUrl && trackedVideo === vid) {
    return;
  }

  unbindActiveVideoListeners();
  trackedVideo = vid;
  currentUrl = trackingUrl;
  lastRendered = '';
  invalidateClassification();

  // The same video again keeps its session; another one ends the previous session.
  if (engine.open(trackingUrl, vid) === 'new') {
    clearExtractionCaches();
    cleanupPlaylistModal({ keepBusy: true });
    cleanupActiveModal();
    document.getElementById(BADGE_ID)?.remove();
  }

  bindVideo(adapter, vid, trackingUrl);
  if (!vid.paused && !vid.ended && !isAdPlaying()) {
    engine.startPlayClock(vid);
  }
  pollChannel(adapter, vid, trackingUrl);
};

/* ── Playlist button ── */

/** Visible: YouTube keeps hidden pages, and their playlist panels, in the document. */
const isShown = (el: Element): boolean => !el.closest('[hidden]') && el.getClientRects().length > 0;

function isPlaylistOrPodcastPage(): boolean {
  const pathname = window.location.pathname;
  const hasList = new URLSearchParams(window.location.search).has('list');
  const isChannelRoute = pathname.startsWith('/@') || pathname.startsWith('/channel/') || pathname.startsWith('/c/') || pathname.startsWith('/user/');
  if (isChannelRoute && !hasList) return false;
  return hasList || pathname.startsWith('/playlist')
    || Array.from(document.querySelectorAll('ytd-playlist-header-renderer, ytd-playlist-panel-renderer')).some(isShown);
}

/**
 * Resolves the target playlist header or panels.
 * Sequential search filters guarantee that only a single active container is ever returned,
 * preventing double-button rendering errors on YouTube SPA page transitions.
 */
function getActivePlaylistContainers(): HTMLElement[] {
  const adapter = getActiveVideoAdapter();
  if (!adapter || !isPlaylistOrPodcastPage() || isYouTubeShorts()) {
    return [];
  }
  return adapter.getPlaylistContainers(document);
}

function getActiveAccentColor(): string {
  const theme = cachedConfig.theme ?? 'dark-amber';
  const resolvedColors = resolveThemeColors(theme, cachedConfig.customThemes);
  return resolvedColors.accent || '#F5B831';
}

function runPlaylistInjection(): boolean {
  if (typeof window === 'undefined') return false;
  if (!hostMatches(window.location.hostname, 'youtube.com')) return false;
  if (!cachedConfig || cachedConfig.enablePlaylistLogger === false || cachedConfig.hidePlaylistBadgeIcon === true || isYouTubeShorts()) return false;

  const targets = getActivePlaylistContainers();
  if (targets.length === 0) return false;

  const resolvedAccent = getActiveAccentColor();
  let injectedAny = false;
  const adapter = getActiveVideoAdapter();
  if (!adapter) return false;

  for (const targetContainer of targets) {
    const existingBtn = targetContainer.querySelector('.nt-playlist-logger') as HTMLElement;
    if (existingBtn) {
      // Ensure existing button style properties use the dynamic variable on theme changes
      existingBtn.style.setProperty('color', `var(--color-accent, ${resolvedAccent})`, 'important');
      const path = existingBtn.querySelector('path');
      if (path) {
        path.style.setProperty('fill', 'currentColor', 'important');
      }
      injectedAny = true;
      continue;
    }

    try {
      const btn = document.createElement('button');
      btn.className = 'nt-playlist-logger style-scope ytd-menu-renderer';
      btn.title = 'Log playlist videos';
      btn.setAttribute('aria-label', 'Log playlist videos');
      setSafeHTML(btn, `
        <svg style="filter:none !important; box-shadow:none !important;" width="24" height="24" viewBox="0 0 24 24">
          <path d="M4 6H2v14c0 1.1.9 2 2 2h14v-2H4V6zm16-4H8c-1.1 0-2 .9-2 2v12c0 1.1.9 2 2 2h12c1.1 0 2-.9 2-2V4c0-1.1-.9-2-2-2zm0 14H8V4h12v12zM10 5.5v9l6-4.5-6-4.5z" style="fill: currentColor !important;" />
        </svg>
      `);

      Object.assign(btn.style, {
        background: 'transparent',
        border: 'none',
        cursor: 'pointer',
        margin: '0 4px',
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        width: '40px',
        height: '40px',
        borderRadius: '50%',
        transition: 'background-color 0.2s',
        flexShrink: '0'
      });
      btn.style.setProperty('filter', 'none', 'important');
      btn.style.setProperty('box-shadow', 'none', 'important');
      btn.style.setProperty('color', `var(--color-accent, ${resolvedAccent})`, 'important');

      btn.onmouseenter = () => btn.style.backgroundColor = 'rgba(255, 255, 255, 0.2)';
      btn.onmouseleave = () => btn.style.backgroundColor = 'transparent';
      btn.onclick = (e) => {
        // Blocks event propagation to avoid re-triggering YouTube mutations on click
        e.preventDefault();
        e.stopPropagation();
        if (!e.isTrusted) return;

        const isInline = targetContainer.closest('ytd-playlist-panel-renderer') !== null;
        showPlaylistSelectorModal(btn, isInline, cachedConfig.theme ?? 'dark-amber')
          .catch((err) => reportError('Failed to open the playlist logger', err));
      };

      adapter.injectPlaylistButton(targetContainer, btn);
      injectedAny = true;
    } catch (err) {
      reportError('Failed to inject playlist button', err);
    }
  }
  return injectedAny;
}

function runVideoInjection() {
  if (isYouTubeShorts()) {
    document.getElementById(BADGE_ID)?.remove();
    return;
  }
  const vid = findMainVideo();
  if (vid) {
    try {
      attach(vid);
    } catch (err) {
      reportError('Failed to attach to video element', err);
    }
  }
}

function applyCachedTheme(c: TrackerConfig) {
  const theme = c.theme ?? 'dark-amber';
  applyThemeToDocument(theme, c.font ?? 'sans', resolveThemeColors(theme, c.customThemes), {
    useStaticInPageLogo: c.useStaticInPageLogo === true,
  });
  injectModalStyles(getTheme(theme));
}

export default defineContentScript({
  matches: [
    '*://*.youtube.com/*',
    '*://music.youtube.com/*'
  ],
  cssInjectionMode: 'manifest',

  async main(ctx) {
    cachedConfig = await configStorage.getValue() || {};

    applyCachedTheme(cachedConfig);

    browser.runtime.onMessage.addListener((req: any) => {
      if (req?.action === 'SHOW_TOAST') {
        const title = String(req.title || '');
        const isError = typeof req.error === 'boolean' ? req.error : /fail|error/i.test(title);
        showToast(title, String(req.message || ''), isError, req.toastId ? String(req.toastId) : undefined);
      }
    });

    const unwatches: (() => void)[] = [];

    const handlePlayEvent = (e: Event) => {
      if (isYouTubeShorts()) return;
      const target = e.target as HTMLVideoElement;
      if (target && target.tagName === 'VIDEO') attach(target);
    };
    window.addEventListener('play', handlePlayEvent, true);
    window.addEventListener('playing', handlePlayEvent, true);

    let healingLoopTimer: ReturnType<typeof setInterval> | null = null;
    const startHealingLoop = (intervalTime = 1000) => {
      if (healingLoopTimer) clearInterval(healingLoopTimer);
      healingLoopTimer = setInterval(() => {
        if (!isYouTubeShorts()) {
          const vid = findMainVideo();
          if (vid) {
            // No-op while already attached to this element for this video;
            // otherwise (re)attaches, or releases once the page stops qualifying.
            attach(vid);
            if (vid === trackedVideo && !vid.paused && !vid.ended && !isAdPlaying()) engine.updateBadgeLive(vid);
          }
        }

        if (!trackedVideo) return;
        if (isAdPlaying()) {
          engine.interruptPlayback();
        } else if (trackedVideo.paused || trackedVideo.ended || isYouTubeShorts()) {
          engine.flushPlayClock();
        } else if (engine.getPlayClockStart() < 0 && !engine.getIsUserSeeking()) {
          engine.startPlayClock(trackedVideo);
        }
      }, intervalTime);
    };

    startHealingLoop(1000);

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        void engine.sync();
        startHealingLoop(5000);
      } else {
        startHealingLoop(1000);
      }
    };
    document.addEventListener('visibilitychange', handleVisibilityChange);
    const handlePageHide = () => { void engine.sync(); };
    window.addEventListener('pagehide', handlePageHide);

    let pageObserver: MutationObserver | null = null;
    let pageObserverTimeout: number | null = null;

    const startTargetedObserver = () => {
      if (isYouTubeShorts()) {
        document.getElementById(BADGE_ID)?.remove();
        return;
      }

      // Clean up past observers to resolve memory leak risks
      if (pageObserver) {
        pageObserver.disconnect();
        pageObserver = null;
      }
      if (pageObserverTimeout) {
        clearTimeout(pageObserverTimeout);
        pageObserverTimeout = null;
      }

      const activeUrlOnNavigation = window.location.href;

      // Re-apply theme properties to document context on SPA page changes
      applyCachedTheme(cachedConfig);

      runVideoInjection();
      runPlaylistInjection();

      const target = document.querySelector('ytd-page-manager') || document.body;
      let rafPending = false;

      pageObserver = new MutationObserver((mutations) => {
        if (window.location.href !== activeUrlOnNavigation) return;
        let isRelevant = false;
        const len = mutations.length;
        for (let i = 0; i < len; i++) {
          const added = mutations[i].addedNodes;
          const addedLen = added.length;
          for (let j = 0; j < addedLen; j++) {
            const node = added[j];
            if (node instanceof HTMLElement) {
              const nodeName = node.nodeName;
              if (nodeName.includes('-') || node.id === 'playlist-action-menu' || node.id === 'top-level-buttons-computed') {
                isRelevant = true;
                break;
              }
            }
          }
          if (isRelevant) break;
        }
        if (!isRelevant) return;
        if (rafPending) return;

        rafPending = true;
        requestAnimationFrame(() => {
          rafPending = false;
          runVideoInjection();
          runPlaylistInjection();
        });
      });

      pageObserver.observe(target, { childList: true, subtree: true });

      pageObserverTimeout = window.setTimeout(() => {
        if (pageObserver) {
          pageObserver.disconnect();
          pageObserver = null;
        }
      }, 10000);
    };

    startTargetedObserver();

    const handleYtNavigateFinish = startTargetedObserver;
    window.addEventListener('yt-navigate-finish', handleYtNavigateFinish);

    const handleYtNavigateStart = () => {
      cleanupPlaylistModal({ keepBusy: true });
      cleanupActiveModal();
      release();
      clearExtractionCaches();
    };
    window.addEventListener('yt-navigate-start', handleYtNavigateStart);

    // An update or reload of the extension orphans this script. WXT notices on the
    // next tick and the UI is removed, instead of timing what can no longer be saved.
    ctx.setInterval(() => {}, 5000);

    ctx.onInvalidated(() => {
      // 1. Clear intervals
      if (healingLoopTimer) clearInterval(healingLoopTimer);
      if (channelPollInterval) {
        clearInterval(channelPollInterval);
        channelPollInterval = null;
      }
      if (pageObserverTimeout) {
        clearTimeout(pageObserverTimeout);
        pageObserverTimeout = null;
      }

      // 2. Disconnect observers
      if (pageObserver) {
        pageObserver.disconnect();
        pageObserver = null;
      }

      // 3. Remove event listeners
      window.removeEventListener('play', handlePlayEvent, true);
      window.removeEventListener('playing', handlePlayEvent, true);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      window.removeEventListener('pagehide', handlePageHide);
      window.removeEventListener('yt-navigate-finish', handleYtNavigateFinish);
      window.removeEventListener('yt-navigate-start', handleYtNavigateStart);

      // 4. Clean up video elements and active video listeners
      unbindActiveVideoListeners();
      trackedVideo = null;

      // 5. Clean up modals, badges, and elements
      cleanupPlaylistModal();
      cleanupActiveModal();
      document.getElementById(BADGE_ID)?.remove();
      document.querySelectorAll('.nt-playlist-logger').forEach(el => el.remove());

      // 6. Run storage unwatches
      unwatches.forEach(fn => fn());
    });

    unwatches.push(
      configStorage.watch((newCfg) => {
        if (newCfg) {
          cachedConfig = newCfg;
          invalidateClassification();
          applyCachedTheme(newCfg);
          engine.reclassify();
          refreshBadge();

          if (newCfg.enablePlaylistLogger === false || newCfg.hidePlaylistBadgeIcon === true) {
            document.querySelectorAll('.nt-playlist-logger').forEach(el => el.remove());
          } else runPlaylistInjection();
        }
      })
    );

    unwatches.push(
      videoQueueStorage.watch((queue) => {
        engine.onQueueChanged(queue ?? []);
        refreshBadge();
      })
    );
  },
});
