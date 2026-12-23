/**
 * ── Text Tracker Content Script ──────────────────────────────────────────────
 *
 * Reading on web pages: the tracker button on ttu-family readers (ッツ, Yatsu,
 * YomiYasu), a small timer on other Japanese pages. The other reader sites
 * belong to the reader tracker. Nothing starts before the settings and the
 * address decide what runs here.
 */

import { browser } from 'wxt/browser';
import { defineContentScript } from '#imports';
import '@/assets/text-tracker.css';
import { readerAdapter, setActiveReader, type TtuReaderId } from '@/lib/adapters/readers';
import { findReaderInsertPoint } from '@/lib/adapters/readers/insert';
import { isChapterLoading, ReaderPosition } from '@/lib/adapters/readers/position';
import { isYatsuDrawerOpen } from '@/lib/adapters/readers/yatsu';
import { DOMMutationStabilizer } from '@/lib/core/dom-mutation-stabilizer';
import { OverlayController } from '@/lib/core/overlay-controller';
import { bg } from '@/lib/messaging/client';
import { mountReaderDashboard, type ReaderDashboardHandle } from '@/lib/reading/mount-dashboard';
import { findDescriptor, findReader, findReaderByUrl, readerEnabled } from '@/lib/reading/readers';
import { TtuController, type CountSource, type TtuBook } from '@/lib/reading/ttu-controller';
import { configStorage } from '@/lib/storage/config';
import { readingQueueStorage } from '@/lib/storage/queues';
import { ttuHistoryStorage, ttuLinkStorage } from '@/lib/storage/ttu';
import { autoSaveEnabled, directSendEnabled, type TrackerConfig } from '@/lib/types';
import { applyActiveTheme, clearThemeDetectionCache, getActiveThemeName } from '@/lib/ui/text-tracker-theme-manager';
import { removeThemeStyles } from '@/lib/ui/reader-overlay';
import { teardown } from '@/lib/utils/teardown';
import { parseTitle } from '@/lib/utils/text-parsing';
import { showToast } from '@/lib/utils/toast';
import { disposeTtuLive, initTtuLive } from '@/lib/utils/ttu-live';
import { disposeTtuProgressDb, initTtuProgressDb } from '@/lib/utils/ttu-progress-db';

/** What runs on this page. */
interface Mode {
  key: string;
  /** The settings changed, or (`navigated`) the address did. */
  changed(navigated: boolean): void;
  /** The answer to GET_PAGE_READING, or null when someone else answers. */
  pageReading(): { activeMs: number } | { tracked: true } | null;
  consume(ms: number): void;
  dispose(): void;
}

type Decision = { key: 'overlay' | 'generic' | 'none' } | { key: `ttu:${TtuReaderId}`; id: TtuReaderId };

const TICK_MS = 250;
/** Chapter swaps briefly empty the page: only after this is the book closed. */
const LEAVE_AFTER_MS = 400;
const PAGE_KEYS = new Set(['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', ' ', 'PageUp', 'PageDown']);

function decide(config: TrackerConfig, isTop: boolean): Decision {
  const reader = findReader(window.location, document, config, isTop);
  if (reader && readerEnabled(reader, config)) {
    if (reader.kind === 'generic') return { key: 'generic' };
    const id = reader.id as TtuReaderId;
    return { key: `ttu:${id}`, id };
  }
  // YomiYasu's own pages hold the book in a frame: no timer around it.
  const yomiyasuShell = findReaderByUrl(window.location.href, config)?.id === 'yomiyasu'
    && readerEnabled(findDescriptor('yomiyasu')!, config);
  return { key: isTop && !yomiyasuShell ? 'overlay' : 'none' };
}

/** A book filed under an older title keeps its link. */
async function moveLegacyLink(book: TtuBook): Promise<void> {
  if (!book.legacyKeys?.length) return;
  const [links, history] = await Promise.all([ttuLinkStorage.getValue(), ttuHistoryStorage.getValue()]);
  if (links?.[book.key] || history?.[book.key]?.length) return;
  const old = book.legacyKeys.map((key) => links?.[key]).find(Boolean);
  if (old) await bg({ action: 'BOOK_LINK', bookKey: book.key, media: { mediaId: old.mediaId, mediaData: old.mediaData }, volume: old.volume });
}

