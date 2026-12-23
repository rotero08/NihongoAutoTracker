import { describe, expect, it } from 'vitest';
import { addRange, MAX_CHARS_PER_SECOND, missingParts, UnitProgress } from '@/lib/reading/engine';

const at = (position: number, page?: number) => (page === undefined ? { position } : { position, page });

/** A unit opened at the top, with the timer running since. */
const opened = (position: number, marks?: ConstructorParameters<typeof UnitProgress>[1]) => {
  const unit = new UnitProgress({ start: 0 }, marks);
  unit.move(at(position), true);
  return unit;
};

/** Credit everything waiting. */
const drain = (unit: UnitProgress) => unit.credit(1_000_000);

describe('ranges', () => {
  it('merges what touches and finds what is missing', () => {
    let ranges = addRange([], 10, 20);
    ranges = addRange(ranges, 30, 40);
    ranges = addRange(ranges, 20, 25);
    expect(ranges).toEqual([[10, 25], [30, 40]]);
    expect(addRange(ranges, 0, 50)).toEqual([[0, 50]]);
    expect(addRange(ranges, 27, 27)).toEqual(ranges);
    expect(missingParts(ranges, 0, 35)).toEqual([[0, 10], [25, 30]]);
    expect(missingParts(ranges, 12, 18)).toEqual([]);
    expect(missingParts([], 5, 9)).toEqual([[5, 9]]);
  });
});

describe('UnitProgress', () => {
  it('counts the screen it opened on, at reading speed', () => {
    const unit = opened(300);
    expect(unit.credit(1)).toBe(MAX_CHARS_PER_SECOND);
    expect(unit.credit(0.1)).toBe(2); // half a character waits for the next tick
    expect(unit.credit(0.1)).toBe(3);
    expect(drain(unit)).toBe(270);
    expect(unit.credit(10)).toBe(0);
  });

  it('counts the first screen however large, then only steps reading can make', () => {
    const unit = opened(5000);
    expect(drain(unit)).toBe(5000);

    expect(unit.move(at(7001), true)).toMatchObject({ jumped: true, advanced: false });
    expect(drain(unit)).toBe(0);
    expect(unit.move(at(9001), true)).toMatchObject({ jumped: false, advanced: true });
    expect(drain(unit)).toBe(2000);
  });

  it('drops what a jump passed over before it was counted', () => {
    const unit = opened(1000);
    unit.move(at(4000), true);
    expect(drain(unit)).toBe(0);
  });

  it('never counts a stretch twice, going back or coming back', () => {
    const unit = opened(1000);
    drain(unit);
    unit.move(at(200), true);
    expect(drain(unit)).toBe(0);
    unit.move(at(1500), true);
    expect(drain(unit)).toBe(500);

    const again = opened(1200, unit.marks());
    expect(drain(again)).toBe(0);
    again.move(at(1800), true);
    expect(drain(again)).toBe(300);
    expect(again.marks().chars).toEqual([[0, 1800]]);
  });

  it('counts what was not counted yet if the unit is opened again', () => {
    const unit = opened(1000);
    unit.credit(10); // 250 of them
    expect(unit.marks().chars).toEqual([[0, 250]]);
    expect(drain(opened(1000, unit.marks()))).toBe(750);
  });

  it('follows a paused reader without counting, and takes the screen on show when counting starts', () => {
    const unit = new UnitProgress({ start: 0 });
    unit.move(at(400), false);
    unit.move(at(900), false);
    unit.anchor();
    unit.move(at(900), true);
    expect(drain(unit)).toBe(500); // only the last screen
  });

  it('counts the opening screen when the timer starts before any movement', () => {
    const unit = new UnitProgress({ start: 0 });
    unit.move(at(3000), false);
    unit.anchor();
    unit.move(at(3000), true);
    expect(drain(unit)).toBe(3000);
  });

  it('counts pages once, on steps of at most two', () => {
    const unit = new UnitProgress({ start: 100, page: 3, pageStart: 2 });
    expect(unit.move(at(200, 3), true)).toMatchObject({ pages: 1 });
    expect(unit.move(at(300, 5), true)).toMatchObject({ pages: 2 });
    expect(unit.move(at(250, 4), true)).toMatchObject({ pages: 0 });
    expect(unit.move(at(300, 5), true)).toMatchObject({ pages: 0 });
    expect(unit.move(at(320, 9), true)).toMatchObject({ pages: 0, jumped: true });
    expect(unit.move(at(330, 10), true)).toMatchObject({ pages: 1 });
    expect(unit.marks().pages).toEqual([[2, 5], [9, 10]]);
  });

  it('starts counting pages from the page on show', () => {
    const unit = new UnitProgress({ start: 0, page: 1, pageStart: 0 });
    unit.move(at(10, 1), false);
    unit.move(at(20, 2), false);
    unit.move(at(30, 3), false);
    unit.anchor();
    expect(unit.move(at(30, 3), true)).toMatchObject({ pages: 1 });
    expect(drain(unit)).toBe(10);
  });

  it('takes what another tab counted', () => {
    const unit = opened(100);
    unit.include({ chars: [[0, 60]], pages: [] });
    unit.move(at(200), true);
    drain(unit);
    expect(unit.marks().chars).toEqual([[0, 200]]);
  });

  it('ignores stored marks it cannot read', () => {
    const unit = opened(100, { chars: [[5, 'x'], null, [50, 10]] as never, pages: {} as never });
    expect(drain(unit)).toBe(100);
  });
});
