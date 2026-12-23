/** Fake network replies and a background to talk to. */
import { afterEach, vi } from 'vitest';
import { createMessageHost } from '@/lib/queue/host';
import { configStorage } from '@/lib/storage/config';
import type { TrackerConfig } from '@/lib/types';
import { harness } from '../foundation/service-harness';

export type Reply = { status?: number; body?: unknown };
export type Route = (url: URL, init: RequestInit) => Reply | undefined;

/** Answer every request from `route`; anything it does not handle is a 404. */
export function mockFetch(route: Route) {
  const calls: { url: URL; init: RequestInit }[] = [];
  vi.stubGlobal('fetch', async (input: string, init: RequestInit = {}) => {
    const url = new URL(input);
    calls.push({ url, init });
    const reply = route(url, init) ?? { status: 404, body: { message: 'Not found' } };
    const body = reply.body === undefined ? null : JSON.stringify(reply.body);
    return new Response(body, { status: reply.status ?? 200 });
  });
  return calls;
}

afterEach(() => {
  delete (globalThis as any).__NAT_QUEUE_HOST__;
});

/** A background whose queue posts to a fake server, reachable through `bg()`. */
export async function useBackground(config: TrackerConfig) {
  await configStorage.setValue(config);
  const h = harness(config);
  (globalThis as any).__NAT_QUEUE_HOST__ = createMessageHost(h.service, {
    search: async () => [],
    mediaHistory: async () => ({ logs: [], fetchedAt: 0 }),
    playlist: async () => ({}),
    videoInfo: async () => ({}),
    importTrakt: async () => ({}),
  });
  return h;
}
