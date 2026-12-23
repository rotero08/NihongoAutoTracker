import { describe, expect, it } from 'vitest';
import { migrate } from '@/lib/queue/migrate';
import { createMessageHost } from '@/lib/queue/host';
import { AUTOSEND_IDLE_MS, EOD_MIN_AGE_MS, retryDelayMs } from '@/lib/queue/service';
import { consumedSessionsStorage } from '@/lib/storage/meta';
import { readingQueueStorage, stremioProcessedStorage, stremioQueueStorage, videoQueueStorage } from '@/lib/storage/queues';
import { ttuHistoryStorage } from '@/lib/storage/ttu';
import type { QueuedStremioLog } from '@/lib/types';
import { START, badRequest, harness, offline, queues, readingInput, serverDown, until, videoInput } from './service-harness';

const send = (itemId: string, queue: 'video' | 'reading' | 'stremio' = 'video') => [{ queue, itemId }];

describe('upserting sessions', () => {
  it('keeps one item per video, with the sessions adding up', async () => {
    const h = harness();
    const first = await h.service.upsertVideo(videoInput('s1', 60));
    await h.service.upsertVideo(videoInput('s1', 90));
    await h.service.upsertVideo(videoInput('s2', 90));
    const { video } = await queues();
    expect(first).toMatchObject({ ok: true, status: 'saved' });
    expect(video).toHaveLength(1);
    expect(video[0]).toMatchObject({ time: 3, mediaId: 'UC123', contentTitleEnglish: 'https://www.youtube.com/watch?v=abc' });
    expect(video[0].sessions.map((s) => s.secs)).toEqual([90, 90]);
  });

  it('writes reading history and keeps books by key and volume', async () => {
    const h = harness();
    await h.service.upsertReading(readingInput('r1', 120, 500));
    await h.service.upsertReading(readingInput('r2', 60, 100, { bookKey: '狼と香辛料 3' }));
    const { reading } = await queues();
    expect(reading.map((r) => [r.originalTitle, r.volume, r.time, r.chars])).toEqual([
      ['狼と香辛料 2', 2, 120, 500],
      ['狼と香辛料 3', 3, 60, 100],
    ]);
    expect((await ttuHistoryStorage.getValue())['狼と香辛料 2']).toEqual([{ id: 'r1', date: new Date(START).toISOString(), timeMs: 120000, chars: 500 }]);
  });
});

