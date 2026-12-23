import { describe, expect, it } from 'vitest';
import { estimateReadingSpeed } from '@/lib/reading/speed';
import {
  compileBaseLogs,
  computeRecentReadingSpeed,
  dayKeyOf,
  formatMinutesToHoursStr,
  generateHeatmapCells,
  goalProgress,
  isReadingType,
  parsePopupSummary,
  recentMinutes,
} from '@/lib/utils/stats-parser';

/** Wednesday 23 December 2026, noon. */
const NOW = new Date(2026, 11, 23, 12, 0);

const entry = (d: number, extra: Record<string, unknown>) => ({
  date: new Date(2026, 11, d, 9).toISOString(),
  localDate: { dayKey: dayKeyOf(new Date(2026, 11, d)) },
  ...extra,
});

const STATS = {
  statsByType: [
    { type: 'anime', dates: [entry(23, { time: 0, episodes: 2 }), entry(21, { time: 30, episodes: 1 })] },
    { type: 'light-novel', dates: [entry(23, { time: 20 }), entry(20, { time: 15 })] },
    { type: 'game', dates: [entry(23, { time: 10 })] },
    { type: 'video', dates: [entry(23, { time: 99, unknownDate: true })] },
  ],
};

describe('stats', () => {
  it('counts the server\'s reading types', () => {
    for (const type of ['light-novel', 'reading', 'manga', 'vn', 'game', 'book']) expect(isReadingType(type)).toBe(true);
    for (const type of ['anime', 'video', 'movie', undefined]) expect(isReadingType(type)).toBe(false);
  });

  it('adds up today, the week from Monday and the month', () => {
    const logs = compileBaseLogs(STATS, 2026, NOW);
    // Anime without a time counts 24 minutes an episode; undated logs count on no day.
    expect([logs.todayMins, logs.weekMins, logs.monthMins]).toEqual([78, 108, 123]);
    expect(parsePopupSummary(STATS, NOW)).toMatchObject({ todayMins: 78, todayHoursStr: '1:18', weekHoursStr: '1:48', monthHoursStr: '2:03' });
    expect(recentMinutes(logs.logsByDayKey, 1, NOW)).toBe(78);
    expect(recentMinutes(logs.logsByDayKey, 7, NOW)).toBe(123);
  });

  it('keeps the hours before the day start on the previous day', () => {
    const stats = { dayStartHour: 4, statsByType: [{ type: 'video', dates: [entry(22, { time: 45 })] }] };
    expect(parsePopupSummary(stats, new Date(2026, 11, 23, 2, 0)).todayMins).toBe(45);
    expect(parsePopupSummary(stats, new Date(2026, 11, 23, 5, 0)).todayMins).toBe(0);
  });

  it('measures reading speed like the trackers do', () => {
    const at = (daysAgo: number) => new Date(NOW.getTime() - daysAgo * 86_400_000).toISOString();
    const readingSpeedData = [
      { date: at(1), type: 'light-novel', time: 60, chars: 18_000 },
      { date: at(2), type: 'vn', time: 60, chars: 12_000 },
      { date: at(3), type: 'manga', time: 60, chars: 1_000 },
      { date: at(40), type: 'book', time: 60, chars: 1_000 },
      { date: at(4), type: 'reading', time: 10, chars: 0 },
    ];
    expect(computeRecentReadingSpeed({ readingSpeedData }, NOW.getTime())).toBe(15_000);
    expect(estimateReadingSpeed({ readingSpeedData }, {}, NOW.getTime())).toBe(15_000);
    // Under 30 minutes of data there is nothing to measure.
    expect(computeRecentReadingSpeed({ readingSpeedData: [{ date: at(1), type: 'book', time: 29, chars: 9_000 }] }, NOW.getTime())).toBe(0);
  });

  it('draws every day of the year, also in a 54-week one', () => {
    for (const [year, cells] of [[2026, 371], [2028, 378]]) {
      const grid = generateHeatmapCells(year, new Map());
      expect(grid).toHaveLength(cells);
      expect(grid.filter((cell) => cell.inYear).at(-1)?.dayKey).toBe(`${year}-12-31`);
    }
  });

  it('shows goal progress only when a goal is set', () => {
    expect(goalProgress(30, 60)).toEqual({ goal: 60, percent: 50, done: false });
    expect(goalProgress(90, 60)).toEqual({ goal: 60, percent: 100, done: true });
    expect(goalProgress(10, 0)).toBeNull();
    expect(goalProgress(10, undefined)).toBeNull();
  });

  it('never shows 60 minutes', () => {
    expect(formatMinutesToHoursStr(59.7)).toBe('1:00');
    expect(formatMinutesToHoursStr(119.6)).toBe('2:00');
  });
});
