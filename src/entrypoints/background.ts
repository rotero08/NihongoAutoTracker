/**
 * ── Background Service Worker ────────────────────────────────────────────────
 * Central dispatcher context handling browser events and message handshakes.
 * It owns the queues: the queue service is the only writer and the only sender.
 */

import { defineBackground } from '#imports';
import { fetchYoutubeVideoInfo, searchMedia } from '@/lib/api/nihongotracker';
import { importStremioFromTrakt } from '@/lib/api/trakt';
import { ACTIVE_SETTINGS_TAB_KEY, LAST_FLUSH_DATE_KEY, STREMIO_LAST_POLL_AT_KEY } from '@/lib/constants';
import { isProtocolAction, senderKind, type LogDirectReplyFields, type Request } from '@/lib/messaging/protocol';
import { getMediaHistory, getPlaylist, getVideoInfo, searchReadingMedia } from '@/lib/nt/reads';
import { createMessageHost } from '@/lib/queue/host';
import { migrate } from '@/lib/queue/migrate';
import { postLog } from '@/lib/queue/post';
import { createQueueService } from '@/lib/queue/service';
import { countJapanese } from '@/lib/reading/count';
import { findReaderByUrl } from '@/lib/reading/readers';
import { estimateReadingSpeed, type ReadingSpeedStats } from '@/lib/reading/speed';
import { configStorage } from '@/lib/storage/config';
import { addDebugLog, clearRamLogs, getRamLogs, pushRamLog, restoreRamLogs } from '@/lib/storage/debug';
import { readingQueueStorage, stremioQueueStorage, videoQueueStorage } from '@/lib/storage/queues';
import type { TrackerConfig } from '@/lib/types';
import { THEMES, parseColorToRgb, rgbToHsl } from '@/lib/ui/themes';
import { isSafeCssColor } from '@/lib/utils/color';
import { hostMatches } from '@/lib/utils/hosts';
import { newId } from '@/lib/utils/ids';
import { toSearchType } from '@/lib/utils/media-type';
import { notify, toastInTab } from '@/lib/utils/toast';
import { storage } from 'wxt/utils/storage';

const STREMIO_POLL_ALARM = 'stremioTraktPoll';
const FLUSH_ALARM = 'flushDaily';
/** Exists only while a send is waiting, or an auto-send session may go idle. */
const RETRY_ALARM = 'natSendRetry';
const KANA = /[\u3041-\u3096\u309d-\u309f\u30a1-\u30fa\u30fc-\u30ff\uff66-\uff9f]/;

/** The watch page of a YouTube link, or null when it is not one. */
function youtubeUrl(value: string | undefined): string | null {
  if (!value) return null;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (!hostMatches(url.hostname, 'youtube.com') && !hostMatches(url.hostname, 'youtu.be')) return null;
  const videoId = hostMatches(url.hostname, 'youtu.be')
    ? url.pathname.slice(1).split('/')[0]
    : url.searchParams.get('v') ?? url.pathname.match(/^\/(?:shorts|live|embed)\/([^/]+)/)?.[1];
  return videoId ? `https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}` : null;
}

/** The page address without query or fragment; a local file by its name only. */
function pageAddress(value: string | undefined): string {
  try {
    const url = new URL(value ?? '');
    if (url.protocol === 'file:') return `file:///${url.pathname.split('/').pop() ?? ''}`;
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.origin + url.pathname : 'https://unknown.invalid/';
  } catch {
    return 'https://unknown.invalid/';
  }
}

