// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeBrowser } from 'wxt/testing/fake-browser';
import contentScript from '@/entrypoints/reader-tracker.content';
import { createMessageHost } from '@/lib/queue/host';
import type { ReaderController } from '@/lib/reading/types';
import { configStorage } from '@/lib/storage/config';
import { readingQueueStorage } from '@/lib/storage/queues';
import type { TrackerConfig } from '@/lib/types';
import { harness } from '../../foundation/service-harness';

const mounted = vi.hoisted(() => ({ controller: null as ReaderController | null }));

/* The test config compiles no Svelte: a stand-in keeps the dashboard's place. */
vi.mock('@/lib/reading/mount-dashboard', () => ({
  mountReaderDashboard: (controller: ReaderController) => {
    mounted.controller = controller;
    const host = document.createElement('div');
    host.id = 'nt-ttu-chrono-wrapper';
    document.body.appendChild(host);
    return { host, move: () => {}, dispose: () => host.remove() };
  },
}));

const extras = {
  search: async () => [], mediaHistory: async () => ({ logs: [], fetchedAt: 0 }),
  playlist: async () => null, videoInfo: async () => null, importTrakt: async () => null,
};

const VOLUME = readFileSync('tests/readers/manga/fixtures/mokuro-volume.html', 'utf8');
/** The page is jsdom's http://localhost:3000/, a mokuro volume the user added. */
const MOKURO_SITE: TrackerConfig = { readerSites: [{ host: 'localhost:3000', readerId: 'mokuro-html' }] };

const invalidations: Array<() => void> = [];
async function start(config: TrackerConfig = {}) {
  await configStorage.setValue(config);
  await contentScript.main({
    isInvalid: false,
    addEventListener: () => {},
    setTimeout: (fn: () => void, ms: number) => setTimeout(fn, ms),
    setInterval: () => 0,
    onInvalidated: (fn: () => void) => invalidations.push(fn),
  } as never);
  await vi.advanceTimersByTimeAsync(50);
}

async function ask(message: unknown): Promise<unknown> {
  let reply: unknown;
  await (fakeBrowser.runtime.onMessage as any).trigger(message, {}, (value: unknown) => { reply = value; });
  return reply;
}

const button = () => document.getElementById('nt-ttu-chrono-wrapper');
const showPage = (text: string) => { document.getElementById('pageIdxDisplay')!.innerHTML = text; };

beforeEach(() => {
  vi.useFakeTimers({ now: Date.parse('2026-12-20T12:00:00.000Z') });
  const h = harness();
  (globalThis as any).__NAT_QUEUE_HOST__ = createMessageHost(h.service, extras);
});

afterEach(async () => {
  for (const invalidate of invalidations.splice(0)) invalidate();
  await vi.advanceTimersByTimeAsync(50);
  vi.useRealTimers();
  delete (globalThis as any).__NAT_QUEUE_HOST__;
  document.head.innerHTML = '';
  document.body.innerHTML = '';
  mounted.controller = null;
});

describe('reader tracker', () => {
  it('stays off other pages', async () => {
    document.body.innerHTML = '<p>日本語のただのページ</p>';
    await start(MOKURO_SITE);
    expect(button()).toBeNull();
    expect(await ask({ action: 'GET_PAGE_READING' })).toBeUndefined();
  });

  it('leaves the reader alone when it is switched off', async () => {
    document.documentElement.innerHTML = VOLUME;
    showPage('1/5');
    await start({ ...MOKURO_SITE, readersEnabled: { 'mokuro-html': false } });
    expect(button()).toBeNull();
  });

  it('tracks a mokuro volume into the queue', async () => {
    document.documentElement.innerHTML = VOLUME;
    showPage('1/5');
    await start(MOKURO_SITE);
    expect(button()).not.toBeNull();
    expect(await ask({ action: 'GET_PAGE_READING' })).toMatchObject({ tracked: true });

    mounted.controller!.setRunning(true);
    await vi.advanceTimersByTimeAsync(5000);
    showPage('2/5');
    await vi.advanceTimersByTimeAsync(60_000);
    expect(mounted.controller!.state()).toMatchObject({ chars: 18, pages: 2 });

    const [item] = await readingQueueStorage.getValue();
    expect(item).toMatchObject({
      originalTitle: 'mokuro-html:テストの本', contentTitleNative: 'テストの本', mediaType: 'manga', volume: 3, chars: 18,
    });
    expect(item.sessions[0]).toMatchObject({ pages: 2 });

    await configStorage.setValue({ ...MOKURO_SITE, readersEnabled: { 'mokuro-html': false } });
    await vi.advanceTimersByTimeAsync(50);
    expect(button()).toBeNull();
    expect(await ask({ action: 'GET_PAGE_READING' })).toBeUndefined();
  });
});
