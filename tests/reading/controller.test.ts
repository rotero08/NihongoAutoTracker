import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createMessageHost } from '@/lib/queue/host';
import { TtuController, type PositionSample, type TtuBook } from '@/lib/reading/ttu-controller';
import { readingQueueStorage } from '@/lib/storage/queues';
import { harness } from '../foundation/service-harness';

const extras = {
  search: async () => [], mediaHistory: async () => ({ logs: [], fetchedAt: 0 }),
  playlist: async () => null, videoInfo: async () => null, importTrakt: async () => null,
};

const BOOK: TtuBook = { key: '狼と香辛料 2', title: '狼と香辛料', volume: 2, urlId: '1' };
const OTHER: TtuBook = { key: '薬屋のひとりごと', title: '薬屋のひとりごと', volume: 1, urlId: '2' };

/** A controller reading from a fake source, with a queue behind it. */
function setup(options: { autoSave?: boolean; directSend?: boolean; idleAfterMs?: number } = {}) {
  const h = harness();
  (globalThis as any).__NAT_QUEUE_HOST__ = createMessageHost(h.service, extras);
  let now = h.now();
  const source = {
    position: 1000,
    frame: 'exact',
    skipped: false,
    book: BOOK as TtuBook,
    flags: { autoSave: options.autoSave ?? true, directSend: options.directSend ?? false },
  };
  const controller = new TtuController({
    readerId: 'ttsu',
    readerName: 'TTU Reader',
    sample: (): PositionSample => {
      const value = source.position;
      return source.skipped
        ? { kind: 'skipped', frame: source.frame, at: () => value, from: 'fallback' }
        : { kind: 'position', frame: source.frame, at: () => value, firm: true, from: 'live' };
    },
    book: () => source.book,
    autoSave: () => source.flags.autoSave,
    directSend: () => source.flags.directSend,
    idleAfterMs: () => options.idleAfterMs ?? 0,
    now: () => now,
    isVisible: () => true,
  });
  controller.checkBook();

  return {
    h,
    controller,
    source,
    /** Let time pass, ticking as the content script does. */
    run(seconds: number) {
      for (let i = 0; i < seconds; i++) {
        now += 1000;
        controller.tick();
      }
    },
    wait(ms: number) { now += ms; },
    read(chars: number) {
      source.position += chars;
      controller.update();
    },
    chars: () => controller.state().chars,
    secs: () => Math.round(controller.state().timeMs / 1000),
    sessions: async () => (await readingQueueStorage.getValue()).flatMap((item) => item.sessions ?? []),
  };
}

