import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { storage } from 'wxt/utils/storage';
import { createMessageHost } from '@/lib/queue/host';
import { GenericController, liveKey, type LiveSession } from '@/lib/reading/generic-controller';
import { findDescriptor } from '@/lib/reading/readers';
import type { ReadingSnapshot, ReadingSource } from '@/lib/reading/types';
import { readingQueueStorage } from '@/lib/storage/queues';
import { ttuLinkStorage } from '@/lib/storage/ttu';
import { harness } from '../../foundation/service-harness';

const extras = {
  search: async () => [], mediaHistory: async () => ({ logs: [], fetchedAt: 0 }),
  playlist: async () => null, videoInfo: async () => null, importTrakt: async () => null,
};

const episode = (n: number, over: Partial<ReadingSnapshot> = {}): ReadingSnapshot => ({
  workKey: 'syosetu:n1', workTitle: '作品', unitKey: `syosetu:n1/${n}`, start: 0, position: 600, unitLength: 5000, ...over,
});

const volume = (n: number, over: Partial<ReadingSnapshot> = {}): ReadingSnapshot => ({
  workKey: 'mokuro:series', workTitle: 'よつばと！', unitKey: `mokuro:v${n}`, unitTitle: `よつばと！ 0${n}`, volume: n,
  start: 0, position: 100, page: 1, pageStart: 0, ...over,
});

let h = harness();
const clock = { now: 0 };

/** A tab reading from a fake source; tabs of a test share the queue and storage. */
function tab(initial: ReadingSnapshot | null, options: { manga?: boolean; autoSave?: boolean; directSend?: boolean; idleAfterMs?: number } = {}) {
  const page = { snapshot: initial, visible: true };
  const source: ReadingSource = { read: () => (page.snapshot ? { ...page.snapshot } : null) };
  const controller = new GenericController({
    reader: findDescriptor(options.manga ? 'mokuro' : 'syosetu')!,
    source,
    autoSave: () => options.autoSave ?? true,
    directSend: () => options.directSend ?? false,
    idleAfterMs: () => options.idleAfterMs ?? 0,
    now: () => clock.now,
    isVisible: () => page.visible,
  });

  return {
    controller,
    page,
    open: () => controller.sample(),
    /** Let time pass, ticking as the content script does. */
    async run(seconds: number) {
      for (let i = 0; i < seconds; i++) {
        clock.now += 1000;
        controller.tick();
        await controller.sample();
      }
    },
    /** Move on in the page. */
    async move(to: Partial<ReadingSnapshot> | ReadingSnapshot | null) {
      page.snapshot = to && { ...page.snapshot!, ...to };
      await controller.sample();
    },
    async hide() {
      page.visible = false;
      controller.setVisible(false);
      await settle();
    },
    async show() {
      page.visible = true;
      controller.setVisible(true);
      await settle();
    },
    async start() {
      controller.setRunning(true);
      await controller.sample();
    },
    state: () => controller.state(),
    secs: () => Math.round(controller.state().timeMs / 1000),
  };
}

