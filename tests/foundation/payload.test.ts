import { describe, expect, it } from 'vitest';
import { normalizeLegacyPayload, planPayloads } from '@/lib/queue/payload';
import type { QueuedReadingLog, QueuedStremioLog, QueuedVideoLog } from '@/lib/types';
import { serverRejects } from './server-contract';

const DATE = '2026-12-20T10:00:00.000Z';

const video = (over: Partial<QueuedVideoLog> = {}): QueuedVideoLog => ({
  id: 'v1', contentTitleNative: 'チャンネル', contentTitleEnglish: 'https://www.youtube.com/watch?v=abc', description: '(3) 動画 - YouTube',
  time: 3, date: DATE, private: false, tags: [], channelId: 'UC123', channelTitle: 'チャンネル', mediaId: 'UC123',
  mediaData: { channelId: 'UC123', channelTitle: 'チャンネル', channelImage: 'https://i/x.png', channelDescription: 'about' },
  sessions: [{ id: 's1', secs: 90, date: DATE }, { id: 's2', secs: 90, date: DATE }],
  ...over,
});

const book = (over: Partial<QueuedReadingLog> = {}): QueuedReadingLog => ({
  id: 'r1', type: 'reading', mediaType: 'light-novel', contentTitleNative: '本', originalTitle: '本 1', description: '本',
  chars: 1000, time: 600, volume: 1, date: DATE, private: false, tags: [], readerName: 'TTU Reader',
  sessions: [{ id: 's1', secs: 600, chars: 1000, date: DATE }],
  ...over,
});

const linked = (type?: string) => book({
  mediaId: '12345',
  mediaData: { contentId: '12345', contentTitleNative: '狼と香辛料', description: 'plot', type } as any,
});

const stremio = (over: Partial<QueuedStremioLog> = {}): QueuedStremioLog => ({
  id: 'stremio:1', type: 'stremio', logType: 'tv show', contentTitleNative: 'Show', description: 'Trakt: Show', episodes: 2, time: 48,
  date: DATE, private: false, tags: [], traktHistoryId: '1', traktType: 'episode',
  sessions: [{ id: 'stremio:1:session', secs: 1440, date: DATE }, { id: 'stremio:2:session', secs: 1440, date: DATE }],
  ...over,
});

const check = (logs: ReturnType<typeof planPayloads>) => {
  for (const log of logs) {
    expect(serverRejects(log.payload)).toBeNull();
    expect(log.key).toMatch(/^[a-zA-Z0-9._:-]{1,128}$/);
  }
};

