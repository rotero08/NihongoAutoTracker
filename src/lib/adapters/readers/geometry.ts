/**
 * ── Geometric Position ───────────────────────────────────────────────────────
 *
 * Estimates the position in a ttu book from what the page shows, for readers
 * without an exact count. Paginated: the sections before the current one plus
 * the characters scrolled past in it. Continuous: a running offset per section.
 *
 * A position is a function, evaluated against what is known by then, so a
 * section measured late moves the start and the current position alike.
 */

export interface GeometricReading {
  current: number;
  total: number;
  sectionIndex: number | null;
  isPaginated: boolean;
  isLayoutDeferred?: boolean;
}

export interface GeometricInput {
  reading: GeometricReading;
  /** The reader's progress display, when it has one. */
  progress: number | null;
  /** Totals of every section in the DOM, to fill in those scrolled past. */
  sectionTotals: () => Array<[number, number]>;
  running: boolean;
}

export type GeometricSample =
  /** `firm` positions can anchor a session; others are guesses on picture pages. */
  | { kind: 'position'; frame: string; at: () => number; firm: boolean }
  /** A forward jump past pages that never rendered, so they could not be counted. */
  | { kind: 'skipped'; frame: string; at: () => number }
  /** Nothing can be told right now. */
  | { kind: 'hold' };

/** Continuous mode needs a moment after a section change before its numbers hold. */
const SETTLE_MS = 400;

export class GeometricPosition {
  private epoch = 0;
  private paginated: boolean | null = null;
  private settleUntil = 0;
  /** Section totals, first one wins: readers briefly mislabel sections while flipping. */
  private totals = new Map<number, number>();
  /** Picture pages: a text total is never recorded under their index. */
  private pictures = new Set<number>();
  private seen = new Set<number>();
  private offsets = new Map<number, number>();
  private offset = 0;
  private section = -1;
  private sectionTotal = 0;
  private direction = 1;
  private previous = { section: -1, current: 0 };
  private progress: number | null = null;
  private startProgress: number | null = null;

  constructor(private readonly now: () => number = Date.now) {}

  /** Forget the book. Positions from before are in another frame. */
  reset(): void {
    this.epoch++;
    this.paginated = null;
    this.totals.clear();
    this.pictures.clear();
    this.seen.clear();
    this.offsets.clear();
    this.offset = 0;
    this.section = -1;
    this.sectionTotal = 0;
    this.direction = 1;
    this.previous = { section: -1, current: 0 };
    this.progress = null;
    this.startProgress = null;
  }

