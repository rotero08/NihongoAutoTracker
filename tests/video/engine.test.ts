/** The tracker engine against the real queue service, with a scripted player. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PlayerTrackerEngine, type VideoClassification } from '@/lib/core/player-tracker-engine';
import { createMessageHost, type HostExtras } from '@/lib/queue/host';
import { videoQueueStorage } from '@/lib/storage/queues';
import type { TrackerConfig } from '@/lib/types';
import { harness, offline, until } from '../foundation/service-harness';

const URL_A = 'https://www.youtube.com/watch?v=aaaaaaaaaaa';
const URL_B = 'https://www.youtube.com/watch?v=bbbbbbbbbbb';
const JAPANESE: VideoClassification = { isJapanese: true, isMusic: false, isForeignSubtitled: false, isLive: false };

interface FakeVideo { currentTime: number; playbackRate: number; duration: number; paused: boolean; ended: boolean }

const player = (over: Partial<FakeVideo> = {}) =>
  ({ currentTime: 0, playbackRate: 1, duration: 600, paused: false, ended: false, ...over }) as FakeVideo & HTMLVideoElement;

function setup(cfg: TrackerConfig = {}) {
  const h = harness(cfg);
  const host = createMessageHost(h.service, {} as HostExtras);
  (globalThis as any).__NAT_QUEUE_HOST__ = {
    handle: (request: any) => host.handle(request, { kind: 'content', tabId: 1 }),
  };
  const state = { video: JAPANESE };
  const sent: string[] = [];
  const engine = new PlayerTrackerEngine({
    classify: () => state.video,
    config: () => cfg,
    onSent: (title) => sent.push(title),
  });

  /** Wait for the writes the engine started. */
  const settled = async () => { await (engine as unknown as { session: { pending: Promise<void> } }).session?.pending; };

  /** Play `seconds` of real time, one `timeupdate` per second. */
  async function watch(vid: FakeVideo & HTMLVideoElement, seconds: number) {
    for (let i = 0; i < seconds; i++) {
      vid.currentTime += vid.playbackRate;
      engine.updateBadgeLive(vid);
      engine.tick();
      await settled();
    }
  }

  function start(url: string, vid: FakeVideo & HTMLVideoElement) {
    const opened = engine.open(url, vid);
    engine.setMeta({ title: '日本語の動画', channelName: 'チャンネル', channelId: 'UC123456789012' });
    engine.startPlayClock(vid);
    return opened;
  }

  const sessions = async () => (await videoQueueStorage.getValue()).flatMap((item) =>
    item.sessions.map((s) => ({ url: item.contentTitleEnglish, id: s.id, secs: s.secs })));

  return { h, engine, state, sent, watch, start, sessions, settled };
}

beforeEach(() => { delete (globalThis as any).__NAT_QUEUE_HOST__; });
afterEach(() => { delete (globalThis as any).__NAT_QUEUE_HOST__; });

describe('queue mode', () => {
  it('queues nothing below the threshold and keeps the session up to date above it', async () => {
    const t = setup();
    const vid = player();
    t.start(URL_A, vid);
    await t.watch(vid, 59);
    expect(await t.sessions()).toEqual([]);
    await t.watch(vid, 21);
    expect(await t.sessions()).toEqual([expect.objectContaining({ url: URL_A, secs: 80 })]);
    expect(t.h.posts).toEqual([]);
  });

  it('keeps the time across navigation and ends the session when another video takes over', async () => {
    const t = setup();
    const vid = player();
    t.start(URL_A, vid);
    await t.watch(vid, 45);
    t.engine.detach();
    await t.settled();

    const miniplayer = player({ currentTime: 45 });
    expect(t.start(`${URL_A}&t=45s`, miniplayer)).toBe('resumed');
    await t.watch(miniplayer, 30);
    const [first] = await t.sessions();
    expect(first.secs).toBeGreaterThanOrEqual(70);

    const next = player();
    expect(t.start(URL_B, next)).toBe('new');
    await t.watch(next, 5);
    await vi.waitFor(async () => expect(await t.sessions()).toEqual([{ url: URL_A, id: first.id, secs: 75 }]));
  });

  it('does not count the earlier sessions of a video as the current one', async () => {
    const t = setup();
    const vid = player();
    t.start(URL_A, vid);
    await t.watch(vid, 70);
    await t.engine.ended();
    expect(t.engine.getLiveWatched()).toBe(0);
    await until(() => t.engine.view()?.earlierSecs === 70);
    expect(t.engine.getTotal()).toBe(70);
  });

  it('starts a new session when the queued one was sent, with only the time after it', async () => {
    const t = setup();
    const vid = player();
    t.start(URL_A, vid);
    await t.watch(vid, 70);
    const [queued] = await t.sessions();
    const [item] = await videoQueueStorage.getValue();
    await t.h.service.send([{ queue: 'video', itemId: item.id }]);
    expect(await t.sessions()).toEqual([]);

    await t.watch(vid, 80);
    const [after] = await t.sessions();
    expect(after.id).not.toBe(queued.id);
    expect(after.secs).toBe(80);
  });

  it('starts from zero when the queued session was deleted', async () => {
    const t = setup();
    const vid = player();
    t.start(URL_A, vid);
    await t.watch(vid, 70);
    await t.h.service.clear(['video']);
    t.engine.onQueueChanged([]);
    await t.settled();
    expect(t.engine.getLiveWatched()).toBe(0);
    expect(await t.sessions()).toEqual([]);
  });

  it('logs real time at other speeds when asked to, with percentages still on the position', async () => {
    const t = setup({ videoTimeMode: 'real', queueThresholdType: 'percent', queueThresholdValue: 50 });
    const vid = player({ playbackRate: 2, duration: 200 });
    t.start(URL_A, vid);
    await t.watch(vid, 49);
    expect(await t.sessions()).toEqual([]);
    await t.watch(vid, 11);
    expect((await t.sessions())[0].secs).toBe(60);
  });

  it('leaves out what is not tracked, unless the channel is always tracked', async () => {
    const t = setup();
    t.state.video = { ...JAPANESE, isJapanese: false };
    const vid = player();
    t.start(URL_A, vid);
    await t.watch(vid, 80);
    expect(await t.sessions()).toEqual([]);

    t.state.video = { ...JAPANESE, isJapanese: false, channelRule: 'always' };
    t.engine.reclassify();
    await t.watch(vid, 10);
    await t.engine.sync();
    expect((await t.sessions())[0].secs).toBe(90);
  });

  it('never queues a channel set to never', async () => {
    const t = setup();
    t.state.video = { ...JAPANESE, channelRule: 'never' };
    const vid = player();
    t.start(URL_A, vid);
    await t.watch(vid, 80);
    await t.engine.ended();
    expect(await t.sessions()).toEqual([]);
  });
});