describe('planPayloads', () => {
  it('sends videos per session with keys and minutes adding up to the total', () => {
    const logs = planPayloads(video(), 'video');
    expect(logs.map((l) => l.key)).toEqual(['nat:s1', 'nat:s2']);
    expect(logs.map((l) => l.payload.time)).toEqual([2, 1]);
    expect(logs[0].payload).toMatchObject({ type: 'video', mediaId: 'UC123', description: '動画' });
    check(logs);
  });

  it('omits media for videos without a channel', () => {
    const [log] = planPayloads(video({ channelId: undefined, mediaId: 'web-video', mediaData: { channelId: 'web-video' } }), 'video');
    expect(log.payload.mediaId).toBeUndefined();
    expect(log.payload.mediaData).toBeUndefined();
  });

  it('combines when a session would carry no minute', () => {
    const sessions = Array.from({ length: 6 }, (_, i) => ({ id: `t${i}`, secs: 10, date: DATE }));
    const logs = planPayloads(video({ time: 1, sessions }), 'video');
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatchObject({ key: 'nat:c:t0', combined: true });
    expect(logs[0].payload.time).toBe(1);
    check(logs);
  });

  it('combines a hand-edited total, also a lowered one', () => {
    const logs = planPayloads(video({ time: 1 }), 'video');
    expect(logs).toHaveLength(1);
    expect(logs[0].payload.time).toBe(1);
  });

  it('keys a one-session combined log by the session, so it cannot be logged twice', () => {
    const [log] = planPayloads(video({ time: 1, sessions: [{ id: 's1', secs: 180, date: DATE }] }), 'video');
    expect(log).toMatchObject({ key: 'nat:s1', combined: true });
  });

  it('logs an unlinked book as a light novel without media', () => {
    const [log] = planPayloads(book({ mediaId: 'web-reading' }), 'reading');
    expect(log.payload).toMatchObject({ type: 'light-novel', chars: 1000, time: 10, volume: 1 });
    expect(log.payload.mediaId).toBeUndefined();
    expect(log.payload.mediaData).toBeUndefined();
    check([log]);
  });

  it('logs a linked book with its media type and title, without the description', () => {
    for (const [type, expected] of [['manga', 'manga'], ['light-novel', 'light-novel'], ['reading', 'light-novel'], [undefined, 'light-novel']] as const) {
      const [log] = planPayloads(linked(type), 'reading');
      expect(log.payload.type).toBe(expected);
      expect(log.payload.mediaData).toMatchObject({ contentTitleNative: '狼と香辛料', contentId: '12345' });
      expect(log.payload.mediaData).not.toHaveProperty('description');
      check([log]);
    }
  });

  it('logs web text as reading without a volume', () => {
    const [log] = planPayloads(book({ mediaType: 'reading', time: 0, sessions: [{ id: 'w', secs: 0, chars: 120, date: DATE }], chars: 120 }), 'reading');
    expect(log.payload).toMatchObject({ type: 'reading', time: 0, chars: 120 });
    expect(log.payload.volume).toBeUndefined();
    check([log]);
  });

  it('keeps a failed combined log: same sessions and key, later sessions apart', () => {
    const item = video({
      time: 4,
      sessions: [{ id: 's1', secs: 90, date: DATE }, { id: 's2', secs: 90, date: DATE }, { id: 's3', secs: 60, date: DATE }],
      send: { state: 'failed', attempts: 1, group: { sessionIds: ['s1', 's2'], key: 'nat:c:s1' } },
    });
    const logs = planPayloads(item, 'video');
    expect(logs.map((l) => [l.key, l.payload.time, l.sessionIds])).toEqual([['nat:c:s1', 3, ['s1', 's2']], ['nat:s3', 1, ['s3']]]);
  });

  it('sends one session with its own values', () => {
    const [log, ...rest] = planPayloads(video({ time: 10 }), 'video', 's2');
    expect(rest).toHaveLength(0);
    expect(log).toMatchObject({ key: 'nat:s2', sessionIds: ['s2'] });
    expect(log.payload.time).toBe(2);
  });

  it('sends Stremio items matched or not', () => {
    const unmatched = planPayloads(stremio(), 'stremio');
    expect(unmatched.map((l) => [l.payload.type, l.payload.episodes, l.payload.mediaId])).toEqual([['tv show', 1, undefined], ['tv show', 1, undefined]]);
    check(unmatched);

    const matched = planPayloads(stremio({ mediaId: 's99', mediaData: { contentId: 's99', description: 'x' } as any }), 'stremio');
    expect(matched[0].payload).toMatchObject({ mediaId: 's99', mediaData: { contentId: 's99', contentTitleNative: 'Show' } });
    check(matched);

    const [movie] = planPayloads(stremio({ logType: 'movie', traktType: 'movie', episodes: 0, time: 1, sessions: [{ id: 'm', secs: 60, date: DATE }] }), 'stremio');
    expect(movie.payload.episodes).toBe(1);
    check([movie]);
  });

  it('logs an item without sessions from its totals', () => {
    const [log] = planPayloads(book({ sessions: [], chars: 500, time: 300 }), 'reading');
    expect(log).toMatchObject({ key: 'nat:c:r1', sessionIds: [] });
    expect(log.payload).toMatchObject({ time: 5, chars: 500 });
  });
});

describe('normalizeLegacyPayload', () => {
  it('turns the old text selection payload into a reading log', () => {
    const payload = normalizeLegacyPayload({
      type: 'reading', description: "'a' from 'b'", chars: 30, time: 0, date: DATE, episodes: 0, pages: 0, private: false, tags: [],
      mediaData: { contentId: 'a', contentTitleNative: 'a', contentTitleEnglish: 'b', type: 'web' },
    });
    expect(payload).toMatchObject({ type: 'reading', chars: 30 });
    expect(payload.mediaData).toBeUndefined();
    expect(payload).not.toHaveProperty('tags');
    expect(serverRejects(payload)).toBeNull();
  });

  it('fixes the old video, book and Trakt payloads', () => {
    const videoLog = normalizeLegacyPayload({ type: 'video', mediaId: 'web-video', time: 3, date: DATE, mediaData: { channelId: 'UC1', channelTitle: 'x' } });
    expect(videoLog).toMatchObject({ mediaId: 'UC1', mediaData: { channelId: 'UC1' } });

    const bookLog = normalizeLegacyPayload({ type: 'reading', mediaId: 'web-reading', chars: 10, time: 1, volume: 2, date: DATE, mediaData: {} });
    expect(bookLog).toMatchObject({ type: 'light-novel', volume: 2 });
    expect(bookLog.mediaId).toBeUndefined();

    const trakt = normalizeLegacyPayload({ type: 'tv_show', mediaId: 'trakt:5', time: 24, episodes: 1, date: DATE, mediaData: { description: 'x' } });
    expect(trakt).toMatchObject({ type: 'tv show' });
    expect(trakt.mediaId).toBeUndefined();
    for (const log of [videoLog, bookLog, trakt]) expect(serverRejects(log)).toBeNull();
  });
});
