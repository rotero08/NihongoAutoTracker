/**
 * ── Badge Renderer ───────────────────────────────────────────────────────────
 *
 * Builds and repaints the player status badge.
 */

import { DYNAMIC_LOGO_SVG } from '@/lib/ui/themes';
import {
    BADGE_AUTO_SEND_CLASS,
    BADGE_ID,
    BADGE_LOGO_CLASS,
    BADGE_NOT_TRACKED_CLASS,
    BADGE_TIME_CLASS,
    badgeTooltip,
    isNotTrackedStatus,
    type BadgeStatus,
} from '@/lib/ui/video-badge';
import { setSafeHTML } from '@/lib/utils/dom';
import { fmtSecs } from '@/lib/utils/time';

export interface BadgeState {
    hidden: boolean;
    status: BadgeStatus;
}

/** "12:03", or "12:03 / 40:10" when earlier sessions of the video are counted too. */
export function badgeLabel(currentSecs: number, totalSecs: number, showTotal: boolean): string {
    const current = fmtSecs(currentSecs);
    return showTotal && totalSecs > currentSecs + 2 ? `${current} / ${fmtSecs(totalSecs)}` : current;
}

export class BadgeRenderer {
    private lastCounterPaint = 0;

    constructor(
        private getTimestampContainer: (vid: HTMLVideoElement) => HTMLElement | null,
        private describe: () => BadgeState,
        /** A badge element was just added to the page. */
        private onCreated: () => void = () => { },
    ) { }

    /** The next repaint re-reads the status instead of only the time. */
    public invalidate(): void {
        this.lastCounterPaint = 0;
    }

    public ensureCounter(
        currentSecs: number,
        totalSecs: number,
        cfg: { showTotalInBadge?: boolean },
        vid: HTMLVideoElement,
        onBadgeClick: () => void
    ): void {
        let el = document.getElementById(BADGE_ID) as HTMLElement | null;
        const showTotal = cfg.showTotalInBadge ?? true;

        const now = performance.now();
        if (el && now - this.lastCounterPaint < 500) {
            const timeLabel = el.querySelector<HTMLElement>(`.${BADGE_TIME_CLASS}`);
            if (timeLabel) timeLabel.textContent = badgeLabel(currentSecs, totalSecs, showTotal);
            return;
        }

        const { hidden, status } = this.describe();
        if (hidden) {
            el?.remove();
            return;
        }

        const created = !el;
        if (!el) {
            const container = this.getTimestampContainer(vid);
            if (!container) return;

            el = document.createElement('div');
            el.id = BADGE_ID;
            el.style.position = 'relative';
            el.style.cursor = 'pointer';
            el.style.display = 'inline-flex';
            el.style.alignItems = 'center';
            el.style.height = '100%';
            el.style.padding = '0 6px';

            // Embedded inline style specifications to dynamically strip dropshadows/filters on icon & badge layers
            setSafeHTML(el, `
        <div class="nt-pill-visual-wrapper" style="display:flex; align-items:center; gap:6px; box-shadow:none !important; filter:none !important; text-shadow:none !important;">
          <div class="${BADGE_LOGO_CLASS}" style="width:18px; height:18px; flex-shrink:0; display:flex; align-items:center; justify-content:center; box-shadow:none !important;">
            ${DYNAMIC_LOGO_SVG}
          </div>
          <span class="${BADGE_TIME_CLASS}" style="box-shadow:none !important; text-shadow:none !important;">0:00</span>
        </div>
      `);

            el.onclick = (e) => {
                e.stopPropagation();
                // Page scripts must not open the manual log.
                if (e.isTrusted) onBadgeClick();
            };

            container.appendChild(el);
        }

        this.lastCounterPaint = now;

        const timeLabel = el.querySelector<HTMLElement>(`.${BADGE_TIME_CLASS}`);
        if (timeLabel) timeLabel.textContent = badgeLabel(currentSecs, totalSecs, showTotal);
        el.title = badgeTooltip(status);
        el.classList.toggle(BADGE_NOT_TRACKED_CLASS, isNotTrackedStatus(status));
        el.classList.toggle(BADGE_AUTO_SEND_CLASS, status === 'auto-send');
        if (created) this.onCreated();
    }
}
