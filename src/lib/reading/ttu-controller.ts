/**
 * ── ttu Reader Session ───────────────────────────────────────────────────────
 *
 * The reading session of a ttu-family reader (ッツ, Yatsu, YomiYasu).
 *
 * Characters read = `carried` + (position now - position at the anchor). Only
 * `newSession()`, `anchorHere()`, `setChars()` and `position()` move that
 * baseline, and every restart of the counter rotates the session id, so what
 * was queued before is never overwritten.
 */

import { bg } from '../messaging/client';
import type { QueuedReadingLog } from '../types';
import { SessionClock, SessionSync, type PushResult, type SessionTotals } from './session';
import type { ReaderBook, ReaderController, ReaderId, ReaderState } from './types';

/** `live` and `db` are ttu's own count, `fallback` the estimate from the page. */
export type CountSource = 'live' | 'db' | 'fallback';

/** Where the reader is. Positions of the same `frame` are comparable. */
export type PositionSample =
  /** `firm` positions can anchor the count; others are guesses (picture pages). */
  | { kind: 'position'; frame: string; at: () => number; firm: boolean; from: CountSource }
  /** A jump past pages that never rendered and so cannot be counted. */
  | { kind: 'skipped'; frame: string; at: () => number; from: CountSource };

export interface TtuBook {
  /** The key of the book's history and catalogue link: its title as shown. */
  key: string;
  title: string;
  volume: number;
  /** The book id in the address, when the reader has one. */
  urlId: string | null;
  /** Keys older versions filed this book under. */
  legacyKeys?: string[];
}

export interface TtuControllerOptions {
  readerId: ReaderId;
  readerName: string;
  /**
   * The current position, or null when it cannot be told. `counting`: the timer
   * runs from a known position, so pages skipped unseen matter.
   */
  sample: (counting: boolean) => PositionSample | null;
  /** The open book, or null while its title is unknown. */
  book: () => TtuBook | null;
  /** Whether sessions are queued as they go. */
  autoSave: () => boolean;
  directSend: () => boolean;
  idleAfterMs?: () => number;
  /** Jiten is laying the page out: the estimate would be off. */
  estimateBusy?: () => boolean;
  onSource?: (source: CountSource) => void;
  /** A book is open; `switched` when another one was open before. */
  onBook?: (book: TtuBook, switched: boolean) => void;
  now?: () => number;
  isVisible?: () => boolean;
}

interface Stash {
  sync: SessionSync;
  timeMs: number;
  chars: number;
}

/** Sessions shorter than this are not logged. */
const MIN_SECS = 60;
/** A forward or backward step larger than this is a jump, not reading. */
const JUMP_CHARS = 4000;
const JUMP_CHARS_PER_SECOND = 30;
const PUSH_EVERY_MS = 10_000;
const FIRST_PUSH_RETRY_MS = 2000;
const JUMP_NOTE_MS = 10_000;
const SKIP_NOTE_MS = 7000;

const bookId = (book: TtuBook) => book.urlId ?? book.key;
const sameBook = (a: TtuBook, b: TtuBook) => (a.urlId && b.urlId ? a.urlId === b.urlId : a.key === b.key);

export class TtuController implements ReaderController {
  readonly readerId: ReaderId;
  readonly readerName: string;
  private readonly now: () => number;
  private readonly clock: SessionClock;
  private sync: SessionSync;
  private current: TtuBook | null = null;

  private count = 0;
  private carried = 0;
  private anchor: (() => number) | null = null;
  private last: (() => number) | null = null;
  private frame: string | null = null;
  /** When the position last moved, to tell jumps from reading. */
  private movedAt = 0;
  private source: CountSource | null = null;

  private note: ReaderState['note'] = null;
  private noteUntil = Infinity;
  private leftView = false;
  private suspended = false;
  private hiddenPause = false;
  private sending = false;
  private pushedAt = 0;
  private pushed = '';
  private volumes = new Map<string, number>();
  /** Unsaved sessions of other books (manual saving only). */
  private unsaved = new Map<string, Stash>();
  private beforeReset: Stash | null = null;
  private listeners = new Set<() => void>();
  private shown = '';

  constructor(private readonly options: TtuControllerOptions) {
    this.readerId = options.readerId;
    this.readerName = options.readerName;
    this.now = options.now ?? Date.now;
    this.clock = new SessionClock({ now: this.now, isVisible: options.isVisible, idleAfterMs: options.idleAfterMs });
    this.sync = new SessionSync({ now: this.now });
  }

