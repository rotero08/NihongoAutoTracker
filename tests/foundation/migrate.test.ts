import { describe, expect, it } from 'vitest';
import { migrate } from '@/lib/queue/migrate';
import { planPayloads } from '@/lib/queue/payload';
import { configStorage } from '@/lib/storage/config';
import { storageVersionStorage } from '@/lib/storage/meta';
import { readingQueueStorage, stremioQueueStorage, videoQueueStorage } from '@/lib/storage/queues';

const DATE = '2026-03-01T10:00:00.000Z';

/* Queue items as versions up to 4.6.1 stored them. */
const oldVideo = [
  {
    id: 'v1', contentTitleNative: 'ch', contentTitleEnglish: 'https://www.youtube.com/watch?v=a', description: 'A', time: 3, date: DATE,
    private: false, tags: [], channelId: 'UC1', channelTitle: 'ch', mediaId: 'UC1', mediaData: { channelId: 'UC1' },
    sessions: [{ id: 's1', secs: 100, date: DATE }, { id: 's2', secs: 80, date: DATE }],
  },
  // Total raised by hand, and one without sessions.
  {
    id: 'v2', contentTitleNative: 'ch', contentTitleEnglish: 'https://www.youtube.com/watch?v=b', description: 'B', time: 10, date: DATE,
    private: true, tags: ['x'], sessions: [{ id: 's3', secs: 60, date: DATE }],
  },
  { id: 'v3', contentTitleNative: 'ch', contentTitleEnglish: 'https://www.youtube.com/watch?v=c', time: 7, date: DATE, private: false, tags: [] },
];
const oldReading = [
  {
    id: 'r1', type: 'reading', contentTitleNative: '本', originalTitle: '本 1', description: '本', chars: 900, time: 600, volume: 1,
    date: DATE, private: false, tags: [], readerName: 'TTU Reader', sessions: [{ id: 'r1s', secs: 600, chars: 1200, date: DATE }],
  },
];
const oldStremio = [
  {
    id: 'stremio:9', type: 'stremio', logType: 'movie', contentTitleNative: 'Film', description: 'Trakt: Film', episodes: 0, time: 120,
    date: DATE, private: false, tags: [], traktHistoryId: '9', traktType: 'movie',
  },
];

async function seed() {
  await videoQueueStorage.setValue(structuredClone(oldVideo) as any);
  await readingQueueStorage.setValue(structuredClone(oldReading) as any);
  await stremioQueueStorage.setValue(structuredClone(oldStremio) as any);
  await configStorage.setValue({ showTotalInBadge: false, apiKey: 'k' } as any);
}

let n = 0;
const run = () => migrate({ now: () => 1000, newId: () => `new${++n}` });

describe('migrate', () => {
  it('keeps every queued item and its values', async () => {
    await seed();
    await run();
    const video = await videoQueueStorage.getValue();
    const reading = await readingQueueStorage.getValue();
    const stremio = await stremioQueueStorage.getValue();

    expect(video).toMatchObject(oldVideo);
    expect(reading).toMatchObject(oldReading);
    expect(stremio).toMatchObject(oldStremio);
    expect(video[1].adjust).toEqual({ secs: 540 });
    expect(video[2].sessions).toEqual([{ id: expect.stringMatching(/^new/), secs: 420, date: DATE }]);
    expect(reading[0]).toMatchObject({ mediaType: 'light-novel', adjust: { chars: -300 } });
    expect(stremio[0].sessions).toEqual([{ id: 'stremio:9:session', secs: 7200, date: DATE, traktHistoryId: '9' }]);

    expect(await configStorage.getValue()).toMatchObject({ showQueueCountOnIcon: false, apiKey: 'k' });
    expect(await storageVersionStorage.getValue()).toBe(2);
  });

  it('changes nothing when run again', async () => {
    await seed();
    await run();
    const before = [await videoQueueStorage.getValue(), await readingQueueStorage.getValue(), await stremioQueueStorage.getValue()];
    await run();
    expect([await videoQueueStorage.getValue(), await readingQueueStorage.getValue(), await stremioQueueStorage.getValue()]).toEqual(before);
  });

  it('leaves what the server gets unchanged in meaning', async () => {
    await seed();
    await run();
    const [, edited] = await videoQueueStorage.getValue();
    expect(planPayloads(edited, 'video').map((l) => l.payload.time)).toEqual([10]);
    const [book] = await readingQueueStorage.getValue();
    expect(planPayloads(book, 'reading').map((l) => [l.payload.type, l.payload.chars, l.payload.time])).toEqual([['light-novel', 900, 10]]);
  });

  it('marks cut-off sends as failed, and automatic ones to retry', async () => {
    await videoQueueStorage.setValue([
      { ...oldVideo[0], send: { state: 'sending', attempts: 1 } },
      { ...oldVideo[1], send: { state: 'sending', attempts: 2, auto: true } },
    ] as any);
    await storageVersionStorage.setValue(2);
    await run();
    const [manual, auto] = await videoQueueStorage.getValue();
    expect(manual.send).toEqual({ state: 'failed', attempts: 1, error: 'Interrupted' });
    expect(auto.send).toEqual({ state: 'failed', attempts: 2, auto: true, error: 'Interrupted', nextRetryAt: 1000 });
  });
});
