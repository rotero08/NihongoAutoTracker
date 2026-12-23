/** Trakt sign-in and import, against a fake Trakt and NihongoTracker. */
import { describe, expect, it } from 'vitest';
import {
  disconnectTrakt,
  getPendingTraktAuth,
  importStremioFromTrakt,
  mergeStremioQueueItems,
  pollTraktDeviceAuth,
  startTraktDeviceAuth,
} from '@/lib/api/trakt';
import { configStorage } from '@/lib/storage/config';
import { stremioProcessedStorage, stremioQueueStorage } from '@/lib/storage/queues';
import type { QueuedStremioLog, TrackerConfig } from '@/lib/types';
import { START, serverDown } from '../foundation/service-harness';
import { mockFetch, useBackground, type Route } from './mocks';

const NOW = new Date(START).toISOString();

const card = (id: string, title: string, over: Partial<QueuedStremioLog> = {}): QueuedStremioLog => ({
  id: `stremio:${id}`,
  type: 'stremio',
  logType: 'tv show',
  contentTitleNative: title,
  contentTitleEnglish: title,
  contentTitleRomaji: title,
  description: title,
  episodes: 1,
  time: 24,
  date: NOW,
  private: false,
  tags: [],
  sessions: [{ id: `stremio:${id}:session`, secs: 1440, date: NOW, season: over.season ?? 1, episode: 1 }],
  traktHistoryId: id,
  traktType: 'episode',
  season: 1,
  episode: 1,
  ...over,
});

const signedIn: TrackerConfig = {
  apiKey: 'k',
  stremioEnabled: true,
  stremioActivatedAt: '2026-12-01T00:00:00.000Z',
  traktClientId: 'cid',
  traktAccessToken: 'a',
  traktRefreshToken: 'r',
  traktExpiresAt: Date.now() + 86_400_000,
};

const watched = (id: number, show: number, title: string, number = 1) => ({
  id,
  watched_at: `2026-12-19T1${number}:00:00.000Z`,
  type: 'episode',
  show: { title, language: 'ja', genres: ['drama'], ids: { trakt: show, tmdb: show + 1000 } },
  episode: { season: 1, number, runtime: 24, title: `Episode ${number}` },
});

/** Trakt with this history, no anime mapping, and a catalogue that knows every TV show. */
function services(history: unknown[], extra: Route = () => undefined): Route {
  return (url, init) => {
    const reply = extra(url, init);
    if (reply) return reply;
    if (url.host === 'arm.haglund.dev') return { body: [] };
    if (url.pathname === '/sync/last_activities') return { body: { episodes: { watched_at: NOW }, movies: {} } };
    if (url.pathname === '/sync/history/episodes') return { body: history };
    if (url.pathname === '/sync/history/movies') return { body: [] };
    if (url.pathname.startsWith('/api/media/tv%20show/')) {
      const contentId = url.pathname.split('/').pop();
      return { body: { contentId, type: 'tv show', title: { contentTitleNative: `番組 ${contentId}` } } };
    }
    return undefined;
  };
}

describe('merging imported history', () => {
  it('keeps different Japanese titles apart', () => {
    const { queue } = mergeStremioQueueItems([card('1', 'ワンピース')], [card('2', 'ブリーチ')]);
    expect(queue.map((item) => item.contentTitleNative)).toEqual(['ワンピース', 'ブリーチ']);
  });

  it('groups by Trakt show id, whatever the titles say', () => {
    const { queue, cards } = mergeStremioQueueItems(
      [card('1', 'Show', { traktShowId: '5' })],
      [card('2', 'ショー', { traktShowId: '5' }), card('3', 'Show', { traktShowId: '6' })],
    );
    expect(queue).toHaveLength(2);
    expect(queue[0]).toMatchObject({ time: 48, episodes: 2, traktHistoryIds: ['1', '2'] });
    expect(cards.map((item) => item.id)).toEqual(['stremio:1', 'stremio:3']);
  });

  it('keeps hand edits and skips history already queued', () => {
    const edited = card('1', 'Show', { time: 50, edited: { date: true }, date: '2026-01-01T00:00:00.000Z', description: 'my note' });
    const { queue } = mergeStremioQueueItems([edited], [card('2', 'Show'), card('1', 'Show')]);
    expect(queue).toHaveLength(1);
    expect(queue[0]).toMatchObject({
      time: 74,
      episodes: 2,
      adjust: { secs: 1560 },
      date: '2026-01-01T00:00:00.000Z',
      description: 'my note',
    });
  });

  it('keeps other catalogue entries and other unmatched anime seasons apart', () => {
    const linked = mergeStremioQueueItems(
      [card('1', 'Show', { mediaId: '10' })],
      [card('2', 'Show', { mediaId: '11' }), card('3', 'Show')],
    );
    expect(linked.queue).toHaveLength(3);
    const seasons = mergeStremioQueueItems(
      [card('4', 'Anime', { logType: 'anime' })],
      [card('5', 'Anime', { logType: 'anime', season: 2 })],
    );
    expect(seasons.queue).toHaveLength(2);
  });
});

