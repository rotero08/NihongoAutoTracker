/**
 * ── Generic Reader Session ───────────────────────────────────────────────────
 *
 * The reading session of a reader other than the ttu family (mokuro, web
 * novels): a source tells where the reader is, the engine what counts, and the
 * session goes to the queue like a ttu one.
 *
 * A session belongs to a work (to a volume for manga) and is kept in storage, so
 * the next episode's page continues it within 30 minutes. The tab being read
 * continues it: another tab of the same work that is looked at takes over.
 */

import { storage } from 'wxt/utils/storage';
import { bg } from '../messaging/client';
import { readingQueueStorage } from '../storage/queues';
import { ttuLinkStorage } from '../storage/ttu';
import type { QueuedReadingLog, ReadingMediaType } from '../types';
import { newId } from '../utils/ids';
import { DEFAULT_JUMP_LIMIT, UnitProgress, type UnitMarks } from './engine';
import { SessionClock, SessionSync, type PushResult, type SessionTotals } from './session';
import type {
  ReaderBook,
  ReaderController,
  ReaderDescriptor,
  ReaderId,
  ReaderState,
  ReadingSnapshot,
  ReadingSource,
} from './types';

/** The running session of a work, for the next page to continue. */
export interface LiveSession {
  sessionId: string;
  /** Whether it is in the queue. */
  saved: boolean;
  timeMs: number;
  chars: number;
  pages: number;
  running: boolean;
  lastActiveAt: number;
  /** The tab continuing it. */
  owner: string;
  /** A volume number the user set. */
  volume?: number;
}

export const liveKey = (segment: string) => `local:nat:live:${segment}` as const;
export const markKey = (unitKey: string) => `local:nat:mark:${unitKey}` as const;

export interface GenericControllerOptions {
  reader: ReaderDescriptor;
  source: ReadingSource;
  autoSave: () => boolean;
  directSend: () => boolean;
  idleAfterMs?: () => number;
  now?: () => number;
  isVisible?: () => boolean;
}

interface Stash {
  sync: SessionSync;
  timeMs: number;
  chars: number;
  pages: number;
}

/** Sessions shorter than this are not logged. */
const MIN_SECS = 60;
const PUSH_EVERY_MS = 10_000;
const FIRST_PUSH_RETRY_MS = 2000;
const PERSIST_EVERY_MS = 5000;
const RESUME_WITHIN_MS = 30 * 60_000;
/** A source briefly reading nothing (a page being replaced) is not leaving. */
const LEAVE_AFTER_MS = 2000;
const JUMP_NOTE_MS = 10_000;

export class GenericController implements ReaderController {
  readonly readerId: ReaderId;
  readonly readerName: string;
  private readonly mediaType: ReadingMediaType;
  private readonly now: () => number;
  private readonly isVisible: () => boolean;
  private readonly clock: SessionClock;
  private readonly instance = newId();
  private source!: ReadingSource;
  private unwatchSource: (() => void) | null = null;

  /** What the open session belongs to: a work, or a volume of one (manga). */
  private segment: string | null = null;
  /** The last position read. */
  private snapshot: ReadingSnapshot | null = null;
  private unit: { key: string; progress: UnitProgress } | null = null;
  private sync: SessionSync;
  private chars = 0;
  private pages = 0;
  private volumeOverride: number | undefined;
  /** This tab writes the session: the last one of its work looked at. */
  private owner = false;
  private unwatchLive: (() => void) | null = null;
  /** A session is being read from storage. */
  private loading = false;

  private away = false;
  private emptySince = 0;
  /** Paused because no work is shown, or the tab is hidden; both resume. */
  private suspended = false;
  private hiddenPause = false;
  /** The user used the timer while a session was loading. */
  private touched = false;
  private note: ReaderState['note'] = null;
  private noteUntil = Infinity;
  private sending = false;
  private pushedAt = 0;
  private pushed = '';
  private lastActiveAt = 0;
  private persistedAt = 0;
  private marksDirty = false;
  private beforeReset: Stash | null = null;
  private sampling: Promise<void> | null = null;
  private sampleAgain = false;
  private disposed = false;
  private listeners = new Set<() => void>();
  private shown = '';