export default defineBackground(() => {
  const actionAPI = browser.action || (browser as any).browserAction;
  let stremioPollInFlight = false;

  const reportError = (message: string, err: unknown) =>
    addDebugLog('ERROR', 'Background', message, err);

  (globalThis as any).__NT_APPEND_RAM_LOG__ = (entry: any) => {
    pushRamLog(entry);
  };

  const service = createQueueService({
    post: postLog,
    config: () => configStorage.getValue(),
    notify: (title, message, options) => notify(title, message, options),
    now: () => Date.now(),
    newId,
  });
  const host = createMessageHost(service, {
    search: (mediaType, query) =>
      mediaType === 'anime' || mediaType === 'movie' || mediaType === 'tv show'
        ? searchMedia({ search: query, type: toSearchType(mediaType), perPage: 10 })
        : searchReadingMedia(query, mediaType),
    mediaHistory: getMediaHistory,
    playlist: getPlaylist,
    videoInfo: getVideoInfo,
    importTrakt: () => importStremioFromTrakt({ force: true }),
  });
  // `bg` in this context calls the handlers directly.
  (globalThis as any).__NAT_QUEUE_HOST__ = host;

  // Queued first on the storage chain, so every later write sees migrated data.
  const ready = migrate({ now: () => Date.now(), newId })
    .catch((err) => reportError('Could not upgrade stored data', err));

  // Menus outlive the worker in MV3 but not a persistent background page, so
  // they are rebuilt on every start. Clearing first avoids the "duplicate id"
  // error that creating them again would raise each time the worker wakes up.
  browser.contextMenus.removeAll().then(() => {
    browser.contextMenus.create({
      id: 'log-text',
      title: 'Log to NihongoTracker',
      contexts: ['selection'],
    });

    browser.contextMenus.create({
      id: 'log-yt-video',
      title: 'Log this video to NihongoTracker',
      documentUrlPatterns: ['*://*.youtube.com/*'],
      contexts: ['page', 'video'],
    });

    // A link to a video, on any site.
    browser.contextMenus.create({
      id: 'log-yt-link',
      title: 'Log linked video to NihongoTracker',
      targetUrlPatterns: ['*://*.youtube.com/watch*', '*://*.youtube.com/shorts/*', '*://*.youtube.com/live/*', '*://youtu.be/*'],
      contexts: ['link'],
    });
  }).catch((err) => reportError('Could not register context menus', err));

  browser.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    try {
      if (isProtocolAction(msg?.action)) {
        const kind = senderKind(sender, browser.runtime.getURL(''));
        ready
          .then(() => host.handle(msg as Request, { kind: kind === 'unknown' ? 'content' : kind, tabId: sender.tab?.id }))
          .then((reply) => {
            sendResponse(reply);
            scheduleRetrySync();
          })
          .catch((err) => sendResponse({ ok: false, success: false, error: String(err?.message ?? err) }));
        return true;
      }

      if (msg.action === 'ADD_DEBUG_LOG') {
        pushRamLog(msg.entry);
        sendResponse({ success: true });
        return;
      }

      if (msg.action === 'GET_DEBUG_LOGS') {
        sendResponse({ logs: getRamLogs() });
        return;
      }

      if (msg.action === 'CLEAR_DEBUG_LOGS') {
        clearRamLogs();
        sendResponse({ success: true });
        return;
      }

      if (msg.action === 'GET_ACTIVE_TAB_TITLE') {
        // Only reader frames get the title, and only of their own tab.
        configStorage.getValue()
          .then((cfg) => {
            const allowed = !!sender.url && !!findReaderByUrl(sender.url, cfg);
            sendResponse({ title: allowed ? sender.tab?.title || '' : '' });
          })
          .catch(() => sendResponse({ title: '' }));
        return true; // Keep message channel open asynchronously
      }

      if (msg.action === 'NOTIFY') {
        const title = String(msg.title ?? '').slice(0, 200);
        const message = String(msg.message ?? '').slice(0, 500);
        void toastInTab(title, message, title === 'Error', sender.tab?.id);
        browser.runtime.sendMessage({ action: 'SHOW_TOAST', title, message }).catch(() => null);
        return;
      }

      if (msg.action === 'QUEUE_UPDATED') {
        refreshBadge();
        scheduleRetrySync();
      }

      if (msg.action === 'GET_QUEUE_COUNT') {
        Promise.all([
          videoQueueStorage.getValue(),
          readingQueueStorage.getValue(),
          stremioQueueStorage.getValue(),
        ]).then(([video, reading, stremio]) => {
          try {
            sendResponse({ count: (video?.length || 0) + (reading?.length || 0) + (stremio?.length || 0) });
          } catch {
            /* The asking page closed before the count was ready. */
          }
        }).catch(() => null);
        return true;
      }

      if (msg.action === 'OPEN_SETTINGS') {
        const settingsUrl = browser.runtime.getURL("/settings.html");
        browser.tabs.query({ url: settingsUrl + '*' })
          .then((tabs) => {
            const existing = tabs.find(t => t.url && t.url.startsWith(settingsUrl));
            if (existing) {
              const tabId = existing.id;
              const winId = existing.windowId;
              if (tabId !== undefined) {
                browser.tabs.update(tabId, { active: true })
                  .then(() => {
                    if (winId !== undefined) {
                      return browser.windows.update(winId, { focused: true });
                    }
                  })
                  .then(() => {
                    if (msg.tab) {
                      return browser.tabs.sendMessage(tabId, { action: 'SWITCH_SETTINGS_TAB', tab: msg.tab });
                    }
                  })
                  .catch(() => null);
              }
            } else {
              if (msg.tab) {
                storage.setItem(ACTIVE_SETTINGS_TAB_KEY, msg.tab).catch(() => null);
                browser.tabs.create({ url: settingsUrl }).catch(() => null);
              } else {
                browser.tabs.create({ url: settingsUrl }).catch(() => null);
              }
            }
          }).catch(() => null);
      }
    } catch (err) {
      void reportError(`Message handler failed for action "${msg?.action}"`, err);
    }
  });

  /* ── Context menus ──────────────────────────────────────────────────────── */

  /** Report a direct log made from a menu. */
  function announce(reply: { ok: boolean; error?: string } & Partial<LogDirectReplyFields>, tabId?: number) {
    if (!reply.ok) notify('Error', reply.error ?? 'Log failed', { tabId });
    else if (reply.logged) notify('Success', 'Log sent to NihongoTracker!', { tabId });
    else notify('Error', `Could not send (${reply.error ?? 'no reply'}). The log is queued.`, { tabId });
  }

  async function logYoutubeVideo(url: string, tabId?: number) {
    try {
      const data = await fetchYoutubeVideoInfo(url);
      if (!data?.video) throw new Error('No video data found');
      const video = data.video;
      const channel = data.channel;
      await ready;
      const reply = await host.handle({
        action: 'LOG_DIRECT',
        key: `nat:yt:${newId()}`,
        log: {
          kind: 'video',
          url,
          title: video.title?.contentTitleNative || video.title?.contentTitleEnglish || 'YouTube Video',
          channelName: channel?.title?.contentTitleNative || channel?.title?.contentTitleEnglish || 'Unknown Channel',
          channelId: channel?.contentId,
          minutes: Math.max(1, video.episodeDuration || 1),
          date: new Date().toISOString(),
        },
      }, { kind: 'background', tabId });
      announce(reply, tabId);
    } catch (err) {
      notify('Failed', err instanceof Error ? err.message : String(err), { tabId });
    }
  }

  /** Minutes to log for a selection: the page's reading time, else an estimate from the reading speed. */
  async function selectionTime(chars: number, page: any, cfg: TrackerConfig): Promise<{ minutes: number; usedMs: number }> {
    // Reader pages count their own time in the reader session.
    if (page?.tracked) return { minutes: 0, usedMs: 0 };
    const activeMs = Number(page?.activeMs) || 0;
    if (cfg.trackTime && activeMs > 0) {
      return { minutes: Math.max(1, Math.round(activeMs / 60000)), usedMs: activeMs };
    }
    const stats = await storage.getItem<ReadingSpeedStats>('local:userStats');
    return { minutes: Math.max(1, Math.round((chars / estimateReadingSpeed(stats, cfg)) * 60)), usedMs: 0 };
  }

  async function logSelection(info: { selectionText?: string; frameId?: number; pageUrl?: string }, tab: { id?: number; title?: string; url?: string }) {
    const tabId = tab.id!;
    const selection = info.selectionText!;
    const chars = countJapanese(selection);
    if (chars === 0) {
      notify('No Japanese Found', 'Selection had no Japanese characters.', { tabId });
      return;
    }

    const frameId = info.frameId ?? 0;
    let page: any;
    try {
      page = await browser.tabs.sendMessage(tabId, { action: 'GET_PAGE_READING' }, { frameId });
    } catch {
      /* No content script there (restricted page). */
    }
    if (!page) {
      // Trackers that only know the older message report whole minutes.
      try {
        const legacy = await browser.tabs.sendMessage(tabId, { action: 'GET_ACTIVE_TIME' });
        if (legacy?.minutes) page = { activeMs: legacy.minutes * 60000 };
      } catch {
        /* As above: log without a tracked time. */
      }
    }
    if (String(page?.lang ?? '').toLowerCase().startsWith('zh') && !KANA.test(selection)) {
      notify('No Japanese Found', 'The selection looks Chinese.', { tabId });
      return;
    }

    const cfg = await configStorage.getValue();
    const { minutes, usedMs } = await selectionTime(chars, page, cfg);
    await ready;
    const reply = await host.handle({
      action: 'LOG_DIRECT',
      key: `nat:sel:${newId()}`,
      log: {
        kind: 'web',
        title: tab.title || 'Unknown Title',
        url: pageAddress(info.pageUrl ?? tab.url),
        chars,
        minutes,
        date: new Date().toISOString(),
      },
    }, { kind: 'background', tabId });
    // The time is in the log now, sent or queued.
    if (reply.ok && usedMs > 0) {
      browser.tabs.sendMessage(tabId, { action: 'CONSUME_PAGE_READING', ms: usedMs }, { frameId }).catch(() => null);
    }
    announce(reply, tabId);
  }

  browser.contextMenus.onClicked.addListener(async (info, tab) => {
    if (info.menuItemId === 'log-yt-video' || info.menuItemId === 'log-yt-link') {
      const url = info.menuItemId === 'log-yt-link'
        ? youtubeUrl(info.linkUrl)
        : youtubeUrl(info.pageUrl) ?? youtubeUrl(tab?.url);
      if (url) await logYoutubeVideo(url, tab?.id);
      return;
    }
    if (info.menuItemId !== 'log-text' || !info.selectionText || !tab?.id) return;
    try {
      await logSelection(info, tab);
    } catch (err) {
      await reportError('Could not log the selection', err);
      notify('Error', 'Could not log the selection', { tabId: tab.id });
    }
  });

  /* ── Sending: retries, idle auto-send sessions, closed tabs ─────────────── */

  let retrying: Promise<void> | null = null;

  /** Finish and retry sends; one run at a time. */
  function runRetries(): Promise<void> {
    retrying ??= (async () => {
      try {
        await service.resumePending();
        await service.sendIdle();
      } catch (err) {
        await reportError('Retrying queued logs failed', err);
      } finally {
        retrying = null;
        scheduleRetrySync();
      }
    })();
    return retrying;
  }

  let retrySync: Promise<unknown> = Promise.resolve();

  function scheduleRetrySync() {
    retrySync = retrySync.then(async () => {
      if (!browser.alarms) return;
      const needed = await service.needsRetryAlarm(await configStorage.getValue());
      const existing = await browser.alarms.get(RETRY_ALARM);
      if (needed && !existing) await browser.alarms.create(RETRY_ALARM, { periodInMinutes: 1 });
      else if (!needed && existing) await browser.alarms.clear(RETRY_ALARM);
    }).catch((err) => reportError('Could not schedule retries', err));
  }

  browser.tabs.onRemoved.addListener((tabId) => {
    ready
      .then(() => service.tabClosed(tabId))
      .then(() => scheduleRetrySync())
      .catch((err) => reportError('Could not send the closed tab’s videos', err));
  });

  /* ── End-of-day auto-send ───────────────────────────────────────────────── */

  let flushInFlight = false;

  const localDayKey = (date: Date) =>
    `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;

  function getNext2359Time(): number {
    const now = new Date();
    const target = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 59, 0, 0);
    if (target.getTime() <= now.getTime()) {
      target.setDate(target.getDate() + 1);
    }
    return target.getTime();
  }

  function scheduleFlushDailyAlarm() {
    if (!browser.alarms) return;
    const targetTime = getNext2359Time();
    browser.alarms.clear(FLUSH_ALARM).then(() => {
      browser.alarms.create(FLUSH_ALARM, { when: targetTime });
    }).catch(() => null);
  }

  /**
   * Send what the end of the day should have sent.
   *
   * At 23:59 that is the whole queue. At any other time (the browser was closed
   * at 23:59, so this runs at the next start) it is everything from before
   * today — which is also how items left behind on earlier days get caught up.
   * Each covered day is attempted once; network failures are retried later.
   */
  async function runEndOfDayFlush() {
    if (flushInFlight) return;
    flushInFlight = true;
    try {
      await ready;
      const cfg = await configStorage.getValue();
      if (!cfg.autoSendEndOfDay || !cfg.apiKey) return;

      const now = new Date();
      const isEndOfDay = now.getHours() === 23 && now.getMinutes() >= 59;
      const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
      const cutoff = isEndOfDay ? now.getTime() : startOfToday - 1;
      const coveredDay = localDayKey(new Date(cutoff));

      if ((await storage.getItem(LAST_FLUSH_DATE_KEY)) === coveredDay) return;
      await storage.setItem(LAST_FLUSH_DATE_KEY, coveredDay);

      const result = await service.endOfDay(cutoff);
      refreshBadge();
      scheduleRetrySync();

      if (result.failed > 0) {
        notify('End-of-day send failed', `${result.failed} queued ${result.failed === 1 ? 'log' : 'logs'} could not be sent and stayed in the queue.`);
      } else if (result.sent > 0) {
        notify('Queue sent', `${result.sent} queued ${result.sent === 1 ? 'log was' : 'logs were'} sent to NihongoTracker.`);
      }
    } catch (err) {
      await reportError('End-of-day send failed', err);
    } finally {
      flushInFlight = false;
    }
  }

  /**
   * The poll alarm only exists while the Stremio integration is connected, and
   * fires at the configured cadence. An unconditional one-minute alarm would
   * wake the worker for every user, forever, to find nothing to do.
   */
  async function syncStremioAlarm(cfg: TrackerConfig) {
    if (!browser.alarms) return;
    try {
      const existing = await browser.alarms.get(STREMIO_POLL_ALARM);
      if (cfg.stremioEnabled !== true || !cfg.traktAccessToken) {
        if (existing) await browser.alarms.clear(STREMIO_POLL_ALARM);
        return;
      }
      const periodInMinutes = Math.max(1, Number(cfg.stremioPollMinutes ?? 5));
      if (existing?.periodInMinutes !== periodInMinutes) {
        browser.alarms.create(STREMIO_POLL_ALARM, { periodInMinutes });
      }
    } catch (err) {
      await reportError('Could not schedule the Trakt poll', err);
    }
  }

  if (browser.alarms) {
    scheduleFlushDailyAlarm();

    browser.alarms.onAlarm.addListener(async (alarm) => {
      if (alarm.name === STREMIO_POLL_ALARM) {
        await ready;
        await pollStremioTrakt(true);
        scheduleRetrySync();
        return;
      }
      if (alarm.name === RETRY_ALARM) {
        await ready;
        await runRetries();
        return;
      }
      if (alarm.name !== FLUSH_ALARM) return;

      scheduleFlushDailyAlarm();
      await runEndOfDayFlush();
    });
  }

  /** @param force - Skip the "polled recently" check (the alarm already is the schedule). */
  async function pollStremioTrakt(force: boolean) {
    if (stremioPollInFlight) return;
    stremioPollInFlight = true;
    try {
      const cfg = await configStorage.getValue();
      if (!cfg.stremioEnabled || !cfg.traktAccessToken) return;

      const pollMinutes = Math.max(1, Number(cfg.stremioPollMinutes ?? 5));
      const lastPoll = Number((await storage.getItem(STREMIO_LAST_POLL_AT_KEY)) || 0);
      if (!force && Date.now() - lastPoll < pollMinutes * 60 * 1000) return;

      await storage.setItem(STREMIO_LAST_POLL_AT_KEY, Date.now());
      const historyResult = await importStremioFromTrakt();
      if (historyResult.imported > 0) refreshBadge();
    } catch (err) {
      await addDebugLog('ERROR', 'Stremio', 'Failed to poll Trakt history', err);
    } finally {
      stremioPollInFlight = false;
    }
  }

  /* ── Toolbar badge and icon ─────────────────────────────────────────────── */

  const refreshBadge = () => {
    Promise.all([
      configStorage.getValue(),
      videoQueueStorage.getValue(),
      readingQueueStorage.getValue(),
      stremioQueueStorage.getValue()
    ]).then(([cfg, videoQueue, readingQueue, stremioQueue]) => {
      if ((cfg?.showQueueCountOnIcon ?? cfg?.showTotalInBadge) !== false) {
        const count = (videoQueue?.length || 0) + (readingQueue?.length || 0) + (stremioQueue?.length || 0);
        actionAPI.setBadgeText({ text: count > 0 ? String(count) : '' });
        actionAPI.setBadgeBackgroundColor({ color: '#f38ba8' });
      } else {
        actionAPI.setBadgeText({ text: '' });
      }
    }).catch(() => null);
  };

  refreshBadge();

  async function updateExtensionIcon(colors: any) {
    // Theme colours can come from shared theme codes: anything but a colour is ignored.
    const color = (value: unknown, fallback: string) => (isSafeCssColor(value) ? value : fallback);
    const accentColor = color(colors?.accent, '#f0b429');
    const accentHoverColor = color(colors?.accentHover, '#ffd060');
    const logoTextColor = color(colors?.logoText, '#f4f4f3');

    const createCanvas = (size: number) => {
      if (typeof document !== 'undefined') {
        const canvas = document.createElement('canvas');
        canvas.width = size; canvas.height = size;
        return canvas;
      }
      return new OffscreenCanvas(size, size);
    };

    const drawIconOfSize = (size: number) => {
      try {
        const canvas = createCanvas(size);
        const ctx = canvas.getContext('2d') as any;
        if (!ctx) return null;

        ctx.clearRect(0, 0, size, size);
        ctx.save();
        ctx.scale(size / 1996, size / 2000);

        const grad = ctx.createLinearGradient(0, 2000, 1996, 0);
        grad.addColorStop(0, accentColor);
        grad.addColorStop(1, accentHoverColor);

        const p1 = new Path2D("M 5.15169 4.91116 L 227.002 5.1235 L 303.231 4.89851 C 316.879 4.84169 330.966 4.60148 344.588 4.9931 C 349.275 5.12786 353.263 5.28615 356.291 8.67041 C 373.67 28.0987 390.237 49.7645 406.799 70.0154 L 518.649 207.361 L 864.445 633.27 C 1099.11 924.792 1331.77 1217.93 1562.38 1512.67 L 1822.26 1841.82 C 1862.82 1893.49 1907.26 1947.27 1945.73 2000 L 1386.04 2000 C 1370.28 1986.81 1338.29 1943.64 1324.29 1926.51 L 1183.25 1754.74 L 642.856 1098.9 L 479.588 899.661 L 433.947 843.861 C 420.372 827.106 408.23 811.388 393.231 795.828 C 394.003 811.198 393.317 829.088 393.277 844.767 L 393.166 932.786 L 393.166 932.786 L 393.036 1207.88 L 392.742 2000 L 5.7664 2000 C 3.98011 1976.53 5.21222 1942.73 5.1816 1918.26 L 5.24603 1751.57 L 5.11573 1234.05 L 5.07001 413.888 L 5.10066 140.547 C 5.11251 96.5711 3.97624 48.2916 5.15169 4.91116 z");
        ctx.fillStyle = grad; ctx.fill(p1);

        const p2 = new Path2D("M 545.48 3.41642 C 618.477 4.27753 691.48 4.51709 764.481 4.13506 L 1150.38 4.14877 L 1996 3.90803 L 1996 396.493 C 1981.8 395.339 1956.31 396.056 1941.29 396.056 L 1839.74 396.112 L 1730.32 396.087 C 1710.26 396.087 1683.22 395.48 1663.63 396.889 C 1665.89 410.024 1664.9 465.901 1664.88 481.692 L 1664.76 660.017 L 1664.61 1333.11 L 1664.93 1482.65 C 1664.94 1488.35 1666.25 1509.62 1664.1 1512.99 C 1661.21 1512.36 1659.54 1510.64 1657.58 1508.56 C 1642.87 1492.9 1630.67 1473.93 1617.23 1457.12 C 1545.12 1366.97 1472.33 1276.85 1403.18 1184.44 C 1394.11 1172.31 1378.4 1158.98 1373.14 1144.8 C 1368.57 1132.48 1371.02 1021.47 1371.03 1001.99 L 1371.06 786.466 L 1371.05 540.762 C 1371.04 493.827 1370.01 443.005 1371.85 396.579 C 1324.33 395.232 1273.73 396.044 1225.87 396.05 L 975.872 396.147 C 937.262 396.147 896.37 396.925 857.95 395.899 C 846.987 387.483 840.284 376.716 831.698 365.964 C 820.535 352.246 809.511 338.415 798.627 324.474 L 689.982 187.802 C 658.188 148.24 626.619 108.499 595.277 68.5783 C 582.305 52.2313 555.273 19.8823 545.48 3.41642 z");
        ctx.fillStyle = logoTextColor; ctx.fill(p2);

        const p3 = new Path2D("M 628.973 2000 C 627.156 1987.04 627.585 1963.01 627.53 1949.37 L 627.598 1861.6 L 627.485 1597.21 L 627.476 1381.39 L 627.424 1331.3 C 627.408 1325.08 626.798 1308.51 628.005 1303.25 L 629.704 1302.29 C 633.93 1303.88 651.087 1326.95 655.625 1332.53 L 717.503 1407.2 L 1209.02 2000 L 628.973 2000 z");
        ctx.fillStyle = grad; ctx.fill(p3);

        ctx.restore();
        return ctx.getImageData(0, 0, size, size);
      } catch (err) {
        return null;
      }
    };

    try {
      const imgData16 = drawIconOfSize(16);
      const imgData32 = drawIconOfSize(32);
      if (imgData16 && imgData32) {
        await actionAPI.setIcon({ imageData: { "16": imgData16, "32": imgData32 } });
        return;
      }
    } catch (e) {
      const isFirefox = typeof browser !== 'undefined' && browser.runtime.getURL('').startsWith('moz-extension://');
      actionAPI.setIcon({ path: isFirefox ? 'NihongoAutoTracker.svg' : 'icon/16.png' }).catch(() => { });
    }
  }

  async function updateIconForConfig(config: any) {
    if (config?.useStaticToolbarIcon === true) {
      const isFirefox = typeof browser !== 'undefined' && browser.runtime.getURL('').startsWith('moz-extension://');
      actionAPI.setIcon({ path: isFirefox ? 'NihongoAutoTracker.svg' : 'icon/16.png' }).catch(() => { });
      return;
    }

    const themeName = config?.selectedThemeId ?? config?.theme ?? 'dark-amber';
    let colors: any = null;
    let isBackgroundDark = true;

    if (themeName.startsWith('custom_') || themeName.startsWith('custom-') || themeName === 'custom') {
      const id = themeName.replace('custom_', '').replace('custom-', '');
      const customTheme = (config?.customThemes || []).find((t: any) => t.id === id || t.id === themeName);
      if (customTheme) {
        const background = customTheme.colors.background || '#07070e';
        isBackgroundDark = rgbToHsl(parseColorToRgb(background).r, parseColorToRgb(background).g, parseColorToRgb(background).b).l < 50;
        colors = { accent: customTheme.colors.accent, accentHover: customTheme.colors.accentHover, logoText: isBackgroundDark ? '#f4f4f3' : (customTheme.colors.text || '#2e3440') };
      }
    } else {
      const preset = THEMES[themeName];
      if (preset) {
        const background = preset.colors.background || '#07070e';
        isBackgroundDark = rgbToHsl(parseColorToRgb(background).r, parseColorToRgb(background).g, parseColorToRgb(background).b).l < 50;
        colors = { accent: preset.colors.accent, accentHover: preset.colors.accentHover, logoText: themeName === 'light' ? preset.colors.text : '#f4f4f3' };
      }
    }

    if (colors) await updateExtensionIcon(colors);
  }

  /* ── Startup ────────────────────────────────────────────────────────────── */

  restoreRamLogs().catch(() => null);

  ready
    .then(() => runRetries())
    .catch((err) => reportError('Could not finish queued sends', err));

  configStorage.getValue().then((val) => {
    updateIconForConfig(val || {}).catch((err) => reportError('Could not update the toolbar icon', err));
    refreshBadge();
    // Catch up on what was watched while the browser was closed. Unforced: the
    // worker restarts many times an hour and must not poll Trakt on each start.
    void syncStremioAlarm(val || {});
    void ready.then(() => pollStremioTrakt(false));
    // And on anything the end-of-day send missed because the browser was closed.
    void runEndOfDayFlush();
  }).catch((err) => reportError('Could not read the configuration at startup', err));

  configStorage.watch(async (newVal) => {
    if (newVal) {
      await updateIconForConfig(newVal);
      refreshBadge();
      scheduleRetrySync();
      await syncStremioAlarm(newVal);
    }
  });

  const queueChanged = () => {
    refreshBadge();
    scheduleRetrySync();
  };
  videoQueueStorage.watch(queueChanged);
  readingQueueStorage.watch(queueChanged);
  stremioQueueStorage.watch(queueChanged);
});