describe('sending', () => {
  it('removes accepted sessions and tells a running tracker they are sealed', async () => {
    const h = harness();
    const saved = await h.service.upsertVideo(videoInput('s1', 90));
    const result = await h.service.send(send((saved as any).itemId));
    expect(result).toMatchObject({ sent: 1, failed: 0 });
    expect(h.posts.map((p) => p.key)).toEqual(['nat:s1']);
    expect((await queues()).video).toEqual([]);
    expect(await h.service.upsertVideo(videoInput('s1', 200))).toEqual({
      ok: true,
      status: 'sealed',
      counted: { secs: 90, chars: 0, pages: 0 },
    });
  });

  it('keeps what is watched during a send', async () => {
    const h = harness();
    const saved = await h.service.upsertVideo(videoInput('s1', 120));
    const release = h.block();
    const sending = h.service.send(send((saved as any).itemId));
    await until(() => h.posts.length === 1);

    // The tracker pushes while the POST is out: the sent session is sealed, the rest is a new one.
    expect(await h.service.upsertVideo(videoInput('s1', 180))).toMatchObject({ status: 'sealed', counted: { secs: 120 } });
    expect(await h.service.upsertVideo(videoInput('s2', 60))).toMatchObject({ status: 'saved' });
    release();
    await sending;

    const { video } = await queues();
    expect(video).toHaveLength(1);
    expect(video[0].sessions.map((s) => [s.id, s.secs])).toEqual([['s2', 60]]);
    expect(video[0].time).toBe(1);
    expect(video[0].send).toBeUndefined();
  });

  it('keeps the failed part of a batch and retries it with the same key', async () => {
    const h = harness();
    const saved = await h.service.upsertVideo(videoInput('s1', 120));
    await h.service.upsertVideo(videoInput('s2', 120));
    h.answer({ ok: true, status: 200 }, serverDown);
    const result = await h.service.send(send((saved as any).itemId));
    expect(result).toMatchObject({ sent: 1, failed: 1, errors: ['Unavailable'] });

    const [item] = (await queues()).video;
    expect(item.sessions.map((s) => s.id)).toEqual(['s2']);
    expect(item.send).toMatchObject({ state: 'failed', error: 'Unavailable', status: 503 });
    // Not automatic: only the user sends it again.
    expect(item.send?.nextRetryAt).toBeUndefined();

    await h.service.send(send(item.id));
    expect(h.posts.map((p) => p.key)).toEqual(['nat:s1', 'nat:s2', 'nat:s2']);
    expect((await queues()).video).toEqual([]);
  });

  it('keeps items the server refuses', async () => {
    const h = harness();
    await h.service.upsertReading(readingInput('r1', 60, 100));
    h.answer(badRequest);
    const [item] = (await queues()).reading;
    await h.service.send(send(item.id, 'reading'), { auto: true });
    const [left] = (await queues()).reading;
    expect(left.send).toMatchObject({ state: 'failed', status: 400 });
    expect(left.send?.nextRetryAt).toBeUndefined();
  });

  it('retries automatic sends on schedule', async () => {
    const h = harness();
    const saved = await h.service.upsertVideo(videoInput('s1', 90));
    h.answer(offline);
    await h.service.send(send((saved as any).itemId), { auto: true });
    expect((await queues()).video[0].send).toMatchObject({ state: 'failed', attempts: 1, nextRetryAt: START + retryDelayMs(1) });
    expect(await h.service.needsRetryAlarm(h.config)).toBe(true);

    await h.service.resumePending();
    expect(h.posts).toHaveLength(1);
    h.advance(retryDelayMs(1));
    await h.service.resumePending();
    expect(h.posts.map((p) => p.key)).toEqual(['nat:s1', 'nat:s1']);
    expect((await queues()).video).toEqual([]);
    expect(await h.service.needsRetryAlarm(h.config)).toBe(false);
  });

  it('posts once when two senders ask at the same time', async () => {
    const h = harness();
    const saved = await h.service.upsertVideo(videoInput('s1', 90));
    const target = send((saved as any).itemId);
    const results = await Promise.all([h.service.send(target), h.service.send(target), h.service.resumePending()]);
    expect(h.posts).toHaveLength(1);
    expect((results[0].sent ?? 0) + (results[1].sent ?? 0)).toBe(1);
  });

  it('finishes a send interrupted by a restart with the same key', async () => {
    const h = harness();
    await h.service.upsertVideo(videoInput('s1', 90));
    const [item] = await videoQueueStorage.getValue();
    await videoQueueStorage.setValue([{ ...item, send: { state: 'sending', attempts: 1, auto: true } }]);

    await migrate({ now: h.now, newId: () => 'x' });
    expect((await queues()).video[0].send).toMatchObject({ state: 'failed', nextRetryAt: START });
    await h.service.resumePending();
    expect(h.posts.map((p) => p.key)).toEqual(['nat:s1']);
    expect((await queues()).video).toEqual([]);
  });

  it('repeats a failed combined log with its key, also when one of its sessions is sent', async () => {
    const h = harness();
    const saved = await h.service.upsertVideo(videoInput('s1', 120));
    await h.service.upsertVideo(videoInput('s2', 120));
    await h.service.editItem('video', (saved as any).itemId, { time: 3 });
    h.answer(offline);
    await h.service.send(send((saved as any).itemId));
    await h.service.send([{ queue: 'video', itemId: (saved as any).itemId, sessionId: 's2' }]);
    expect(h.posts.map((p) => [p.key, p.payload.time])).toEqual([['nat:c:s1', 3], ['nat:c:s1', 3]]);
    expect((await queues()).video).toEqual([]);
  });

  it('keeps hand edits when the tracker pushes again, and sends them', async () => {
    const h = harness();
    const saved = await h.service.upsertReading(readingInput('r1', 600, 1000));
    await h.service.editItem('reading', (saved as any).itemId, { chars: 800 });
    await h.service.upsertReading(readingInput('r1', 900, 1500));
    const [item] = (await queues()).reading;
    expect([item.chars, item.time, item.adjust]).toEqual([1300, 900, { chars: -200 }]);

    await h.service.send(send(item.id, 'reading'));
    expect(h.posts[0].payload).toMatchObject({ chars: 1300, time: 15 });
  });

  it('notifies about a rejected API key once per batch', async () => {
    const h = harness();
    await h.service.upsertReading(readingInput('r1', 60, 100));
    h.answer({ ok: false, status: 401, error: 'Invalid API key', code: 'auth' });
    const [item] = (await queues()).reading;
    await h.service.send(send(item.id, 'reading'), { auto: true });
    expect(h.notes).toEqual(['NihongoTracker: Logs could not be sent. Check your API key in the settings.']);
    expect((await queues()).reading[0].send?.nextRetryAt).toBeUndefined();
  });
});