  /* ── Reading state ───────────────────────────────────────────────────────── */

  book(): ReaderBook {
    const book = this.current;
    return book
      ? { key: book.key, rawTitle: book.key, title: book.title, volume: this.volumeOf(book), mediaType: 'light-novel' }
      : { key: '', rawTitle: '', title: '', volume: 1, mediaType: 'light-novel' };
  }

  state(): ReaderState {
    const syncing = this.source === 'fallback' && !!this.options.estimateBusy?.();
    const note = syncing ? 'syncing' : this.note && this.now() < this.noteUntil ? this.note : null;
    return { running: this.clock.running, timeMs: this.clock.timeMs, chars: this.count, pages: 0, note };
  }

  subscribe(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  sessionId(): string {
    return this.sync.sessionId;
  }

  legacyKeys(): string[] {
    return this.current?.legacyKeys ?? [];
  }

  /* ── Controls ────────────────────────────────────────────────────────────── */

  setRunning(on: boolean): void {
    this.suspended = this.hiddenPause = false;
    if (on) {
      if (this.clock.running) return;
      if (!this.current) this.checkBook();
      this.setNote(null);
      this.clock.start();
      this.anchorHere();
    } else {
      if (!this.clock.running && !this.clock.autoPaused) return;
      this.position();
      this.clock.pause();
      void this.flush();
    }
    this.emit();
  }

  setTimeMs(ms: number): void {
    this.clock.setTimeMs(ms);
    void this.flush();
    this.emit();
  }

  /** Set the characters read; counting continues from the current position. */
  setChars(chars: number): void {
    this.count = Math.max(0, Math.round(chars));
    this.anchorHere();
    void this.flush();
    this.emit();
  }

  setVolume(volume: number): void {
    if (!this.current) return;
    this.volumes.set(this.current.key, Math.max(1, Math.round(volume) || 1));
    this.emit();
  }

  async reset(): Promise<void> {
    if (this.sending || (this.clock.timeMs === 0 && this.count === 0)) return;
    void this.flush(); // The queued copy keeps everything counted so far.
    const before: Stash = { sync: this.sync, timeMs: this.clock.timeMs, chars: this.count };
    this.newSession();
    this.beforeReset = before;
    this.setNote(null);
    this.emit();
  }

  canUndoReset(): boolean {
    return !!this.beforeReset && !this.sync.saved;
  }

  undoReset(): void {
    const before = this.beforeReset;
    if (!before || this.sync.saved) return;
    this.beforeReset = null;
    const chars = before.chars + this.count;
    this.clock.setTimeMs(before.timeMs + this.clock.timeMs);
    this.sync = before.sync;
    this.pushed = '';
    this.setChars(chars);
  }

  async save(): Promise<{ ok: boolean; error?: string }> {
    this.update();
    const refused = this.cannotLog();
    if (refused) return { ok: false, error: refused };
    this.sending = true;
    try {
      const result = await this.push(true);
      if (result?.status === 'rotated') return { ok: false, error: 'Part of this session was already sent. Save again to queue the rest.' };
      if (result?.status !== 'saved') return { ok: false, error: result?.error ?? 'The session could not be saved' };
      this.clock.pause();
      this.newSession();
      return { ok: true };
    } finally {
      this.sending = false;
      this.emit();
    }
  }

  async directSend(): Promise<{ ok: boolean; error?: string }> {
    if (!this.options.directSend()) return { ok: false, error: 'Direct Send is turned off in the settings' };
    this.update();
    const refused = this.cannotLog();
    if (refused) return { ok: false, error: refused };
    this.sending = true;
    try {
      const sync = this.sync;
      const saved = await this.push(true);
      if (saved?.status === 'rotated') return { ok: false, error: 'Part of this session was already sent. Send again for the rest.' };
      if (saved?.status !== 'saved' || !saved.itemId) return { ok: false, error: saved?.error ?? 'The session could not be saved' };
      const reply = await bg({
        action: 'QUEUE_SEND',
        source: 'reader-direct',
        targets: [{ queue: 'reading', itemId: saved.itemId, sessionId: sync.sessionId }],
      });
      if (!reply.ok) return { ok: false, error: reply.error };
      if (reply.sent === 0 && reply.failed === 0) return { ok: false, error: 'This session is already being sent' };
      // Sent or not, the session is closed now: a failed one stays in the queue.
      if (sync === this.sync) this.newSession();
      return reply.failed > 0
        ? { ok: false, error: `Not sent, it stays in the queue: ${reply.errors[0] ?? 'unknown error'}` }
        : { ok: true };
    } finally {
      this.sending = false;
      this.emit();
    }
  }

  /* ── Events from the reader ──────────────────────────────────────────────── */

  /** Read the position (a page turn, a scroll). */
  update(): void {
    if (!this.clock.running && !this.clock.autoPaused) return;
    this.position();
    if (this.clock.running && this.note === 'idle-paused') this.setNote(null);
    this.emit();
  }

  /** Count time, follow the position and save; call a few times a second. */
  tick(): void {
    const running = this.clock.running;
    this.clock.tick();
    if (running && this.clock.autoPaused) {
      this.setNote('idle-paused');
      void this.flush();
    }
    this.update();
    if (this.clock.running) this.autoSave();
    this.emit();
  }

  /** Input: resumes a timer paused for being idle. */
  activity(): void {
    const idle = this.clock.autoPaused;
    this.clock.activity();
    if (idle) {
      this.setNote(null);
      this.emit();
    }
  }

  /** Stop for a panel over the book; `resume` restarts it only if it was running. */
  suspend(): void {
    if (!this.clock.running && !this.clock.autoPaused) return;
    this.position();
    this.clock.pause();
    this.suspended = true;
    this.emit();
  }

  resume(): void {
    if (!this.suspended) return;
    this.suspended = false;
    this.clock.start();
    this.anchorHere();
    this.emit();
  }

  /** Hidden time never counts, even when the browser slows the page's timers. */
  setVisible(visible: boolean): void {
    if (!visible) {
      if (!this.clock.running) return;
      this.position();
      this.clock.pause();
      this.hiddenPause = true;
      void this.flush();
    } else if (this.hiddenPause) {
      this.hiddenPause = false;
      this.clock.start();
      // The position may have moved unseen (synced from another device or window).
      this.anchorHere();
    }
  }

  /** The book was closed (library, settings): sync it and stop. */
  leaveView(): void {
    if (this.leftView) return;
    void this.flush();
    this.clock.pause();
    this.suspended = this.hiddenPause = false;
    this.leftView = true;
    this.emit();
  }

  /** Call while a book is shown: follows re-opened and switched books. */
  checkBook(): void {
    const next = this.options.book();
    if (!next) return;
    const returning = this.leftView;
    this.leftView = false;
    const current = this.current;
    if (current && sameBook(current, next)) {
      this.current = next;
      // Re-opened: the queued session stays as it is and a new one starts.
      if (returning && this.sync.saved) this.newSession();
      this.emit();
      return;
    }

    if (current) {
      this.clock.pause();
      void this.flush();
      // Not queued (too short, or saving by hand): keep it for this book.
      if (!this.sync.saved && (this.clock.timeMs > 0 || this.count > 0) && (!this.options.autoSave() || this.clock.timeMs < MIN_SECS * 1000)) {
        this.unsaved.set(bookId(current), { sync: this.sync, timeMs: this.clock.timeMs, chars: this.count });
      }
      this.current = next;
      this.suspended = this.hiddenPause = false;
      this.setNote(null);
      this.options.onBook?.(next, true);
      this.newSession();
      const stash = this.unsaved.get(bookId(next));
      if (stash) {
        this.unsaved.delete(bookId(next));
        this.sync = stash.sync;
        this.clock.setTimeMs(stash.timeMs);
        this.setChars(stash.chars);
      }
    } else {
      this.current = next;
      this.options.onBook?.(next, false);
    }
    this.emit();
  }

  /** The reading queue changed: if our session left it, learn whether it was sent or removed. */
  onQueue(queue: QueuedReadingLog[] | null): void {
    if (!this.sync.saved || this.sending) return;
    const id = this.sync.sessionId;
    if ((queue ?? []).some((item) => item.sessions?.some((s) => s.id === id && !s.sealed))) return;
    void this.push(true);
  }

  /** Queue the session as it is now, when saving is automatic. */
  async flush(): Promise<void> {
    if (!this.options.autoSave() || this.sending) return;
    await this.push(false);
  }

  dispose(): void {
    void this.flush();
    this.listeners.clear();
  }

  /* ── The baseline ────────────────────────────────────────────────────────── */

  /** Start a new session; whatever was queued before stays as it was. */
  private newSession(): void {
    // An idle-paused timer stays paused: nobody is reading.
    const running = this.clock.running;
    if (this.note === 'idle-paused') this.setNote(null);
    this.sync = new SessionSync({ now: this.now });
    this.clock.reset();
    this.count = this.carried = 0;
    this.anchor = this.last = this.frame = null;
    this.pushed = '';
    this.beforeReset = null;
    if (running) {
      this.clock.start();
      this.anchorHere();
    }
  }

  /** Count from here: what is counted stays, anything read in between does not. */
  private anchorHere(): void {
    this.carried = this.count;
    this.anchor = null;
    this.position();
  }

  private position(): void {
    // Without an anchor (just resumed) pages passed meanwhile were not skipped.
    const sample = this.options.sample(this.clock.running && this.anchor !== null);
    if (!sample) return;
    if (sample.from !== this.source) {
      this.source = sample.from;
      this.options.onSource?.(sample.from);
    }
    if (sample.from === 'fallback' && this.options.estimateBusy?.()) return;
    const now = this.now();

    if (sample.kind === 'skipped') {
      this.clock.pause();
      this.setNote('skip-stopped', SKIP_NOTE_MS);
      this.carried = this.count;
      this.anchor = this.last = sample.at;
      this.frame = sample.frame;
      this.movedAt = now;
      void this.flush();
      return;
    }

    if (!this.anchor || sample.frame !== this.frame) {
      if (!sample.firm) return;
      this.carried = this.count;
      this.anchor = this.last = sample.at;
      this.frame = sample.frame;
      this.movedAt = now;
      return;
    }

    const value = sample.at();
    const moved = value - this.last!();
    if (moved !== 0) {
      const limit = Math.max(JUMP_CHARS, (JUMP_CHARS_PER_SECOND * (now - this.movedAt)) / 1000);
      if (Math.abs(moved) > limit) {
        if (!sample.firm) return;
        // A table of contents, search or bookmark jump: not read.
        this.carried = this.count;
        this.anchor = this.last = sample.at;
        this.movedAt = now;
        this.setNote('jump-ignored', JUMP_NOTE_MS);
        return;
      }
      this.movedAt = now;
      this.clock.activity(); // Auto-scrolling is reading too.
    }
    this.last = sample.at;
    this.count = Math.max(0, Math.round(this.carried + value - this.anchor()));
  }

  /* ── Saving ──────────────────────────────────────────────────────────────── */

  private autoSave(): void {
    if (this.sending || (!this.sync.saved && this.clock.timeMs < MIN_SECS * 1000)) return;
    const wait = this.sync.saved ? PUSH_EVERY_MS : FIRST_PUSH_RETRY_MS;
    if (this.now() - this.pushedAt >= wait) void this.flush();
  }

  private cannotLog(): string | null {
    if (this.sending) return 'Still sending';
    if (!this.current) return 'Open a book first';
    if (this.clock.timeMs < MIN_SECS * 1000) return 'Sessions under a minute are not logged: keep reading and try again.';
    return null;
  }

  private async push(force: boolean): Promise<PushResult | null> {
    const book = this.current;
    if (!book) return null;
    const sync = this.sync;
    const totals: SessionTotals = { secs: Math.round(this.clock.timeMs / 1000), chars: this.count, pages: 0 };
    if (!force && !sync.saved && totals.secs < MIN_SECS) return { status: 'skipped' };
    const volume = this.volumeOf(book);
    const signature = [sync.sessionId, book.key, volume, totals.secs, totals.chars].join('/');
    if (!force && signature === this.pushed) return { status: 'skipped' };
    this.pushed = signature;
    this.pushedAt = this.now();
    const meta = { bookKey: book.key, title: book.title, volume, mediaType: 'light-novel' as const, readerName: this.readerName };
    const result = await sync.push(totals, meta, force);
    if (sync === this.sync) {
      // Sent or removed meanwhile: what the old session covered is not counted again.
      if (result.status === 'rotated') {
        this.clock.setTimeMs(this.clock.timeMs - result.subtract.secs * 1000);
        this.pushed = '';
        this.setChars(this.count - result.subtract.chars);
      } else if (result.status === 'skipped' && result.error) {
        this.pushed = '';
      }
    }
    return result;
  }

  private volumeOf(book: TtuBook): number {
    return this.volumes.get(book.key) ?? book.volume;
  }

  private setNote(note: ReaderState['note'], ms = Infinity): void {
    this.note = note;
    this.noteUntil = this.now() + ms;
  }

  private emit(): void {
    const { running, timeMs, chars, note } = this.state();
    const book = this.current;
    const signature = [running, Math.floor(timeMs / 1000), chars, note, book?.key, book && this.volumeOf(book), this.canUndoReset()].join('|');
    if (signature === this.shown) return;
    this.shown = signature;
    for (const fn of this.listeners) fn();
  }
}
