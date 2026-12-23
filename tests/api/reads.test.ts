import { describe, expect, it } from 'vitest';
import { getMediaHistory } from '@/lib/nt/reads';
import { configStorage } from '@/lib/storage/config';
import { mockFetch } from './mocks';

const log = (id: string) => ({ _id: id, type: 'manga', date: '2026-12-01T00:00:00.000Z' });

describe('the history of a linked book', () => {
  it('is cached per account: another account never sees it, not even when offline', async () => {
    await configStorage.setValue({ apiKey: 'a', username: 'alice' });
    let offline = false;
    mockFetch((url) => (offline ? { status: 503, body: {} } : { body: [log(url.pathname)] }));
    await expect(getMediaHistory('m1')).resolves.toMatchObject({ logs: [log('/api/users/alice/logs')] });

    offline = true;
    await expect(getMediaHistory('m1', true)).resolves.toMatchObject({ stale: true });
    await configStorage.setValue({ apiKey: 'b', username: 'bob' });
    await expect(getMediaHistory('m1')).rejects.toMatchObject({ status: 503 });
  });

  it('is fetched again when the key changes while the request is in flight', async () => {
    await configStorage.setValue({ apiKey: 'a', username: 'alice' });
    let first = true;
    const calls = mockFetch((url) => {
      if (first) {
        first = false;
        void configStorage.setValue({ apiKey: 'b', username: 'bob' });
      }
      return { body: [log(url.pathname)] };
    });
    await expect(getMediaHistory('m1')).resolves.toMatchObject({ logs: [log('/api/users/bob/logs')] });
    expect(calls).toHaveLength(2);
    // Cached for the new account only.
    await expect(getMediaHistory('m1')).resolves.toMatchObject({ logs: [log('/api/users/bob/logs')] });
    expect(calls).toHaveLength(2);
  });
});
