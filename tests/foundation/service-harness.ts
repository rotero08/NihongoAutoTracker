/** A queue service with a fake server, clock and notifications. */
import { afterEach, expect } from 'vitest';
import type { ReadingSessionInput, VideoSessionInput } from '@/lib/messaging/protocol';
import type { PostResult } from '@/lib/queue/post';
import { createQueueService } from '@/lib/queue/service';
import { readingQueueStorage, stremioQueueStorage, videoQueueStorage } from '@/lib/storage/queues';
import type { NtLogPayload, TrackerConfig } from '@/lib/types';
import { serverRejects } from './server-contract';

export const START = Date.parse('2026-12-20T12:00:00.000Z');

/* Everything posted has to be something the server accepts. */
const rejected: string[] = [];
afterEach(() => expect(rejected.splice(0)).toEqual([]));

export function harness(config: TrackerConfig = {}) {
  let now = START;
  let ids = 0;
  const posts: { payload: NtLogPayload; key: string }[] = [];
  const answers: PostResult[] = [];
  const notes: string[] = [];
  let gate: Promise<void> = Promise.resolve();
  const service = createQueueService({
    post: async (payload, key) => {
      const reason = serverRejects(payload);
      if (reason) rejected.push(reason);
      posts.push({ payload, key });
      await gate;
      return answers.shift() ?? { ok: true, status: 200, log: payload };
    },
    config: async () => config,
    notify: (title, message) => notes.push(`${title}: ${message}`),
    now: () => now,
    newId: () => `id${++ids}`,
  });

  return {
    service,
    posts,
    notes,
    config,
    /** Results of the next posts, in order; after them posts succeed. */
    answer: (...results: PostResult[]) => answers.push(...results),
    /** Hold every post until the returned function is called. */
    block() {
      let open!: () => void;
      gate = new Promise<void>((resolve) => { open = resolve; });
      return () => open();
    },
    advance: (ms: number) => { now += ms; },
    now: () => now,
  };
}

export const offline: PostResult = { ok: false, error: 'Network error', code: 'network' };
export const serverDown: PostResult = { ok: false, status: 503, error: 'Unavailable' };
export const badRequest: PostResult = { ok: false, status: 400, error: 'Bad request' };

export const videoInput = (sessionId: string, secs: number, over: Partial<VideoSessionInput> = {}): VideoSessionInput => ({
  sessionId,
  secs,
  date: new Date(START).toISOString(),
  url: 'https://www.youtube.com/watch?v=abc',
  title: '動画タイトル',
  channelName: 'チャンネル',
  channelId: 'UC123',
  ...over,
});

export const readingInput = (sessionId: string, secs: number, chars: number, over: Partial<ReadingSessionInput> = {}): ReadingSessionInput => ({
  sessionId,
  secs,
  chars,
  date: new Date(START).toISOString(),
  bookKey: '狼と香辛料 2',
  title: '狼と香辛料',
  mediaType: 'light-novel',
  readerName: 'TTU Reader',
  ...over,
});

export const queues = async () => ({
  video: await videoQueueStorage.getValue(),
  reading: await readingQueueStorage.getValue(),
  stremio: await stremioQueueStorage.getValue(),
});

/** Wait until `condition` holds, for work the test did not await. */
export async function until(condition: () => boolean): Promise<void> {
  for (let i = 0; i < 500; i++) {
    if (condition()) return;
    await new Promise((resolve) => setTimeout(resolve, 1));
  }
  throw new Error('Timed out');
}
