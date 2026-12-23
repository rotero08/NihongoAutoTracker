import { describe, expect, it } from 'vitest';
import { GeometricPosition, type GeometricReading } from '@/lib/adapters/readers/geometry';

/** A paginated or continuous reader, observed like the controller does it. */
function reader(isPaginated: boolean) {
  let now = 0;
  const geometry = new GeometricPosition(() => now);
  const totals = new Map([[0, 1000], [1, 2000], [2, 500], [3, 800]]);
  const observe = (section: number | null, current: number, options: { running?: boolean; total?: number } = {}) => {
    now += 1000;
    const total = options.total ?? totals.get(section ?? -1) ?? 0;
    const reading: GeometricReading = { current, total, sectionIndex: section, isPaginated };
    return geometry.observe({ reading, progress: null, sectionTotals: () => [], running: options.running ?? true });
  };
  const at = (sample: ReturnType<typeof observe>) => (sample.kind === 'hold' ? null : sample.at());
  return { geometry, observe, at, wait: (ms: number) => { now += ms; } };
}

describe('geometric position', () => {
  it('adds up the sections read before the current one', () => {
    const r = reader(true);
    const start = r.observe(0, 100);
    expect(r.at(start)).toBe(100);
    expect(r.at(r.observe(0, 900))).toBe(900);
    expect(r.at(r.observe(1, 0))).toBe(1000);
    expect(r.at(r.observe(1, 1500))).toBe(2500);
    expect(r.at(start)).toBe(100);
  });

  it('counts a section slid past during fast flipping when it was seen', () => {
    const r = reader(true);
    r.observe(0, 0);
    r.observe(1, 10);
    expect(r.observe(2, 0).kind).toBe('position');
    expect(r.at(r.observe(3, 0))).toBe(3500);
  });

  it('reports pages that went by unseen, unless there is nothing to count from', () => {
    const skipping = reader(true);
    skipping.observe(0, 500);
    expect(skipping.observe(3, 10).kind).toBe('skipped');

    const resuming = reader(true);
    resuming.observe(0, 500);
    expect(resuming.observe(3, 10, { running: false }).kind).toBe('position');
  });

  it('keeps counting over a picture page', () => {
    const r = reader(true);
    r.observe(1, 1900);
    const picture = r.observe(2, 0, { total: 0 });
    expect(picture).toMatchObject({ kind: 'position', firm: false });
    expect(r.at(picture)).toBe(2000);
  });

  it('keeps a running offset in continuous mode', () => {
    const r = reader(false);
    expect(r.at(r.observe(0, 800))).toBe(800);
    expect(r.observe(1, 0).kind).toBe('hold'); // settling
    expect(r.at(r.observe(1, 100))).toBe(1100);
  });

  it('starts a new frame when the layout changes', () => {
    const r = reader(true);
    const before = r.observe(0, 100);
    const paginatedReading = { current: 100, total: 1000, sectionIndex: 0, isPaginated: false };
    r.geometry.observe({ reading: paginatedReading, progress: null, sectionTotals: () => [], running: true });
    r.wait(1000);
    const after = r.geometry.observe({ reading: paginatedReading, progress: null, sectionTotals: () => [], running: true });
    expect(before.kind).toBe('position');
    expect(after).toMatchObject({ kind: 'position' });
    expect(after.kind === 'position' && before.kind === 'position' && after.frame !== before.frame).toBe(true);
  });
});
