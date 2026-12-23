/**
 * ── Reading Engine ───────────────────────────────────────────────────────────
 *
 * Turns a source's positions into characters and pages read, for one episode or
 * volume (a unit). Text passed at reading speed counts, and only once: a larger
 * step is a jump, and what was counted stays counted on later visits.
 */

import type { ReadingSnapshot } from './types';

/** Stretches of characters or pages, sorted and apart: `[from, to)`. */
export type Ranges = Array<[number, number]>;

/** What has been counted in a unit, kept between visits. */
export interface UnitMarks {
  chars: Ranges;
  pages: Ranges;
}

export interface JumpLimit {
  chars: number;
  pages: number;
}

export const DEFAULT_JUMP_LIMIT: JumpLimit = { chars: 2000, pages: 2 };
/** Faster than anyone reads: the rest of a quick scroll waits, or a jump drops it. */
export const MAX_CHARS_PER_SECOND = 25;

/** `ranges` with `[from, to)` added. */
export function addRange(ranges: Ranges, from: number, to: number): Ranges {
  if (!(to > from)) return ranges;
  const out: Ranges = [];
  let start = from;
  let end = to;
  for (const [a, b] of ranges) {
    if (b < start) out.push([a, b]);
    else if (a > end) out.push([a, b]);
    else {
      start = Math.min(start, a);
      end = Math.max(end, b);
    }
  }
  out.push([start, end]);
  return out.sort((x, y) => x[0] - y[0]);
}

/** The parts of `[from, to)` that no range covers. */
export function missingParts(ranges: Ranges, from: number, to: number): Ranges {
  const parts: Ranges = [];
  let at = from;
  for (const [a, b] of [...ranges].sort((x, y) => x[0] - y[0])) {
    if (b <= at) continue;
    if (a >= to) break;
    if (a > at) parts.push([at, a]);
    at = b;
  }
  if (at < to) parts.push([at, to]);
  return parts;
}

const total = (ranges: Ranges) => ranges.reduce((sum, [a, b]) => sum + b - a, 0);

/** Stored marks, without anything that is not a range. */
function ranges(stored: unknown): Ranges {
  if (!Array.isArray(stored)) return [];
  return stored.reduce<Ranges>(
    (all, range) => (Array.isArray(range) && Number(range[1]) > Number(range[0])
      ? addRange(all, Number(range[0]), Number(range[1]))
      : all),
    [],
  );
}

export interface Step {
  /** New pages read. */
  pages: number;
  /** Further than reading goes: nothing was counted. */
  jumped: boolean;
  /** The reader moved on. */
  advanced: boolean;
}

export class UnitProgress {
  private cursor: number;
  private pageCursor: number;
  /** Where the screen now shown starts: counting picks up from here. */
  private screenStart: number;
  private pageScreenStart: number;
  /** Passed, waiting for the time it takes to read it. */
  private pending: Ranges = [];
  private covered: Ranges;
  private coveredPages: Ranges;
  /** The next step is the screen already on show, however large. */
  private opening = true;
  /** Fraction of a character the time counted so far pays for. */
  private budget = 0;

  constructor(
    first: Pick<ReadingSnapshot, 'start' | 'page' | 'pageStart'>,
    marks: UnitMarks | null | undefined = null,
    private readonly limit: JumpLimit = DEFAULT_JUMP_LIMIT,
  ) {
    this.cursor = this.screenStart = first.start;
    this.pageCursor = this.pageScreenStart =
      first.page === undefined ? 0 : (first.pageStart ?? Math.max(0, first.page - 1));
    this.covered = ranges(marks?.chars);
    this.coveredPages = ranges(marks?.pages);
  }

  /** Follow the reader; only a `counting` step counts anything. */
  move(at: Pick<ReadingSnapshot, 'position' | 'page'>, counting: boolean): Step {
    const page = at.page ?? this.pageCursor;
    const chars = at.position - this.cursor;
    const pages = page - this.pageCursor;
    const opening = this.opening;
    this.opening = false;
    if (chars === 0 && pages === 0) return { pages: 0, jumped: false, advanced: false };

    const jumped = !opening && (chars > this.limit.chars || pages > this.limit.pages);
    // After a step forward, the screen shown starts where the last one ended.
    this.screenStart = !jumped && chars > 0 ? this.cursor : at.position;
    this.pageScreenStart = !jumped && pages > 0 ? this.pageCursor : Math.max(0, page - 1);

    let read = 0;
    if (jumped) {
      this.pending = [];
    } else if (counting) {
      if (chars > 0) this.queue(this.cursor, at.position);
      if (pages > 0) {
        read = total(missingParts(this.coveredPages, this.pageCursor, page));
        this.coveredPages = addRange(this.coveredPages, this.pageCursor, page);
      }
    }
    this.cursor = at.position;
    this.pageCursor = page;
    return { pages: read, jumped, advanced: !jumped && (chars > 0 || pages > 0) };
  }

  /** Counting starts (again): the screen on show is about to be read. */
  anchor(): void {
    this.cursor = Math.min(this.screenStart, this.cursor);
    this.pageCursor = Math.min(this.pageScreenStart, this.pageCursor);
    this.opening = true;
  }

  private queue(from: number, to: number): void {
    const known = this.pending.reduce((all, [a, b]) => addRange(all, a, b), this.covered);
    this.pending.push(...missingParts(known, from, to));
  }

  /** Count what is waiting, as far as `seconds` of reading pay for. */
  credit(seconds: number): number {
    const waiting = total(this.pending);
    if (!waiting) {
      this.budget = 0;
      return 0;
    }
    this.budget += seconds * MAX_CHARS_PER_SECOND;
    const counted = Math.min(waiting, Math.floor(this.budget));
    this.budget = counted < waiting ? this.budget - counted : 0;
    for (let left = counted; left > 0; ) {
      const [from, to] = this.pending[0];
      const take = Math.min(left, to - from);
      this.covered = addRange(this.covered, from, from + take);
      left -= take;
      if (from + take === to) this.pending.shift();
      else this.pending[0] = [from + take, to];
    }
    return counted;
  }

  /** Forget what has not been counted yet (the session was closed). */
  discard(): void {
    this.pending = [];
    this.budget = 0;
  }

  /** Add what another tab counted. */
  include(marks: UnitMarks | null | undefined): void {
    this.covered = ranges(marks?.chars).reduce((all, [a, b]) => addRange(all, a, b), this.covered);
    this.coveredPages = ranges(marks?.pages).reduce((all, [a, b]) => addRange(all, a, b), this.coveredPages);
  }

  marks(): UnitMarks {
    return { chars: this.covered, pages: this.coveredPages };
  }
}
