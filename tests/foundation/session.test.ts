import { afterEach, describe, expect, it } from 'vitest';
import { SessionClock, SessionSync } from '@/lib/reading/session';
import { createMessageHost } from '@/lib/queue/host';
import { readingQueueStorage } from '@/lib/storage/queues';
import { harness } from './service-harness';

function clock(idleAfterMs = 0) {
  let now = 0;
  let visible = true;
  const c = new SessionClock({ now: () => now, isVisible: () => visible, idleAfterMs: () => idleAfterMs });
  return {
    c,
    /** Advance in one-second ticks. */
    run(seconds: number) {
      for (let i = 0; i < seconds; i++) {
        now += 1000;
        c.tick();
      }
    },
    jump(ms: number) { now += ms; },
    hide(value: boolean) { visible = !value; },
  };
}

describe('SessionClock', () => {
  it('counts visible time, capped per tick', () => {
    const t = clock();
    t.c.start();
    t.run(10);
    t.jump(60_000);
    expect(t.c.tick()).toBe(5000);
    t.hide(true);
    t.run(10);
    t.hide(false);
    t.run(1);
    expect(t.c.timeMs).toBe(16_000);
    t.c.pause();
    t.run(10);
    expect(t.c.timeMs).toBe(16_000);
  });

  it('pauses when idle, keeping a minute of it, and resumes on input', () => {
    const t = clock(5 * 60_000);
    t.c.start();
    t.run(100);
    t.c.activity();
    t.run(600);
    expect(t.c.autoPaused).toBe(true);
    expect(t.c.timeMs).toBe(160_000);
    t.c.activity();
    expect(t.c.running).toBe(true);
    t.run(5);
    expect(t.c.timeMs).toBe(165_000);
  });
});

const meta = { bookKey: 'syosetu:n1', title: '作品', mediaType: 'reading' as const, readerName: 'Syosetu' };

describe('SessionSync', () => {
  const global = globalThis as any;
  afterEach(() => { delete global.__NAT_QUEUE_HOST__; });

  const extras = {
    search: async () => [], mediaHistory: async () => ({ logs: [], fetchedAt: 0 }),
    playlist: async () => null, videoInfo: async () => null, importTrakt: async () => null,
  };

  it('queues after a minute, and starts over when the session was sent', async () => {
    const h = harness();
    global.__NAT_QUEUE_HOST__ = createMessageHost(h.service, extras);
    const sync = new SessionSync({ sessionId: 's1' });

    expect(await sync.push({ secs: 30, chars: 100, pages: 0 }, meta)).toEqual({ status: 'skipped' });
    expect(await sync.push({ secs: 70, chars: 200, pages: 0 }, meta)).toMatchObject({ status: 'saved' });
    // Once queued, updates go through at any length.
    expect(await sync.push({ secs: 40, chars: 150, pages: 0 }, meta)).toMatchObject({ status: 'saved' });

    const [item] = await readingQueueStorage.getValue();
    await h.service.send([{ queue: 'reading', itemId: item.id }]);
    expect(await sync.push({ secs: 100, chars: 300, pages: 0 }, meta)).toEqual({
      status: 'rotated',
      subtract: { secs: 40, chars: 150, pages: 0 },
    });
    expect(sync.sessionId).not.toBe('s1');
    expect(await sync.push({ secs: 60, chars: 150, pages: 0 }, meta)).toMatchObject({ status: 'saved' });
  });

  it('drops a removed session', async () => {
    const h = harness();
    global.__NAT_QUEUE_HOST__ = createMessageHost(h.service, extras);
    const sync = new SessionSync({ sessionId: 's1' });
    await sync.push({ secs: 90, chars: 200, pages: 0 }, meta, true);
    const [item] = await readingQueueStorage.getValue();
    await h.service.removeItems([{ queue: 'reading', itemId: item.id }]);
    expect(await sync.push({ secs: 95, chars: 210, pages: 0 }, meta)).toEqual({
      status: 'rotated',
      subtract: { secs: 95, chars: 210, pages: 0 },
    });
  });
});