describe('manga history', () => {
  it('records the volume of each session, and follows a corrected number', async () => {
    const h = harness();
    const volume = (n: number) => ({ bookKey: 'mokuro:s1', title: 'よつばと！', mediaType: 'manga' as const, readerName: 'Mokuro Reader', volume: n });
    await h.service.upsertReading(readingInput('v3', 120, 100, volume(3)));
    await h.service.upsertReading(readingInput('v4', 120, 200, volume(4)));
    const rows = async () => (await ttuHistoryStorage.getValue())['mokuro:s1'].map((r) => [r.id, r.volume]);
    expect(await rows()).toEqual([['v3', 3], ['v4', 4]]);

    const item = (await queues()).reading.find((q) => q.volume === 4)!;
    await h.service.editItem('reading', item.id, { volume: 5 });
    expect(await rows()).toEqual([['v3', 3], ['v4', 5]]);
  });
});

describe('removing and undo', () => {
  it('does not queue a removed session again, until undone', async () => {
    const h = harness();
    const saved = await h.service.upsertVideo(videoInput('s1', 90));
    const removed = await h.service.removeItems([{ queue: 'video', itemId: (saved as any).itemId }]);
    expect(await h.service.upsertVideo(videoInput('s1', 120))).toMatchObject({ status: 'removed' });
    expect((await queues()).video).toEqual([]);

    expect(await h.service.undo((removed as any).undoToken)).toEqual({ ok: true });
    expect((await queues()).video[0].sessions.map((s) => s.id)).toEqual(['s1']);
    expect(await h.service.upsertVideo(videoInput('s1', 120))).toMatchObject({ status: 'saved' });
    expect((await queues()).video).toHaveLength(1);
  });

  it('restores removed reading sessions and their history rows', async () => {
    const h = harness();
    const saved = await h.service.upsertReading(readingInput('r1', 60, 100));
    await h.service.upsertReading(readingInput('r2', 60, 200));
    const removed = await h.service.removeSessions('reading', (saved as any).itemId, ['r1']);
    expect((await queues()).reading[0]).toMatchObject({ chars: 200, time: 60 });
    expect((await ttuHistoryStorage.getValue())['狼と香辛料 2']).toHaveLength(1);

    await h.service.undo((removed as any).undoToken);
    expect((await queues()).reading[0]).toMatchObject({ chars: 300, time: 120 });
    expect((await ttuHistoryStorage.getValue())['狼と香辛料 2']).toHaveLength(2);
    expect(Object.keys(await consumedSessionsStorage.getValue())).toEqual([]);
  });

  it('brings back only what a removal took when the rest of the card was sent since', async () => {
    const h = harness();
    const saved = await h.service.upsertVideo(videoInput('s1', 90));
    await h.service.upsertVideo(videoInput('s2', 60));
    const removed = await h.service.removeSessions('video', (saved as any).itemId, ['s1']);
    await h.service.send(send((saved as any).itemId));
    expect((await queues()).video).toEqual([]);

    await h.service.undo((removed as any).undoToken);
    expect((await queues()).video[0].sessions.map((s) => s.id)).toEqual(['s1']);
  });

  it('remembers removed Trakt entries so they are not imported again', async () => {
    const h = harness();
    const item: QueuedStremioLog = {
      id: 'stremio:1', type: 'stremio', logType: 'movie', contentTitleNative: '映画', description: '映画', episodes: 1, time: 100,
      date: new Date(START).toISOString(), private: false, tags: [], traktHistoryId: '1', traktType: 'movie',
      sessions: [{ id: 'stremio:1:session', secs: 6000, date: new Date(START).toISOString(), traktHistoryId: '1' }],
    };
    await stremioQueueStorage.setValue([item]);
    const removed = await h.service.clear(['stremio']);
    expect(await stremioProcessedStorage.getValue()).toEqual(['1']);
    await h.service.undo((removed as any).undoToken);
    expect(await stremioProcessedStorage.getValue()).toEqual([]);
    expect(await stremioQueueStorage.getValue()).toHaveLength(1);
  });
});

