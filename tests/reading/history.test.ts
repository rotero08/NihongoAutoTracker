import { describe, expect, it } from 'vitest';
import {
  charsPerHour,
  groupByVolume,
  localRows,
  parseCount,
  parseDuration,
  pendingRows,
  serverRows,
  withSession,
} from '@/components/reader/history';
import type { QueuedReadingLog } from '@/lib/types';

const queued = (over: Partial<QueuedReadingLog>): QueuedReadingLog => ({
  id: 'q1', type: 'reading', contentTitleNative: '狼と香辛料', chars: 300, time: 2, date: '2026-12-20T10:00:00.000Z',
  private: false, tags: [], originalTitle: '狼と香辛料 2', volume: 2,
  sessions: [{ id: 's1', secs: 120, chars: 300, date: '2026-12-20T10:00:00.000Z' }],
  ...over,
} as QueuedReadingLog);

describe('book history', () => {
  it('shows server logs, then sessions not sent yet, grouped by volume with the open one first', () => {
    const rows = [
      ...serverRows([
        { _id: 'a', type: 'light-novel', volume: 1, chars: 1000, time: 10, date: '2026-12-01T00:00:00.000Z' },
        { _id: 'b', type: 'light-novel', volume: 2, chars: 500, time: 5, date: '2026-12-02T00:00:00.000Z', unknownDate: true },
      ]),
      ...pendingRows([queued({}), queued({ id: 'q2', originalTitle: '別の本', mediaId: '7', volume: 3 })], ['狼と香辛料 2'], '42'),
    ];
    const groups = groupByVolume(rows, 2);
    expect(groups.map((g) => [g.volume, g.rows.length, g.chars])).toEqual([[2, 2, 800], [1, 1, 1000]]);
    expect(groups[0].rows.map((r) => r.source)).toEqual(['pending', 'server']); // unknown dates last
  });

  it('includes queued sessions of the linked book under another title', () => {
    expect(pendingRows([queued({ originalTitle: '狼と香辛料 第3巻', mediaId: '42' })], ['狼と香辛料 2'], '42')).toHaveLength(1);
  });

  it('reads the local history of an unlinked book, older keys included', () => {
    const history = {
      '本': [{ id: 'x', date: '2026-12-10T00:00:00.000Z', timeMs: 60_000, chars: 100 }],
      '本 | YomiYasu Reader': [{ id: 'y', date: '2026-12-09T00:00:00.000Z', timeMs: 120_000, chars: 200 }],
    };
    expect(localRows(history, ['本', '本 | YomiYasu Reader'], 1).map((r) => [r.id, r.minutes, r.bookKey])).toEqual([
      ['x', 1, '本'], ['y', 2, '本 | YomiYasu Reader'],
    ]);
  });

  it('keeps each volume of a manga series under its own number', () => {
    const history = {
      'mokuro:s1': [
        { id: 'a', date: '2026-12-10T00:00:00.000Z', timeMs: 60_000, chars: 100, volume: 3 },
        { id: 'b', date: '2026-12-11T00:00:00.000Z', timeMs: 60_000, chars: 200, volume: 4 },
      ],
    };
    expect(groupByVolume(localRows(history, ['mokuro:s1'], 4), 4).map((g) => [g.volume, g.chars])).toEqual([[4, 200], [3, 100]]);
  });

  it('adds the running session once, even when it is already queued', () => {
    const rows = pendingRows([queued({})], ['狼と香辛料 2'], null);
    expect(withSession(rows, { id: 's1', chars: 350, timeMs: 180_000 })).toEqual({ chars: 350, minutes: 3 });
    expect(withSession(rows, { id: 's2', chars: 50, timeMs: 60_000 })).toEqual({ chars: 350, minutes: 3 });
  });

  it('parses edited values, keeping the old one when the field says nothing', () => {
    expect(['', ' ', '1:', 'a', '1:2:3:4', '-5'].map(parseDuration)).toEqual([null, null, null, null, null, null]);
    expect(['90', '12:34', '1:02:03', '0'].map(parseDuration)).toEqual([5_400_000, 754_000, 3_723_000, 0]);
    expect(['12,345', '1 000', '', '-1', '3.5k'].map(parseCount)).toEqual([12345, 1000, null, null, null]);
    expect(charsPerHour(5000, 30)).toBe(10_000);
    expect(charsPerHour(5000, 0)).toBe(0);
  });
});
