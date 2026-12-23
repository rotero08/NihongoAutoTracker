/** Boots the background with stubbed browser APIs and drives its listeners. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { browser } from 'wxt/browser';
import background from '@/entrypoints/background';
import { configStorage } from '@/lib/storage/config';
import { readingQueueStorage, videoQueueStorage } from '@/lib/storage/queues';
import type { TrackerConfig } from '@/lib/types';

type Listener = (...args: any[]) => any;

const event = () => {
  const listeners: Listener[] = [];
  return { addListener: (l: Listener) => listeners.push(l), removeListener: () => {}, hasListener: () => false, listeners };
};

async function until(condition: () => boolean | Promise<boolean>): Promise<void> {
  for (let i = 0; i < 500; i++) {
    if (await condition()) return;
    await new Promise((resolve) => setTimeout(resolve, 2));
  }
  throw new Error('Timed out');
}

const posted: { url: string; headers: any; body: any }[] = [];
let pageReading: any;
let onMessage: ReturnType<typeof event>;
let onClicked: ReturnType<typeof event>;
let onAlarm: ReturnType<typeof event>;
let sent: any[];

async function boot(config: TrackerConfig) {
  await configStorage.setValue(config);
  onMessage = event();
  onClicked = event();
  onAlarm = event();
  sent = [];
  const alarms = new Map<string, any>();
  const api = browser as any;
  api.runtime.onMessage = onMessage;
  api.runtime.getURL = (path: string) => `moz-extension://id/${path.replace(/^\//, '')}`;
  api.contextMenus = { removeAll: async () => {}, create: () => {}, onClicked };
  api.alarms = {
    get: async (name: string) => alarms.get(name),
    create: (name: string, info: any) => alarms.set(name, { name, ...info }),
    clear: async (name: string) => alarms.delete(name),
    onAlarm,
  };
  api.action = { setBadgeText: () => {}, setBadgeBackgroundColor: () => {}, setIcon: async () => {} };
  api.tabs = {
    ...api.tabs,
    onRemoved: event(),
    query: async () => [],
    sendMessage: async (tabId: number, message: any, options?: any) => {
      sent.push({ tabId, message, options });
      if (message.action === 'GET_PAGE_READING') return pageReading;
      return undefined;
    },
  };
  background.main();
  return { alarms };
}

/** Send a message as a content script of tab 1 (or an extension page) and wait for the reply. */
function send(message: any, url = 'https://reader.ttsu.app/b?id=1', title = 'ページ'): Promise<any> {
  return new Promise((resolve) => {
    for (const listener of onMessage.listeners) {
      listener(message, { url, tab: { id: 1, title } }, resolve);
    }
  });
}

beforeEach(() => {
  posted.length = 0;
  pageReading = undefined;
  vi.stubGlobal('fetch', async (url: string, init: any) => {
    const body = init?.body ? JSON.parse(init.body) : undefined;
    posted.push({ url: String(url), headers: init?.headers, body });
    return new Response(JSON.stringify(body ?? {}), { status: 200, headers: { 'Content-Type': 'application/json' } });
  });
});

afterEach(() => {
  delete (globalThis as any).__NAT_QUEUE_HOST__;
});

const selection = (text: string) => ({ menuItemId: 'log-text', selectionText: text, frameId: 0, pageUrl: 'https://example.jp/a?token=secret#x' });
const tab = { id: 1, title: '記事', url: 'https://example.jp/a?token=secret#x' };

describe('background', () => {
  it('answers protocol messages and gives the tab title to reader frames only', async () => {
    await boot({ apiKey: 'test-key' });
    const session = {
      sessionId: 's1', secs: 90, chars: 300, date: new Date().toISOString(), bookKey: '本 1', title: '本',
      mediaType: 'light-novel', readerName: 'TTU Reader',
    };
    expect(await send({ action: 'QUEUE_UPSERT', queue: 'reading', session })).toMatchObject({ ok: true, status: 'saved' });
    expect(await readingQueueStorage.getValue()).toHaveLength(1);
    expect(await send({ action: 'QUEUE_CLEAR', queues: ['reading'] })).toMatchObject({ ok: false });

    expect(await send({ action: 'GET_ACTIVE_TAB_TITLE' })).toEqual({ title: 'ページ' });
    expect(await send({ action: 'GET_ACTIVE_TAB_TITLE' }, 'https://reader.ttsu.app.evil.example/b')).toEqual({ title: '' });

    const settings = 'moz-extension://id/settings.html';
    expect(await send({ action: 'QUEUE_CLEAR', queues: ['reading'] }, settings)).toMatchObject({ ok: true, removed: 1 });
  });

  it('logs a selection with the page time, without the query string, and consumes that time', async () => {
    await boot({ apiKey: 'test-key', trackTime: true });
    pageReading = { activeMs: 180_000, lang: 'ja' };
    onClicked.listeners[0](selection('日本語の文章を読む'), tab);
    await until(() => sent.some((m) => m.message.action === 'CONSUME_PAGE_READING'));

    expect(posted).toHaveLength(1);
    expect(posted[0].url).toContain('/logs');
    expect(posted[0].headers['Idempotency-Key']).toMatch(/^nat:sel:/);
    expect(posted[0].body).toMatchObject({ type: 'reading', chars: 9, time: 3, description: "'記事' from 'https://example.jp/a'" });
    expect(sent.find((m) => m.message.action === 'CONSUME_PAGE_READING')?.message.ms).toBe(180_000);
    await until(() => sent.some((m) => m.message.action === 'SHOW_TOAST'));
  });

  it('refuses a Chinese selection', async () => {
    await boot({ apiKey: 'test-key' });
    pageReading = { activeMs: 0, lang: 'zh-CN' };
    onClicked.listeners[0](selection('自然语言处理'), tab);
    await until(() => sent.some((m) => m.message.action === 'SHOW_TOAST'));
    expect(posted).toHaveLength(0);
  });

  it('keeps a failed auto send and runs the retry alarm until it goes through', async () => {
    const { alarms } = await boot({ apiKey: 'test-key', autoSend: true });
    let online = false;
    vi.stubGlobal('fetch', async (url: string, init: any) => {
      if (!online) throw new TypeError('NetworkError when attempting to fetch resource.');
      posted.push({ url: String(url), headers: init?.headers, body: JSON.parse(init.body) });
      return new Response(init.body, { status: 200 });
    });
    const video = 'https://www.youtube.com/watch?v=abc';
    const session = { sessionId: 'v1', secs: 90, date: new Date().toISOString(), url: video, title: '動画', channelName: 'ch', autoSend: true };
    await send({ action: 'QUEUE_UPSERT', queue: 'video', session }, video);
    expect(await send({ action: 'QUEUE_END_SESSION', queue: 'video', sessionId: 'v1', send: true }, video)).toMatchObject({ ok: true, sent: false });

    expect((await videoQueueStorage.getValue())[0].send).toMatchObject({ state: 'failed', auto: true });
    await until(() => alarms.has('natSendRetry'));

    online = true;
    const [item] = await videoQueueStorage.getValue();
    await videoQueueStorage.setValue([{ ...item, send: { ...item.send!, nextRetryAt: Date.now() - 1 } }]);
    for (const listener of onAlarm.listeners) await listener({ name: 'natSendRetry' });
    expect(await videoQueueStorage.getValue()).toEqual([]);
    expect(posted.at(-1)?.headers['Idempotency-Key']).toBe('nat:v1');
    await until(() => !alarms.has('natSendRetry'));
  });
});