describe('direct logs', () => {
  const log = {
    kind: 'video' as const,
    url: 'https://www.youtube.com/watch?v=abc',
    title: '動画',
    channelName: 'チャンネル',
    channelId: 'UC123',
    minutes: 3,
    date: new Date(START).toISOString(),
  };

  it('sends and drops the queued sessions it covers', async () => {
    const h = harness();
    await h.service.upsertVideo(videoInput('s1', 180));
    const reply = await h.service.logDirect(log, 'nat:d:s1', { queue: 'video', sessionIds: ['s1'] });
    expect(reply).toMatchObject({ ok: true, logged: true, queued: false });
    expect(h.posts.map((p) => [p.key, p.payload.time])).toEqual([['nat:d:s1', 3]]);
    expect((await queues()).video).toEqual([]);
  });

  it('stays queued when offline and keeps its key', async () => {
    const h = harness();
    h.answer(offline);
    const reply = await h.service.logDirect(log, 'nat:d:1');
    expect(reply).toMatchObject({ ok: true, logged: false, queued: true, error: 'Network error' });
    const [item] = (await queues()).video;
    // Sent from the card one session at a time: still the same key.
    await h.service.send([{ queue: 'video', itemId: item.id, sessionId: item.sessions[0].id }]);
    expect(h.posts.map((p) => p.key)).toEqual(['nat:d:1', 'nat:d:1']);
  });

  it('logs selected web text as reading', async () => {
    const h = harness();
    const reply = await h.service.logDirect(
      { kind: 'web', title: '記事', url: 'https://example.jp/a', chars: 40, minutes: 0, date: new Date(START).toISOString() },
      'nat:sel:1',
    );
    expect(reply).toMatchObject({ logged: true });
    expect(h.posts[0].payload).toMatchObject({ type: 'reading', chars: 40, time: 0 });
  });
});

describe('automatic video sending', () => {
  it('sends a finished session when auto send is on', async () => {
    const h = harness({ autoSend: true });
    await h.service.upsertVideo(videoInput('s1', 90, { autoSend: true }));
    expect(await h.service.endSession('video', 's1', true)).toEqual({ sent: true });
    expect((await queues()).video).toEqual([]);
  });

  it('sends when the tab closes, and idle sessions after half an hour', async () => {
    const h = harness({ autoSend: true });
    await h.service.upsertVideo(videoInput('s1', 90, { autoSend: true }), 7);
    await h.service.tabClosed(7);
    expect(h.posts).toHaveLength(1);

    await h.service.upsertVideo(videoInput('s2', 90, { autoSend: true, url: 'https://www.youtube.com/watch?v=def' }));
    await h.service.sendIdle();
    expect(h.posts).toHaveLength(1);
    h.advance(AUTOSEND_IDLE_MS + 1000);
    await h.service.sendIdle();
    expect(h.posts.map((p) => p.key)).toEqual(['nat:s1', 'nat:s2']);
  });
});

