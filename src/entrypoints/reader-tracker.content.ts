/**
 * ── Reader Tracker Content Script ────────────────────────────────────────────
 *
 * The tracker button on readers other than the ttu family: mokuro (web and HTML
 * files) and web novel sites. It touches only pages the reader registry finds
 * one of them on, and counts through a source of lib/reading/sources. The text
 * tracker stays out of these pages.
 */

import { browser } from 'wxt/browser';
import { defineContentScript } from '#imports';
import { GenericController } from '@/lib/reading/generic-controller';
import { mountReaderDashboard, type ReaderDashboardHandle } from '@/lib/reading/mount-dashboard';
import { findDescriptor, findReader, readerEnabled, READERS } from '@/lib/reading/readers';
import { createSource } from '@/lib/reading/sources';
import type { ReaderDescriptor, ReaderId } from '@/lib/reading/types';
import { configStorage } from '@/lib/storage/config';
import { readingQueueStorage } from '@/lib/storage/queues';
import { autoSaveEnabled, directSendEnabled, type TrackerConfig } from '@/lib/types';
import { applyActiveTheme } from '@/lib/ui/text-tracker-theme-manager';
import { teardown } from '@/lib/utils/teardown';

const TICK_MS = 1000;
/** After a scroll or a key press the page has moved. */
const SETTLE_MS = 150;

interface Tracker {
  id: ReaderId;
  /** The address changed: read the page anew. False when it has nothing to read. */
  navigate(): boolean;
  restyle(): void;
  dispose(): void;
}

/** Whether a reader tracked here can run at this address, now or after navigating. */
function mayHoldReader(config: TrackerConfig, isTop: boolean): boolean {
  if (findReader(window.location, document, config, isTop)?.kind === 'generic') return true;
  const user = config.readerSites?.find((s) => s.host === window.location.host);
  const id = user?.readerId ?? READERS.find((r) => r.hosts.includes(window.location.hostname))?.id;
  return !!id && findDescriptor(id)?.kind === 'generic';
}

function startTracker(reader: ReaderDescriptor, config: () => TrackerConfig): Tracker | null {
  const source = createSource(reader.id, window.location, document);
  if (!source) return null;

  const controller = new GenericController({
    reader,
    source,
    autoSave: () => autoSaveEnabled(config()),
    directSend: () => directSendEnabled(config()),
    idleAfterMs: () => (config().readingIdlePauseMinutes ?? 5) * 60_000,
  });

  let dashboard: ReaderDashboardHandle | null = null;
  const restyle = () => {
    if (dashboard) void applyActiveTheme(config());
  };
  const showDashboard = () => {
    if (controller.active() && !dashboard) {
      dashboard = mountReaderDashboard(controller, { insert: null });
      restyle();
    } else if (!controller.active() && dashboard) {
      dashboard.dispose();
      dashboard = null;
    } else if (dashboard && !dashboard.host.isConnected) {
      dashboard.move(null); // the page replaced its body
    }
  };

  const disposers: Array<() => void> = [controller.subscribe(showDashboard)];
  const listen = (target: EventTarget, type: string, fn: (e: Event) => void) => {
    const options = { capture: true, passive: true };
    target.addEventListener(type, fn, options);
    disposers.push(() => target.removeEventListener(type, fn, options));
  };

  let settle: ReturnType<typeof setTimeout> | undefined;
  const sampleSoon = () => {
    clearTimeout(settle);
    settle = setTimeout(() => void controller.sample(), SETTLE_MS);
  };
  for (const type of ['scroll', 'resize', 'click', 'keyup']) listen(window, type, sampleSoon);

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
  listen(window, 'pagehide', () => controller.setVisible(false));
  listen(window, 'pageshow', (e) => {
    if ((e as PageTransitionEvent).persisted) controller.setVisible(true);
  });
  disposers.push(readingQueueStorage.watch((queue) => controller.onQueue(queue)));

  const interval = setInterval(() => {
    controller.tick();
    showDashboard();
  }, TICK_MS);
  void controller.sample();

  return {
    id: reader.id,
    navigate() {
      const next = createSource(reader.id, window.location, document);
      if (next) controller.setSource(next);
      return !!next;
    },
    restyle,
    dispose() {
      clearInterval(interval);
      clearTimeout(settle);
      teardown(...disposers, () => controller.dispose(), () => dashboard?.dispose());
      dashboard = null;
    },
  };
}

export default defineContentScript({
  matches: ['<all_urls>'],
  allFrames: true,

  async main(ctx) {
    const isTop = window.self === window.top;
    let config: TrackerConfig = (await configStorage.getValue()) ?? {};
    if (ctx.isInvalid || !mayHoldReader(config, isTop)) return;
    const current = () => config;

    let tracker: Tracker | null = null;
    const evaluate = (navigated: boolean) => {
      const found = findReader(window.location, document, config, isTop);
      const reader = found?.kind === 'generic' && readerEnabled(found, config) ? found : null;
      if (tracker && tracker.id === reader?.id) {
        if (!navigated) return tracker.restyle();
        if (tracker.navigate()) return;
      }
      tracker?.dispose();
      tracker = reader ? startTracker(reader, current) : null;
    };
    evaluate(false);

    const onMessage = (message: any, _sender: unknown, sendResponse: (response: unknown) => void) => {
      // Reader pages count their own time; the text tracker leaves them to us.
      if (message?.action === 'GET_PAGE_READING' && tracker) sendResponse({ tracked: true, lang: document.documentElement.lang });
    };
    browser.runtime.onMessage.addListener(onMessage);

    const unwatch = configStorage.watch((next) => {
      config = next ?? {};
      evaluate(false);
    });
    // The new address is in place only after the event.
    ctx.addEventListener(window, 'wxt:locationchange', () => ctx.setTimeout(() => evaluate(true), 100));

    // An update or reload of the extension orphans this script. WXT notices on the
    // next tick and the UI is removed, instead of timing what can no longer be saved.
    ctx.setInterval(() => {}, 5000);

    ctx.onInvalidated(() => {
      teardown(() => tracker?.dispose(), unwatch, () => browser.runtime.onMessage.removeListener(onMessage));
      tracker = null;
    });
  },
});