  constructor(private readonly options: GenericControllerOptions) {
    this.readerId = options.reader.id;
    this.readerName = options.reader.name;
    this.mediaType = options.reader.mediaType;
    this.now = options.now ?? Date.now;
    this.isVisible = options.isVisible ?? (() => document.visibilityState !== 'hidden');
    this.clock = new SessionClock({ now: this.now, isVisible: this.isVisible, idleAfterMs: options.idleAfterMs });
    this.sync = new SessionSync({ now: this.now });
    this.useSource(options.source);
  }

  /* ── Reading state ───────────────────────────────────────────────────────── */

  book(): ReaderBook {
    const work = this.snapshot;
    return {
      key: work?.workKey ?? '',
      rawTitle: work?.workTitle ?? '',
      title: work?.workTitle ?? '',
      volume: this.volume() ?? 1,
      mediaType: this.mediaType,
    };
  }

  state(): ReaderState {
    const note = this.note && this.now() < this.noteUntil ? this.note : null;
    return { running: this.clock.running, timeMs: this.clock.timeMs, chars: this.chars, pages: this.pages, note };
  }

  /** Whether a work is shown (the button belongs on the page). */
  active(): boolean {
    return this.segment !== null && !this.away;
  }

  subscribe(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  sessionId(): string {
    return this.sync.sessionId;
  }

  /* ── Controls ────────────────────────────────────────────────────────────── */

  setRunning(on: boolean): void {
    this.touched = true;
    this.suspended = this.hiddenPause = false;
    if (on) {
      if (this.clock.running) return;
      this.setNote(null);
      this.start();
      this.persist();
      void this.claim().then(() => this.sample());
    } else {
      if (!this.clock.running && !this.clock.autoPaused) return;
      this.clock.pause();
      void this.flush();
      this.persist();
    }
    this.emit();
  }

  setTimeMs(ms: number): void {
    this.edit(() => this.clock.setTimeMs(ms));
  }

  setChars(chars: number): void {
    this.edit(() => {
      this.chars = Math.max(0, Math.round(chars));
    });
  }

  setVolume(volume: number): void {
    this.edit(() => {
      this.volumeOverride = Math.max(1, Math.round(volume) || 1);
    });
  }

  async reset(): Promise<void> {
    await this.claim();
    if (this.sending || (this.clock.timeMs === 0 && this.chars === 0 && this.pages === 0)) return;
    void this.flush(); // The queued copy keeps everything counted so far.
    const before: Stash = { sync: this.sync, timeMs: this.clock.timeMs, chars: this.chars, pages: this.pages };
    this.newSession();
    this.beforeReset = before;
    this.setNote(null);
    this.persist();
    this.emit();
  }

  canUndoReset(): boolean {
    return !!this.beforeReset && !this.sync.saved;
  }

  undoReset(): void {
    const before = this.beforeReset;
    if (!before || this.sync.saved) return;
    this.beforeReset = null;
    this.clock.setTimeMs(before.timeMs + this.clock.timeMs);
    this.chars += before.chars;
    this.pages += before.pages;
    this.sync = before.sync;
    this.pushed = '';
    void this.flush();
    this.persist();
    this.emit();
  }

  async save(): Promise<{ ok: boolean; error?: string }> {
    await this.claim();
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
      this.persist();
      this.emit();
    }
  }