describe('end of day', () => {
  it('sends what was updated before the cutoff and leaves the rest', async () => {
    const h = harness();
    await h.service.upsertVideo(videoInput('old', 90, { date: new Date(START - 86_400_000).toISOString() }));
    await h.service.upsertVideo(videoInput('new', 90));
    h.advance(3600_000);
    const result = await h.service.endOfDay(START - 3600_000);
    expect(result).toMatchObject({ sent: 1, failed: 0 });
    expect((await queues()).video[0].sessions.map((s) => s.id)).toEqual(['new']);
  });

  it('does not split a corrected card while one of its sessions is too fresh to send', async () => {
    const h = harness();
    const saved = await h.service.upsertReading(readingInput('r1', 1200, 9000, { date: new Date(START - 86_400_000).toISOString() }));
    await h.service.upsertReading(readingInput('r2', 120, 500));
    await h.service.editItem('reading', (saved as any).itemId, { chars: 3500 });
    await h.service.endOfDay(h.now());
    expect(h.posts).toEqual([]);
    expect((await queues()).reading[0]).toMatchObject({ chars: 3500, adjust: { chars: -6000 } });

    h.advance(EOD_MIN_AGE_MS + 1000);
    await h.service.endOfDay(h.now());
    expect(h.posts.map((p) => p.payload.chars)).toEqual([3500]);
    expect((await queues()).reading).toEqual([]);
  });
});

describe('a total edited by hand', () => {
  const posted = (h: ReturnType<typeof harness>) => h.posts.map((p) => [p.key, p.payload.time]);

  /** A 30 minute auto-send session in tab 7, its card then set to `time` minutes. */
  async function edited(h: ReturnType<typeof harness>, time: number) {
    const saved = await h.service.upsertVideo(videoInput('s1', 1800, { autoSend: true }), 7);
    await h.service.editItem('video', (saved as any).itemId, { time });
  }

  /** A card of two 10 minute auto-send sessions, in tabs 7 and 8. */
  async function twoSessions(h: ReturnType<typeof harness>) {
    const saved = await h.service.upsertVideo(videoInput('s1', 600, { autoSend: true }), 7);
    await h.service.upsertVideo(videoInput('s2', 600, { autoSend: true }), 8);
    return (saved as any).itemId as string;
  }

  it.each([10, 45])('is what is logged when the tab closes: %i min', async (time) => {
    const h = harness({ autoSend: true });
    await edited(h, time);
    await h.service.tabClosed(7);
    expect(posted(h)).toEqual([['nat:s1', time]]);
    expect((await queues()).video).toEqual([]);
  });

  it.each([10, 45])('is what is logged once the session is idle: %i min', async (time) => {
    const h = harness({ autoSend: true });
    await edited(h, time);
    h.advance(AUTOSEND_IDLE_MS + 1000);
    await h.service.sendIdle();
    expect(posted(h)).toEqual([['nat:s1', time]]);
    expect((await queues()).video).toEqual([]);
  });

  it('is what the retry of a failed automatic send logs, under the same key', async () => {
    const h = harness({ autoSend: true });
    const saved = await h.service.upsertVideo(videoInput('s1', 1800, { autoSend: true }), 7);
    h.answer(offline);
    await h.service.tabClosed(7);
    await h.service.editItem('video', (saved as any).itemId, { time: 10 });
    h.advance(retryDelayMs(1));
    await h.service.resumePending();
    expect(posted(h)).toEqual([['nat:s1', 30], ['nat:s1', 10]]);
    expect((await queues()).video).toEqual([]);
  });

  it('keeps the card queued until an automatic send covers all of it', async () => {
    const h = harness({ autoSend: true });
    const itemId = await twoSessions(h);
    await h.service.editItem('video', itemId, { time: 5 });
    await h.service.tabClosed(7);
    expect(h.posts).toEqual([]);
    const [item] = (await queues()).video;
    expect([item.time, item.sessions.length, item.send]).toEqual([5, 2, undefined]);

    h.advance(AUTOSEND_IDLE_MS + 1000);
    await h.service.sendIdle();
    expect(posted(h)).toEqual([['nat:c:s1', 5]]);
    expect((await queues()).video).toEqual([]);
  });

  it('stops the automatic retry of part of a card, without leaving it locked', async () => {
    const h = harness({ autoSend: true });
    const itemId = await twoSessions(h);
    h.answer(offline);
    await h.service.tabClosed(7);
    await h.service.editItem('video', itemId, { time: 5 });
    h.advance(retryDelayMs(1));
    await h.service.resumePending();
    expect(h.posts).toHaveLength(1);
    const [item] = (await queues()).video;
    expect(item.send).toMatchObject({ state: 'failed', only: ['s1'] });
    expect(item.send?.nextRetryAt).toBeUndefined();

    // The same after a send that was interrupted before it started.
    await videoQueueStorage.setValue([{ ...item, send: { state: 'pending', attempts: 1, auto: true, only: ['s1'] } }]);
    await h.service.resumePending();
    expect(h.posts).toHaveLength(1);
    expect((await queues()).video[0].send).toBeUndefined();
  });

  it('stays on the card when one session is sent from its row', async () => {
    const h = harness();
    const itemId = await twoSessions(h);
    await h.service.editItem('video', itemId, { time: 25 });
    await h.service.send([{ queue: 'video', itemId, sessionId: 's1' }]);
    expect(posted(h)).toEqual([['nat:s1', 10]]);
    expect((await queues()).video[0]).toMatchObject({ time: 15, adjust: { secs: 300 } });
  });
});

