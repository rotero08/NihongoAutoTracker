// @vitest-environment jsdom
// @vitest-environment-options {"url": "https://www.youtube.com/watch?v=aaaaaaaaaaa"}
/** The content script on a minimal watch page, against the real queue service. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import videoTracker from '@/entrypoints/video-tracker.content';
import { createMessageHost, type HostExtras } from '@/lib/queue/host';
import { configStorage } from '@/lib/storage/config';
import { videoQueueStorage } from '@/lib/storage/queues';
import { BADGE_ID } from '@/lib/ui/video-badge';
import { PLAYER_SNAPSHOT_ATTR } from '@/lib/utils/youtube-player-response';
import { harness } from '../foundation/service-harness';

const CHANNEL = 'UCaaaaaaaaaaaaaaaaaaaaaa';

describe('video tracker content script', () => {
  const invalidate: (() => void)[] = [];

  afterEach(() => {
    invalidate.splice(0).forEach((fn) => fn());
    delete (globalThis as any).__NAT_QUEUE_HOST__;
    vi.restoreAllMocks();
  });

  it('shows the time, queues the video and keeps its session across a navigation', async () => {
    let now = 10_000;
    vi.spyOn(performance, 'now').mockImplementation(() => now);
    const h = harness();
    const host = createMessageHost(h.service, {} as HostExtras);
    (globalThis as any).__NAT_QUEUE_HOST__ = {
      handle: (request: any) => host.handle(request, { kind: 'content', tabId: 1 }),
    };

    document.documentElement.setAttribute(PLAYER_SNAPSHOT_ATTR, JSON.stringify({
      videoId: 'aaaaaaaaaaa',
      title: '日本語の動画',
      author: 'チャンネル',
      channelId: CHANNEL,
      captionTracks: [{ languageCode: 'ja', kind: 'asr' }],
      songs: [],
      dubbedAudioLanguages: [],
    }));
    document.body.innerHTML = '<div id="movie_player"><video></video><div class="ytp-left-controls"></div></div>';
    const video = document.querySelector('video')!;
    let time = 0;
    let paused = false;
    Object.defineProperties(video, {
      currentTime: { get: () => time },
      duration: { get: () => 600 },
      paused: { get: () => paused },
      ended: { get: () => false },
      playbackRate: { get: () => 1 },
    });

    await videoTracker.main({
      setInterval: () => 0,
      onInvalidated: (fn: () => void) => invalidate.push(fn),
    } as any);

    async function watch(seconds: number) {
      for (let i = 0; i < seconds; i++) {
        now += 1000;
        time += 1;
        video.dispatchEvent(new Event('timeupdate'));
        await new Promise((resolve) => setTimeout(resolve, 0));
      }
    }
    const sessions = async () => (await videoQueueStorage.getValue()).flatMap((item) => item.sessions);

    await watch(70);
    expect(document.querySelector('.ytp-left-controls')!.textContent).toContain('1:10');
    await vi.waitFor(async () => expect(await sessions()).toHaveLength(1));
    const [item] = await videoQueueStorage.getValue();
    expect(item).toMatchObject({
      contentTitleEnglish: 'https://www.youtube.com/watch?v=aaaaaaaaaaa',
      contentTitleNative: 'チャンネル',
      channelId: CHANNEL,
    });
    const first = item.sessions[0].id;

    window.dispatchEvent(new Event('yt-navigate-start'));
    expect(document.getElementById(BADGE_ID)).toBeNull();
    window.dispatchEvent(new Event('yt-navigate-finish'));
    await watch(20);
    paused = true;
    video.dispatchEvent(new Event('pause'));
    await vi.waitFor(async () => expect(await sessions()).toEqual([expect.objectContaining({ id: first, secs: 90 })]));
    expect(h.posts).toEqual([]);

    // The badge says why it is not tracked once the channel is ruled out.
    await configStorage.setValue({ channelRules: { [CHANNEL]: { rule: 'never' } } });
    await vi.waitFor(() => expect(document.getElementById(BADGE_ID)!.classList).toContain('nt-not-tracked'));
    expect(document.getElementById(BADGE_ID)!.title).toContain('never');
  });
});
