/**
 * ── Reading Sessions ─────────────────────────────────────────────────────────
 *
 * `SessionClock` counts reading time; `SessionSync` keeps one session in the
 * queue through the background.
 */

import { bg } from '../messaging/client';
import type { ReadingSessionInput } from '../messaging/protocol';
import { newId } from '../utils/ids';

/** How much of an idle stretch is still counted: reading a page without input. */
const IDLE_GRACE_MS = 60_000;

export class SessionClock {
  running = false;
  /** Paused for lack of input; any input resumes it. */
  autoPaused = false;
  private elapsed = 0;
  private lastTick = 0;
  private lastActivity = 0;
  /** Time counted since the last input. */
  private sinceActivity = 0;
  private readonly maxTickMs: number;
  private readonly idleAfterMs: () => number;
  private readonly now: () => number;
  private readonly isVisible: () => boolean;

  constructor(options: {
    maxTickMs?: number;
    /** 0 turns the idle pause off. */
    idleAfterMs?: () => number;
    now?: () => number;
    isVisible?: () => boolean;
  } = {}) {
    this.maxTickMs = options.maxTickMs ?? 5000;
    this.idleAfterMs = options.idleAfterMs ?? (() => 0);
    this.now = options.now ?? Date.now;
    this.isVisible = options.isVisible ?? (() => typeof document === 'undefined' || document.visibilityState !== 'hidden');
  }

  get timeMs(): number {
    return this.elapsed;
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    this.autoPaused = false;
    this.lastTick = this.lastActivity = this.now();
    this.sinceActivity = 0;
  }

  pause(): void {
    if (this.running) this.tick();
    this.running = false;
    this.autoPaused = false;
  }

  setTimeMs(ms: number): void {
    this.elapsed = Math.max(0, ms);
    this.sinceActivity = 0;
  }

  reset(): void {
    this.running = false;
    this.autoPaused = false;
    this.elapsed = 0;
    this.sinceActivity = 0;
  }

  /** Input, scrolling or a page turn. */
  activity(): void {
    this.lastActivity = this.now();
    this.sinceActivity = 0;
    if (this.autoPaused) {
      this.autoPaused = false;
      this.running = true;
      this.lastTick = this.lastActivity;
    }
  }

  /**
   * Count the time since the last tick, at most `maxTickMs` of it (timers are
   * throttled in the background) and none while hidden. After too long without
   * input it pauses and takes back the idle time beyond a minute.
   * @returns the change in `timeMs`
   */
  tick(): number {
    if (!this.running) return 0;
    const now = this.now();
    const delta = now - this.lastTick;
    this.lastTick = now;
    if (!this.isVisible()) return 0;

    const idle = this.idleAfterMs();
    if (idle > 0 && now - this.lastActivity >= idle) {
      const back = Math.min(this.elapsed, Math.max(0, this.sinceActivity - IDLE_GRACE_MS));
      this.elapsed -= back;
      this.sinceActivity = 0;
      this.running = false;
      this.autoPaused = true;
      return -back;
    }
    const added = Math.min(Math.max(0, delta), this.maxTickMs);
    this.elapsed += added;
    this.sinceActivity += added;
    return added;
  }
}

export interface SessionTotals {
  secs: number;
  chars: number;
  pages: number;
}

export type SessionMeta = Omit<ReadingSessionInput, 'sessionId' | 'secs' | 'chars' | 'pages' | 'date'>;

export type PushResult =
  | { status: 'saved' | 'skipped'; itemId?: string; error?: string }
  | { status: 'rotated'; subtract: SessionTotals };

/** Sessions shorter than this are not queued on their own. */
const MIN_QUEUED_SECS = 60;

export class SessionSync {
  sessionId: string;
  /** Whether the session is in the queue. */
  saved: boolean;
  private readonly now: () => number;

  constructor(options: { sessionId?: string; saved?: boolean; now?: () => number } = {}) {
    this.sessionId = options.sessionId ?? newId();
    this.saved = options.saved ?? false;
    this.now = options.now ?? Date.now;
  }

  /**
   * Put the session's totals in the queue. When the queued session was sent or
   * removed meanwhile, a new session starts and `subtract` is what the old one
   * already covered.
   */
  async push(totals: SessionTotals, meta: SessionMeta, force = false): Promise<PushResult> {
    if (!this.saved && !force && totals.secs < MIN_QUEUED_SECS) return { status: 'skipped' };
    const sessionId = this.sessionId;
    const reply = await bg({
      action: 'QUEUE_UPSERT',
      queue: 'reading',
      session: { ...meta, ...totals, sessionId, date: new Date(this.now()).toISOString() },
    });
    if (!reply.ok) return { status: 'skipped', error: reply.error };
    // Rotated by another call while this one was in flight: nothing to apply.
    if (sessionId !== this.sessionId) return { status: 'skipped' };
    if (reply.status === 'saved') {
      this.saved = true;
      return { status: 'saved', itemId: reply.itemId };
    }
    this.rotate();
    return { status: 'rotated', subtract: reply.status === 'sealed' ? reply.counted : { ...totals } };
  }

  /** Start a new session: after a reset, a save or a change of book. */
  rotate(): void {
    this.sessionId = newId();
    this.saved = false;
  }
}