function runReader(id: TtuReaderId, config: () => TrackerConfig): Mode {
  const adapter = readerAdapter(id)!;
  setActiveReader(id);

  const disposers: Array<() => void> = [];
  const listen = (target: EventTarget, type: string, fn: (e: Event) => void) => {
    const options = { capture: true, passive: true };
    target.addEventListener(type, fn, options);
    disposers.push(() => target.removeEventListener(type, fn, options));
  };

  const pageTitle = () => {
    // YomiYasu's frame has no title of its own.
    if (id === 'yomiyasu') {
      try {
        if (window.top?.document.title) return window.top.document.title;
      } catch {
        /* Another origin. */
      }
    }
    return document.title;
  };

  const openBook = (): TtuBook | null => {
    const raw = pageTitle();
    const key = adapter.getTitle(raw);
    if (adapter.isPlaceholderTitle(key)) return null;
    const parsed = parseTitle(key, config().titleRegexes);
    return {
      key,
      title: parsed.query || key,
      volume: parsed.volume ?? 1,
      urlId: new URLSearchParams(window.location.search).get('id'),
      legacyKeys: adapter.legacyTitles?.(raw),
    };
  };

  const position = new ReaderPosition();
  const stabilizer = new DOMMutationStabilizer();
  stabilizer.watch(document.body);
  let dashboard: ReaderDashboardHandle | null = null;
  let source: CountSource | null = null;

  const controller = new TtuController({
    readerId: id,
    readerName: adapter.name,
    sample: (counting) => (adapter.isReadingViewActive(document) ? position.sample(counting) : null),
    book: openBook,
    autoSave: () => autoSaveEnabled(config()),
    directSend: () => directSendEnabled(config()),
    idleAfterMs: () => (config().readingIdlePauseMinutes ?? 5) * 60_000,
    estimateBusy: () => stabilizer.busy,
    onSource: (next) => {
      source = next;
      dashboard?.host.setAttribute('data-nt-count-source', next);
    },
    onBook: (book, switched) => {
      if (switched) position.reset();
      void moveLegacyLink(book);
    },
  });

  // ── Position events: ttu's own count, and anything that may move the page ──
  initTtuProgressDb(() => controller.book().key);
  let frame = 0;
  initTtuLive(() => {
    frame ||= requestAnimationFrame(() => {
      frame = 0;
      controller.update();
    });
  });
  let settle: ReturnType<typeof setTimeout> | undefined;
  const updateSoon = (delay: number) => {
    clearTimeout(settle);
    settle = setTimeout(() => controller.update(), delay);
  };
  listen(window, 'scroll', () => updateSoon(150));
  listen(window, 'resize', () => updateSoon(150));
  listen(window, 'click', () => updateSoon(40));
  listen(window, 'keyup', (e) => {
    if (PAGE_KEYS.has((e as KeyboardEvent).key)) updateSoon(40);
  });

  // ── Input keeps an idle timer running ──
  let lastMove = 0;
  for (const type of ['pointerdown', 'pointermove', 'keydown', 'wheel', 'touchstart']) {
    listen(window, type, (e) => {
      // Our button acts itself: resuming first would turn a double click on it into pause.
      if (!e.isTrusted || (dashboard && e.composedPath().includes(dashboard.host))) return;
      if (type === 'pointermove' && Date.now() - lastMove < 1000) return;
      lastMove = Date.now();
      controller.activity();
    });
  }
  listen(document, 'visibilitychange', () => controller.setVisible(document.visibilityState !== 'hidden'));
  listen(window, 'pagehide', () => void controller.flush());
  disposers.push(readingQueueStorage.watch((queue) => controller.onQueue(queue)));

  // ── Theme ──
  let applying = false;
  let again = false;
  let themeTimer: ReturnType<typeof setTimeout> | undefined;
  const themeObserver = new MutationObserver(() => {
    // Only the reader-matching theme depends on the page.
    if (getActiveThemeName(config()) !== 'match-reader') return;
    clearTimeout(themeTimer);
    themeTimer = setTimeout(() => {
      clearThemeDetectionCache();
      void applyTheme();
    }, 500);
  });
  const applyTheme = async () => {
    if (applying) {
      again = true;
      return;
    }
    applying = true;
    // Not observing while our own variables are written.
    themeObserver.disconnect();
    do {
      again = false;
      await applyActiveTheme(config());
    } while (again);
    applying = false;
    const attributes = { attributes: true, attributeFilter: ['class', 'data-theme', 'style'] };
    themeObserver.observe(document.documentElement, attributes);
    themeObserver.observe(document.body, attributes);
    if (document.head) themeObserver.observe(document.head, { childList: true });
  };

  // ── The button and the reading loop ──
  const hideDashboard = () => {
    dashboard?.dispose();
    dashboard = null;
  };
  const showDashboard = () => {
    const insert = findReaderInsertPoint(id, document);
    if (!dashboard) {
      dashboard = mountReaderDashboard(controller, { insert });
      if (source) dashboard.host.setAttribute('data-nt-count-source', source);
      void applyTheme();
    } else {
      // The footer can come and go (Yatsu's zen mode).
      const parent = !insert ? document.body
        : insert.pos === 'beforebegin' || insert.pos === 'afterend' ? insert.el.parentElement : insert.el;
      if (dashboard.host.parentElement === parent) return;
      dashboard.move(insert);
    }
    adapter.onUpdateStyles?.(dashboard.host);
  };

  let drawerOpen = false;
  let inactiveSince = 0;
  let ticks = 0;
  const tick = () => {
    if (!window.location.pathname.includes('/settings') && adapter.isReadingViewActive(document)) {
      inactiveSince = 0;
      controller.checkBook();
      if (id === 'yatsu' && isYatsuDrawerOpen(document) !== drawerOpen) {
        drawerOpen = !drawerOpen;
        if (drawerOpen) controller.suspend();
        else controller.resume();
      }
      showDashboard();
      if (dashboard && ++ticks % 8 === 0) adapter.onUpdateStyles?.(dashboard.host);
    } else if (!isChapterLoading(document)) {
      inactiveSince ||= Date.now();
      if (Date.now() - inactiveSince >= LEAVE_AFTER_MS) {
        drawerOpen = false;
        controller.leaveView();
        hideDashboard();
      }
    }
    controller.tick();
  };
  const interval = setInterval(tick, TICK_MS);
  tick();

  return {
    key: `ttu:${id}`,
    changed(navigated) {
      if (!navigated && dashboard) void applyTheme();
    },
    pageReading: () => ({ tracked: true }),
    consume: () => {},
    dispose() {
      clearInterval(interval);
      clearTimeout(settle);
      clearTimeout(themeTimer);
      cancelAnimationFrame(frame);
      themeObserver.disconnect();
      teardown(
        () => controller.dispose(),
        hideDashboard,
        removeThemeStyles,
        ...disposers,
        () => stabilizer.dispose(),
        disposeTtuLive,
        disposeTtuProgressDb,
        () => setActiveReader(null),
      );
    },
  };
}