describe('importing', () => {
  it('auto mode queues the episodes and sends them through the queue', async () => {
    const h = await useBackground({ ...signedIn, stremioQueueMode: 'auto' });
    mockFetch(services([watched(1, 9, 'Test Show', 1), watched(2, 9, 'Test Show', 2)]));
    await expect(importStremioFromTrakt()).resolves.toMatchObject({ imported: 2, sent: 2, failed: 0, unresolved: 0 });
    expect(h.posts.map((post) => post.key)).toEqual(['nat:stremio:1:session', 'nat:stremio:2:session']);
    expect(h.posts[0].payload).toMatchObject({ type: 'tv show', mediaId: 's1009', time: 24 });
    expect(await stremioQueueStorage.getValue()).toEqual([]);
    expect(await stremioProcessedStorage.getValue()).toEqual(expect.arrayContaining(['1', '2']));
  });

  it('auto mode keeps what could not be sent, without importing it again', async () => {
    const h = await useBackground({ ...signedIn, stremioQueueMode: 'auto' });
    h.answer(serverDown);
    mockFetch(services([watched(3, 10, 'Other Show')]));
    await expect(importStremioFromTrakt()).resolves.toMatchObject({ imported: 1, sent: 0, failed: 1 });
    await expect(importStremioFromTrakt({ force: true })).resolves.toMatchObject({ imported: 0 });
    const queue = await stremioQueueStorage.getValue();
    expect(queue).toHaveLength(1);
    expect(queue[0].send).toMatchObject({ state: 'failed', auto: true });
  });

  it('queue mode leaves the card and adds to the processed ids', async () => {
    const h = await useBackground(signedIn);
    await stremioProcessedStorage.setValue(['old']);
    mockFetch(services([watched(4, 11, 'Queued Show')]));
    await expect(importStremioFromTrakt()).resolves.toMatchObject({ imported: 1, sent: 0 });
    expect(h.posts).toEqual([]);
    expect(await stremioQueueStorage.getValue()).toMatchObject([{ traktShowId: '11', mediaId: 's1011', time: 24 }]);
    expect(await stremioProcessedStorage.getValue()).toEqual(['old', '4']);
  });

  it('leaves what a failing catalogue cannot answer for the next import', async () => {
    await useBackground(signedIn);
    let down = true;
    mockFetch(services([watched(5, 12, 'Later Show')], (url) =>
      down && url.pathname.startsWith('/api/media/') ? { status: 503, body: {} } : undefined));
    await expect(importStremioFromTrakt()).resolves.toMatchObject({ imported: 0, unresolved: 1 });
    expect(await stremioProcessedStorage.getValue()).toEqual([]);
    down = false;
    // Trakt reports nothing new, but the item was never dealt with.
    await expect(importStremioFromTrakt()).resolves.toMatchObject({ imported: 1 });
  });

  it('refreshes a rejected token once, then asks to sign in again', async () => {
    await useBackground(signedIn);
    let valid = 'b';
    mockFetch(services([], (url, init) => {
      if (url.pathname === '/oauth/token') return { body: { access_token: 'b', refresh_token: 'r2', expires_in: 3600 } };
      const auth = (init.headers as Record<string, string>).Authorization;
      return url.host === 'api.trakt.tv' && auth !== `Bearer ${valid}` ? { status: 401, body: {} } : undefined;
    }));
    await importStremioFromTrakt();
    expect(await configStorage.getValue()).toMatchObject({ traktAccessToken: 'b', traktRefreshToken: 'r2' });

    valid = 'none';
    await expect(importStremioFromTrakt({ force: true })).rejects.toThrow(/Authorize Trakt again/);
    expect((await configStorage.getValue()).traktAccessToken).toBeUndefined();
    await expect(importStremioFromTrakt()).resolves.toMatchObject({ checked: 0 });
  });
});

describe('device sign-in', () => {
  const code = { device_code: 'd', user_code: 'ABCD', verification_url: 'https://trakt.tv/activate', expires_in: 600, interval: 5 };

  it('can be resumed until it finishes', async () => {
    await useBackground({ traktClientId: 'cid' });
    // Trakt answers "pending" with an empty 400.
    let reply: { status: number; body?: unknown } = { status: 400 };
    mockFetch((url) => (url.pathname === '/oauth/device/code' ? { body: code } : reply));
    const pending = await startTraktDeviceAuth();
    await expect(getPendingTraktAuth()).resolves.toMatchObject({ userCode: 'ABCD', deviceCode: 'd' });
    await expect(pollTraktDeviceAuth(pending.deviceCode)).resolves.toBe('pending');
    reply = { status: 503, body: {} };
    await expect(pollTraktDeviceAuth(pending.deviceCode)).resolves.toBe('pending');
    reply = { status: 200, body: { access_token: 'a', refresh_token: 'r', expires_in: 3600 } };
    await expect(pollTraktDeviceAuth(pending.deviceCode)).resolves.toBe('authorized');
    expect(await configStorage.getValue()).toMatchObject({ traktAccessToken: 'a', stremioActivatedAt: expect.any(String) });
    await expect(getPendingTraktAuth()).resolves.toBeNull();

    await disconnectTrakt();
    expect(await configStorage.getValue()).toEqual({ traktClientId: 'cid', stremioActivatedAt: expect.any(String) });
  });

  it('forgets a code that expired or belongs to another client id', async () => {
    await useBackground({ traktClientId: 'cid' });
    mockFetch((url) => (url.pathname === '/oauth/device/code' ? { body: code } : { status: 410, body: {} }));
    await expect(pollTraktDeviceAuth((await startTraktDeviceAuth()).deviceCode)).rejects.toThrow(/expired/);
    await expect(getPendingTraktAuth()).resolves.toBeNull();

    await startTraktDeviceAuth();
    await configStorage.setValue({ traktClientId: 'other' });
    await expect(getPendingTraktAuth()).resolves.toBeNull();
  });
});