describe('message host', () => {
  const extras = {
    search: async () => [],
    mediaHistory: async () => ({ logs: [], fetchedAt: 0 }),
    playlist: async () => null,
    videoInfo: async () => null,
    importTrakt: async () => null,
  };

  it('validates content script input', async () => {
    const h = harness();
    const host = createMessageHost(h.service, extras);
    const content = { kind: 'content' as const, tabId: 1 };
    const bad = [
      { action: 'QUEUE_UPSERT', queue: 'video', session: videoInput('s1', -5) },
      { action: 'QUEUE_UPSERT', queue: 'video', session: videoInput('s1', 60, { url: 'javascript:alert(1)' }) },
      { action: 'QUEUE_REMOVE_ITEMS', items: [] },
      { action: 'CONFIG_PATCH', patch: { apiKey: 'x' } },
    ];
    for (const message of bad) expect((await host.handle(message, content)).ok).toBe(false);
    expect((await queues()).video).toEqual([]);

    await host.handle({ action: 'QUEUE_UPSERT', queue: 'reading', session: readingInput('r1', 60, 100) }, content);
    const [item] = (await queues()).reading;
    expect(await host.handle({ action: 'QUEUE_SEND', targets: send(item.id, 'reading') }, content)).toMatchObject({ code: 'disabled' });
    expect(h.posts).toHaveLength(0);

    await host.handle({ action: 'CONFIG_PATCH', patch: { readerDirectSend: true } });
    expect(await host.handle({ action: 'QUEUE_SEND', targets: send(item.id, 'reading') }, content)).toMatchObject({ ok: true, sent: 1 });
    expect(await readingQueueStorage.getValue()).toEqual([]);
  });

  it('sends the hand-edited total when reader Direct Send covers the whole card', async () => {
    const h = harness();
    const host = createMessageHost(h.service, extras);
    const saved = await h.service.upsertReading(readingInput('r1', 600, 1000));
    await h.service.editItem('reading', (saved as any).itemId, { chars: 800 });
    await host.handle({ action: 'CONFIG_PATCH', patch: { readerDirectSend: true } });
    const targets = [{ queue: 'reading', itemId: (saved as any).itemId, sessionId: 'r1' }];
    await host.handle({ action: 'QUEUE_SEND', targets }, { kind: 'content', tabId: 1 });
    expect(h.posts.map((p) => [p.key, p.payload.chars])).toEqual([['nat:r1', 800]]);
    expect(await readingQueueStorage.getValue()).toEqual([]);
  });
});
