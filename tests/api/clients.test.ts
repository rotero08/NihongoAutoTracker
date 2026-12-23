import { describe, expect, it } from 'vitest';
import { storage } from 'wxt/utils/storage';
import { fetchAniListMedia, searchAniList } from '@/lib/api/anilist';
import {
  connectApiKey,
  fetchMediaById,
  fetchNHTApi,
  refreshUserStats,
  searchMedia,
  submitLog,
} from '@/lib/api/nihongotracker';
import { configStorage } from '@/lib/storage/config';
import { START } from '../foundation/service-harness';
import { mockFetch, useBackground } from './mocks';

const keyOf = (init: RequestInit) => (init.headers as Record<string, string>)['X-API-Key'];

describe('failures are not mistaken for "not found"', () => {
  it('searches report outages and take a rejected query as no results', async () => {
    let status = 500;
    mockFetch(() => ({ status, body: {} }));
    await expect(searchMedia({ search: 'x', type: 'anime' })).rejects.toMatchObject({ status: 500 });
    status = 429;
    await expect(searchMedia({ search: 'x', type: 'vn' })).rejects.toMatchObject({ status: 429 });
    status = 503;
    await expect(searchAniList('狼と香辛料')).rejects.toMatchObject({ status: 503 });
    status = 400;
    await expect(searchMedia({ search: 'x', type: 'movie' })).resolves.toEqual([]);
  });

  it('lookups by id tell a missing entry from a failed request', async () => {
    let status = 404;
    mockFetch(() => ({ status, body: {} }));
    await expect(fetchMediaById('movie', 'm1')).resolves.toBeNull();
    status = 502;
    await expect(fetchMediaById('movie', 'm2')).rejects.toMatchObject({ status: 502 });
  });

  it('asks AniList again after a failed lookup, and never for descriptions', async () => {
    let status = 500;
    const calls = mockFetch(() => ({ status, body: { data: { Media: { id: 7, title: { native: 'テスト' }, episodes: 12 } } } }));
    await expect(fetchAniListMedia(7)).rejects.toMatchObject({ status: 500 });
    status = 200;
    await expect(fetchAniListMedia(7)).resolves.toMatchObject({ contentId: '7', contentTitleNative: 'テスト' });
    expect(String(calls[0].init.body)).not.toContain('description');
  });
});

describe('the API key', () => {
  it('is only ever sent to NihongoTracker', async () => {
    const calls = mockFetch(() => ({ body: {} }));
    await configStorage.setValue({ apiKey: 'secret' });
    await expect(fetchNHTApi('https://nihongotracker.app.example.com/api/users/me')).rejects.toThrow(/Refusing/);
    await expect(fetchNHTApi('http://nihongotracker.app/api/users/me')).rejects.toThrow(/Refusing/);
    expect(calls).toHaveLength(0);
  });

  it('forgets the old account when it changes', async () => {
    const h = await useBackground({ apiKey: 'old', username: 'alice', showTotalInBadge: true });
    await storage.setItem('local:userStats', { natUsername: 'alice' });
    await storage.setItem('local:userStatsLastFetched', Date.now());
    await storage.setItem('local:mediaHistory', { '1': [] });
    const calls = mockFetch((url) => (url.pathname === '/api/users/me' ? { body: { username: 'bob' } } : undefined));

    await expect(connectApiKey('new')).resolves.toEqual({ username: 'bob' });
    expect(await configStorage.getValue()).toEqual({ apiKey: 'new', username: 'bob', showTotalInBadge: true });
    expect(keyOf(calls[0].init)).toBe('new');
    for (const key of ['local:userStats', 'local:userStatsLastFetched', 'local:mediaHistory'] as const) {
      expect(await storage.getItem(key)).toBeNull();
    }
    expect(h.posts).toEqual([]);
  });

  it('reports a rejected key, and disconnects', async () => {
    await useBackground({ apiKey: 'old', username: 'alice' });
    mockFetch(() => ({ status: 401, body: {} }));
    await expect(connectApiKey('wrong')).resolves.toEqual({ error: 'Invalid API Key' });
    expect(await configStorage.getValue()).toEqual({ apiKey: 'wrong' });
    await expect(connectApiKey('')).resolves.toEqual({});
    expect(await configStorage.getValue()).toEqual({});
  });
});

describe('stats', () => {
  it('asks in the local time zone and adds the day start hour', async () => {
    await configStorage.setValue({ apiKey: 'k', username: 'bob' });
    const calls = mockFetch((url) => {
      if (url.pathname === '/api/users/bob/stats') return { body: { statsByType: [] } };
      if (url.pathname === '/api/users/me') return { body: { username: 'bob', stats: { userXp: 10 }, settings: { dayStartHour: 3 } } };
      return undefined;
    });
    const { stats, error } = await refreshUserStats('bob', true);
    expect(error).toBeUndefined();
    expect(stats).toMatchObject({ natUsername: 'bob', userXp: 10, dayStartHour: 3 });
    const zone = calls.find((call) => call.url.pathname.endsWith('/stats'))?.url.searchParams.get('timezone');
    expect(zone).toBe(Intl.DateTimeFormat().resolvedOptions().timeZone);
  });

  it('keeps the cache on failure, but never another account\'s', async () => {
    await configStorage.setValue({ apiKey: 'k' });
    await storage.setItem('local:userStats', { natUsername: 'alice', userXp: 1 });
    mockFetch(() => ({ status: 500, body: {} }));
    await expect(refreshUserStats('bob', true)).resolves.toMatchObject({ stats: null, error: expect.stringContaining('500') });
    await expect(refreshUserStats('alice', true)).resolves.toMatchObject({ stats: { userXp: 1 }, error: expect.any(String) });
  });
});

describe('submitLog', () => {
  it('sends through the background queue', async () => {
    const h = await useBackground({ apiKey: 'k' });
    const result = await submitLog({ type: 'video', description: '動画', time: 3, date: new Date(START).toISOString() }, true);
    expect(result).toEqual({ success: true, status: 200 });
    expect(h.posts).toHaveLength(1);
    expect(h.posts[0].payload).toMatchObject({ type: 'video', time: 3 });
  });
});