/** Wait for the saving the controller does on its own. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

beforeEach(() => { delete (globalThis as any).__NAT_QUEUE_HOST__; });
// Saves still in flight must not land in the next test's storage.
afterEach(async () => {
  await settle();
  delete (globalThis as any).__NAT_QUEUE_HOST__;
});

describe('TtuController counting', () => {
  it('counts what is read from the moment the timer starts', () => {
    const t = setup();
    t.read(500); // before the timer: not counted
    t.controller.setRunning(true);
    t.read(300);
    t.read(-100);
    expect(t.chars()).toBe(200);
  });

  it('keeps counting across a chapter change and a new frame of positions', () => {
    const t = setup();
    t.controller.setRunning(true);
    t.read(3000);
    // The exact count runs through chapters.
    t.read(40);
    expect(t.chars()).toBe(3040);
    // The estimate starts a new frame: what was counted stays.
    t.source.frame = 'geometry:1';
    t.source.position = 0;
    t.controller.update();
    t.read(100);
    expect(t.chars()).toBe(3140);
  });

  it('does not change when the page changes without the position (popups, highlights)', () => {
    const t = setup();
    t.controller.setRunning(true);
    t.read(2000);
    for (let i = 0; i < 5; i++) t.controller.update();
    t.run(3);
    expect(t.chars()).toBe(2000);
  });

  it('continues from an edited count', () => {
    const t = setup();
    t.controller.setRunning(true);
    t.read(100);
    t.controller.setChars(50);
    t.read(10);
    expect(t.chars()).toBe(60);
  });

  it('counts nothing read while paused', () => {
    const t = setup();
    t.controller.setRunning(true);
    t.read(100);
    t.controller.setRunning(false);
    t.source.position += 500;
    t.controller.update();
    t.controller.setRunning(true);
    t.read(10);
    expect(t.chars()).toBe(110);
  });

  it('does not count a jump, and says so', () => {
    const t = setup();
    t.controller.setRunning(true);
    t.read(100);
    t.read(20_000); // the table of contents
    expect(t.chars()).toBe(100);
    expect(t.controller.state().note).toBe('jump-ignored');
    t.read(200);
    expect(t.chars()).toBe(300);
    t.read(-20_000); // and back
    expect(t.chars()).toBe(300);
  });

  it('allows a larger step after a long stretch without movement', () => {
    const t = setup();
    t.controller.setRunning(true);
    t.wait(10 * 60_000); // auto-scrolled unseen
    t.read(9000);
    expect(t.chars()).toBe(9000);
  });

  it('stops when pages went by unseen', () => {
    const t = setup();
    t.controller.setRunning(true);
    t.read(100);
    t.source.skipped = true;
    t.controller.update();
    expect(t.controller.state()).toMatchObject({ running: false, note: 'skip-stopped', chars: 100 });
  });

  it('neither counts nor times a hidden tab, and re-anchors on return', () => {
    const t = setup();
    t.controller.setRunning(true);
    t.run(10);
    t.controller.setVisible(false);
    t.run(30);
    t.source.position += 700;
    t.controller.setVisible(true);
    t.read(10);
    expect([t.secs(), t.chars()]).toEqual([10, 10]);
    expect(t.controller.state().running).toBe(true);
  });

  it('waits under a drawer and resumes only if it was running', () => {
    const t = setup();
    t.controller.suspend();
    t.controller.resume();
    expect(t.controller.state().running).toBe(false);
    t.controller.setRunning(true);
    t.controller.suspend();
    expect(t.controller.state().running).toBe(false);
    t.controller.resume();
    expect(t.controller.state().running).toBe(true);
  });

  it('pauses when idle and resumes on input', () => {
    const t = setup({ idleAfterMs: 5 * 60_000 });
    t.controller.setRunning(true);
    t.run(400);
    expect(t.controller.state()).toMatchObject({ running: false, note: 'idle-paused' });
    expect(t.secs()).toBe(60); // a minute of the idle time is kept
    t.controller.activity();
    expect(t.controller.state()).toMatchObject({ running: true, note: null });
  });
});

describe('TtuController sessions', () => {
  it('leaves an idle timer paused after a reset', async () => {
    const t = setup({ idleAfterMs: 5 * 60_000 });
    t.controller.setRunning(true);
    t.run(400);
    await t.controller.reset();
    expect(t.controller.state()).toMatchObject({ running: false, note: null, timeMs: 0 });
  });

  it('queues as it goes and starts a new session on re-opening the book', async () => {
    const t = setup();
    t.controller.setRunning(true);
    t.run(70);
    t.read(500);
    await t.controller.flush();
    const first = t.controller.sessionId();

    t.controller.leaveView();
    await settle();
    t.controller.checkBook();
    expect(t.controller.sessionId()).not.toBe(first);
    expect([t.secs(), t.chars()]).toEqual([0, 0]);
    expect(await t.sessions()).toMatchObject([{ id: first, secs: 70, chars: 500 }]);

    // The second reading does not overwrite the first.
    t.controller.setRunning(true);
    t.run(65);
    t.read(100);
    await t.controller.flush();
    expect(await t.sessions()).toMatchObject([{ secs: 70, chars: 500 }, { secs: 65, chars: 100 }]);
  });

  it('keeps the queued session on reset, and counts from there', async () => {
    const t = setup();
    t.controller.setRunning(true);
    t.run(80);
    t.read(900);
    await t.controller.reset();
    await settle();
    expect([t.secs(), t.chars(), t.controller.state().running]).toEqual([0, 0, true]);
    expect(t.controller.canUndoReset()).toBe(true);
    t.read(20);
    expect(t.chars()).toBe(20);
    expect(await t.sessions()).toMatchObject([{ secs: 80, chars: 900 }]);

    t.controller.undoReset();
    await settle();
    expect([t.secs(), t.chars()]).toEqual([80, 920]);
    expect(await t.sessions()).toMatchObject([{ secs: 80, chars: 920 }]);
  });

  it('starts over when the queued session was sent meanwhile', async () => {
    const t = setup();
    t.controller.setRunning(true);
    t.run(70);
    t.read(200);
    await t.controller.flush();
    const [item] = await readingQueueStorage.getValue();
    await t.h.service.send([{ queue: 'reading', itemId: item.id }]);

    t.run(30);
    t.read(50);
    await t.controller.flush();
    // Only what was not sent is left.
    expect([t.secs(), t.chars()]).toEqual([30, 50]);
    t.run(40);
    await settle();
    expect(await t.sessions()).toMatchObject([{ chars: 50 }]);
    expect(t.h.posts).toHaveLength(1);
  });

  it('notices from the queue that its session is gone', async () => {
    const t = setup();
    t.controller.setRunning(true);
    t.run(70);
    t.read(200);
    await t.controller.flush();
    const id = t.controller.sessionId();
    const [item] = await readingQueueStorage.getValue();
    await t.h.service.send([{ queue: 'reading', itemId: item.id }]);
    t.controller.onQueue(await readingQueueStorage.getValue());
    await settle();
    expect(t.controller.sessionId()).not.toBe(id);
    expect([t.secs(), t.chars()]).toEqual([0, 0]);
  });

  it('refuses to save under a minute and keeps the session', async () => {
    const t = setup({ autoSave: false });
    t.controller.setRunning(true);
    t.run(30);
    t.read(100);
    expect(await t.controller.save()).toMatchObject({ ok: false, error: expect.stringContaining('under a minute') });
    expect([t.secs(), t.chars()]).toEqual([30, 100]);
  });

  it('saves by hand, then starts a new paused session', async () => {
    const t = setup({ autoSave: false });
    t.controller.setRunning(true);
    t.run(90);
    t.read(400);
    expect(await t.sessions()).toEqual([]);
    expect(await t.controller.save()).toEqual({ ok: true });
    expect(await t.sessions()).toMatchObject([{ secs: 90, chars: 400 }]);
    expect([t.secs(), t.chars(), t.controller.state().running]).toEqual([0, 0, false]);
  });

  it('sends directly, once', async () => {
    const t = setup({ directSend: true });
    t.controller.setRunning(true);
    t.run(90);
    t.read(400);
    const [first, second] = await Promise.all([t.controller.directSend(), t.controller.directSend()]);
    expect(first).toEqual({ ok: true });
    expect(second.ok).toBe(false);
    expect(t.h.posts).toHaveLength(1);
    expect(t.h.posts[0].payload).toMatchObject({ type: 'light-novel', chars: 400 });
    expect(await t.sessions()).toEqual([]);
    expect([t.secs(), t.chars()]).toEqual([0, 0]);
  });

  it('never carries one book into another, and keeps an unsaved session for its return', () => {
    const t = setup({ autoSave: false });
    t.controller.setRunning(true);
    t.run(30);
    t.read(100);

    t.source.book = OTHER;
    t.source.position = 50_000;
    t.controller.checkBook();
    expect([t.secs(), t.chars(), t.controller.state().running]).toEqual([0, 0, false]);
    expect(t.controller.book()).toMatchObject({ key: OTHER.key, volume: 1 });

    t.source.book = BOOK;
    t.source.position = 1100;
    t.controller.checkBook();
    expect([t.secs(), t.chars()]).toEqual([30, 100]);
    t.controller.setRunning(true);
    t.read(5);
    expect(t.chars()).toBe(105);
  });
});
