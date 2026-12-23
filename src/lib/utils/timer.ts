/**
 * ── Standalone Local Time Tracker Engine ─────────────────────────────────────
 * The reading time of a page: counted while it is visible, not paused by the
 * user, and read (no input for a while pauses it until there is some).
 */

import { SessionClock } from '../reading/session';

const ACTIVITY_EVENTS = ['pointerdown', 'pointermove', 'keydown', 'wheel', 'scroll', 'touchstart', 'selectionchange'];
const TICK_MS = 1000;

export class TimerEngine {
    private readonly clock: SessionClock;
    private readonly interval: ReturnType<typeof setInterval>;
    private userPaused = false;
    private hiddenPause = false;
    private consumed = 0;

    constructor(options: { idleAfterMs?: () => number; now?: () => number } = {}) {
        this.clock = new SessionClock({ idleAfterMs: options.idleAfterMs, now: options.now });
        this.interval = setInterval(() => this.clock.tick(), TICK_MS);
        if (typeof document !== 'undefined') {
            document.addEventListener('visibilitychange', this.handleVisibilityChange);
            for (const type of ACTIVITY_EVENTS) document.addEventListener(type, this.handleActivity, { capture: true, passive: true });
        }
        if (typeof document === 'undefined' || !document.hidden) this.clock.start();
        else this.hiddenPause = true;
    }

    private handleActivity = (event?: Event) => {
        // Our controls act themselves: resuming first would turn a click on play into pause.
        if ((event?.target as Partial<Element> | null | undefined)?.closest?.('#nt-overlay')) return;
        if (!this.userPaused) this.clock.activity();
    };

    // Stop and restart, so that hidden time never counts, even with throttled timers.
    private handleVisibilityChange = () => {
        if (document.hidden) {
            if (this.clock.running) {
                this.clock.pause();
                this.hiddenPause = true;
            }
        } else if (this.hiddenPause) {
            this.hiddenPause = false;
            if (!this.userPaused) this.clock.start();
        }
    };

    public getTotal(): number {
        this.clock.tick();
        return this.clock.timeMs;
    }

    public setMs(ms: number) {
        this.clock.tick();
        this.clock.setTimeMs(ms);
        this.consumed = 0;
    }

    /** Time a selection log has not used yet. */
    public getUnconsumed(): number {
        return Math.max(0, this.getTotal() - this.consumed);
    }

    public consume(ms: number) {
        this.consumed += Math.max(0, ms);
    }

    public isUserPaused(): boolean {
        return this.userPaused;
    }

    public pause(shouldPause: boolean) {
        this.userPaused = shouldPause;
        this.hiddenPause = false;
        if (shouldPause) this.clock.pause();
        else this.clock.start();
    }

    /** Paused by the user, for being idle, or hidden. */
    public getIsPaused(): boolean {
        return !this.clock.running;
    }

    public destroy() {
        clearInterval(this.interval);
        if (typeof document !== 'undefined') {
            document.removeEventListener('visibilitychange', this.handleVisibilityChange);
            for (const type of ACTIVITY_EVENTS) document.removeEventListener(type, this.handleActivity, { capture: true });
        }
    }
}