  async directSend(): Promise<{ ok: boolean; error?: string }> {
    if (!this.options.directSend()) return { ok: false, error: 'Direct Send is turned off in the settings' };
    await this.claim();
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
      this.persist();
      this.emit();
    }
  }

  /* ── Events from the page ────────────────────────────────────────────────── */

  /** A new source for a new address of the same reader. */
  setSource(source: ReadingSource): void {
    this.unwatchSource?.();
    this.source.dispose?.();
    this.useSource(source);
    void this.sample();
  }

  /** Read the position now; calls made while reading run once more after it. */
  sample(): Promise<void> {
    if (this.sampling) {
      this.sampleAgain = true;
      return this.sampling;
    }
    this.sampling = this.drain().finally(() => (this.sampling = null));
    return this.sampling;
  }

  /** Count time and follow the reader; call about once a second. */
  tick(): void {
    const running = this.clock.running;
    const added = this.clock.tick();
    if (running && this.clock.autoPaused) {
      this.setNote('idle-paused');
      void this.flush();
      this.persist();
    }
    if (added > 0) {
      this.lastActiveAt = this.now();
      const counted = this.unit?.progress.credit(added / 1000) ?? 0;
      if (counted) {
        this.chars += counted;
        this.marksDirty = true;
      }
    }
    void this.sample();
    if (this.clock.running) this.autoSave();
    if (this.now() - this.persistedAt >= PERSIST_EVERY_MS && (this.clock.running || this.marksDirty)) {
      this.persist();
      this.saveMarks();
    }
    this.emit();
  }

  /** Input: resumes a timer paused for being idle, and takes the session over. */
  activity(): void {
    if (this.segment && !this.owner && this.isVisible()) void this.claim({ passive: true });
    const idle = this.clock.autoPaused;
    this.clock.activity();
    if (idle) {
      this.lastActiveAt = this.now();
      this.setNote(null);
      this.emit();
    }
  }

  /** Hidden time never counts; coming back resumes what was running. */
  setVisible(visible: boolean): void {
    if (!visible) {
      if (this.clock.running) {
        this.clock.pause();
        this.hiddenPause = true;
      }
      void this.flush();
      this.persist();
      this.saveMarks();
      this.emit();
      return;
    }
    void this.claim({ passive: true, check: true }).then(() => {
      if (this.hiddenPause) {
        this.hiddenPause = false;
        this.start();
        this.emit();
      }
      return this.sample();
    });
  }

  /** The reading queue changed: if our session left it, learn whether it was sent or removed. */
  onQueue(queue: QueuedReadingLog[] | null): void {
    if (!this.sync.saved || this.sending || !this.owner) return;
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
    if (this.disposed) return;
    void this.flush();
    this.persist();
    this.saveMarks();
    this.disposed = true;
    this.clock.pause();
    this.unwatchSource?.();
    this.source.dispose?.();
    this.unwatchLive?.();
    this.listeners.clear();
  }

  /* ── Following the reader ────────────────────────────────────────────────── */

  private useSource(source: ReadingSource): void {
    this.source = source;
    this.unwatchSource = source.watch?.(() => void this.sample()) ?? null;
  }

  private async drain(): Promise<void> {
    do {
      this.sampleAgain = false;
      if (this.disposed) return;
      try {
        await this.apply(await this.source.read());
      } catch (error) {
        console.debug('[NihongoAutoTracker] could not read the position', error);
      }
    } while (this.sampleAgain);
  }

  private async apply(snapshot: ReadingSnapshot | null): Promise<void> {
    if (this.disposed) return;
    if (!snapshot) {
      if (!this.segment || this.away) return;
      this.emptySince ||= this.now();
      if (this.now() - this.emptySince >= LEAVE_AFTER_MS) this.leave();
      return;
    }
    this.emptySince = 0;

    const segment = this.mediaType === 'manga' ? snapshot.unitKey : snapshot.workKey;
    if (segment !== this.segment) {
      if (!this.isVisible()) return; // A tab in the background takes nothing over.
      await this.openSegment(segment, snapshot);
    } else if (this.away) {
      this.comeBack();
    }
    if (this.unit?.key !== snapshot.unitKey) await this.openUnit(snapshot);
    this.snapshot = snapshot;
    this.follow(snapshot);
  }

  private follow(snapshot: ReadingSnapshot): void {
    if (!this.unit) return;
    const counting = this.clock.running || this.clock.autoPaused;
    const step = this.unit.progress.move(snapshot, counting);
    if (counting) {
      if (step.jumped) this.setNote('jump-ignored', JUMP_NOTE_MS);
      else if (step.advanced) {
        // Turning pages (or scrolling on their own) is reading.
        if (this.clock.autoPaused) this.setNote(null);
        this.clock.activity();
      }
      if (step.pages) {
        this.pages += step.pages;
        this.marksDirty = true;
      }
    }
    this.emit();
  }

  /** Open the session of a work (or manga volume), continuing a recent one. */
  private async openSegment(segment: string, snapshot: ReadingSnapshot): Promise<void> {
    const previous = this.segment;
    const sameWork = this.snapshot?.workKey === snapshot.workKey;
    const wasRunning = this.clock.running || this.clock.autoPaused || this.suspended || this.hiddenPause;
    if (previous) {
      this.clock.pause();
      await this.flush();
      this.persist();
      this.saveMarks();
    }
    this.unwatchLive?.();
    this.loading = true;
    this.segment = segment;
    this.snapshot = snapshot;
    this.unit = null;
    this.owner = this.away = this.suspended = this.hiddenPause = this.touched = false;
    this.sync = new SessionSync({ now: this.now });
    this.clock.reset();
    this.chars = this.pages = 0;
    this.pushed = '';
    this.beforeReset = null;
    this.volumeOverride = undefined;
    this.setNote(null);

    const stored = await storage.getItem<LiveSession>(liveKey(segment)).finally(() => (this.loading = false));
    const recent = stored && this.now() - stored.lastActiveAt < RESUME_WITHIN_MS ? stored : null;
    if (recent) this.adopt(recent);
    this.lastActiveAt = recent?.lastActiveAt ?? this.now();
    this.owner = true;
    // Reading on (the next volume) keeps the timer; another work starts paused.
    if (!this.touched && (previous ? sameWork && wasRunning : !!recent?.running)) this.start();
    this.unwatchLive = storage.watch<LiveSession>(liveKey(segment), (value) => {
      if (value && value.owner !== this.instance) this.lose();
    });
    this.persist();
    this.emit();
    if (this.sync.saved) void readingQueueStorage.getValue().then((queue) => this.onQueue(queue));
    void this.updateLinkVolume();
  }

  private async openUnit(snapshot: ReadingSnapshot): Promise<void> {
    this.saveMarks();
    this.unit = null;
    const marks = await storage.getItem<UnitMarks>(markKey(snapshot.unitKey));
    const limit = { ...DEFAULT_JUMP_LIMIT, ...this.source.jumpLimit };
    this.unit = { key: snapshot.unitKey, progress: new UnitProgress(snapshot, marks, limit) };
  }

  /** No work is shown (a library, a menu): time and counting stop until one is. */
  private leave(): void {
    this.away = true;
    if (this.clock.running || this.clock.autoPaused) {
      this.clock.pause();
      this.suspended = true;
    }
    void this.flush();
    this.persist();
    this.saveMarks();
    this.emit();
  }

  private comeBack(): void {
    this.away = false;
    if (this.suspended) {
      this.suspended = false;
      this.start();
    }
    this.emit();
  }

  private start(): void {
    this.clock.start();
    this.lastActiveAt = this.now();
    this.unit?.progress.anchor();
  }

  /* ── The session ─────────────────────────────────────────────────────────── */

  private adopt(stored: LiveSession): void {
    this.sync = new SessionSync({ sessionId: stored.sessionId, saved: stored.saved, now: this.now });
    this.clock.setTimeMs(stored.timeMs);
    this.chars = stored.chars;
    this.pages = stored.pages;
    this.volumeOverride = stored.volume;
    this.pushed = '';
    this.beforeReset = null;
  }

  /**
   * Continue here what another tab of the work did. A `passive` claim (the tab
   * was looked at) also takes whether the timer runs; `check` looks even when
   * this tab seems to own the session still.
   */
  private async claim({ passive = false, check = false } = {}): Promise<void> {
    const segment = this.segment;
    if (!segment || this.loading || (this.owner && !check)) return;
    const stored = await storage.getItem<LiveSession>(liveKey(segment));
    const unit = this.unit;
    const marks = unit ? await storage.getItem<UnitMarks>(markKey(unit.key)) : null;
    if (segment !== this.segment) return;
    this.owner = true;
    if (stored && stored.owner !== this.instance) {
      this.adopt(stored);
      unit?.progress.include(marks);
      if (passive) {
        this.hiddenPause = false;
        if (!stored.running) this.clock.pause();
        else if (!this.clock.running) this.start();
      }
    }
    this.persist();
    this.emit();
  }

  /** Another tab of this work is being read now. */
  private lose(): void {
    if (!this.owner) return;
    this.owner = false;
    this.clock.pause();
    this.suspended = this.hiddenPause = false;
    this.emit();
  }

  /** A user's change, made in the tab that owns the session. */
  private edit(change: () => void): void {
    this.touched = true;
    const apply = () => {
      change();
      void this.flush();
      this.persist();
      this.emit();
    };
    if (this.owner || !this.segment) apply();
    else void this.claim().then(apply);
  }

  private newSession(): void {
    // An idle-paused timer stays paused: nobody is reading.
    const running = this.clock.running;
    if (this.note === 'idle-paused') this.setNote(null);
    this.sync = new SessionSync({ now: this.now });
    this.clock.reset();
    this.chars = this.pages = 0;
    this.pushed = '';
    this.beforeReset = null;
    this.unit?.progress.discard();
    if (running) this.clock.start();
  }

  private persist(): void {
    if (!this.segment || !this.owner || this.disposed) return;
    this.persistedAt = this.now();
    const live: LiveSession = {
      sessionId: this.sync.sessionId,
      saved: this.sync.saved,
      timeMs: this.clock.timeMs,
      chars: this.chars,
      pages: this.pages,
      running: this.clock.running || this.clock.autoPaused || this.hiddenPause || this.suspended,
      lastActiveAt: this.lastActiveAt,
      owner: this.instance,
    };
    if (this.volumeOverride) live.volume = this.volumeOverride;
    void storage.setItem(liveKey(this.segment), live).catch(() => {});
  }

  private saveMarks(): void {
    if (!this.unit || !this.marksDirty || !this.owner || this.disposed) return;
    this.marksDirty = false;
    void storage.setItem(markKey(this.unit.key), this.unit.progress.marks()).catch(() => {});
  }

  /* ── Saving ──────────────────────────────────────────────────────────────── */

  private autoSave(): void {
    if (this.sending || (!this.sync.saved && this.clock.timeMs < MIN_SECS * 1000)) return;
    const wait = this.sync.saved ? PUSH_EVERY_MS : FIRST_PUSH_RETRY_MS;
    if (this.now() - this.pushedAt >= wait) void this.flush();
  }

  private cannotLog(): string | null {
    if (this.sending) return 'Still sending';
    if (!this.segment) return 'Open a book first';
    if (this.clock.timeMs < MIN_SECS * 1000) return 'Sessions under a minute are not logged: keep reading and try again.';
    return null;
  }

  private async push(force: boolean): Promise<PushResult | null> {
    const work = this.snapshot;
    if (!work || !this.segment || !this.owner) return null;
    const sync = this.sync;
    const totals: SessionTotals = { secs: Math.round(this.clock.timeMs / 1000), chars: this.chars, pages: this.pages };
    if (!force && !sync.saved && totals.secs < MIN_SECS) return { status: 'skipped' };
    const volume = this.volume() ?? (this.mediaType === 'manga' ? 1 : undefined);
    const signature = [sync.sessionId, volume, totals.secs, totals.chars, totals.pages].join('/');
    if (!force && signature === this.pushed) return { status: 'skipped' };
    this.pushed = signature;
    this.pushedAt = this.now();
    const meta = { bookKey: work.workKey, title: work.workTitle, volume, mediaType: this.mediaType, readerName: this.readerName };
    const wasSaved = sync.saved;
    const result = await sync.push(totals, meta, force);
    if (sync === this.sync) {
      // Sent or removed meanwhile: what the old session covered is not counted again.
      if (result.status === 'rotated') {
        this.clock.setTimeMs(this.clock.timeMs - result.subtract.secs * 1000);
        this.chars = Math.max(0, this.chars - result.subtract.chars);
        this.pages = Math.max(0, this.pages - result.subtract.pages);
        this.pushed = '';
        this.persist();
      } else if (result.status === 'skipped' && result.error) {
        this.pushed = '';
      } else if (!wasSaved && sync.saved) {
        this.persist();
      }
    }
    return result;
  }

  private volume(): number | undefined {
    return this.volumeOverride ?? this.snapshot?.volume;
  }

  /** A manga series' link shows the volume it holds: the one being read. */
  private async updateLinkVolume(): Promise<void> {
    if (this.mediaType !== 'manga' || !this.snapshot) return;
    const { workKey } = this.snapshot;
    const volume = this.volume() ?? 1;
    const link = (await ttuLinkStorage.getValue())?.[workKey];
    // Queued volumes keep their own numbers.
    if (link && link.volume !== volume) {
      await bg({ action: 'BOOK_LINK', bookKey: workKey, media: { mediaId: link.mediaId, mediaData: link.mediaData }, volume });
    }
  }

  private setNote(note: ReaderState['note'], ms = Infinity): void {
    this.note = note;
    this.noteUntil = this.now() + ms;
  }

  private emit(): void {
    const { running, timeMs, chars, pages, note } = this.state();
    const signature = [running, Math.floor(timeMs / 1000), chars, pages, note, this.segment, this.away, this.volume(), this.canUndoReset()].join('|');
    if (signature === this.shown) return;
    this.shown = signature;
    for (const fn of this.listeners) fn();
  }
}