  observe({ reading, progress, sectionTotals, running }: GeometricInput): GeometricSample {
    const { current, total, isPaginated, isLayoutDeferred } = reading;
    const active = reading.sectionIndex ?? -1;
    if (isPaginated && active !== -1) {
      this.seen.add(active);
      if (total === 0 && !isLayoutDeferred && !this.totals.has(active)) this.pictures.add(active);
    }
    if (isLayoutDeferred) return { kind: 'hold' };

    if (this.paginated !== null && this.paginated !== isPaginated) {
      // The layout was switched: the old positions mean nothing in the new one.
      this.reset();
      this.paginated = isPaginated;
      if (!isPaginated) this.settleUntil = this.now() + SETTLE_MS;
      return { kind: 'hold' };
    }
    this.paginated = isPaginated;
    if (!isPaginated && this.now() < this.settleUntil) return { kind: 'hold' };

    const measured = total > 0;
    if (isPaginated && active !== -1 && measured) this.record(active, total);
    if (this.section === -1 && active !== -1) this.begin(active, total, current, progress, isPaginated);

    let newSection = false;
    // A picture page has no text and may reuse another section's key: not a section change.
    const pictureElsewhere = isPaginated && !measured && this.section !== -1 && active !== this.section;
    if (!pictureElsewhere && active !== this.section) {
      if (active === -1) return { kind: 'hold' };
      if (isPaginated) {
        if (running && this.skippedUnseen(active)) {
          this.section = active;
          this.sectionTotal = total;
          this.previous = { section: active, current };
          return { kind: 'skipped', frame: this.frame(), at: () => this.below(active) + current };
        }
      } else {
        this.offset = this.offsets.get(active)
          ?? (active > this.section ? this.offset + this.sectionTotal : Math.max(0, this.offset - total));
        this.offsets.set(active, this.offset);
        this.settleUntil = this.now() + SETTLE_MS;
      }
      this.section = active;
      this.sectionTotal = total;
      newSection = true;
      if (!isPaginated) return { kind: 'hold' };
    } else if (active !== -1 && active === this.section && measured && total > this.sectionTotal) {
      this.sectionTotal = total;
      if (isPaginated) this.record(active, total);
    }

    if (!isPaginated) {
      if (!measured) {
        const value = this.offset + this.sectionTotal;
        return { kind: 'position', frame: this.frame(), at: () => value, firm: false };
      }
      const offset = this.offsets.get(active) ?? this.offset;
      return { kind: 'position', frame: this.frame(), at: () => offset + current, firm: true };
    }

    // Record every section in the DOM: those slid past during fast scrolling count too.
    if (newSection) for (const [index, chars] of sectionTotals()) this.record(index, chars);
    const section = reading.sectionIndex ?? this.section;
    this.followProgress(progress);
    if (!measured) return this.picturePage(reading.sectionIndex, current, progress);

    if (section > this.previous.section) this.direction = 1;
    else if (section < this.previous.section) this.direction = -1;
    else if (current > this.previous.current) this.direction = 1;
    else if (current < this.previous.current) this.direction = -1;
    this.previous = { section, current };
    return { kind: 'position', frame: this.frame(), at: () => this.below(section) + current, firm: true };
  }

  private picturePage(index: number | null, current: number, progress: number | null): GeometricSample {
    const guess = (at: () => number): GeometricSample => ({ kind: 'position', frame: this.frame(), at, firm: false });

    // Back at (or before) where reading began: fall back towards the start.
    if ((index !== null && index <= 0) || (progress !== null && this.startProgress !== null && progress <= this.startProgress)) {
      const section = index !== null && index >= 0 ? index : 0;
      const value = Math.max(0, current);
      this.section = section;
      this.previous = { section, current: value };
      return guess(() => this.below(section) + value);
    }
    // ttu and Yatsu give picture pages their own index: everything before it has been read.
    const last = this.section;
    if (index !== null && index >= last && index >= 0 && !this.totals.has(index)) return guess(() => this.below(index));
    // YomiYasu reuses a text section's key: count the section just left by travel direction.
    const forward = this.direction >= 0;
    return guess(() => this.below(last) + (forward ? this.totals.get(last) ?? 0 : 0));
  }

  private begin(active: number, total: number, current: number, progress: number | null, isPaginated: boolean): void {
    this.section = active;
    this.sectionTotal = total;
    this.startProgress = progress;
    this.previous = { section: active, current };
    if (!isPaginated) {
      this.offset = 0;
      this.offsets.set(active, 0);
    }
  }

  private followProgress(progress: number | null): void {
    if (progress === null) return;
    if (this.progress !== null && progress !== this.progress) this.direction = progress > this.progress ? 1 : -1;
    this.progress = progress;
  }

  private record(index: number, total: number): void {
    if (index < 0 || total <= 0 || this.pictures.has(index) || this.totals.has(index)) return;
    this.totals.set(index, total);
  }

  private below(section: number): number {
    let sum = 0;
    for (const [index, total] of this.totals) if (index < section) sum += total;
    return sum;
  }

  private skippedUnseen(active: number): boolean {
    if (this.sectionTotal <= 0 || active <= this.section + 1) return false;
    // Named sections are numbered far apart; only neighbours of one kind are consecutive.
    if (Math.floor(active / 10_000) !== Math.floor(this.section / 10_000)) return false;
    for (let k = this.section + 1; k < active; k++) {
      if (!this.seen.has(k)) return true;
    }
    return false;
  }

  private frame(): string {
    return `geometry:${this.epoch}`;
  }
}