/** Wait for the saving the controller does on its own. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 20));
const queue = async () => (await readingQueueStorage.getValue()) ?? [];
const sessions = async () => (await queue()).flatMap((item) => item.sessions ?? []);
const live = (segment: string) => storage.getItem<LiveSession>(liveKey(segment));

beforeEach(() => {
  h = harness();
  clock.now = h.now();
  (globalThis as any).__NAT_QUEUE_HOST__ = createMessageHost(h.service, extras);
});
// Saves still in flight must not land in the next test's storage.
afterEach(async () => {
  await settle();
  delete (globalThis as any).__NAT_QUEUE_HOST__;
});

describe('counting', () => {
  it('counts the screen it opened on and what follows, at reading speed', async () => {
    const t = tab(episode(1));
    await t.open();
    expect(t.controller.active()).toBe(true);
    await t.run(5);
    expect(t.state()).toMatchObject({ running: false, chars: 0, timeMs: 0 });

    await t.start();
    await t.run(10);
    expect(t.state().chars).toBe(250);
    await t.run(20);
    expect(t.state().chars).toBe(600);
    await t.move({ position: 1100 });
    await t.run(30);
    expect(t.state().chars).toBe(1100);
  });

  it('ignores jumps and says so', async () => {
    const t = tab(episode(1));
    await t.open();
    await t.start();
    await t.run(30);
    await t.move({ position: 4000 });
    expect(t.state()).toMatchObject({ chars: 600, note: 'jump-ignored' });
    await t.run(30);
    expect(t.state()).toMatchObject({ chars: 600, note: null });
  });

  it('counts manga pages beside the characters, under the volume', async () => {
    const t = tab(volume(1), { manga: true });
    await t.open();
    await t.start();
    await t.run(10);
    await t.move({ position: 250, page: 3 });
    await t.run(60);
    expect(t.state()).toMatchObject({ chars: 250, pages: 3 });
    expect(t.controller.book()).toMatchObject({ key: 'mokuro:series', title: 'よつばと！', volume: 1, mediaType: 'manga' });
    await settle();

    const [item] = await queue();
    expect(item).toMatchObject({
      originalTitle: 'mokuro:series', contentTitleNative: 'よつばと！', mediaType: 'manga',
      volume: 1, chars: 250, readerName: 'Mokuro Reader',
    });
    expect(item.sessions).toHaveLength(1);
    expect(item.sessions![0]).toMatchObject({ chars: 250, pages: 3 });

    // What NihongoTracker gets (checked against its validation by the harness).
    await h.service.send([{ queue: 'reading', itemId: item.id }]);
    expect(h.posts.map((p) => p.payload)).toEqual([expect.objectContaining({ type: 'manga', chars: 250, pages: 3, volume: 1 })]);
  });

  it('remembers what was counted in an episode', async () => {
    const first = tab(episode(1));
    await first.open();
    await first.start();
    await first.run(30);
    first.controller.dispose();
    await settle();

    clock.now += 60 * 60_000; // a new session, much later
    const second = tab(episode(1));
    await second.open();
    await second.start();
    await second.run(30);
    expect(second.state().chars).toBe(0);
    await second.move({ position: 900 });
    await second.run(20);
    expect(second.state().chars).toBe(300);
  });

  it('pauses when nothing moves for a while, and a page turn resumes it', async () => {
    const t = tab(episode(1), { idleAfterMs: 5 * 60_000 });
    await t.open();
    await t.start();
    await t.run(400);
    expect(t.state()).toMatchObject({ running: false, note: 'idle-paused' });
    expect(t.secs()).toBe(60);
    await t.move({ position: 1100 });
    expect(t.state()).toMatchObject({ running: true, note: null });
    await t.run(30);
    expect(t.state().chars).toBe(1100);
  });

  it('stops while hidden and while no work is shown, then goes on', async () => {
    const t = tab(episode(1));
    await t.open();
    await t.start();
    await t.run(10);
    await t.hide();
    await t.run(60);
    await t.show();
    await t.run(10);
    expect(t.secs()).toBe(20);

    await t.move(null);
    await t.run(1);
    expect(t.controller.active()).toBe(true); // a page being replaced is not leaving
    await t.run(5);
    expect(t.controller.active()).toBe(false);
    expect(t.state().running).toBe(false);
    const paused = t.secs();
    t.page.snapshot = episode(2);
    await t.open();
    expect(t.controller.active()).toBe(true);
    expect(t.state().running).toBe(true);
    await t.run(5);
    expect(t.secs()).toBe(paused + 5);
  });

  it('keeps a background tab from taking anything over', async () => {
    const t = tab(episode(1));
    t.page.visible = false;
    await t.open();
    expect(t.controller.active()).toBe(false);
    expect(await live('syosetu:n1')).toBeNull();
    await t.show();
    expect(t.controller.active()).toBe(true);
  });
});

describe('sessions', () => {
  async function reading(t: ReturnType<typeof tab>, seconds = 70) {
    await t.open();
    await t.start();
    await t.run(seconds);
    await settle();
  }

  it('continues on the next page within 30 minutes, running', async () => {
    const first = tab(episode(1));
    await reading(first);
    const sessionId = first.controller.sessionId();
    first.controller.setVisible(false); // the page unloads
    await settle();
    first.controller.dispose();

    clock.now += 5 * 60_000;
    const second = tab(episode(2, { position: 300 }));
    await second.open();
    expect(second.controller.sessionId()).toBe(sessionId);
    expect(second.state()).toMatchObject({ running: true, chars: 600 });
    await second.run(20);
    expect(second.state().chars).toBe(900);
    expect(second.secs()).toBe(90);
    await settle();
    expect(await sessions()).toHaveLength(1);
  });

  it('starts anew after 30 minutes', async () => {
    const first = tab(episode(1));
    await reading(first);
    first.controller.dispose();
    await settle();

    clock.now += 31 * 60_000;
    const second = tab(episode(2));
    await second.open();
    expect(second.controller.sessionId()).not.toBe(first.controller.sessionId());
    expect(second.state()).toMatchObject({ running: false, chars: 0, timeMs: 0 });
  });

  it('gives each manga volume its own session, keeping the timer on', async () => {
    const t = tab(volume(1), { manga: true });
    await reading(t);
    t.page.snapshot = volume(2);
    await t.open();
    expect(t.state()).toMatchObject({ running: true, chars: 0 });
    await t.run(70);
    await settle();

    const items = await queue();
    expect(items.map((item) => [item.originalTitle, item.volume])).toEqual([['mokuro:series', 1], ['mokuro:series', 2]]);

    // Back to the first volume: its session goes on.
    t.page.snapshot = volume(1);
    await t.open();
    expect(t.state().chars).toBe(100);
    expect(t.secs()).toBe(70);
  });

  it('stops the timer when another work opens', async () => {
    const t = tab(episode(1));
    await reading(t);
    t.page.snapshot = episode(1, { workKey: 'syosetu:n2', unitKey: 'syosetu:n2/1' });
    await t.open();
    expect(t.state()).toMatchObject({ running: false, chars: 0 });
  });

  it('lets the tab being read carry on the session of its work', async () => {
    const a = tab(episode(1));
    await reading(a);
    await a.hide();

    const b = tab(episode(2));
    await b.open();
    expect(b.controller.sessionId()).toBe(a.controller.sessionId());
    expect(b.state()).toMatchObject({ running: true, chars: 600 });
    await b.run(40);
    await settle();
    await b.hide();

    await a.show();
    expect(a.state()).toMatchObject({ running: true, chars: 1200 });
    expect(a.secs()).toBe(110);
    await a.run(10);
    await settle();
    expect(await sessions()).toEqual([expect.objectContaining({ chars: 1200 })]);
  });

  it('stops a tab the work moved away from while it stays visible', async () => {
    const a = tab(episode(1));
    await reading(a);
    const b = tab(episode(2));
    await b.open();
    await settle();
    expect(a.state().running).toBe(false);
    expect(b.state().running).toBe(true);

    a.controller.activity(); // used again
    await settle();
    expect(a.state().running).toBe(true);
    await settle();
    expect(b.state().running).toBe(false);
  });

  it('keeps the timer the user started while another tab owned the session', async () => {
    const a = tab(episode(1));
    await reading(a);
    const b = tab(episode(2));
    await b.open();
    b.controller.setRunning(false);
    await settle();

    await a.start();
    await settle();
    expect(a.state().running).toBe(true);
  });

  it('queues short sessions only when asked, and by hand only', async () => {
    const t = tab(episode(1), { autoSave: false });
    await reading(t, 30);
    expect(await t.controller.save()).toMatchObject({ ok: false });
    await t.run(40);
    expect(await sessions()).toEqual([]);
    const sessionId = t.controller.sessionId();
    expect(await t.controller.save()).toEqual({ ok: true });
    expect(await sessions()).toEqual([expect.objectContaining({ id: sessionId, chars: 600, secs: 70 })]);
    expect(t.state()).toMatchObject({ running: false, chars: 0, timeMs: 0 });
  });

  it('sends a session right away', async () => {
    const t = tab(episode(1), { directSend: true });
    await reading(t);
    expect(await t.controller.directSend()).toEqual({ ok: true });
    expect(h.posts.map((p) => p.payload)).toEqual([expect.objectContaining({ type: 'reading', chars: 600 })]);
    expect(t.state()).toMatchObject({ chars: 0, timeMs: 0 });
  });

  it('does not count again what was sent from the queue meanwhile', async () => {
    const t = tab(episode(1));
    await reading(t);
    const [item] = await queue();
    const sent = item.sessions![0].secs;
    await h.service.send([{ queue: 'reading', itemId: item.id }]);
    t.controller.onQueue(await queue());
    await settle();
    expect(t.state()).toMatchObject({ chars: 0 });
    expect(t.secs()).toBe(70 - sent); // only what came after the last save
    expect(sent).toBeGreaterThanOrEqual(60);
  });

  it('resets, and undoes a reset', async () => {
    const t = tab(episode(1));
    await reading(t, 30);
    await t.controller.reset();
    expect(t.state()).toMatchObject({ chars: 0, timeMs: 0, running: true });
    expect(t.controller.canUndoReset()).toBe(true);
    await t.run(5);
    t.controller.undoReset();
    expect(t.state().chars).toBe(600);
    expect(t.secs()).toBe(35);
  });

  it('keeps a changed volume number for the next page load', async () => {
    const t = tab(volume(1), { manga: true });
    await reading(t, 10);
    t.controller.setVolume(3);
    t.controller.setChars(42);
    await settle();
    expect(t.controller.book().volume).toBe(3);
    t.controller.dispose();
    await settle();

    const next = tab(volume(1), { manga: true });
    await next.open();
    expect(next.controller.book().volume).toBe(3);
    expect(next.state().chars).toBe(42);
  });

  it('shows the volume being read on a linked series', async () => {
    await ttuLinkStorage.setValue({ 'mokuro:series': { mediaId: '30002', volume: 1, mediaData: { type: 'manga' } } });
    const t = tab(volume(4), { manga: true });
    await t.open();
    await settle();
    expect((await ttuLinkStorage.getValue())['mokuro:series']).toMatchObject({ volume: 4, mediaId: '30002' });
  });
});
