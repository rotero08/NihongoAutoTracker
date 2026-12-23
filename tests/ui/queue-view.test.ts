import { describe, expect, it } from 'vitest';
import { planPayloads } from '@/lib/queue/payload';
import type { QueuedReadingLog, SendState } from '@/lib/types';
import {
  addTotals,
  canMoveToYesterday,
  formatTotals,
  isCount,
  isYesterday,
  parseDateInput,
  pendingTotals,
  readingKindLabel,
  readingLogType,
  retryTargets,
  sendView,
  toCount,
  yesterdayAt,
} from '@/lib/ui/queue-view';

const DATE = '2026-12-20T10:00:00.000Z';

const book = (over: Partial<QueuedReadingLog> = {}): QueuedReadingLog => ({
  id: 'r1', type: 'reading', mediaType: 'light-novel', contentTitleNative: '本', originalTitle: '本 1', description: '本',
  chars: 1000, time: 600, volume: 1, date: DATE, private: false, tags: [], readerName: 'TTU Reader',
  sessions: [{ id: 's1', secs: 600, chars: 1000, date: DATE }],
  ...over,
});

describe('dates typed into the cards', () => {
  it('ignores a date that is not typed completely yet', () => {
    expect(parseDateInput('')).toBeNull();
    expect(parseDateInput('0002-12-20T10:00')).toBeNull();
    expect(parseDateInput('0202-12-20T10:00')).toBeNull();
    expect(parseDateInput('2026-12-20T10:00')).toBe(new Date('2026-12-20T10:00').toISOString());
  });

  it('moves a log to yesterday at the same time of day', () => {
    const now = new Date(2026, 11, 23, 8, 0);
    const logged = new Date(2026, 11, 23, 0, 30).toISOString();
    const moved = yesterdayAt(logged, now);
    expect(new Date(moved)).toEqual(new Date(2026, 11, 22, 0, 30));
    expect(isYesterday(moved, now)).toBe(true);
    expect(isYesterday(logged, now)).toBe(false);
  });

  it('offers "Yesterday" only when the whole card is from one other day', () => {
    const now = new Date(2026, 11, 23, 12);
    const at = (day: number, hour: number) => new Date(2026, 11, day, hour).toISOString();
    expect(canMoveToYesterday([at(23, 9)], now)).toBe(true);
    expect(canMoveToYesterday([at(20, 9), at(20, 9), at(20, 23)], now)).toBe(true);
    expect(canMoveToYesterday([at(20, 9), at(20, 9), at(21, 9)], now)).toBe(false);
    expect(canMoveToYesterday([at(22, 9)], now)).toBe(false);
  });
});

describe('number fields', () => {
  it('accepts whole numbers from the minimum on', () => {
    expect(isCount('12')).toBe(true);
    expect(isCount('0')).toBe(true);
    expect(isCount('0', 1)).toBe(false);
    expect(isCount('')).toBe(false);
    expect(isCount('-3')).toBe(false);
    expect(isCount('1e999')).toBe(false);
    expect(toCount('12.6')).toBe(13);
  });
});

describe('pending totals', () => {
  it('adds up what each queue would log', () => {
    const reading = pendingTotals([book(), book({ id: 'r2', sessions: [{ id: 's2', secs: 3900, chars: 11300, date: DATE }], time: 3900, chars: 11300 })], 'reading');
    expect(reading).toEqual({ minutes: 75, chars: 12300 });
    expect(formatTotals(addTotals(reading, { minutes: 0, chars: 0 }))).toBe('1 h 15 min · 12,300 chars');
    expect(formatTotals({ minutes: 45, chars: 0 })).toBe('45 min');
    expect(formatTotals({ minutes: 120, chars: 0 })).toBe('2 h');
  });
});

describe('send state', () => {
  const failed = (over: Partial<SendState> = {}): SendState => ({ state: 'failed', error: 'Server error', status: 500, ...over }) as SendState;

  it('locks the card while pending or sending', () => {
    expect(sendView(undefined)).toEqual({ busy: false });
    expect(sendView({ state: 'pending' } as SendState)).toEqual({ busy: true });
    expect(sendView({ state: 'sending' } as SendState)).toEqual({ busy: true });
  });

  it('explains a failure and shows the retry time of automatic sends', () => {
    expect(sendView(failed())).toEqual({ busy: false, failure: 'Server error (HTTP 500)', retryAt: undefined });
    expect(sendView(failed({ auto: true, nextRetryAt: 5 })).retryAt).toBe(5);
    expect(sendView(failed({ error: undefined, status: undefined })).failure).toBe('Unknown error');
  });

  it('retries the sessions of the failed attempt, else the item', () => {
    const sessions = [{ id: 's1', secs: 600, date: '' }, { id: 's2', secs: 600, date: '' }];
    const item = { id: 'r1', sessions, send: failed({ only: ['s2', 'gone'] }) };
    expect(retryTargets(item, 'reading')).toEqual([{ queue: 'reading', itemId: 'r1', sessionId: 's2' }]);
    expect(retryTargets({ ...item, send: failed() }, 'reading')).toEqual([{ queue: 'reading', itemId: 'r1' }]);
  });

  it('retries the whole card once its total was edited', () => {
    const sessions = [{ id: 's1', secs: 600, date: '' }, { id: 's2', secs: 600, date: '' }];
    const item = { id: 'r1', time: 300, sessions, send: failed({ only: ['s2'] }) };
    expect(retryTargets(item, 'reading')).toEqual([{ queue: 'reading', itemId: 'r1' }]);
  });
});

describe('reading log type', () => {
  const linked = (mediaType: string, type?: string) =>
    book({ mediaId: '12345', mediaType: mediaType as QueuedReadingLog['mediaType'], mediaData: { contentId: '12345', contentTitleNative: '本', type } as any });

  it.each([
    ['unmatched', book()],
    ['unmatched manga', book({ mediaType: 'manga' })],
    ['unmatched web page', book({ mediaId: 'web-reading', mediaType: 'reading' })],
    ['linked without a type', linked('light-novel')],
    ['linked reading entry', linked('reading', 'reading')],
    ['linked manga', linked('light-novel', 'manga')],
    ['linked novel', linked('reading', 'LIGHT_NOVEL')],
  ])('shows the type that is sent: %s', (_name, item) => {
    const [log] = planPayloads(item, 'reading');
    expect(readingLogType(item)).toBe(log.payload.type);
  });

  it('has a readable label', () => {
    expect(readingKindLabel(book({ mediaType: 'manga' }))).toBe('Manga');
    expect(readingKindLabel(linked('light-novel', 'novel'))).toBe('Light novel');
  });
});