describe('direct mode', () => {
  const direct: TrackerConfig = { autoSend: true, thresholdType: 'time', thresholdValue: 1 };

  it('queues at the threshold and sends once, when the video ends', async () => {
    const t = setup(direct);
    const vid = player();
    t.start(URL_A, vid);
    await t.watch(vid, 120);
    expect(t.h.posts).toEqual([]);
    expect((await t.sessions())[0].secs).toBe(120);

    await t.engine.ended();
    await t.engine.ended();
    expect(t.h.posts).toHaveLength(1);
    expect(t.sent).toEqual(['日本語の動画']);
    expect(await t.sessions()).toEqual([]);

    // A few seconds replayed afterwards are not a second log.
    await t.watch(vid, 20);
    t.start(URL_B, player());
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(t.h.posts).toHaveLength(1);
  });

  it('sends the previous video, with all of its time, when another takes over', async () => {
    const t = setup(direct);
    const vid = player();
    t.start(URL_A, vid);
    await t.watch(vid, 90);
    t.start(URL_B, player());
    await until(() => t.sent.length === 1);
    expect(t.h.posts).toHaveLength(1);
    expect(t.h.posts[0].payload).toMatchObject({ type: 'video', time: 2 });
  });

  it('keeps back a queued video whose channel is then set to never', async () => {
    const t = setup(direct);
    const vid = player();
    t.start(URL_A, vid);
    await t.watch(vid, 90);
    t.state.video = { ...JAPANESE, channelRule: 'never' };
    t.engine.reclassify();
    await t.engine.ended();
    t.start(URL_B, player());
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(t.h.posts).toEqual([]);
    const [item] = await videoQueueStorage.getValue();
    expect(item.sessions[0].autoSend).toBeUndefined();
  });

  it('sends nothing below the threshold', async () => {
    const t = setup(direct);
    const vid = player();
    t.start(URL_A, vid);
    await t.watch(vid, 40);
    await t.engine.ended();
    expect(t.h.posts).toEqual([]);
    expect(await t.sessions()).toEqual([]);
  });
});

describe('logging by hand', () => {
  const entry = { title: '日本語の動画', minutes: 2, date: '2026-12-20T12:00:00.000Z', clearEarlier: true };

  it('is not queued or sent again while the video plays on', async () => {
    const t = setup();
    const vid = player();
    t.start(URL_A, vid);
    await t.watch(vid, 90);
    const reply = await t.engine.logManually(entry);
    expect(reply).toMatchObject({ ok: true, logged: true });
    expect(t.h.posts).toHaveLength(1);
    expect(await t.sessions()).toEqual([]);

    await t.watch(vid, 100);
    await t.engine.ended();
    t.start(URL_B, player());
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(await t.sessions()).toEqual([]);
    expect(t.h.posts).toHaveLength(1);
  });

  it('counts again once the video starts over', async () => {
    const t = setup();
    const vid = player();
    t.start(URL_A, vid);
    await t.watch(vid, 30);
    await t.engine.logManually(entry);
    vid.currentTime = 0;
    t.engine.handleSeeking();
    t.engine.handleSeeked(vid);
    t.engine.handleRestart(vid);
    await t.watch(vid, 70);
    expect((await t.sessions())[0].secs).toBe(70);
  });

  it('keeps the log in the queue when it cannot be sent', async () => {
    const t = setup();
    const vid = player();
    t.start(URL_A, vid);
    await t.watch(vid, 90);
    t.h.answer(offline);
    const reply = await t.engine.logManually(entry);
    expect(reply).toMatchObject({ ok: true, logged: false, queued: true });
    const items = await videoQueueStorage.getValue();
    expect(items).toHaveLength(1);
    expect(items[0].sessions).toHaveLength(1);
    expect(items[0].time).toBe(2);
  });
});