function runOverlay(config: () => TrackerConfig): Mode {
  setActiveReader(null);
  const overlay = new OverlayController(config);
  overlay.evaluate();
  return {
    key: 'overlay',
    changed: (navigated) => (navigated ? overlay.evaluate(true) : overlay.update()),
    pageReading: () => ({ activeMs: overlay.activeMs() }),
    consume: (ms) => overlay.consume(ms),
    dispose: () => overlay.dispose(),
  };
}

function runNothing(key: 'generic' | 'none'): Mode {
  setActiveReader(null);
  return { key, changed: () => {}, pageReading: () => null, consume: () => {}, dispose: () => {} };
}

export default defineContentScript({
  matches: ['<all_urls>'],
  allFrames: true,
  cssInjectionMode: 'manifest',

  async main(ctx) {
    const isTop = window.self === window.top;
    let config: TrackerConfig = (await configStorage.getValue()) ?? {};
    // Other frames only matter when they hold a reader.
    if (ctx.isInvalid || (!isTop && !findReaderByUrl(window.location.href, config))) return;
    const current = () => config;

    const start = (decision: Decision): Mode => {
      if ('id' in decision) return runReader(decision.id, current);
      return decision.key === 'overlay' ? runOverlay(current) : runNothing(decision.key);
    };
    let mode = start(decide(config, isTop));

    const refresh = (navigated: boolean) => {
      const next = decide(config, isTop);
      if (next.key === mode.key) return mode.changed(navigated);
      mode.dispose();
      mode = start(next);
    };

    const onMessage = (message: any, _sender: unknown, sendResponse: (response: unknown) => void) => {
      if (message?.action === 'SHOW_TOAST') {
        if (isTop) {
          const title = String(message.title ?? '');
          const error = typeof message.error === 'boolean' ? message.error : /fail|error/i.test(title);
          showToast(title, String(message.message ?? ''), error, message.toastId ? String(message.toastId) : undefined);
        }
      } else if (message?.action === 'GET_PAGE_READING') {
        const reading = mode.pageReading();
        if (reading) sendResponse({ ...reading, lang: document.documentElement.lang });
      } else if (message?.action === 'CONSUME_PAGE_READING') {
        mode.consume(Number(message.ms) || 0);
      }
    };
    browser.runtime.onMessage.addListener(onMessage);

    const unwatch = configStorage.watch((next) => {
      config = next ?? {};
      refresh(false);
    });
    // The new address is in place only after the event.
    ctx.addEventListener(window, 'wxt:locationchange', () => ctx.setTimeout(() => refresh(true), 100));

    // An update or reload of the extension orphans this script. WXT notices on the
    // next tick and the UI is removed, instead of timing what can no longer be saved.
    ctx.setInterval(() => {}, 5000);

    ctx.onInvalidated(() => {
      teardown(() => mode.dispose(), unwatch, () => browser.runtime.onMessage.removeListener(onMessage));
    });
  },
});
