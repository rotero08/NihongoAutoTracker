// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fakeBrowser } from 'wxt/testing/fake-browser';
import contentScript from '@/entrypoints/text-tracker.content';
import { configStorage } from '@/lib/storage/config';
import { readingQueueStorage } from '@/lib/storage/queues';
import type { TrackerConfig } from '@/lib/types';

/* The test config compiles no Svelte: a stand-in keeps the dashboard's place. */
vi.mock('@/lib/reading/mount-dashboard', () => ({
  mountReaderDashboard: () => {
    const host = document.createElement('div');
    host.id = 'nt-ttu-chrono-wrapper';
    document.body.appendChild(host);
    return { host, move: () => {}, dispose: () => host.remove() };
  },
}));

/** The page is jsdom's http://localhost:3000/. */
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
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

async function ask(message: unknown): Promise<unknown> {
  let reply: unknown;
  await (fakeBrowser.runtime.onMessage as any).trigger(message, {}, (value: unknown) => { reply = value; });
  return reply;
}

const JAPANESE = '吾輩は猫である。名前はまだ無い。どこで生れたかとんと見当がつかぬ。何でも薄暗いじめじめした所でニャーニャー泣いていた事だけは記憶している。';

afterEach(() => {
  for (const invalidate of invalidations.splice(0)) invalidate();
  document.head.innerHTML = '';
  document.body.innerHTML = '';
  document.title = '';
});

const overlay = () => document.getElementById('nt-overlay');
const button = () => document.getElementById('nt-ttu-chrono-wrapper');

describe('text tracker', () => {
  it('leaves other pages alone, and answers for them', async () => {
    document.body.innerHTML = '<p>Nothing to see here, just a page in English.</p>';
    await start();
    expect(overlay()).toBeNull();
    expect(button()).toBeNull();
    expect(await ask({ action: 'GET_PAGE_READING' })).toEqual({ activeMs: 0, lang: '' });
  });

  it('shows the timer on a Japanese page unless the site is blocked, following the settings', async () => {
    document.body.innerHTML = `<p>${JAPANESE}</p>`;
    await start({ siteListsVersion: 2, skipSites: ['localhost'] });
    expect(overlay()).toBeNull();
    await configStorage.setValue({ siteListsVersion: 2 });
    await settle();
    expect(overlay()).not.toBeNull();
    await configStorage.setValue({ siteListsVersion: 2, skipSites: ['localhost'] });
    await settle();
    expect(overlay()).toBeNull();
  });

  it('puts the reader button, not the timer, on a reader the user added', async () => {
    document.title = '吾輩は猫である | ッツ Ebook Reader';
    document.body.innerHTML = `<div class="book-content"><div class="book-content-container"><p>${JAPANESE}</p></div></div>`;
    await start({ readerSites: [{ host: 'localhost:3000', readerId: 'ttsu' }] });
    expect(button()?.parentElement).toBe(document.body);
    expect(overlay()).toBeNull();
    expect(await ask({ action: 'GET_PAGE_READING' })).toEqual({ tracked: true, lang: '' });
  });

  it('treats a switched-off reader like any page', async () => {
    document.body.innerHTML = `<div class="book-content"><div class="book-content-container"><p>${JAPANESE}</p></div></div>`;
    await start({ readerSites: [{ host: 'localhost:3000', readerId: 'ttsu' }], ttuEnabled: false });
    expect(button()).toBeNull();
    expect(overlay()).not.toBeNull();
  });

  it('removes the reader button even when the extension APIs fail after a reload', async () => {
    const gone = () => {
      throw new Error('Extension context invalidated.');
    };
    vi.spyOn(configStorage, 'watch').mockReturnValue(gone);
    vi.spyOn(readingQueueStorage, 'watch').mockReturnValue(gone);
    document.body.innerHTML = `<div class="book-content"><div class="book-content-container"><p>${JAPANESE}</p></div></div>`;
    await start({ readerSites: [{ host: 'localhost:3000', readerId: 'ttsu' }] });
    expect(button()).not.toBeNull();
    for (const invalidate of invalidations.splice(0)) invalidate();
    expect(button()).toBeNull();
    vi.restoreAllMocks();
  });
});
