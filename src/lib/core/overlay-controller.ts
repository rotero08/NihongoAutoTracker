/**
 * ── Overlay Controller ───────────────────────────────────────────────────────
 *
 * The reading timer of a page without a reader integration: whether the page
 * gets it (site rules, else whether it is Japanese, per address), its overlay,
 * and the time a selection log may use.
 */

import { bg } from '../messaging/client';
import { detectJapanese } from '../sites/detect';
import { overlayVerdict } from '../sites/verdict';
import type { TrackerConfig } from '../types';
import { createReadingOverlay, injectThemeStyles, removeThemeStyles, type ReadingOverlay } from '../ui/reader-overlay';
import { getActiveThemeName } from '../ui/text-tracker-theme-manager';
import { TimerEngine } from '../utils/timer';

/** When to look at a page again: it may still be loading or rendering its route. */
const FIRST_CHECKS_MS = [1500, 3000, 8000];
const ROUTE_CHECKS_MS = [3000, 8000];
/** Less time than this counts as nothing: the overlay goes away again. */
const KEEP_MS = 60_000;

export class OverlayController {
  private timer: TimerEngine | null = null;
  private overlay: ReadingOverlay | null = null;
  private hidden = false;
  /** Paused because the page is not to be tracked, not by the user. */
  private autoPaused = false;
  private checks: ReturnType<typeof setTimeout>[] = [];

  constructor(private readonly config: () => TrackerConfig) {}

  /** Decide for the current address; `navigated` after a change within the page. */
  evaluate(navigated = false): void {
    this.cancelChecks();
    const verdict = overlayVerdict(window.location, this.config());
    if (verdict === 'blocked' || verdict === 'off') return this.leave(false);
    if (verdict === 'forced') return this.activate();

    // Right after a navigation the old content may still be shown: look later.
    if (!navigated && detectJapanese(document)) return this.activate();
    const delays = navigated ? ROUTE_CHECKS_MS : FIRST_CHECKS_MS;
    this.checks = delays.map((delay, i) => setTimeout(() => {
      if (detectJapanese(document)) {
        this.cancelChecks();
        this.activate();
      } else if (i === delays.length - 1) {
        this.leave(true);
      }
    }, delay));
  }

  /** The settings changed. */
  update(): void {
    const cfg = this.config();
    const verdict = overlayVerdict(window.location, cfg);
    // Blocking a site removes everything, counted time included.
    if (verdict === 'blocked' || verdict === 'off') return this.stop();
    if (this.overlay) {
      this.applyTheme();
      this.overlay.update(cfg);
    } else if (this.timer && !this.autoPaused) {
      this.showOverlay();
    }
    // A new rule may start (or resume) tracking here.
    if (!this.timer || this.autoPaused) this.evaluate();
  }

  /** Time not yet used by a selection log. */
  activeMs(): number {
    return this.timer?.getUnconsumed() ?? 0;
  }

  consume(ms: number): void {
    this.timer?.consume(ms);
  }

  dispose(): void {
    this.stop();
  }

  private activate(): void {
    if (!this.timer) {
      this.timer = new TimerEngine({ idleAfterMs: () => (this.config().readingIdlePauseMinutes ?? 5) * 60_000 });
    } else if (this.autoPaused) {
      this.timer.pause(false);
    }
    this.autoPaused = false;
    if (this.overlay) this.overlay.update(this.config());
    else this.showOverlay();
  }

  /** A page not to be tracked: keep what was counted, paused. */
  private leave(keepVisible: boolean): void {
    if (!this.timer) return;
    if (this.timer.getTotal() < KEEP_MS) return this.stop();
    if (!this.timer.isUserPaused()) {
      this.timer.pause(true);
      this.autoPaused = true;
    }
    if (!keepVisible) this.removeOverlay();
  }

  private showOverlay(): void {
    const cfg = this.config();
    if (!this.timer || this.hidden || cfg.overlayPosition === 'hidden' || window.self !== window.top) return;
    this.applyTheme();
    this.overlay = createReadingOverlay({
      timer: this.timer,
      cfg,
      onHide: () => {
        this.hidden = true;
        this.removeOverlay();
      },
      onNever: () => void bg({ action: 'SITE_RULE_SET', hostname: window.location.hostname, rule: 'skip' }),
    });
  }

  private applyTheme(): void {
    const cfg = this.config();
    const name = getActiveThemeName(cfg);
    let custom: Record<string, string> | undefined;
    if (name.startsWith('custom')) {
      const id = name.replace(/^custom[-_]/, '');
      custom = cfg.customThemes?.find((t) => t.id === id || t.id === name)?.colors ?? cfg.customColors;
    }
    injectThemeStyles(name, cfg.font ?? 'sans', custom);
  }

  private removeOverlay(): void {
    if (!this.overlay) return;
    this.overlay.dispose();
    this.overlay = null;
    removeThemeStyles();
  }

  private stop(): void {
    this.cancelChecks();
    this.removeOverlay();
    this.timer?.destroy();
    this.timer = null;
    this.autoPaused = false;
  }

  private cancelChecks(): void {
    for (const check of this.checks) clearTimeout(check);
    this.checks = [];
  }
}
